import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppSettings,
  AttendanceLog,
  AttendanceStatus,
  BeepDefinition,
  ClockSettings,
  PeriodEvaluation,
  Student,
  TuitionStatus,
} from '../types.ts';

export const DEFAULT_PRESENTATION_IMAGE_URL = '/src/assets/images/edu_campus_hero_1795952715727.jpg';

export function createDefaultClockSettings(enabled = true): ClockSettings {
  return {
    enabled,
    mode: 'live',
    showSeconds: false,
    showDate: true,
    timeFormat: '24h',
    label: 'Heure actuelle',
    theme: 'emerald',
    customDate: getTodayDateStr(),
    customTime: '08:00',
    offsetMinutes: 0,
  };
}

export const MAX_DATABASE_BEEPS = 10;

export function createDefaultBeeps(): BeepDefinition[] {
  return [
    {
      id: 'bip-pay-1',
      label: 'Double Bip Cristallin',
      category: 'paid',
      waveform: 'sine',
      frequencyHz: 1046,
      secondFrequencyHz: 1318,
      durationMs: 130,
      pulseCount: 2,
      gapMs: 60,
    },
    {
      id: 'bip-pay-2',
      label: 'Validation Aiguë Directe',
      category: 'paid',
      waveform: 'triangle',
      frequencyHz: 1240,
      secondFrequencyHz: 0,
      durationMs: 180,
      pulseCount: 1,
      gapMs: 50,
    },
    {
      id: 'bip-pay-3',
      label: 'Carillon Scolaire Doux',
      category: 'paid',
      waveform: 'sine',
      frequencyHz: 880,
      secondFrequencyHz: 1175,
      durationMs: 160,
      pulseCount: 2,
      gapMs: 80,
    },
    {
      id: 'bip-pay-4',
      label: 'Triple Note Positive',
      category: 'paid',
      waveform: 'sine',
      frequencyHz: 988,
      secondFrequencyHz: 1480,
      durationMs: 110,
      pulseCount: 3,
      gapMs: 55,
    },
    {
      id: 'bip-pay-5',
      label: 'Bip Terminal Rapide',
      category: 'paid',
      waveform: 'triangle',
      frequencyHz: 1568,
      secondFrequencyHz: 0,
      durationMs: 120,
      pulseCount: 1,
      gapMs: 40,
    },
    {
      id: 'bip-unpaid-1',
      label: 'Double Alerte Grave',
      category: 'unpaid',
      waveform: 'sawtooth',
      frequencyHz: 310,
      secondFrequencyHz: 240,
      durationMs: 210,
      pulseCount: 2,
      gapMs: 85,
    },
    {
      id: 'bip-unpaid-2',
      label: 'Alarme 3 Temps',
      category: 'unpaid',
      waveform: 'square',
      frequencyHz: 420,
      secondFrequencyHz: 315,
      durationMs: 140,
      pulseCount: 3,
      gapMs: 75,
    },
    {
      id: 'bip-unpaid-3',
      label: 'Bourdonnement Long',
      category: 'unpaid',
      waveform: 'sawtooth',
      frequencyHz: 210,
      secondFrequencyHz: 0,
      durationMs: 420,
      pulseCount: 1,
      gapMs: 60,
    },
    {
      id: 'bip-unpaid-4',
      label: 'Bip Rappel Rapide',
      category: 'unpaid',
      waveform: 'square',
      frequencyHz: 520,
      secondFrequencyHz: 390,
      durationMs: 120,
      pulseCount: 4,
      gapMs: 65,
    },
    {
      id: 'bip-unpaid-5',
      label: 'Signal Grave Modéré',
      category: 'unpaid',
      waveform: 'triangle',
      frequencyHz: 280,
      secondFrequencyHz: 220,
      durationMs: 240,
      pulseCount: 2,
      gapMs: 95,
    },
  ];
}

export interface AuthCredentialsRecord {
  adminHash: string | null;
  devHash: string | null;
}

export interface DatabaseSchema {
  settings: AppSettings;
  students: Student[];
  attendanceLogs: AttendanceLog[];
  auth: AuthCredentialsRecord;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'edu-db.json');

export function getTodayDateStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeTuitionStatus(montantTotal: number, montantPaye: number): TuitionStatus {
  if (montantTotal <= 0) return 'paye';
  if (montantPaye >= montantTotal) return 'paye';
  if (montantPaye > 0) return 'partiel';
  return 'impaye';
}

function createInitialDatabase(): DatabaseSchema {
  const today = getTodayDateStr();
  const nowIso = new Date().toISOString();
  const year = new Date().getFullYear();

  const initialStudents: Student[] = [
    {
      id: 'stu-001',
      matricule: 'EDU-2026-001',
      qrCode: 'EDU:EDU-2026-001',
      nom: 'KOUASSI',
      prenom: 'Yannick',
      classe: 'Terminale S1',
      dateNaissance: '2008-04-12',
      telephoneParent: '+225 07 48 12 90 11',
      photoUrl: '/src/assets/images/student_avatar_1_1795952715852.jpg',
      montantTotal: 350000,
      montantPaye: 350000,
      scolariteStatut: 'paye',
      actif: true,
      updatedAt: nowIso,
    },
    {
      id: 'stu-002',
      matricule: 'EDU-2026-002',
      qrCode: 'EDU:EDU-2026-002',
      nom: 'DIALLO',
      prenom: 'Aminata',
      classe: 'Licence 2 Informatique',
      dateNaissance: '2005-09-23',
      telephoneParent: '+225 05 64 33 18 40',
      photoUrl: '/src/assets/images/student_avatar_2_1795952716047.jpg',
      montantTotal: 450000,
      montantPaye: 450000,
      scolariteStatut: 'paye',
      actif: true,
      updatedAt: nowIso,
    },
    {
      id: 'stu-003',
      matricule: 'EDU-2026-003',
      qrCode: 'EDU:EDU-2026-003',
      nom: 'TRAORE',
      prenom: 'Ibrahim',
      classe: 'Terminale D2',
      dateNaissance: '2008-01-19',
      telephoneParent: '+225 01 42 77 55 09',
      photoUrl: '/src/assets/images/student_avatar_3_1795952716448.jpg',
      montantTotal: 350000,
      montantPaye: 150000,
      scolariteStatut: 'partiel',
      actif: true,
      updatedAt: nowIso,
    },
    {
      id: 'stu-004',
      matricule: 'EDU-2026-004',
      qrCode: 'EDU:EDU-2026-004',
      nom: 'NDIAYE',
      prenom: 'Clarisse',
      classe: 'Première A4',
      dateNaissance: '2009-06-08',
      telephoneParent: '+225 07 89 21 04 33',
      photoUrl: '/src/assets/images/student_avatar_4_1795952716424.jpg',
      montantTotal: 320000,
      montantPaye: 0,
      scolariteStatut: 'impaye',
      actif: true,
      updatedAt: nowIso,
    },
    {
      id: 'stu-005',
      matricule: 'EDU-2026-005',
      qrCode: 'EDU:EDU-2026-005',
      nom: 'MENSAH',
      prenom: 'Koffi',
      classe: 'Licence 1 Gestion',
      dateNaissance: '2006-11-30',
      telephoneParent: '+225 05 11 90 62 18',
      photoUrl: '',
      montantTotal: 420000,
      montantPaye: 420000,
      scolariteStatut: 'paye',
      actif: true,
      updatedAt: nowIso,
    },
    {
      id: 'stu-006',
      matricule: 'EDU-2026-006',
      qrCode: 'EDU:EDU-2026-006',
      nom: 'SOW',
      prenom: 'Mariam',
      classe: 'Seconde C',
      dateNaissance: '2010-03-14',
      telephoneParent: '+225 07 52 44 81 72',
      photoUrl: '',
      montantTotal: 300000,
      montantPaye: 50000,
      scolariteStatut: 'impaye',
      actif: true,
      updatedAt: nowIso,
    },
  ];

  // Mark 2 initial check-ins for today so attendance view has real data immediately
  const initialLogs: AttendanceLog[] = [
    {
      id: 'log-seed-1',
      studentId: 'stu-001',
      matricule: 'EDU-2026-001',
      nomComplet: 'Yannick KOUASSI',
      classe: 'Terminale S1',
      photoUrl: '/src/assets/images/student_avatar_1_1795952715852.jpg',
      date: today,
      timestamp: new Date(Date.now() - 42 * 60 * 1000).toISOString(),
      status: 'present',
      tuitionStatusAtScan: 'paye',
      beepType: 'paid',
      source: 'qr_front_camera',
    },
    {
      id: 'log-seed-2',
      studentId: 'stu-002',
      matricule: 'EDU-2026-002',
      nomComplet: 'Aminata DIALLO',
      classe: 'Licence 2 Informatique',
      photoUrl: '/src/assets/images/student_avatar_2_1795952716047.jpg',
      date: today,
      timestamp: new Date(Date.now() - 18 * 60 * 1000).toISOString(),
      status: 'present',
      tuitionStatusAtScan: 'paye',
      beepType: 'paid',
      source: 'qr_front_camera',
    },
  ];

  return {
    settings: {
      schoolName: 'Groupe Scolaire & Institut Supérieur EDUKA',
      schoolSubtitle: 'Établissement d’Enseignement Général, Technique & Supérieur',
      schoolAddress: 'Avenue de l’Éducation, Quartier Académique',
      schoolPhone: '+225 27 22 40 00 00',
      schoolEmail: 'scolarite@etablissement-edu.org',
      academicYear: `${year} - ${year + 1}`,
      currency: 'FCFA',
      showDigitalClock: true,
      clockSettings: createDefaultClockSettings(true),
      presentationImageUrl: DEFAULT_PRESENTATION_IMAGE_URL,
      usagePeriod: {
        startDate: `${year}-01-01`,
        endDate: `${year + 1}-12-31`,
        mode: 'active',
        expiredMessage:
          'La période d’utilisation configurée pour cet établissement est arrivée à terme. Veuillez contacter le développeur.',
        allowPartialTuitionBeepPositive: false,
      },
      sound: {
        volume: 100,
        vibrateEnabled: true,
        paidBeepId: 'bip-pay-1',
        unpaidBeepId: 'bip-unpaid-1',
        beeps: createDefaultBeeps(),
        paidBeep: {
          preset: 'crystal_double',
          frequencyHz: 1046,
          durationMs: 180,
        },
        unpaidBeep: {
          preset: 'alert_double',
          frequencyHz: 310,
          durationMs: 360,
        },
      },
    },
    students: initialStudents,
    attendanceLogs: initialLogs,
    auth: {
      adminHash: null,
      devHash: null,
    },
  };
}

let cachedDb: DatabaseSchema | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, {recursive: true});
  }
}

export function loadDb(): DatabaseSchema {
  if (cachedDb) {
    return cachedDb;
  }
  ensureDataDir();
  if (!fs.existsSync(DB_PATH)) {
    const initial = createInitialDatabase();
    saveDb(initial);
    cachedDb = initial;
    return initial;
  }
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    const parsed = JSON.parse(raw) as DatabaseSchema;
    if (!parsed.settings || !Array.isArray(parsed.students) || !Array.isArray(parsed.attendanceLogs)) {
      throw new Error('Invalid DB structure');
    }
    if (!parsed.auth) {
      parsed.auth = {adminHash: null, devHash: null};
    }
    if (typeof parsed.settings.showDigitalClock !== 'boolean') {
      parsed.settings.showDigitalClock = true;
    }
    let mutated = false;
    if (!parsed.settings.clockSettings) {
      parsed.settings.clockSettings = createDefaultClockSettings(parsed.settings.showDigitalClock);
      mutated = true;
    }
    if (!parsed.settings.presentationImageUrl) {
      parsed.settings.presentationImageUrl = DEFAULT_PRESENTATION_IMAGE_URL;
      mutated = true;
    }
    if (!Array.isArray(parsed.settings.sound?.beeps) || parsed.settings.sound.beeps.length === 0) {
      parsed.settings.sound.beeps = createDefaultBeeps();
      parsed.settings.sound.paidBeepId = 'bip-pay-1';
      parsed.settings.sound.unpaidBeepId = 'bip-unpaid-1';
      mutated = true;
    } else if (parsed.settings.sound.beeps.length > MAX_DATABASE_BEEPS) {
      parsed.settings.sound.beeps = parsed.settings.sound.beeps.slice(0, MAX_DATABASE_BEEPS);
      mutated = true;
    }
    if (!parsed.settings.sound.paidBeepId) {
      parsed.settings.sound.paidBeepId = parsed.settings.sound.beeps[0]?.id || 'bip-pay-1';
      mutated = true;
    }
    if (!parsed.settings.sound.unpaidBeepId) {
      parsed.settings.sound.unpaidBeepId =
        parsed.settings.sound.beeps.find((b) => b.category === 'unpaid')?.id ||
        parsed.settings.sound.beeps[0]?.id ||
        'bip-unpaid-1';
      mutated = true;
    }
    if (mutated) {
      saveDb(parsed);
    }
    cachedDb = parsed;
    return parsed;
  } catch {
    const initial = createInitialDatabase();
    saveDb(initial);
    cachedDb = initial;
    return initial;
  }
}

export function saveDb(db: DatabaseSchema): void {
  ensureDataDir();
  const tmpPath = `${DB_PATH}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_PATH);
  cachedDb = db;
}

export function evaluateUsagePeriod(settings: AppSettings): PeriodEvaluation {
  const {usagePeriod} = settings;
  if (usagePeriod.mode === 'maintenance') {
    return {
      isOpen: false,
      reason: 'Application en maintenance technique par le développeur.',
    };
  }
  if (usagePeriod.mode === 'auto_period') {
    const today = getTodayDateStr();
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

export function findStudentByQrOrMatricule(students: Student[], rawPayload: string): Student | undefined {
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

export function determineBeepType(student: Student, settings: AppSettings): 'paid' | 'unpaid' {
  if (student.scolariteStatut === 'paye') return 'paid';
  if (student.scolariteStatut === 'partiel' && settings.usagePeriod.allowPartialTuitionBeepPositive) {
    return 'paid';
  }
  return 'unpaid';
}

export function buildAttendanceSnapshotForDate(
  students: Student[],
  logs: AttendanceLog[],
  dateStr: string,
): Array<{
  student: Student;
  status: AttendanceStatus;
  latestLog: AttendanceLog | null;
}> {
  const dayLogs = logs
    .filter((l) => l.date === dateStr)
    .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));

  const latestByStudent = new Map<string, AttendanceLog>();
  for (const log of dayLogs) {
    if (!latestByStudent.has(log.studentId)) {
      latestByStudent.set(log.studentId, log);
    }
  }

  return students.map((student) => {
    const latest = latestByStudent.get(student.id) || null;
    return {
      student,
      status: latest ? latest.status : 'absent',
      latestLog: latest,
    };
  });
}
