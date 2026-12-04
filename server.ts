import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import dotenv from 'dotenv';
import type {
  AppSettings,
  AttendanceLog,
  AttendanceStatus,
  AuthRole,
  BeepDefinition,
  BeepWaveform,
  ClockSettings,
  EntryCheckResponse,
  EntryCheckScope,
  EntryPresenceStatus,
  OfflinePackResponse,
  PublicBootstrapData,
  PublicStudentCard,
  ScanResponse,
  Student,
  StudentEntryCheckRow,
} from './src/types.ts';
import {
  claimFirstRunPasscode,
  getAuthStatus,
  issueAuthToken,
  requireRole,
  updateRolePasscode,
  verifyRolePasscode,
  type AuthenticatedRequest,
} from './src/server/auth.ts';
import {
  buildAttendanceSnapshotForDate,
  computeTuitionStatus,
  createDefaultBeeps,
  createDefaultClockSettings,
  DEFAULT_PRESENTATION_IMAGE_URL,
  determineBeepType,
  evaluateUsagePeriod,
  findStudentByQrOrMatricule,
  getTodayDateStr,
  loadDb,
  MAX_DATABASE_BEEPS,
  saveDb,
} from './src/server/store.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function sanitizeString(value: unknown, maxLen = 200): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function sanitizeNumber(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

function sanitizePhotoUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/src/assets/images/') && !trimmed.includes('..')) return trimmed;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed) && trimmed.length < 3_000_000) {
    return trimmed;
  }
  return '';
}

function sanitizePresentationImageUrl(value: unknown): {ok: boolean; url: string} {
  if (value === undefined || value === null) {
    return {ok: true, url: DEFAULT_PRESENTATION_IMAGE_URL};
  }
  if (typeof value !== 'string') {
    return {ok: false, url: ''};
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return {ok: true, url: DEFAULT_PRESENTATION_IMAGE_URL};
  }
  if (
    (trimmed.startsWith('/src/assets/images/') || trimmed.startsWith('/assets/aistudio/')) &&
    !trimmed.includes('..') &&
    /^\/[a-zA-Z0-9/_.-]+\.(jpe?g|png|webp)$/i.test(trimmed)
  ) {
    return {ok: true, url: trimmed};
  }
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed) && trimmed.length <= 4_500_000) {
    return {ok: true, url: trimmed};
  }
  return {ok: false, url: ''};
}

function sanitizeAudioDataUrl(value: unknown): {ok: boolean; dataUrl: string} {
  if (typeof value !== 'string' || !value.trim()) {
    return {ok: true, dataUrl: ''};
  }
  const trimmed = value.trim();
  if (trimmed.length > 2_700_000) {
    return {ok: false, dataUrl: ''};
  }
  const validAudioDataUri =
    /^data:(audio\/[a-z0-9.+-]+|application\/ogg)(;\s*codecs=[a-z0-9._-]+)?\s*;base64,[A-Za-z0-9+/=]+$/i;
  if (!validAudioDataUri.test(trimmed)) {
    return {ok: false, dataUrl: ''};
  }
  return {ok: true, dataUrl: trimmed};
}

function sanitizeAudioFileName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[^a-zA-Z0-9._ -]/g, '').trim().slice(0, 80);
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({limit: '18mb'}));

  // Auth routes
  app.get('/api/auth/status', (_req, res) => {
    res.json(getAuthStatus());
  });

  app.post('/api/auth/claim', (req, res) => {
    const role = req.body?.role as AuthRole;
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (role !== 'admin' && role !== 'dev') {
      res.status(400).json({error: 'Profil invalide.'});
      return;
    }
    const result = claimFirstRunPasscode(role, passcode);
    if (!result.ok) {
      res.status(400).json({error: result.error});
      return;
    }
    const session = issueAuthToken(role);
    res.json({role, ...session, status: getAuthStatus()});
  });

  app.post('/api/auth/login', (req, res) => {
    const role = req.body?.role as AuthRole;
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (role !== 'admin' && role !== 'dev') {
      res.status(400).json({error: 'Profil invalide.'});
      return;
    }
    const valid = verifyRolePasscode(role, passcode);
    if (!valid) {
      res.status(401).json({error: role === 'admin' ? 'Mot de passe administrateur incorrect.' : 'Code d’accès développeur incorrect.'});
      return;
    }
    const session = issueAuthToken(role);
    res.json({role, ...session});
  });

  app.post('/api/auth/change-passcode', requireRole(['admin', 'dev']), (req: AuthenticatedRequest, res) => {
    const targetRole = req.body?.role as AuthRole;
    const newPasscode = typeof req.body?.newPasscode === 'string' ? req.body.newPasscode : '';
    if (targetRole !== 'admin' && targetRole !== 'dev') {
      res.status(400).json({error: 'Profil cible invalide.'});
      return;
    }
    if (req.authRole === 'admin' && targetRole === 'dev') {
      res.status(403).json({error: 'Seul le développeur peut modifier son propre code d’accès.'});
      return;
    }
    const result = updateRolePasscode(targetRole, newPasscode);
    if (!result.ok) {
      res.status(400).json({error: result.error});
      return;
    }
    res.json({ok: true, status: getAuthStatus()});
  });

  // Public Kiosk & Presentation bootstrap
  app.get('/api/public/bootstrap', (_req, res) => {
    const db = loadDb();
    const today = getTodayDateStr();
    const period = evaluateUsagePeriod(db.settings);

    const dayLogs = db.attendanceLogs
      .filter((l) => l.date === today)
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));

    const presentIds = new Set(dayLogs.filter((l) => l.status === 'present').map((l) => l.studentId));
    const paidCount = db.students.filter((s) => s.scolariteStatut === 'paye').length;
    const partialCount = db.students.filter((s) => s.scolariteStatut === 'partiel').length;
    const unpaidCount = db.students.filter((s) => s.scolariteStatut === 'impaye').length;

    const demoCards: PublicStudentCard[] = db.students.slice(0, 8).map((s) => ({
      id: s.id,
      matricule: s.matricule,
      qrCode: s.qrCode,
      nom: s.nom,
      prenom: s.prenom,
      classe: s.classe,
      photoUrl: s.photoUrl,
      scolariteStatut: s.scolariteStatut,
      montantTotal: s.montantTotal,
      montantPaye: s.montantPaye,
    }));

    const payload: PublicBootstrapData = {
      settings: db.settings,
      period,
      stats: {
        totalStudents: db.students.length,
        presentToday: presentIds.size,
        absentToday: Math.max(0, db.students.length - presentIds.size),
        paidCount,
        partialCount,
        unpaidCount,
      },
      recentLogs: dayLogs.slice(0, 25),
      demoCards,
      todayDate: today,
    };
    res.json(payload);
  });

  // Offline Synchronization Pack (caches full student roster + settings locally for offline mode)
  app.get('/api/public/offline-pack', (_req, res) => {
    const db = loadDb();
    const today = getTodayDateStr();
    const period = evaluateUsagePeriod(db.settings);
    const recentLogs = db.attendanceLogs
      .filter((l) => l.date === today)
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))
      .slice(0, 100);

    const payload: OfflinePackResponse = {
      settings: db.settings,
      period,
      students: db.students,
      recentLogs,
      todayDate: today,
    };
    res.json(payload);
  });

  // Batch sync for scans recorded offline
  app.post('/api/sync/scans', (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (items.length === 0) {
      res.json({syncedIds: [], syncedCount: 0});
      return;
    }

    const db = loadDb();
    const existingIds = new Set(db.attendanceLogs.map((l) => l.id));
    const syncedIds: string[] = [];
    let added = 0;

    for (const raw of items.slice(0, 500)) {
      if (!raw || typeof raw !== 'object') continue;
      const logId = sanitizeString(raw.id, 60);
      const qrPayload = sanitizeString(raw.qrPayload, 250);
      if (!logId || !qrPayload) continue;

      if (existingIds.has(logId)) {
        syncedIds.push(logId);
        continue;
      }

      const student = findStudentByQrOrMatricule(db.students, qrPayload);
      if (!student) {
        // Acknowledge unknown scan item so queue doesn't stall forever
        syncedIds.push(logId);
        continue;
      }

      const sourceRaw = raw.source;
      const source: AttendanceLog['source'] =
        sourceRaw === 'manual_admin' || sourceRaw === 'qr_image' ? sourceRaw : 'qr_front_camera';

      const dateStr =
        typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date)
          ? raw.date
          : getTodayDateStr();
      const ts =
        typeof raw.timestamp === 'string' && !Number.isNaN(Date.parse(raw.timestamp))
          ? raw.timestamp
          : new Date().toISOString();

      const beepType = determineBeepType(student, db.settings);
      const scannedAtLabel = `${new Date(ts).toLocaleDateString('fr-FR')} à ${new Date(ts).toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })}`;
      const log: AttendanceLog = {
        id: logId,
        studentId: student.id,
        matricule: student.matricule,
        nomComplet: `${student.prenom} ${student.nom}`.trim(),
        classe: student.classe,
        photoUrl: student.photoUrl,
        date: dateStr,
        timestamp: ts,
        scannedAtLabel,
        status: 'present',
        tuitionStatusAtScan: student.scolariteStatut,
        beepType,
        source,
      };

      db.attendanceLogs.unshift(log);
      existingIds.add(logId);
      syncedIds.push(logId);
      added++;
    }

    if (added > 0) {
      db.attendanceLogs.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
      if (db.attendanceLogs.length > 5000) {
        db.attendanceLogs = db.attendanceLogs.slice(0, 5000);
      }
      saveDb(db);
    }

    res.json({syncedIds, syncedCount: added});
  });

  // QR Scan Endpoint (logs attendance & returns tuition beep type)
  app.post('/api/scan', (req, res) => {
    const qrPayload = sanitizeString(req.body?.qrPayload, 250);
    const sourceRaw = req.body?.source;
    const source: AttendanceLog['source'] =
      sourceRaw === 'manual_admin' || sourceRaw === 'qr_image' ? sourceRaw : 'qr_front_camera';

    if (!qrPayload) {
      res.status(400).json({found: false, message: 'Code QR vide ou illisible.'} satisfies ScanResponse);
      return;
    }

    const db = loadDb();
    const period = evaluateUsagePeriod(db.settings);
    if (!period.isOpen) {
      res.status(403).json({
        found: false,
        periodBlocked: true,
        message: period.reason,
      } satisfies ScanResponse);
      return;
    }

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const scannedAtLabel = `${nowDate.toLocaleDateString('fr-FR')} à ${nowDate.toLocaleTimeString('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })}`;

    const student = findStudentByQrOrMatricule(db.students, qrPayload);
    if (!student) {
      res.status(404).json({
        found: false,
        notRegistered: true,
        scannedAt: nowIso,
        scannedAtLabel,
        message: `NON ENREGISTRE — L’élève ou l’étudiant (« ${qrPayload} ») n’est pas enregistré dans la base de données.`,
        sound: db.settings.sound,
      } satisfies ScanResponse);
      return;
    }

    const beepType = determineBeepType(student, db.settings);
    const today = getTodayDateStr();

    const log: AttendanceLog = {
      id: `log-${crypto.randomUUID().slice(0, 10)}`,
      studentId: student.id,
      matricule: student.matricule,
      nomComplet: `${student.prenom} ${student.nom}`.trim(),
      classe: student.classe,
      photoUrl: student.photoUrl,
      date: today,
      timestamp: nowIso,
      scannedAtLabel,
      status: 'present',
      tuitionStatusAtScan: student.scolariteStatut,
      beepType,
      source,
    };

    db.attendanceLogs.unshift(log);
    if (db.attendanceLogs.length > 5000) {
      db.attendanceLogs = db.attendanceLogs.slice(0, 5000);
    }
    saveDb(db);

    const response: ScanResponse = {
      found: true,
      scannedAt: nowIso,
      scannedAtLabel,
      message:
        beepType === 'paid'
          ? 'Scolarité validée — Accès autorisé et présence enregistrée.'
          : 'Scolarité non soldée — Alerte paiement émise et passage enregistré.',
      student,
      log,
      beepType,
      sound: db.settings.sound,
    };
    res.json(response);
  });

  // Admin Student CRUD & Attendance Management
  app.get('/api/admin/students', requireRole(['admin', 'dev']), (_req, res) => {
    const db = loadDb();
    const scanRecords = [...db.attendanceLogs]
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))
      .map((l) => ({
        id: l.id,
        studentId: l.studentId,
        date: l.date,
        timestamp: l.timestamp,
        scannedAtLabel: l.scannedAtLabel,
        status: l.status,
        tuitionStatusAtScan: l.tuitionStatusAtScan,
        beepType: l.beepType,
        source: l.source,
      }));
    res.json({students: db.students, scanRecords});
  });

  app.post('/api/admin/students', requireRole(['admin', 'dev']), (req, res) => {
    const db = loadDb();
    const matricule = sanitizeString(req.body?.matricule, 60).toUpperCase();
    const nom = sanitizeString(req.body?.nom, 80).toUpperCase();
    const prenom = sanitizeString(req.body?.prenom, 80);
    const classe = sanitizeString(req.body?.classe, 80);

    if (!matricule || !nom || !prenom || !classe) {
      res.status(400).json({error: 'Matricule, nom, prénom et classe sont obligatoires.'});
      return;
    }

    if (db.students.some((s) => s.matricule.toUpperCase() === matricule)) {
      res.status(409).json({error: `Un élève avec le matricule ${matricule} existe déjà.`});
      return;
    }

    const montantTotal = sanitizeNumber(req.body?.montantTotal);
    const montantPaye = sanitizeNumber(req.body?.montantPaye);
    const scolariteStatut = computeTuitionStatus(montantTotal, montantPaye);

    const student: Student = {
      id: `stu-${crypto.randomUUID().slice(0, 8)}`,
      matricule,
      qrCode: `EDU:${matricule}`,
      nom,
      prenom,
      classe,
      dateNaissance: sanitizeString(req.body?.dateNaissance, 20),
      telephoneParent: sanitizeString(req.body?.telephoneParent, 40),
      photoUrl: sanitizePhotoUrl(req.body?.photoUrl),
      montantTotal,
      montantPaye,
      scolariteStatut,
      actif: req.body?.actif !== false,
      updatedAt: new Date().toISOString(),
    };

    db.students.unshift(student);
    saveDb(db);
    res.status(201).json({student});
  });

  app.put('/api/admin/students/:id', requireRole(['admin', 'dev']), (req, res) => {
    const db = loadDb();
    const idx = db.students.findIndex((s) => s.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({error: 'Élève introuvable.'});
      return;
    }

    const current = db.students[idx];
    const nextMatricule = sanitizeString(req.body?.matricule, 60).toUpperCase() || current.matricule;

    if (
      nextMatricule !== current.matricule &&
      db.students.some((s) => s.id !== current.id && s.matricule.toUpperCase() === nextMatricule)
    ) {
      res.status(409).json({error: `Le matricule ${nextMatricule} est déjà utilisé.`});
      return;
    }

    const montantTotal =
      req.body?.montantTotal !== undefined ? sanitizeNumber(req.body.montantTotal) : current.montantTotal;
    const montantPaye =
      req.body?.montantPaye !== undefined ? sanitizeNumber(req.body.montantPaye) : current.montantPaye;

    const updated: Student = {
      ...current,
      matricule: nextMatricule,
      qrCode: `EDU:${nextMatricule}`,
      nom: sanitizeString(req.body?.nom, 80).toUpperCase() || current.nom,
      prenom: sanitizeString(req.body?.prenom, 80) || current.prenom,
      classe: sanitizeString(req.body?.classe, 80) || current.classe,
      dateNaissance:
        req.body?.dateNaissance !== undefined ? sanitizeString(req.body.dateNaissance, 20) : current.dateNaissance,
      telephoneParent:
        req.body?.telephoneParent !== undefined
          ? sanitizeString(req.body.telephoneParent, 40)
          : current.telephoneParent,
      photoUrl: req.body?.photoUrl !== undefined ? sanitizePhotoUrl(req.body.photoUrl) : current.photoUrl,
      montantTotal,
      montantPaye,
      scolariteStatut: computeTuitionStatus(montantTotal, montantPaye),
      actif: req.body?.actif !== undefined ? Boolean(req.body.actif) : current.actif,
      updatedAt: new Date().toISOString(),
    };

    db.students[idx] = updated;
    saveDb(db);
    res.json({student: updated});
  });

  app.delete('/api/admin/students/:id', requireRole(['admin', 'dev']), (req, res) => {
    const db = loadDb();
    const before = db.students.length;
    db.students = db.students.filter((s) => s.id !== req.params.id);
    if (db.students.length === before) {
      res.status(404).json({error: 'Élève introuvable.'});
      return;
    }
    saveDb(db);
    res.json({ok: true});
  });

  // Bulk Excel Import / Upsert
  app.post('/api/admin/students/import', requireRole(['admin', 'dev']), (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length === 0) {
      res.status(400).json({error: 'Aucune ligne valide reçue pour l’importation Excel.'});
      return;
    }
    if (rows.length > 5000) {
      res.status(400).json({error: 'Maximum 5000 lignes autorisées par importation.'});
      return;
    }

    const db = loadDb();
    let added = 0;
    let updated = 0;
    let skipped = 0;
    const nowIso = new Date().toISOString();

    for (const raw of rows) {
      if (!raw || typeof raw !== 'object') {
        skipped++;
        continue;
      }
      const matricule = sanitizeString(raw.matricule, 60).toUpperCase();
      const nom = sanitizeString(raw.nom, 80).toUpperCase();
      const prenom = sanitizeString(raw.prenom, 80);
      const classe = sanitizeString(raw.classe, 80);

      if (!matricule || !nom || !prenom || !classe) {
        skipped++;
        continue;
      }

      const montantTotal = sanitizeNumber(raw.montantTotal);
      const montantPaye = sanitizeNumber(raw.montantPaye);
      const scolariteStatut = computeTuitionStatus(montantTotal, montantPaye);

      const existingIdx = db.students.findIndex((s) => s.matricule.toUpperCase() === matricule);
      if (existingIdx >= 0) {
        const prev = db.students[existingIdx];
        db.students[existingIdx] = {
          ...prev,
          matricule,
          qrCode: `EDU:${matricule}`,
          nom,
          prenom,
          classe,
          dateNaissance: sanitizeString(raw.dateNaissance, 20) || prev.dateNaissance,
          telephoneParent: sanitizeString(raw.telephoneParent, 40) || prev.telephoneParent,
          montantTotal,
          montantPaye,
          scolariteStatut,
          updatedAt: nowIso,
        };
        updated++;
      } else {
        db.students.unshift({
          id: `stu-${crypto.randomUUID().slice(0, 8)}`,
          matricule,
          qrCode: `EDU:${matricule}`,
          nom,
          prenom,
          classe,
          dateNaissance: sanitizeString(raw.dateNaissance, 20),
          telephoneParent: sanitizeString(raw.telephoneParent, 40),
          photoUrl: '',
          montantTotal,
          montantPaye,
          scolariteStatut,
          actif: true,
          updatedAt: nowIso,
        });
        added++;
      }
    }

    saveDb(db);
    res.json({added, updated, skipped, total: db.students.length});
  });

  // Bulk Student Photos Assignment
  app.post('/api/admin/students/photos', requireRole(['admin', 'dev']), (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (items.length === 0) {
      res.status(400).json({error: 'Aucune photo valide reçue.'});
      return;
    }
    if (items.length > 500) {
      res.status(400).json({error: 'Maximum 500 photos autorisées par envoi.'});
      return;
    }

    const db = loadDb();
    const studentMap = new Map(db.students.map((s) => [s.id, s]));
    const updatedPhotos = new Map<string, string>();
    const nowIso = new Date().toISOString();
    let updatedCount = 0;
    let skippedCount = 0;

    for (const raw of items) {
      if (!raw || typeof raw !== 'object') {
        skippedCount++;
        continue;
      }
      const studentId = sanitizeString(raw.studentId, 60);
      const photoUrl = sanitizePhotoUrl(raw.photoUrl);
      if (!studentId || !photoUrl) {
        skippedCount++;
        continue;
      }
      const student = studentMap.get(studentId);
      if (!student) {
        skippedCount++;
        continue;
      }
      student.photoUrl = photoUrl;
      student.updatedAt = nowIso;
      updatedPhotos.set(student.id, photoUrl);
      updatedCount++;
    }

    if (updatedCount > 0) {
      for (const log of db.attendanceLogs) {
        const nextPhoto = updatedPhotos.get(log.studentId);
        if (nextPhoto) {
          log.photoUrl = nextPhoto;
        }
      }
      saveDb(db);
    }

    res.json({updatedCount, skippedCount});
  });

  // Update Presentation Page Hero Image (Admin or Dev)
  app.put('/api/admin/presentation-image', requireRole(['admin', 'dev']), (req, res) => {
    const check = sanitizePresentationImageUrl(req.body?.presentationImageUrl);
    if (!check.ok) {
      res.status(400).json({
        error: 'Format d’image invalide ou fichier trop volumineux (JPG, PNG ou WEBP, max 3 Mo).',
      });
      return;
    }

    const db = loadDb();
    db.settings = {
      ...db.settings,
      presentationImageUrl: check.url,
    };
    saveDb(db);
    res.json({
      settings: db.settings,
      presentationImageUrl: check.url,
    });
  });

  // Attendance register by date
  app.get('/api/admin/attendance', requireRole(['admin', 'dev']), (req, res) => {
    const db = loadDb();
    const dateParam = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : getTodayDateStr();

    const snapshot = buildAttendanceSnapshotForDate(db.students, db.attendanceLogs, dateParam);
    const logs = db.attendanceLogs
      .filter((l) => l.date === dateParam)
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));

    res.json({date: dateParam, snapshot, logs});
  });

  // Entry status verification by hour, day, or month with student name search
  app.get('/api/admin/attendance/check', requireRole(['admin', 'dev']), (req, res) => {
    const db = loadDb();
    const scopeRaw = typeof req.query.scope === 'string' ? req.query.scope : 'day';
    const scope: EntryCheckScope =
      scopeRaw === 'hour' || scopeRaw === 'month' ? scopeRaw : 'day';

    const dateParam =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : getTodayDateStr();
    const hourNum = Math.min(23, Math.max(0, Math.floor(Number(req.query.hour) || 0)));
    const hourPadded = String(hourNum).padStart(2, '0');
    const monthParam =
      typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
        ? req.query.month
        : getTodayDateStr().slice(0, 7);

    const startIsoRaw = typeof req.query.startIso === 'string' ? req.query.startIso.trim() : '';
    const endIsoRaw = typeof req.query.endIso === 'string' ? req.query.endIso.trim() : '';
    const hasValidRange =
      startIsoRaw &&
      endIsoRaw &&
      !Number.isNaN(Date.parse(startIsoRaw)) &&
      !Number.isNaN(Date.parse(endIsoRaw));

    const queryText = sanitizeString(req.query.q, 120)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    const queryTokens = queryText.split(/\s+/).filter(Boolean);

    const matchesStudentQuery = (s: Student): boolean => {
      if (queryTokens.length === 0) return true;
      const haystack = `${s.nom} ${s.prenom} ${s.matricule} ${s.classe}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      return queryTokens.every((tok) => haystack.includes(tok));
    };

    const startMs = hasValidRange ? Date.parse(startIsoRaw) : 0;
    const endMs = hasValidRange ? Date.parse(endIsoRaw) : 0;

    let periodLabel = dateParam;
    let periodLogs: AttendanceLog[] = [];

    if (scope === 'hour') {
      periodLabel = `${dateParam} · ${hourPadded}h00 – ${hourPadded}h59`;
      periodLogs = db.attendanceLogs.filter((l) => {
        if (hasValidRange) {
          const t = Date.parse(l.timestamp);
          return !Number.isNaN(t) && t >= startMs && t <= endMs;
        }
        const dt = new Date(l.timestamp);
        return l.date === dateParam && !Number.isNaN(dt.getTime()) && dt.getHours() === hourNum;
      });
    } else if (scope === 'month') {
      periodLabel = `Mois ${monthParam}`;
      periodLogs = db.attendanceLogs.filter((l) => l.date.startsWith(`${monthParam}-`));
    } else {
      periodLabel = `Journée du ${dateParam}`;
      periodLogs = db.attendanceLogs.filter((l) => l.date === dateParam);
    }

    periodLogs.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));

    const logsByStudent = new Map<string, AttendanceLog[]>();
    for (const log of periodLogs) {
      const list = logsByStudent.get(log.studentId);
      if (list) list.push(log);
      else logsByStudent.set(log.studentId, [log]);
    }

    const filteredStudents = db.students.filter(matchesStudentQuery);
    let entered = 0;
    let justified = 0;
    let notEntered = 0;

    const rows: StudentEntryCheckRow[] = filteredStudents.map((student) => {
      const studentLogs = logsByStudent.get(student.id) || [];
      const presentLogs = studentLogs.filter((l) => l.status === 'present');
      const justifiedLogs = studentLogs.filter((l) => l.status === 'justifie');

      let entryStatus: EntryPresenceStatus = 'not_entered';
      if (presentLogs.length > 0) {
        entryStatus = 'entered';
        entered++;
      } else if (justifiedLogs.length > 0) {
        entryStatus = 'justified';
        justified++;
      } else {
        notEntered++;
      }

      const distinctDays = new Set(presentLogs.map((l) => l.date)).size;
      const latestLog = presentLogs[0] || justifiedLogs[0] || studentLogs[0] || null;

      return {
        student,
        entryStatus,
        entryCount: presentLogs.length,
        distinctDays,
        latestLog,
        logs: studentLogs,
      };
    });

    const payload: EntryCheckResponse = {
      scope,
      periodLabel,
      summary: {
        total: rows.length,
        entered,
        justified,
        notEntered,
      },
      rows,
    };

    res.json(payload);
  });

  app.post('/api/admin/attendance/mark', requireRole(['admin', 'dev']), (req, res) => {
    const studentId = sanitizeString(req.body?.studentId, 60);
    const status = req.body?.status as AttendanceStatus;
    const dateStr =
      typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)
        ? req.body.date
        : getTodayDateStr();

    if (!studentId || (status !== 'present' && status !== 'absent' && status !== 'justifie')) {
      res.status(400).json({error: 'Paramètres de présence invalides.'});
      return;
    }

    const db = loadDb();
    const student = db.students.find((s) => s.id === studentId);
    if (!student) {
      res.status(404).json({error: 'Élève introuvable.'});
      return;
    }

    const nowMark = new Date();
    const nowMarkIso = nowMark.toISOString();
    const log: AttendanceLog = {
      id: `log-${crypto.randomUUID().slice(0, 10)}`,
      studentId: student.id,
      matricule: student.matricule,
      nomComplet: `${student.prenom} ${student.nom}`.trim(),
      classe: student.classe,
      photoUrl: student.photoUrl,
      date: dateStr,
      timestamp: nowMarkIso,
      scannedAtLabel: `${nowMark.toLocaleDateString('fr-FR')} à ${nowMark.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })}`,
      status,
      tuitionStatusAtScan: student.scolariteStatut,
      beepType: determineBeepType(student, db.settings),
      source: 'manual_admin',
    };

    db.attendanceLogs.unshift(log);
    saveDb(db);
    res.json({log});
  });

  // Admin: Count or Purge scans by period (day, month, year, or custom date range)
  const buildScanPeriodPredicate = (
    scopeRaw: unknown,
    valueRaw: unknown,
    startRaw: unknown,
    endRaw: unknown,
  ): {ok: true; label: string; matches: (dateStr: string) => boolean} | {ok: false; error: string} => {
    const scope = typeof scopeRaw === 'string' ? scopeRaw : '';
    const value = typeof valueRaw === 'string' ? valueRaw.trim() : '';
    const startDate = typeof startRaw === 'string' ? startRaw.trim() : '';
    const endDate = typeof endRaw === 'string' ? endRaw.trim() : '';

    if (scope === 'day') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return {ok: false, error: 'Date invalide (format AAAA-MM-JJ requis).'};
      }
      return {ok: true, label: `le ${value}`, matches: (d) => d === value};
    }
    if (scope === 'month') {
      if (!/^\d{4}-\d{2}$/.test(value)) {
        return {ok: false, error: 'Mois invalide (format AAAA-MM requis).'};
      }
      return {ok: true, label: `le mois ${value}`, matches: (d) => d.startsWith(`${value}-`)};
    }
    if (scope === 'year') {
      if (!/^\d{4}$/.test(value)) {
        return {ok: false, error: 'Année invalide (4 chiffres requis).'};
      }
      return {ok: true, label: `l’année ${value}`, matches: (d) => d.startsWith(`${value}-`)};
    }
    if (scope === 'range') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        return {ok: false, error: 'Plage de dates invalide.'};
      }
      if (startDate > endDate) {
        return {ok: false, error: 'La date de début doit être antérieure ou égale à la date de fin.'};
      }
      return {
        ok: true,
        label: `du ${startDate} au ${endDate}`,
        matches: (d) => d >= startDate && d <= endDate,
      };
    }
    return {ok: false, error: 'Type de période invalide (jour, mois, année ou plage).'};
  };

  app.get('/api/admin/scans/count', requireRole(['admin', 'dev']), (req, res) => {
    const parsed = buildScanPeriodPredicate(
      req.query.scope,
      req.query.value,
      req.query.startDate,
      req.query.endDate,
    );
    if (!parsed.ok) {
      res.status(400).json({error: parsed.error});
      return;
    }
    const db = loadDb();
    const count = db.attendanceLogs.filter((l) => parsed.matches(l.date)).length;
    res.json({count, label: parsed.label});
  });

  app.post('/api/admin/scans/purge', requireRole(['admin', 'dev']), (req, res) => {
    const parsed = buildScanPeriodPredicate(
      req.body?.scope,
      req.body?.value,
      req.body?.startDate,
      req.body?.endDate,
    );
    if (!parsed.ok) {
      res.status(400).json({error: parsed.error});
      return;
    }
    const db = loadDb();
    const before = db.attendanceLogs.length;
    db.attendanceLogs = db.attendanceLogs.filter((l) => !parsed.matches(l.date));
    const deletedCount = before - db.attendanceLogs.length;
    if (deletedCount > 0) {
      saveDb(db);
    }
    res.json({
      deletedCount,
      remainingCount: db.attendanceLogs.length,
      label: parsed.label,
    });
  });

  // Developer Settings
  app.get('/api/dev/settings', requireRole(['dev']), (_req, res) => {
    const db = loadDb();
    res.json({settings: db.settings, authStatus: getAuthStatus()});
  });

  app.put('/api/dev/settings', requireRole(['dev']), (req, res) => {
    const db = loadDb();
    const body = req.body as Partial<AppSettings>;

    const rawBeeps = Array.isArray(body.sound?.beeps) ? body.sound.beeps : db.settings.sound.beeps;
    if (rawBeeps.length > MAX_DATABASE_BEEPS) {
      res.status(400).json({
        error: `La base de données est limitée à ${MAX_DATABASE_BEEPS} bips maximum.`,
      });
      return;
    }
    if (rawBeeps.length === 0) {
      res.status(400).json({error: 'Au moins un bip sonore doit être conservé dans la base.'});
      return;
    }

    const validWaveforms: BeepWaveform[] = ['sine', 'triangle', 'square', 'sawtooth'];
    const sanitizedBeeps: BeepDefinition[] = [];
    for (let index = 0; index < Math.min(rawBeeps.length, MAX_DATABASE_BEEPS); index++) {
      const b = rawBeeps[index];
      const id = sanitizeString(b?.id, 40) || `bip-${index + 1}`;
      const label = sanitizeString(b?.label, 60) || `Bip ${index + 1}`;
      const category: 'paid' | 'unpaid' = b?.category === 'unpaid' ? 'unpaid' : 'paid';
      const waveform: BeepWaveform = validWaveforms.includes(b?.waveform as BeepWaveform)
        ? (b.waveform as BeepWaveform)
        : 'sine';
      const frequencyHz = Math.min(3000, Math.max(100, Math.round(Number(b?.frequencyHz) || 880)));
      const rawSecond = Math.round(Number(b?.secondFrequencyHz) || 0);
      const secondFrequencyHz = rawSecond <= 0 ? 0 : Math.min(3000, Math.max(100, rawSecond));
      const durationMs = Math.min(1500, Math.max(50, Math.round(Number(b?.durationMs) || 180)));
      const pulseCount = Math.min(4, Math.max(1, Math.round(Number(b?.pulseCount) || 1)));
      const gapMs = Math.min(500, Math.max(30, Math.round(Number(b?.gapMs) || 70)));

      const audioCheck = sanitizeAudioDataUrl(b?.audioDataUrl);
      if (!audioCheck.ok) {
        res.status(400).json({
          error: `Le fichier audio du bip « ${label} » est invalide ou dépasse 1,8 Mo.`,
        });
        return;
      }

      const nextBeep: BeepDefinition = {
        id,
        label,
        category,
        waveform,
        frequencyHz,
        secondFrequencyHz,
        durationMs,
        pulseCount,
        gapMs,
      };

      if (audioCheck.dataUrl) {
        nextBeep.audioDataUrl = audioCheck.dataUrl;
        const cleanFileName = sanitizeAudioFileName(b?.audioFileName);
        if (cleanFileName) {
          nextBeep.audioFileName = cleanFileName;
        }
      }

      sanitizedBeeps.push(nextBeep);
    }

    const fallbackBeeps = sanitizedBeeps.length > 0 ? sanitizedBeeps : createDefaultBeeps();
    const requestedPaidId = sanitizeString(body.sound?.paidBeepId, 40);
    const requestedUnpaidId = sanitizeString(body.sound?.unpaidBeepId, 40);

    const paidBeepEntry =
      fallbackBeeps.find((b) => b.id === requestedPaidId) ||
      fallbackBeeps.find((b) => b.category === 'paid') ||
      fallbackBeeps[0];
    const unpaidBeepEntry =
      fallbackBeeps.find((b) => b.id === requestedUnpaidId) ||
      fallbackBeeps.find((b) => b.category === 'unpaid') ||
      fallbackBeeps[0];

    const baseClock = db.settings.clockSettings || createDefaultClockSettings(db.settings.showDigitalClock);
    const rawClock = body.clockSettings;
    const clockEnabled =
      rawClock?.enabled !== undefined
        ? Boolean(rawClock.enabled)
        : body.showDigitalClock !== undefined
          ? Boolean(body.showDigitalClock)
          : baseClock.enabled;

    const clockMode: ClockSettings['mode'] =
      rawClock?.mode === 'offset' || rawClock?.mode === 'fixed' || rawClock?.mode === 'live'
        ? rawClock.mode
        : baseClock.mode;
    const clockTheme: ClockSettings['theme'] =
      rawClock?.theme === 'orange' || rawClock?.theme === 'slate' || rawClock?.theme === 'emerald'
        ? rawClock.theme
        : baseClock.theme;
    const rawOffset = Number(rawClock?.offsetMinutes);
    const offsetMinutes = Number.isFinite(rawOffset)
      ? Math.max(-1440, Math.min(1440, Math.round(rawOffset)))
      : baseClock.offsetMinutes;
    const customDateRaw = sanitizeString(rawClock?.customDate, 10);
    const customTimeRaw = sanitizeString(rawClock?.customTime, 5);

    const nextClockSettings: ClockSettings = {
      enabled: clockEnabled,
      mode: clockMode,
      showSeconds:
        rawClock?.showSeconds !== undefined ? Boolean(rawClock.showSeconds) : baseClock.showSeconds,
      showDate: rawClock?.showDate !== undefined ? Boolean(rawClock.showDate) : baseClock.showDate,
      timeFormat:
        rawClock?.timeFormat === '12h' || rawClock?.timeFormat === '24h'
          ? rawClock.timeFormat
          : baseClock.timeFormat,
      label: sanitizeString(rawClock?.label, 40) || 'Heure actuelle',
      theme: clockTheme,
      customDate: /^\d{4}-\d{2}-\d{2}$/.test(customDateRaw) ? customDateRaw : baseClock.customDate,
      customTime: /^\d{2}:\d{2}$/.test(customTimeRaw) ? customTimeRaw : baseClock.customTime,
      offsetMinutes,
    };

    const presImgCheck = sanitizePresentationImageUrl(body.presentationImageUrl);
    const nextPresentationImageUrl =
      body.presentationImageUrl !== undefined && presImgCheck.ok
        ? presImgCheck.url
        : db.settings.presentationImageUrl || DEFAULT_PRESENTATION_IMAGE_URL;

    const nextSettings: AppSettings = {
      schoolName: sanitizeString(body.schoolName, 140) || db.settings.schoolName,
      schoolSubtitle: sanitizeString(body.schoolSubtitle, 180) || db.settings.schoolSubtitle,
      schoolAddress: sanitizeString(body.schoolAddress, 180),
      schoolPhone: sanitizeString(body.schoolPhone, 50),
      schoolEmail: sanitizeString(body.schoolEmail, 100),
      academicYear: sanitizeString(body.academicYear, 40) || db.settings.academicYear,
      currency: sanitizeString(body.currency, 20) || db.settings.currency,
      showDigitalClock: clockEnabled,
      clockSettings: nextClockSettings,
      presentationImageUrl: nextPresentationImageUrl,
      usagePeriod: {
        startDate: sanitizeString(body.usagePeriod?.startDate, 20) || db.settings.usagePeriod.startDate,
        endDate: sanitizeString(body.usagePeriod?.endDate, 20) || db.settings.usagePeriod.endDate,
        mode:
          body.usagePeriod?.mode === 'active' ||
          body.usagePeriod?.mode === 'maintenance' ||
          body.usagePeriod?.mode === 'auto_period'
            ? body.usagePeriod.mode
            : db.settings.usagePeriod.mode,
        expiredMessage:
          sanitizeString(body.usagePeriod?.expiredMessage, 300) || db.settings.usagePeriod.expiredMessage,
        allowPartialTuitionBeepPositive: Boolean(body.usagePeriod?.allowPartialTuitionBeepPositive),
      },
      sound: {
        volume: Math.min(150, Math.max(0, Number(body.sound?.volume ?? db.settings.sound.volume))),
        vibrateEnabled:
          body.sound?.vibrateEnabled !== undefined
            ? Boolean(body.sound.vibrateEnabled)
            : db.settings.sound.vibrateEnabled,
        paidBeepId: paidBeepEntry.id,
        unpaidBeepId: unpaidBeepEntry.id,
        beeps: fallbackBeeps,
        paidBeep: {
          preset: body.sound?.paidBeep?.preset || db.settings.sound.paidBeep.preset,
          frequencyHz: paidBeepEntry.frequencyHz,
          durationMs: paidBeepEntry.durationMs,
        },
        unpaidBeep: {
          preset: body.sound?.unpaidBeep?.preset || db.settings.sound.unpaidBeep.preset,
          frequencyHz: unpaidBeepEntry.frequencyHz,
          durationMs: unpaidBeepEntry.durationMs,
        },
      },
    };

    db.settings = nextSettings;
    saveDb(db);
    res.json({settings: nextSettings, period: evaluateUsagePeriod(nextSettings)});
  });

  const httpServer = http.createServer(app);

  if (!IS_PROD) {
    const {createServer: createViteServer} = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true' || Boolean(process.env.CONTROL_PLANE_PORT);
    if (disableHmr) {
      process.env.DISABLE_HMR = 'true';
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : {server: httpServer},
        ws: disableHmr ? false : {server: httpServer},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build introuvable. Lancez npm run build.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`EDUKA server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start EDUKA server:', err);
  process.exit(1);
});
