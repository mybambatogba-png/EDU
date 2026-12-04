export type TuitionStatus = 'paye' | 'partiel' | 'impaye';

export type AttendanceStatus = 'present' | 'absent' | 'justifie';

export type AuthRole = 'admin' | 'dev';

export type BeepWaveform = 'sine' | 'triangle' | 'square' | 'sawtooth';

export interface BeepDefinition {
  id: string;
  label: string;
  category: 'paid' | 'unpaid';
  waveform: BeepWaveform;
  frequencyHz: number;
  secondFrequencyHz: number;
  durationMs: number;
  pulseCount: number;
  gapMs: number;
  audioDataUrl?: string;
  audioFileName?: string;
}

export type SoundPreset =
  | 'crystal_double'
  | 'positive_chord'
  | 'sharp_beep'
  | 'soft_chime'
  | 'alert_double'
  | 'urgent_alarm'
  | 'low_buzz'
  | 'triple_warn';

export interface SoundProfile {
  preset: SoundPreset;
  frequencyHz: number;
  durationMs: number;
}

export interface SoundSettings {
  volume: number; // 0 to 150
  vibrateEnabled: boolean;
  paidBeepId: string;
  unpaidBeepId: string;
  beeps: BeepDefinition[]; // Maximum 10 beeps stored in database
  paidBeep: SoundProfile;
  unpaidBeep: SoundProfile;
}

export interface UsagePeriodSettings {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  mode: 'active' | 'maintenance' | 'auto_period';
  expiredMessage: string;
  allowPartialTuitionBeepPositive: boolean;
}

export interface ClockSettings {
  enabled: boolean;
  mode: 'live' | 'offset' | 'fixed';
  showSeconds: boolean;
  showDate: boolean;
  timeFormat: '24h' | '12h';
  label: string;
  theme: 'emerald' | 'orange' | 'slate';
  customDate: string; // YYYY-MM-DD
  customTime: string; // HH:MM
  offsetMinutes: number;
}

export interface AppSettings {
  schoolName: string;
  schoolSubtitle: string;
  schoolAddress: string;
  schoolPhone: string;
  schoolEmail: string;
  academicYear: string;
  currency: string;
  showDigitalClock: boolean;
  clockSettings?: ClockSettings;
  presentationImageUrl?: string;
  usagePeriod: UsagePeriodSettings;
  sound: SoundSettings;
}

export interface Student {
  id: string;
  matricule: string;
  qrCode: string;
  nom: string;
  prenom: string;
  classe: string;
  dateNaissance: string;
  telephoneParent: string;
  photoUrl: string;
  montantTotal: number;
  montantPaye: number;
  scolariteStatut: TuitionStatus;
  actif: boolean;
  updatedAt: string;
}

export interface AttendanceLog {
  id: string;
  studentId: string;
  matricule: string;
  nomComplet: string;
  classe: string;
  photoUrl: string;
  date: string; // YYYY-MM-DD
  timestamp: string; // ISO string
  scannedAtLabel?: string; // DD/MM/YYYY à HH:MM:SS
  status: AttendanceStatus;
  tuitionStatusAtScan: TuitionStatus;
  beepType: 'paid' | 'unpaid';
  source: 'qr_front_camera' | 'manual_admin' | 'qr_image';
}

export interface StudentScanRecord {
  id: string;
  studentId: string;
  date: string;
  timestamp: string;
  scannedAtLabel?: string;
  status: AttendanceStatus;
  tuitionStatusAtScan: TuitionStatus;
  beepType: 'paid' | 'unpaid';
  source: AttendanceLog['source'];
}

export interface PeriodEvaluation {
  isOpen: boolean;
  reason: string;
}

export interface PublicStudentCard {
  id: string;
  matricule: string;
  qrCode: string;
  nom: string;
  prenom: string;
  classe: string;
  photoUrl: string;
  scolariteStatut: TuitionStatus;
  montantTotal: number;
  montantPaye: number;
}

export interface PublicBootstrapData {
  settings: AppSettings;
  period: PeriodEvaluation;
  stats: {
    totalStudents: number;
    presentToday: number;
    absentToday: number;
    paidCount: number;
    partialCount: number;
    unpaidCount: number;
  };
  recentLogs: AttendanceLog[];
  demoCards: PublicStudentCard[];
  todayDate: string;
}

export interface ScanResponse {
  found: boolean;
  notRegistered?: boolean;
  periodBlocked?: boolean;
  message: string;
  scannedAt?: string;
  scannedAtLabel?: string;
  student?: Student;
  log?: AttendanceLog;
  beepType?: 'paid' | 'unpaid';
  sound?: SoundSettings;
}

export interface AuthStatusResponse {
  adminConfigured: boolean;
  devConfigured: boolean;
  adminFromEnv: boolean;
  devFromEnv: boolean;
}

export interface OfflinePackResponse {
  settings: AppSettings;
  period: PeriodEvaluation;
  students: Student[];
  recentLogs: AttendanceLog[];
  todayDate: string;
}

export type EntryCheckScope = 'hour' | 'day' | 'month';
export type EntryPresenceStatus = 'entered' | 'justified' | 'not_entered';

export interface StudentEntryCheckRow {
  student: Student;
  entryStatus: EntryPresenceStatus;
  entryCount: number;
  distinctDays: number;
  latestLog: AttendanceLog | null;
  logs: AttendanceLog[];
}

export interface EntryCheckResponse {
  scope: EntryCheckScope;
  periodLabel: string;
  summary: {
    total: number;
    entered: number;
    justified: number;
    notEntered: number;
  };
  rows: StudentEntryCheckRow[];
}


