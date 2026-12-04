import type {
  AppSettings,
  AttendanceLog,
  AttendanceStatus,
  EntryCheckResponse,
  EntryCheckScope,
  EntryPresenceStatus,
  OfflinePackResponse,
  PeriodEvaluation,
  PublicBootstrapData,
  PublicStudentCard,
  ScanResponse,
  Student,
  StudentEntryCheckRow,
  TuitionStatus,
} from '../types';

const DB_NAME = 'edu-offline-db';
const DB_VERSION = 1;
const STORE_NAME = 'kv';

const KEY_BOOTSTRAP = 'bootstrap';
const KEY_STUDENTS = 'students';
const KEY_LOGS = 'attendanceLogs';
const KEY_PENDING_SCANS = 'pendingScans';
const KEY_PENDING_ADMIN_OPS = 'pendingAdminOps';
const KEY_PENDING_DEV_SETTINGS = 'pendingDevSettings';
const KEY_ADMIN_OFFLINE_VERIFIER = 'adminOfflineVerifier';

interface OfflinePasscodeVerifier {
  saltHex: string;
  hashHex: string;
}

export interface PendingOfflineScan {
  id: string;
  qrPayload: string;
  source: AttendanceLog['source'];
  timestamp: string;
  date: string;
}

export type ScanPurgeScope = 'day' | 'month' | 'year' | 'range';

export interface ScanPurgeParams {
  scope: ScanPurgeScope;
  value?: string;
  startDate?: string;
  endDate?: string;
}

export type PendingAdminOp =
  | {id: string; type: 'create'; tempId?: string; payload: Record<string, unknown>}
  | {id: string; type: 'update'; studentId: string; payload: Record<string, unknown>}
  | {id: string; type: 'delete'; studentId: string}
  | {id: string; type: 'import'; rows: Array<Record<string, unknown>>}
  | {id: string; type: 'bulkPhotos'; items: Array<{studentId: string; photoUrl: string}>}
  | {id: string; type: 'presentationImage'; presentationImageUrl: string}
  | {id: string; type: 'attendance'; studentId: string; status: AttendanceStatus; date: string}
  | {id: string; type: 'purgeScans'; params: ScanPurgeParams};

export interface OfflineSyncState {
  pendingCount: number;
  syncing: boolean;
  lastSyncedAt: number | null;
  lastSyncedCount: number;
}

const memoryFallback = new Map<string, unknown>();
const listeners = new Set<(state: OfflineSyncState) => void>();
let currentSyncState: OfflineSyncState = {
  pendingCount: 0,
  syncing: false,
  lastSyncedAt: null,
  lastSyncedCount: 0,
};
let flushInProgress: Promise<boolean> | null = null;

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openIdb();
  if (!db) {
    return (memoryFallback.get(key) as T | undefined) ?? null;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result as T | undefined;
        resolve(val ?? null);
      };
      req.onerror = () => resolve((memoryFallback.get(key) as T | undefined) ?? null);
    } catch {
      resolve((memoryFallback.get(key) as T | undefined) ?? null);
    }
  });
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  memoryFallback.set(key, value);
  const db = await openIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function notifyListeners(): void {
  for (const cb of listeners) {
    cb(currentSyncState);
  }
}

export async function refreshPendingCount(): Promise<number> {
  const [scans, adminOps, devSettings] = await Promise.all([
    idbGet<PendingOfflineScan[]>(KEY_PENDING_SCANS),
    idbGet<PendingAdminOp[]>(KEY_PENDING_ADMIN_OPS),
    idbGet<AppSettings>(KEY_PENDING_DEV_SETTINGS),
  ]);
  const count = (scans?.length || 0) + (adminOps?.length || 0) + (devSettings ? 1 : 0);
  currentSyncState = {...currentSyncState, pendingCount: count};
  notifyListeners();
  return count;
}

export function subscribeOfflineSyncState(listener: (state: OfflineSyncState) => void): () => void {
  listeners.add(listener);
  listener(currentSyncState);
  void refreshPendingCount();
  return () => {
    listeners.delete(listener);
  };
}

export function getTodayDateLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatScanDateTimeLocal(dateInput: Date | string): string {
  const dt = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(dt.getTime())) return '';
  return `${dt.toLocaleDateString('fr-FR')} à ${dt.toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })}`;
}

export function computeTuitionStatusLocal(montantTotal: number, montantPaye: number): TuitionStatus {
  if (montantTotal <= 0) return 'paye';
  if (montantPaye >= montantTotal) return 'paye';
  if (montantPaye > 0) return 'partiel';
  return 'impaye';
}

export function evaluateUsagePeriodLocal(settings: AppSettings): PeriodEvaluation {
  const {usagePeriod} = settings;
  if (usagePeriod.mode === 'maintenance') {
    return {
      isOpen: false,
      reason: 'Application en maintenance technique par le développeur.',
    };
  }
  if (usagePeriod.mode === 'auto_period') {
    const today = getTodayDateLocal();
    if (usagePeriod.startDate && today < usagePeriod.startDate) {
      return {
        isOpen: false,
        reason: `L’application ouvrira à partir du ${usagePeriod.startDate}.`,
      };
    }
    if (usagePeriod.endDate && today > usagePeriod.endDate) {
      return {
        isOpen: false,
        reason: usagePeriod.expiredMessage || 'Période d’utilisation expirée.',
      };
    }
  }
  return {
    isOpen: true,
    reason: 'Période d’utilisation active',
  };
}

export function findStudentByQrOrMatriculeLocal(
  students: Student[],
  rawPayload: string,
): Student | undefined {
  const cleaned = rawPayload.replace(/[\r\n\t]+/g, '').trim();
  if (!cleaned) return undefined;
  const normalizedUpper = cleaned.toUpperCase();
  const strippedPrefix = normalizedUpper.startsWith('EDUKA:')
    ? normalizedUpper.slice(6).trim()
    : normalizedUpper.startsWith('EDU:')
      ? normalizedUpper.slice(4).trim()
      : normalizedUpper;

  return students.find((s) => {
    const mat = s.matricule.trim().toUpperCase();
    const qr = s.qrCode.trim().toUpperCase();
    return (
      qr === normalizedUpper ||
      mat === normalizedUpper ||
      mat === strippedPrefix ||
      qr === `EDU:${strippedPrefix}` ||
      qr === `EDUKA:${strippedPrefix}`
    );
  });
}

function determineBeepTypeLocal(student: Student, settings: AppSettings): 'paid' | 'unpaid' {
  if (student.scolariteStatut === 'paye') return 'paid';
  if (student.scolariteStatut === 'partiel' && settings.usagePeriod.allowPartialTuitionBeepPositive) {
    return 'paid';
  }
  return 'unpaid';
}

function toDemoCards(students: Student[]): PublicStudentCard[] {
  return students.slice(0, 8).map((s) => ({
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
}

function rebuildStats(
  students: Student[],
  logs: AttendanceLog[],
  todayDate: string,
): PublicBootstrapData['stats'] {
  const presentIds = new Set(
    logs.filter((l) => l.date === todayDate && l.status === 'present').map((l) => l.studentId),
  );
  const paidCount = students.filter((s) => s.scolariteStatut === 'paye').length;
  const partialCount = students.filter((s) => s.scolariteStatut === 'partiel').length;
  const unpaidCount = students.filter((s) => s.scolariteStatut === 'impaye').length;
  return {
    totalStudents: students.length,
    presentToday: presentIds.size,
    absentToday: Math.max(0, students.length - presentIds.size),
    paidCount,
    partialCount,
    unpaidCount,
  };
}

export async function saveOfflineBootstrap(bootstrap: PublicBootstrapData): Promise<void> {
  await idbSet(KEY_BOOTSTRAP, bootstrap);
}

export async function loadOfflineBootstrap(): Promise<PublicBootstrapData | null> {
  const cached = await idbGet<PublicBootstrapData>(KEY_BOOTSTRAP);
  if (!cached) return null;
  const today = getTodayDateLocal();
  const students = await idbGet<Student[]>(KEY_STUDENTS);
  const logs = await idbGet<AttendanceLog[]>(KEY_LOGS);
  if (Array.isArray(students)) {
    const mergedLogs = (logs || cached.recentLogs || []).filter((l) => l.date === today);
    return {
      ...cached,
      todayDate: today,
      period: evaluateUsagePeriodLocal(cached.settings),
      recentLogs: mergedLogs.slice(0, 25),
      demoCards: toDemoCards(students),
      stats: rebuildStats(students, mergedLogs, today),
    };
  }
  return {
    ...cached,
    period: evaluateUsagePeriodLocal(cached.settings),
  };
}

export async function saveOfflinePack(pack: OfflinePackResponse): Promise<void> {
  const existingLogs = (await idbGet<AttendanceLog[]>(KEY_LOGS)) || [];
  const pendingScans = (await idbGet<PendingOfflineScan[]>(KEY_PENDING_SCANS)) || [];
  const pendingIds = new Set(pendingScans.map((p) => p.id));

  // Preserve locally queued offline logs that haven't synced yet
  const unsyncedLogs = existingLogs.filter((l) => pendingIds.has(l.id));
  const mergedMap = new Map<string, AttendanceLog>();
  for (const log of [...unsyncedLogs, ...pack.recentLogs]) {
    mergedMap.set(log.id, log);
  }
  const mergedLogs = Array.from(mergedMap.values())
    .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))
    .slice(0, 500);

  await Promise.all([
    idbSet(KEY_STUDENTS, pack.students),
    idbSet(KEY_LOGS, mergedLogs),
  ]);
}

export async function saveOfflineStudents(students: Student[]): Promise<void> {
  await idbSet(KEY_STUDENTS, students);
}

export async function loadOfflineStudents(): Promise<Student[]> {
  return (await idbGet<Student[]>(KEY_STUDENTS)) || [];
}

export async function loadOfflineLogs(): Promise<AttendanceLog[]> {
  const logs = (await idbGet<AttendanceLog[]>(KEY_LOGS)) || [];
  return [...logs].sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
}

export async function appendLogToOfflineCache(log: AttendanceLog): Promise<void> {
  const logs = (await idbGet<AttendanceLog[]>(KEY_LOGS)) || [];
  const nextLogs = [log, ...logs.filter((l) => l.id !== log.id)].slice(0, 500);
  await idbSet(KEY_LOGS, nextLogs);

  const boot = await idbGet<PublicBootstrapData>(KEY_BOOTSTRAP);
  if (boot) {
    const students = (await idbGet<Student[]>(KEY_STUDENTS)) || [];
    const today = getTodayDateLocal();
    const todayLogs = nextLogs.filter((l) => l.date === today);
    const updatedBoot: PublicBootstrapData = {
      ...boot,
      todayDate: today,
      recentLogs: todayLogs.slice(0, 25),
      stats:
        students.length > 0
          ? rebuildStats(students, todayLogs, today)
          : {
              ...boot.stats,
              presentToday: Math.min(
                boot.stats.totalStudents,
                new Set(todayLogs.filter((l) => l.status === 'present').map((l) => l.studentId)).size,
              ),
            },
    };
    await idbSet(KEY_BOOTSTRAP, updatedBoot);
  }
}

export async function performOfflineScan(
  qrPayload: string,
  source: AttendanceLog['source'],
): Promise<ScanResponse> {
  const cleaned = qrPayload.trim();
  if (!cleaned) {
    return {found: false, message: 'Code QR vide ou illisible.'};
  }

  const bootstrap = await idbGet<PublicBootstrapData>(KEY_BOOTSTRAP);
  const students = (await idbGet<Student[]>(KEY_STUDENTS)) || [];

  if (!bootstrap) {
    return {
      found: false,
      message: 'Aucune donnée locale enregistrée. Ouvrez EDUKA une fois avec connexion pour charger la base.',
    };
  }

  const period = evaluateUsagePeriodLocal(bootstrap.settings);
  if (!period.isOpen) {
    return {
      found: false,
      periodBlocked: true,
      message: period.reason,
      sound: bootstrap.settings.sound,
    };
  }

  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const scannedAtLabel = formatScanDateTimeLocal(nowDate);

  const student = findStudentByQrOrMatriculeLocal(students, cleaned);
  if (!student) {
    return {
      found: false,
      notRegistered: true,
      scannedAt: nowIso,
      scannedAtLabel,
      message: `NON ENREGISTRE — L’élève ou l’étudiant (« ${cleaned} ») n’est pas enregistré dans la base de données.`,
      sound: bootstrap.settings.sound,
    };
  }

  const beepType = determineBeepTypeLocal(student, bootstrap.settings);
  const today = getTodayDateLocal();
  const logId = `log-off-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  const log: AttendanceLog = {
    id: logId,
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

  await appendLogToOfflineCache(log);

  const queue = (await idbGet<PendingOfflineScan[]>(KEY_PENDING_SCANS)) || [];
  queue.push({
    id: logId,
    qrPayload: cleaned,
    source,
    timestamp: nowIso,
    date: today,
  });
  await idbSet(KEY_PENDING_SCANS, queue);
  await refreshPendingCount();

  return {
    found: true,
    scannedAt: nowIso,
    scannedAtLabel,
    message:
      beepType === 'paid'
        ? 'Scolarité validée (hors-ligne) — Accès autorisé et présence mémorisée.'
        : 'Scolarité non soldée (hors-ligne) — Alerte paiement et passage mémorisé.',
    student,
    log,
    beepType,
    sound: bootstrap.settings.sound,
  };
}

// Offline Admin & Developer operations (used seamlessly when session drops offline)
export async function offlineSaveStudent(
  payload: {
    matricule: string;
    nom: string;
    prenom: string;
    classe: string;
    dateNaissance: string;
    telephoneParent: string;
    photoUrl: string;
    montantTotal: number;
    montantPaye: number;
  },
  existingId?: string,
): Promise<{ok: boolean; student?: Student; error?: string}> {
  const students = await loadOfflineStudents();
  const matricule = payload.matricule.trim().toUpperCase();
  const nom = payload.nom.trim().toUpperCase();
  const prenom = payload.prenom.trim();
  const classe = payload.classe.trim();

  if (!matricule || !nom || !prenom || !classe) {
    return {ok: false, error: 'Matricule, nom, prénom et classe sont obligatoires.'};
  }

  const dup = students.find(
    (s) => s.matricule.toUpperCase() === matricule && s.id !== existingId,
  );
  if (dup) {
    return {ok: false, error: `Un élève avec le matricule ${matricule} existe déjà.`};
  }

  const montantTotal = Math.max(0, Math.round(Number(payload.montantTotal) || 0));
  const montantPaye = Math.max(0, Math.round(Number(payload.montantPaye) || 0));
  const nowIso = new Date().toISOString();

  let saved: Student;
  let nextStudents: Student[];

  if (existingId) {
    const prev = students.find((s) => s.id === existingId);
    if (!prev) return {ok: false, error: 'Élève introuvable.'};
    saved = {
      ...prev,
      matricule,
      qrCode: `EDU:${matricule}`,
      nom,
      prenom,
      classe,
      dateNaissance: payload.dateNaissance.trim(),
      telephoneParent: payload.telephoneParent.trim(),
      photoUrl: payload.photoUrl,
      montantTotal,
      montantPaye,
      scolariteStatut: computeTuitionStatusLocal(montantTotal, montantPaye),
      updatedAt: nowIso,
    };
    nextStudents = students.map((s) => (s.id === existingId ? saved : s));
  } else {
    saved = {
      id: `stu-off-${Date.now().toString(36)}`,
      matricule,
      qrCode: `EDU:${matricule}`,
      nom,
      prenom,
      classe,
      dateNaissance: payload.dateNaissance.trim(),
      telephoneParent: payload.telephoneParent.trim(),
      photoUrl: payload.photoUrl,
      montantTotal,
      montantPaye,
      scolariteStatut: computeTuitionStatusLocal(montantTotal, montantPaye),
      actif: true,
      updatedAt: nowIso,
    };
    nextStudents = [saved, ...students];
  }

  await saveOfflineStudents(nextStudents);

  const ops = (await idbGet<PendingAdminOp[]>(KEY_PENDING_ADMIN_OPS)) || [];
  ops.push(
    existingId
      ? {id: `op-${Date.now()}`, type: 'update', studentId: existingId, payload}
      : {id: `op-${Date.now()}`, type: 'create', tempId: saved.id, payload},
  );
  await idbSet(KEY_PENDING_ADMIN_OPS, ops);
  await refreshPendingCount();

  return {ok: true, student: saved};
}

export async function offlineDeleteStudent(studentId: string): Promise<void> {
  const students = await loadOfflineStudents();
  await saveOfflineStudents(students.filter((s) => s.id !== studentId));

  const ops = (await idbGet<PendingAdminOp[]>(KEY_PENDING_ADMIN_OPS)) || [];
  ops.push({id: `op-${Date.now()}`, type: 'delete', studentId});
  await idbSet(KEY_PENDING_ADMIN_OPS, ops);
  await refreshPendingCount();
}

export async function offlineImportExcelStudents(
  rows: Array<Record<string, unknown>>,
): Promise<{added: number; updated: number}> {
  const students = [...(await loadOfflineStudents())];
  let added = 0;
  let updated = 0;
  const nowIso = new Date().toISOString();

  for (const raw of rows) {
    const matricule = String(raw.matricule || '').trim().toUpperCase();
    const nom = String(raw.nom || '').trim().toUpperCase();
    const prenom = String(raw.prenom || '').trim();
    const classe = String(raw.classe || '').trim();
    if (!matricule || !nom || !prenom || !classe) continue;

    const montantTotal = Math.max(0, Math.round(Number(raw.montantTotal) || 0));
    const montantPaye = Math.max(0, Math.round(Number(raw.montantPaye) || 0));
    const idx = students.findIndex((s) => s.matricule.toUpperCase() === matricule);
    if (idx >= 0) {
      const prev = students[idx];
      students[idx] = {
        ...prev,
        matricule,
        qrCode: `EDU:${matricule}`,
        nom,
        prenom,
        classe,
        dateNaissance: String(raw.dateNaissance || prev.dateNaissance || '').trim(),
        telephoneParent: String(raw.telephoneParent || prev.telephoneParent || '').trim(),
        montantTotal,
        montantPaye,
        scolariteStatut: computeTuitionStatusLocal(montantTotal, montantPaye),
        updatedAt: nowIso,
      };
      updated++;
    } else {
      students.unshift({
        id: `stu-off-${Date.now().toString(36)}-${added}`,
        matricule,
        qrCode: `EDU:${matricule}`,
        nom,
        prenom,
        classe,
        dateNaissance: String(raw.dateNaissance || '').trim(),
        telephoneParent: String(raw.telephoneParent || '').trim(),
        photoUrl: '',
        montantTotal,
        montantPaye,
        scolariteStatut: computeTuitionStatusLocal(montantTotal, montantPaye),
        actif: true,
        updatedAt: nowIso,
      });
      added++;
    }
  }

  await saveOfflineStudents(students);
  const ops = (await idbGet<PendingAdminOp[]>(KEY_PENDING_ADMIN_OPS)) || [];
  ops.push({id: `op-${Date.now()}`, type: 'import', rows});
  await idbSet(KEY_PENDING_ADMIN_OPS, ops);
  await refreshPendingCount();

  return {added, updated};
}

export async function offlineBulkSavePhotos(
  items: Array<{studentId: string; photoUrl: string}>,
): Promise<{updatedCount: number}> {
  if (items.length === 0) return {updatedCount: 0};
  const photoMap = new Map(items.map((item) => [item.studentId, item.photoUrl]));
  const students = await loadOfflineStudents();
  const nowIso = new Date().toISOString();
  let updatedCount = 0;

  const nextStudents = students.map((s) => {
    const nextPhoto = photoMap.get(s.id);
    if (!nextPhoto) return s;
    updatedCount++;
    return {
      ...s,
      photoUrl: nextPhoto,
      updatedAt: nowIso,
    };
  });

  await saveOfflineStudents(nextStudents);

  const ops = (await idbGet<PendingAdminOp[]>(KEY_PENDING_ADMIN_OPS)) || [];
  ops.push({id: `op-${Date.now()}`, type: 'bulkPhotos', items});
  await idbSet(KEY_PENDING_ADMIN_OPS, ops);
  await refreshPendingCount();

  return {updatedCount};
}

export async function offlineBuildAttendanceForDate(dateStr: string): Promise<{
  snapshot: Array<{student: Student; status: AttendanceStatus; latestLog: AttendanceLog | null}>;
  logs: AttendanceLog[];
}> {
  const students = await loadOfflineStudents();
  const allLogs = (await idbGet<AttendanceLog[]>(KEY_LOGS)) || [];
  const dayLogs = allLogs
    .filter((l) => l.date === dateStr)
    .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));

  const latestByStudent = new Map<string, AttendanceLog>();
  for (const log of dayLogs) {
    if (!latestByStudent.has(log.studentId)) {
      latestByStudent.set(log.studentId, log);
    }
  }

  const snapshot = students.map((student) => {
    const latest = latestByStudent.get(student.id) || null;
    return {
      student,
      status: latest ? latest.status : ('absent' as AttendanceStatus),
      latestLog: latest,
    };
  });

  return {snapshot, logs: dayLogs};
}

export async function offlineCheckEntryStatus(params: {
  scope: EntryCheckScope;
  date: string;
  hour: number;
  month: string;
  startIso?: string;
  endIso?: string;
  query?: string;
}): Promise<EntryCheckResponse> {
  const [students, allLogsRaw] = await Promise.all([
    loadOfflineStudents(),
    idbGet<AttendanceLog[]>(KEY_LOGS),
  ]);
  const allLogs = allLogsRaw || [];

  const hourNum = Math.min(23, Math.max(0, Math.floor(params.hour || 0)));
  const hourPadded = String(hourNum).padStart(2, '0');
  const startMs = params.startIso ? Date.parse(params.startIso) : Number.NaN;
  const endMs = params.endIso ? Date.parse(params.endIso) : Number.NaN;
  const hasValidRange = !Number.isNaN(startMs) && !Number.isNaN(endMs);

  let periodLabel = params.date;
  let periodLogs: AttendanceLog[] = [];

  if (params.scope === 'hour') {
    periodLabel = `${params.date} · ${hourPadded}h00 – ${hourPadded}h59`;
    periodLogs = allLogs.filter((l) => {
      if (hasValidRange) {
        const t = Date.parse(l.timestamp);
        return !Number.isNaN(t) && t >= startMs && t <= endMs;
      }
      const dt = new Date(l.timestamp);
      return l.date === params.date && !Number.isNaN(dt.getTime()) && dt.getHours() === hourNum;
    });
  } else if (params.scope === 'month') {
    periodLabel = `Mois ${params.month}`;
    periodLogs = allLogs.filter((l) => l.date.startsWith(`${params.month}-`));
  } else {
    periodLabel = `Journée du ${params.date}`;
    periodLogs = allLogs.filter((l) => l.date === params.date);
  }

  periodLogs.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));

  const logsByStudent = new Map<string, AttendanceLog[]>();
  for (const log of periodLogs) {
    const list = logsByStudent.get(log.studentId);
    if (list) list.push(log);
    else logsByStudent.set(log.studentId, [log]);
  }

  const queryNorm = (params.query || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  const queryTokens = queryNorm.split(/\s+/).filter(Boolean);

  const filteredStudents = students.filter((s) => {
    if (queryTokens.length === 0) return true;
    const haystack = `${s.nom} ${s.prenom} ${s.matricule} ${s.classe}`
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    return queryTokens.every((tok) => haystack.includes(tok));
  });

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

  return {
    scope: params.scope,
    periodLabel,
    summary: {
      total: rows.length,
      entered,
      justified,
      notEntered,
    },
    rows,
  };
}

export async function offlineMarkAttendance(
  studentId: string,
  status: AttendanceStatus,
  dateStr: string,
): Promise<void> {
  const students = await loadOfflineStudents();
  const student = students.find((s) => s.id === studentId);
  const boot = await idbGet<PublicBootstrapData>(KEY_BOOTSTRAP);
  if (!student || !boot) return;

  const nowMarkIso = new Date().toISOString();
  const log: AttendanceLog = {
    id: `log-off-${Date.now().toString(36)}`,
    studentId: student.id,
    matricule: student.matricule,
    nomComplet: `${student.prenom} ${student.nom}`.trim(),
    classe: student.classe,
    photoUrl: student.photoUrl,
    date: dateStr,
    timestamp: nowMarkIso,
    scannedAtLabel: formatScanDateTimeLocal(nowMarkIso),
    status,
    tuitionStatusAtScan: student.scolariteStatut,
    beepType: determineBeepTypeLocal(student, boot.settings),
    source: 'manual_admin',
  };

  await appendLogToOfflineCache(log);

  const ops = (await idbGet<PendingAdminOp[]>(KEY_PENDING_ADMIN_OPS)) || [];
  ops.push({id: `op-${Date.now()}`, type: 'attendance', studentId, status, date: dateStr});
  await idbSet(KEY_PENDING_ADMIN_OPS, ops);
  await refreshPendingCount();
}

export function matchesPurgePeriod(dateStr: string, params: ScanPurgeParams): boolean {
  const val = (params.value || '').trim();
  if (params.scope === 'day') return /^\d{4}-\d{2}-\d{2}$/.test(val) && dateStr === val;
  if (params.scope === 'month') return /^\d{4}-\d{2}$/.test(val) && dateStr.startsWith(`${val}-`);
  if (params.scope === 'year') return /^\d{4}$/.test(val) && dateStr.startsWith(`${val}-`);
  if (params.scope === 'range') {
    const start = (params.startDate || '').trim();
    const end = (params.endDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return false;
    return dateStr >= start && dateStr <= end;
  }
  return false;
}

export async function offlineCountScansForPurge(params: ScanPurgeParams): Promise<number> {
  const logs = (await idbGet<AttendanceLog[]>(KEY_LOGS)) || [];
  return logs.filter((l) => matchesPurgePeriod(l.date, params)).length;
}

export async function applyPurgeToLocalCache(params: ScanPurgeParams): Promise<number> {
  const logs = (await idbGet<AttendanceLog[]>(KEY_LOGS)) || [];
  const nextLogs = logs.filter((l) => !matchesPurgePeriod(l.date, params));
  const deletedCount = logs.length - nextLogs.length;
  await idbSet(KEY_LOGS, nextLogs);

  const pendingScans = (await idbGet<PendingOfflineScan[]>(KEY_PENDING_SCANS)) || [];
  const remainingScans = pendingScans.filter((s) => !matchesPurgePeriod(s.date, params));
  if (remainingScans.length !== pendingScans.length) {
    await idbSet(KEY_PENDING_SCANS, remainingScans);
  }

  const boot = await idbGet<PublicBootstrapData>(KEY_BOOTSTRAP);
  if (boot) {
    const students = (await idbGet<Student[]>(KEY_STUDENTS)) || [];
    const today = getTodayDateLocal();
    const todayLogs = nextLogs.filter((l) => l.date === today);
    const updatedBoot: PublicBootstrapData = {
      ...boot,
      todayDate: today,
      recentLogs: todayLogs.slice(0, 25),
      stats:
        students.length > 0
          ? rebuildStats(students, todayLogs, today)
          : {
              ...boot.stats,
              presentToday: Math.min(
                boot.stats.totalStudents,
                new Set(todayLogs.filter((l) => l.status === 'present').map((l) => l.studentId)).size,
              ),
              absentToday: Math.max(
                0,
                boot.stats.totalStudents -
                  new Set(todayLogs.filter((l) => l.status === 'present').map((l) => l.studentId)).size,
              ),
            },
    };
    await idbSet(KEY_BOOTSTRAP, updatedBoot);
  }

  await refreshPendingCount();
  return deletedCount;
}

export async function offlinePurgeScans(params: ScanPurgeParams): Promise<{deletedCount: number}> {
  const deletedCount = await applyPurgeToLocalCache(params);
  const ops = (await idbGet<PendingAdminOp[]>(KEY_PENDING_ADMIN_OPS)) || [];
  ops.push({id: `op-${Date.now()}`, type: 'purgeScans', params});
  await idbSet(KEY_PENDING_ADMIN_OPS, ops);
  await refreshPendingCount();
  return {deletedCount};
}

export async function offlineSavePresentationImage(
  presentationImageUrl: string,
): Promise<AppSettings | null> {
  const boot = await idbGet<PublicBootstrapData>(KEY_BOOTSTRAP);
  let nextSettings: AppSettings | null = null;
  if (boot) {
    nextSettings = {
      ...boot.settings,
      presentationImageUrl,
    };
    await idbSet(KEY_BOOTSTRAP, {
      ...boot,
      settings: nextSettings,
    });
  }
  const ops = (await idbGet<PendingAdminOp[]>(KEY_PENDING_ADMIN_OPS)) || [];
  const filtered: PendingAdminOp[] = ops.filter((o) => o.type !== 'presentationImage');
  filtered.push({
    id: `op-${Date.now()}`,
    type: 'presentationImage',
    presentationImageUrl,
  });
  await idbSet(KEY_PENDING_ADMIN_OPS, filtered);
  await refreshPendingCount();
  return nextSettings;
}

export async function offlineSaveDevSettings(settings: AppSettings): Promise<void> {
  const boot = await idbGet<PublicBootstrapData>(KEY_BOOTSTRAP);
  if (boot) {
    await idbSet(KEY_BOOTSTRAP, {
      ...boot,
      settings,
      period: evaluateUsagePeriodLocal(settings),
    });
  }
  await idbSet(KEY_PENDING_DEV_SETTINGS, settings);
  await refreshPendingCount();
}

export async function flushOfflineQueues(tokens?: {
  adminToken?: string | null;
  devToken?: string | null;
}): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  if (flushInProgress) {
    return flushInProgress;
  }

  flushInProgress = (async () => {
    let anySynced = false;
    let syncedItemsCount = 0;
    currentSyncState = {...currentSyncState, syncing: true};
    notifyListeners();

    try {
      // 1. Sync pending Dev settings first so period/beep rules on server are current
      const devToken = tokens?.devToken;
      const pendingDev = await idbGet<AppSettings>(KEY_PENDING_DEV_SETTINGS);
      if (devToken && pendingDev) {
        try {
          const res = await fetch('/api/dev/settings', {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${devToken}`,
            },
            body: JSON.stringify(pendingDev),
          });
          if (res.ok) {
            await idbSet(KEY_PENDING_DEV_SETTINGS, null);
            anySynced = true;
            syncedItemsCount++;
          }
        } catch {
          // keep queued
        }
      }

      // 2. Sync pending Admin ops before pending scans so newly added students exist on server
      const adminToken = tokens?.adminToken || tokens?.devToken;
      const pendingAdminOps = (await idbGet<PendingAdminOp[]>(KEY_PENDING_ADMIN_OPS)) || [];
      if (adminToken && pendingAdminOps.length > 0) {
        const remainingOps: PendingAdminOp[] = [];
        const idAliases = new Map<string, string>();
        for (const op of pendingAdminOps) {
          try {
            let res: Response;
            if (op.type === 'create') {
              res = await fetch('/api/admin/students', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${adminToken}`,
                },
                body: JSON.stringify(op.payload),
              });
              if (res.ok && op.tempId) {
                try {
                  const created = (await res.clone().json()) as {student?: Student};
                  if (created.student?.id) {
                    idAliases.set(op.tempId, created.student.id);
                  }
                } catch {
                  // ignore parse issue
                }
              }
            } else if (op.type === 'update') {
              const targetId = idAliases.get(op.studentId) || op.studentId;
              res = await fetch(`/api/admin/students/${encodeURIComponent(targetId)}`, {
                method: 'PUT',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${adminToken}`,
                },
                body: JSON.stringify(op.payload),
              });
            } else if (op.type === 'delete') {
              const targetId = idAliases.get(op.studentId) || op.studentId;
              res = await fetch(`/api/admin/students/${encodeURIComponent(targetId)}`, {
                method: 'DELETE',
                headers: {Authorization: `Bearer ${adminToken}`},
              });
            } else if (op.type === 'import') {
              res = await fetch('/api/admin/students/import', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${adminToken}`,
                },
                body: JSON.stringify({rows: op.rows}),
              });
            } else if (op.type === 'bulkPhotos') {
              const resolvedItems = op.items.map((it) => ({
                studentId: idAliases.get(it.studentId) || it.studentId,
                photoUrl: it.photoUrl,
              }));
              res = await fetch('/api/admin/students/photos', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${adminToken}`,
                },
                body: JSON.stringify({items: resolvedItems}),
              });
            } else if (op.type === 'presentationImage') {
              res = await fetch('/api/admin/presentation-image', {
                method: 'PUT',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${adminToken}`,
                },
                body: JSON.stringify({presentationImageUrl: op.presentationImageUrl}),
              });
            } else if (op.type === 'purgeScans') {
              res = await fetch('/api/admin/scans/purge', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${adminToken}`,
                },
                body: JSON.stringify(op.params),
              });
            } else {
              const targetId = idAliases.get(op.studentId) || op.studentId;
              res = await fetch('/api/admin/attendance/mark', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${adminToken}`,
                },
                body: JSON.stringify({
                  studentId: targetId,
                  status: op.status,
                  date: op.date,
                }),
              });
            }

            if (res.ok || res.status === 404 || res.status === 409) {
              anySynced = true;
              syncedItemsCount++;
            } else {
              remainingOps.push(op);
            }
          } catch {
            remainingOps.push(op);
          }
        }
        await idbSet(KEY_PENDING_ADMIN_OPS, remainingOps);
      }

      // 3. Sync pending QR / manual scans (public sync endpoint — works without login)
      const pendingScans = (await idbGet<PendingOfflineScan[]>(KEY_PENDING_SCANS)) || [];
      if (pendingScans.length > 0) {
        const res = await fetch('/api/sync/scans', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({items: pendingScans}),
        });
        if (res.ok) {
          const data = (await res.json()) as {syncedIds?: string[]};
          const syncedSet = new Set(data.syncedIds || []);
          const remaining = pendingScans.filter((s) => !syncedSet.has(s.id));
          await idbSet(KEY_PENDING_SCANS, remaining);
          if (syncedSet.size > 0) {
            anySynced = true;
            syncedItemsCount += syncedSet.size;
          }
        }
      }
    } catch {
      // network still unavailable
    } finally {
      flushInProgress = null;
      await refreshPendingCount();
      currentSyncState = {
        ...currentSyncState,
        syncing: false,
        lastSyncedAt: anySynced ? Date.now() : currentSyncState.lastSyncedAt,
        lastSyncedCount: anySynced ? syncedItemsCount : currentSyncState.lastSyncedCount,
      };
      notifyListeners();
    }

    return anySynced;
  })();

  return flushInProgress;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const len = Math.floor(hex.length / 2);
  const buffer = new ArrayBuffer(len);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

async function derivePasscodePbkdf2(
  passcode: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(passcode),
    {name: 'PBKDF2'},
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

export async function saveAdminOfflineVerifier(passcode: string): Promise<void> {
  if (!passcode || typeof crypto === 'undefined' || !crypto.subtle) return;
  try {
    const saltBuf = new ArrayBuffer(16);
    const salt = new Uint8Array(saltBuf);
    crypto.getRandomValues(salt);
    const hashHex = await derivePasscodePbkdf2(passcode, salt);
    if (!hashHex) return;
    await idbSet<OfflinePasscodeVerifier>(KEY_ADMIN_OFFLINE_VERIFIER, {
      saltHex: bytesToHex(salt),
      hashHex,
    });
  } catch {
    // ignore storage failures
  }
}

export async function hasAdminOfflineVerifier(): Promise<boolean> {
  const stored = await idbGet<OfflinePasscodeVerifier>(KEY_ADMIN_OFFLINE_VERIFIER);
  return Boolean(stored && stored.saltHex && stored.hashHex);
}

export async function verifyAdminPasscodeOffline(passcode: string): Promise<boolean> {
  const stored = await idbGet<OfflinePasscodeVerifier>(KEY_ADMIN_OFFLINE_VERIFIER);
  if (!stored || !stored.saltHex || !stored.hashHex) return false;
  try {
    const derived = await derivePasscodePbkdf2(passcode, hexToBytes(stored.saltHex));
    if (!derived || derived.length !== stored.hashHex.length) return false;
    let diff = 0;
    for (let i = 0; i < derived.length; i++) {
      diff |= derived.charCodeAt(i) ^ stored.hashHex.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

