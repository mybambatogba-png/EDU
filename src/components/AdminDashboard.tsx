import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {generateHighContrastQr} from '../utils/qrEngine';
import {
  CalendarCheck,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  ImagePlus,
  LogOut,
  Pencil,
  Plus,
  QrCode,
  Search,
  Trash2,
  Upload,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  AttendanceLog,
  AttendanceStatus,
  EntryCheckResponse,
  EntryCheckScope,
  EntryPresenceStatus,
  Student,
  StudentEntryCheckRow,
  StudentScanRecord,
  TuitionStatus,
} from '../types';
import {downloadExcelTemplate, parseExcelStudentsFile, type ParsedExcelRow} from '../utils/excelImport';
import {
  applyPurgeToLocalCache,
  loadOfflineLogs,
  loadOfflineStudents,
  offlineBuildAttendanceForDate,
  offlineBulkSavePhotos,
  offlineCheckEntryStatus,
  offlineCountScansForPurge,
  offlineDeleteStudent,
  offlineImportExcelStudents,
  offlineMarkAttendance,
  offlinePurgeScans,
  offlineSavePresentationImage,
  offlineSaveStudent,
  saveOfflineStudents,
  type ScanPurgeParams,
  type ScanPurgeScope,
} from '../utils/offlineStore';
import {exportAccessCardsPdf, exportStudentsPdf} from '../utils/pdfExport';
import {
  matchFileNameToStudent,
  PHOTO_MATCH_STRATEGY_LABELS,
  type PhotoMatchStrategy,
} from '../utils/photoMatcher';
import {DEFAULT_PRESENTATION_IMAGE, resolvePresentationImageUrl} from './PresentationView';
import {StudentAvatar} from './StudentAvatar';

interface BulkPhotoQueueItem {
  id: string;
  fileName: string;
  photoUrl: string;
  studentId: string | null;
  matchedBy: string;
  manualOverride?: boolean;
}

interface AdminDashboardProps {
  token: string;
  settings: AppSettings;
  onDataChanged: () => void;
  onSettingsUpdated?: (settings: AppSettings) => void;
  onLogout: () => void;
}

interface AttendanceSnapshotRow {
  student: Student;
  status: AttendanceStatus;
  latestLog: AttendanceLog | null;
}

const EMPTY_FORM = {
  matricule: '',
  nom: '',
  prenom: '',
  classe: '',
  dateNaissance: '',
  telephoneParent: '',
  photoUrl: '',
  montantTotal: '350000',
  montantPaye: '0',
};

async function resizeImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Lecture image impossible'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format image invalide'));
      img.onload = () => {
        const maxDim = 320;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.84));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

async function resizePresentationImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Lecture de l’image impossible.'));
    reader.onload = () => {
      const img = new window.Image();
      img.onerror = () => reject(new Error('Format d’image non pris en charge.'));
      img.onload = () => {
        const maxDim = 1400;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  token,
  settings,
  onDataChanged,
  onSettingsUpdated,
  onLogout,
}) => {
  const [subTab, setSubTab] = useState<'students' | 'entryCheck' | 'attendance'>('students');
  const [students, setStudents] = useState<Student[]>([]);
  const [scanRecords, setScanRecords] = useState<StudentScanRecord[]>([]);
  const [historyStudent, setHistoryStudent] = useState<Student | null>(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{type: 'ok' | 'err'; text: string} | null>(null);

  // Filters
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | TuitionStatus>('all');
  const [classFilter, setClassFilter] = useState('all');

  // Student Add/Edit Modal
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [formState, setFormState] = useState(EMPTY_FORM);
  const [savingStudent, setSavingStudent] = useState(false);

  // QR Card Preview Modal
  const [qrModalStudent, setQrModalStudent] = useState<Student | null>(null);
  const [qrModalDataUrl, setQrModalDataUrl] = useState('');

  // Excel Preview Modal
  const [excelRows, setExcelRows] = useState<ParsedExcelRow[] | null>(null);
  const [excelFileName, setExcelFileName] = useState('');
  const [importingExcel, setImportingExcel] = useState(false);

  // Bulk Photos Upload Modal
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [photoStrategy, setPhotoStrategy] = useState<PhotoMatchStrategy>('auto');
  const [photoQueue, setPhotoQueue] = useState<BulkPhotoQueueItem[]>([]);
  const [processingPhotos, setProcessingPhotos] = useState(false);
  const [savingBulkPhotos, setSavingBulkPhotos] = useState(false);

  // Entry Status Check tab (Hour / Day / Month + Name & First Name search)
  const [entryScope, setEntryScope] = useState<EntryCheckScope>('day');
  const [entryDate, setEntryDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [entryHour, setEntryHour] = useState(() => new Date().getHours());
  const [entryMonth, setEntryMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [entrySearchInput, setEntrySearchInput] = useState('');
  const [entrySearchSubmitted, setEntrySearchSubmitted] = useState('');
  const [entryStatusFilter, setEntryStatusFilter] = useState<'all' | EntryPresenceStatus>('all');
  const [entryClassFilter, setEntryClassFilter] = useState('all');
  const [entryCheckData, setEntryCheckData] = useState<EntryCheckResponse | null>(null);
  const [loadingEntryCheck, setLoadingEntryCheck] = useState(false);
  const [entryDetailRow, setEntryDetailRow] = useState<StudentEntryCheckRow | null>(null);

  // Attendance tab
  const [attendanceDate, setAttendanceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [attendanceSnapshot, setAttendanceSnapshot] = useState<AttendanceSnapshotRow[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>([]);
  const [loadingAttendance, setLoadingAttendance] = useState(false);

  // Purge Scans by Period Modal
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purgeScope, setPurgeScope] = useState<ScanPurgeScope>('day');
  const [purgeDay, setPurgeDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [purgeMonth, setPurgeMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [purgeYear, setPurgeYear] = useState(() => String(new Date().getFullYear()));
  const [purgeStart, setPurgeStart] = useState(() => new Date().toISOString().slice(0, 10));
  const [purgeEnd, setPurgeEnd] = useState(() => new Date().toISOString().slice(0, 10));
  const [purgeCount, setPurgeCount] = useState<number | null>(null);
  const [countingPurge, setCountingPurge] = useState(false);
  const [purgeConfirmStep, setPurgeConfirmStep] = useState(false);
  const [purgingScans, setPurgingScans] = useState(false);
  const [purgeError, setPurgeError] = useState('');

  // Presentation Page Image Modal
  const [presImageModalOpen, setPresImageModalOpen] = useState(false);
  const [presImageDraft, setPresImageDraft] = useState(() =>
    resolvePresentationImageUrl(settings.presentationImageUrl),
  );
  const [processingPresImage, setProcessingPresImage] = useState(false);
  const [savingPresImage, setSavingPresImage] = useState(false);
  const [presImageError, setPresImageError] = useState('');

  const authHeaders = useMemo(
    () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    }),
    [token],
  );

  const fetchStudents = useCallback(async () => {
    setLoading(true);
    try {
      if (!navigator.onLine) {
        const [cached, cachedLogs] = await Promise.all([loadOfflineStudents(), loadOfflineLogs()]);
        setStudents(cached);
        setScanRecords(cachedLogs);
        return;
      }
      const res = await fetch('/api/admin/students', {headers: {Authorization: `Bearer ${token}`}});
      if (res.status >= 500) throw new Error('server_unreachable');
      const data = await res.json();
      if (res.ok) {
        const list = data.students || [];
        setStudents(list);
        setScanRecords(Array.isArray(data.scanRecords) ? data.scanRecords : []);
        void saveOfflineStudents(list);
      } else {
        setBanner({type: 'err', text: data.error || 'Erreur chargement base élèves.'});
      }
    } catch {
      const [cached, cachedLogs] = await Promise.all([loadOfflineStudents(), loadOfflineLogs()]);
      if (cached.length > 0) {
        setStudents(cached);
        setScanRecords(cachedLogs);
      } else {
        setBanner({type: 'err', text: 'Mode hors-ligne actif — aucune fiche élève en cache local.'});
      }
    } finally {
      setLoading(false);
    }
  }, [token]);

  const fetchAttendance = useCallback(
    async (dateStr: string) => {
      setLoadingAttendance(true);
      try {
        if (!navigator.onLine) {
          const offlineData = await offlineBuildAttendanceForDate(dateStr);
          setAttendanceSnapshot(offlineData.snapshot);
          setAttendanceLogs(offlineData.logs);
          return;
        }
        const res = await fetch(`/api/admin/attendance?date=${encodeURIComponent(dateStr)}`, {
          headers: {Authorization: `Bearer ${token}`},
        });
        if (res.status >= 500) throw new Error('server_unreachable');
        const data = await res.json();
        if (res.ok) {
          setAttendanceSnapshot(data.snapshot || []);
          setAttendanceLogs(data.logs || []);
        }
      } catch {
        const offlineData = await offlineBuildAttendanceForDate(dateStr);
        setAttendanceSnapshot(offlineData.snapshot);
        setAttendanceLogs(offlineData.logs);
      } finally {
        setLoadingAttendance(false);
      }
    },
    [token],
  );

  const fetchEntryCheck = useCallback(
    async (searchQuery = entrySearchSubmitted) => {
      setLoadingEntryCheck(true);
      let startIso: string | undefined;
      let endIso: string | undefined;
      if (entryScope === 'hour' && /^\d{4}-\d{2}-\d{2}$/.test(entryDate)) {
        const hh = String(entryHour).padStart(2, '0');
        const startDt = new Date(`${entryDate}T${hh}:00:00`);
        const endDt = new Date(`${entryDate}T${hh}:59:59.999`);
        if (!Number.isNaN(startDt.getTime()) && !Number.isNaN(endDt.getTime())) {
          startIso = startDt.toISOString();
          endIso = endDt.toISOString();
        }
      }

      const loadOfflineEntry = async () => {
        const res = await offlineCheckEntryStatus({
          scope: entryScope,
          date: entryDate,
          hour: entryHour,
          month: entryMonth,
          startIso,
          endIso,
          query: searchQuery,
        });
        setEntryCheckData(res);
      };

      try {
        if (!navigator.onLine) {
          await loadOfflineEntry();
          return;
        }
        const qs = new URLSearchParams({
          scope: entryScope,
          date: entryDate,
          hour: String(entryHour),
          month: entryMonth,
        });
        if (startIso && endIso) {
          qs.set('startIso', startIso);
          qs.set('endIso', endIso);
        }
        if (searchQuery.trim()) {
          qs.set('q', searchQuery.trim());
        }
        const res = await fetch(`/api/admin/attendance/check?${qs.toString()}`, {
          headers: {Authorization: `Bearer ${token}`},
        });
        if (res.status >= 500) throw new Error('server_unreachable');
        if (res.ok) {
          const data = (await res.json()) as EntryCheckResponse;
          setEntryCheckData(data);
        } else {
          await loadOfflineEntry();
        }
      } catch {
        await loadOfflineEntry();
      } finally {
        setLoadingEntryCheck(false);
      }
    },
    [token, entryScope, entryDate, entryHour, entryMonth, entrySearchSubmitted],
  );

  useEffect(() => {
    void fetchStudents();
  }, [fetchStudents]);

  useEffect(() => {
    if (subTab === 'attendance') {
      void fetchAttendance(attendanceDate);
    }
  }, [subTab, attendanceDate, fetchAttendance]);

  useEffect(() => {
    if (subTab === 'entryCheck') {
      void fetchEntryCheck(entrySearchSubmitted);
    }
  }, [subTab, fetchEntryCheck, entrySearchSubmitted]);

  useEffect(() => {
    if (!qrModalStudent) {
      setQrModalDataUrl('');
      return;
    }
    generateHighContrastQr(qrModalStudent.qrCode, 340)
      .then(setQrModalDataUrl)
      .catch(() => setQrModalDataUrl(''));
  }, [qrModalStudent]);

  const classList = useMemo(() => {
    const set = new Set<string>();
    students.forEach((s) => {
      if (s.classe) set.add(s.classe);
    });
    return Array.from(set).sort();
  }, [students]);

  const scansByStudent = useMemo(() => {
    const map = new Map<string, StudentScanRecord[]>();
    for (const rec of scanRecords) {
      const list = map.get(rec.studentId);
      if (list) list.push(rec);
      else map.set(rec.studentId, [rec]);
    }
    return map;
  }, [scanRecords]);

  const formatScanRecordDateTime = useCallback((rec: StudentScanRecord): string => {
    if (rec.scannedAtLabel) return rec.scannedAtLabel;
    const dt = new Date(rec.timestamp);
    if (Number.isNaN(dt.getTime())) return rec.date;
    return `${dt.toLocaleDateString('fr-FR')} à ${dt.toLocaleTimeString('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })}`;
  }, []);

  const lastScanLabelByStudent = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const [studentId, list] of scansByStudent.entries()) {
      if (list[0]) {
        labels[studentId] = formatScanRecordDateTime(list[0]);
      }
    }
    return labels;
  }, [scansByStudent, formatScanRecordDateTime]);

  const filteredStudents = useMemo(() => {
    const q = query.trim().toLowerCase();
    return students.filter((s) => {
      if (statusFilter !== 'all' && s.scolariteStatut !== statusFilter) return false;
      if (classFilter !== 'all' && s.classe !== classFilter) return false;
      if (!q) return true;
      return (
        s.nom.toLowerCase().includes(q) ||
        s.prenom.toLowerCase().includes(q) ||
        s.matricule.toLowerCase().includes(q) ||
        s.classe.toLowerCase().includes(q)
      );
    });
  }, [students, query, statusFilter, classFilter]);

  const openCreateModal = () => {
    setEditingStudent(null);
    setFormState({
      ...EMPTY_FORM,
      matricule: `EDU-${new Date().getFullYear()}-${String(students.length + 1).padStart(3, '0')}`,
    });
    setFormOpen(true);
  };

  const openEditModal = (s: Student) => {
    setEditingStudent(s);
    setFormState({
      matricule: s.matricule,
      nom: s.nom,
      prenom: s.prenom,
      classe: s.classe,
      dateNaissance: s.dateNaissance,
      telephoneParent: s.telephoneParent,
      photoUrl: s.photoUrl,
      montantTotal: String(s.montantTotal),
      montantPaye: String(s.montantPaye),
    });
    setFormOpen(true);
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await resizeImageToDataUrl(file);
      setFormState((prev) => ({...prev, photoUrl: dataUrl}));
    } catch {
      setBanner({type: 'err', text: 'Impossible de charger cette photo.'});
    }
  };

  const handleSaveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingStudent(true);
    setBanner(null);
    const payload = {
      ...formState,
      montantTotal: Number(formState.montantTotal) || 0,
      montantPaye: Number(formState.montantPaye) || 0,
    };

    const saveOfflineFallback = async () => {
      const result = await offlineSaveStudent(payload, editingStudent?.id);
      if (!result.ok || !result.student) {
        setBanner({type: 'err', text: result.error || 'Échec de l’enregistrement hors-ligne.'});
        return;
      }
      setFormOpen(false);
      setStudents(await loadOfflineStudents());
      onDataChanged();
      setBanner({
        type: 'ok',
        text: `${result.student.prenom} ${result.student.nom} enregistré(e) hors-ligne (synchronisation auto dès retour réseau).`,
      });
    };

    try {
      if (!navigator.onLine) {
        await saveOfflineFallback();
        return;
      }
      const url = editingStudent
        ? `/api/admin/students/${encodeURIComponent(editingStudent.id)}`
        : '/api/admin/students';
      const method = editingStudent ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      if (res.status >= 500) throw new Error('server_unreachable');
      const data = await res.json();
      if (!res.ok) {
        setBanner({type: 'err', text: data.error || 'Échec de l’enregistrement.'});
        return;
      }
      setFormOpen(false);
      await fetchStudents();
      onDataChanged();
      setBanner({
        type: 'ok',
        text: editingStudent
          ? `Fiche de ${data.student.prenom} ${data.student.nom} mise à jour.`
          : `Élève ${data.student.prenom} ${data.student.nom} ajouté à la base.`,
      });
    } catch {
      await saveOfflineFallback();
    } finally {
      setSavingStudent(false);
    }
  };

  const handleDeleteStudent = async (s: Student) => {
    setBanner(null);
    const deleteOfflineFallback = async () => {
      await offlineDeleteStudent(s.id);
      setStudents(await loadOfflineStudents());
      onDataChanged();
      setBanner({
        type: 'ok',
        text: `Élève ${s.prenom} ${s.nom} supprimé hors-ligne (en attente de synchronisation).`,
      });
    };

    try {
      if (!navigator.onLine) {
        await deleteOfflineFallback();
        return;
      }
      const res = await fetch(`/api/admin/students/${encodeURIComponent(s.id)}`, {
        method: 'DELETE',
        headers: {Authorization: `Bearer ${token}`},
      });
      if (res.status >= 500) throw new Error('server_unreachable');
      if (!res.ok) {
        const data = await res.json();
        setBanner({type: 'err', text: data.error || 'Suppression impossible.'});
        return;
      }
      await fetchStudents();
      onDataChanged();
      setBanner({type: 'ok', text: `Élève ${s.prenom} ${s.nom} supprimé.`});
    } catch {
      await deleteOfflineFallback();
    }
  };

  const handleExcelFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBanner(null);
    try {
      const rows = await parseExcelStudentsFile(file);
      if (rows.length === 0) {
        setBanner({
          type: 'err',
          text: 'Aucune ligne valide détectée. Vérifiez les colonnes : Matricule, Nom, Prenom, Classe, MontantTotal, MontantPaye.',
        });
        return;
      }
      setExcelFileName(file.name);
      setExcelRows(rows);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Fichier Excel invalide.',
      });
    }
  };

  const confirmExcelImport = async () => {
    if (!excelRows) return;
    setImportingExcel(true);
    const importOfflineFallback = async () => {
      const result = await offlineImportExcelStudents(excelRows as unknown as Array<Record<string, unknown>>);
      setExcelRows(null);
      setStudents(await loadOfflineStudents());
      onDataChanged();
      setBanner({
        type: 'ok',
        text: `Base mise à jour hors-ligne : ${result.added} ajouté(s), ${result.updated} mis à jour (synchro auto dès retour réseau).`,
      });
    };

    try {
      if (!navigator.onLine) {
        await importOfflineFallback();
        return;
      }
      const res = await fetch('/api/admin/students/import', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({rows: excelRows}),
      });
      if (res.status >= 500) throw new Error('server_unreachable');
      const data = await res.json();
      if (!res.ok) {
        setBanner({type: 'err', text: data.error || 'Échec de l’importation Excel.'});
        return;
      }
      setExcelRows(null);
      await fetchStudents();
      onDataChanged();
      setBanner({
        type: 'ok',
        text: `Base actualisée depuis Excel : ${data.added} ajouté(s), ${data.updated} mis à jour.`,
      });
    } catch {
      await importOfflineFallback();
    } finally {
      setImportingExcel(false);
    }
  };

  const handleBulkPhotoStrategyChange = (nextStrategy: PhotoMatchStrategy) => {
    setPhotoStrategy(nextStrategy);
    setPhotoQueue((prev) =>
      prev.map((item) => {
        if (item.manualOverride) return item;
        const match = matchFileNameToStudent(item.fileName, students, nextStrategy);
        return {
          ...item,
          studentId: match.studentId,
          matchedBy: match.matchedBy,
        };
      }),
    );
  };

  const processBulkPhotoFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter(
      (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif)$/i.test(f.name),
    );
    if (files.length === 0) {
      setBanner({
        type: 'err',
        text: 'Aucune image valide détectée. Sélectionnez des fichiers JPG, PNG ou WEBP depuis votre ordinateur.',
      });
      return;
    }

    setProcessingPhotos(true);
    setPhotoModalOpen(true);
    try {
      const nextItems: BulkPhotoQueueItem[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        try {
          const dataUrl = await resizeImageToDataUrl(file);
          const match = matchFileNameToStudent(file.name, students, photoStrategy);
          nextItems.push({
            id: `${Date.now()}-${i}-${file.name}`,
            fileName: file.name,
            photoUrl: dataUrl,
            studentId: match.studentId,
            matchedBy: match.matchedBy,
          });
        } catch {
          // skip unreadable image file
        }
      }
      setPhotoQueue((prev) => [...prev, ...nextItems]);
    } finally {
      setProcessingPhotos(false);
    }
  };

  const handleBulkPhotoFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      await processBulkPhotoFiles(files);
    }
    e.target.value = '';
  };

  const confirmBulkPhotoUpload = async () => {
    const readyItems = photoQueue
      .filter((item): item is BulkPhotoQueueItem & {studentId: string} => Boolean(item.studentId))
      .map((item) => ({studentId: item.studentId, photoUrl: item.photoUrl}));

    if (readyItems.length === 0) {
      setBanner({
        type: 'err',
        text: 'Aucune photo n’est associée à un élève. Sélectionnez un élève ou renommez selon le critère.',
      });
      return;
    }

    setSavingBulkPhotos(true);
    setBanner(null);

    const saveOfflinePhotos = async () => {
      const {updatedCount} = await offlineBulkSavePhotos(readyItems);
      setPhotoModalOpen(false);
      setPhotoQueue([]);
      setStudents(await loadOfflineStudents());
      onDataChanged();
      setBanner({
        type: 'ok',
        text: `${updatedCount} photo(s) élève enregistrée(s) hors-ligne (synchronisation auto dès retour réseau).`,
      });
    };

    try {
      if (!navigator.onLine) {
        await saveOfflinePhotos();
        return;
      }

      let totalUpdated = 0;
      const chunkSize = 50;
      for (let i = 0; i < readyItems.length; i += chunkSize) {
        const chunk = readyItems.slice(i, i + chunkSize);
        const res = await fetch('/api/admin/students/photos', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({items: chunk}),
        });
        if (res.status >= 500) throw new Error('server_unreachable');
        const data = await res.json();
        if (!res.ok) {
          setBanner({type: 'err', text: data.error || 'Échec lors de l’enregistrement des photos.'});
          return;
        }
        totalUpdated += Number(data.updatedCount) || 0;
      }

      setPhotoModalOpen(false);
      setPhotoQueue([]);
      await fetchStudents();
      onDataChanged();
      setBanner({
        type: 'ok',
        text: `${totalUpdated} photo(s) enregistrée(s) et associée(s) dans la base élèves.`,
      });
    } catch {
      await saveOfflinePhotos();
    } finally {
      setSavingBulkPhotos(false);
    }
  };

  const handleMarkAttendance = async (studentId: string, status: AttendanceStatus) => {
    try {
      if (!navigator.onLine) {
        await offlineMarkAttendance(studentId, status, attendanceDate);
        await fetchAttendance(attendanceDate);
        onDataChanged();
        return;
      }
      const res = await fetch('/api/admin/attendance/mark', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({studentId, status, date: attendanceDate}),
      });
      if (res.status >= 500) throw new Error('server_unreachable');
      if (res.ok) {
        await fetchAttendance(attendanceDate);
        onDataChanged();
      }
    } catch {
      await offlineMarkAttendance(studentId, status, attendanceDate);
      await fetchAttendance(attendanceDate);
      onDataChanged();
    }
  };

  const attendanceSummary = useMemo(() => {
    let present = 0;
    let absent = 0;
    let justifie = 0;
    for (const row of attendanceSnapshot) {
      if (row.status === 'present') present++;
      else if (row.status === 'justifie') justifie++;
      else absent++;
    }
    return {present, absent, justifie};
  }, [attendanceSnapshot]);

  const currentPurgeParams = useMemo<ScanPurgeParams>(() => {
    if (purgeScope === 'day') return {scope: 'day', value: purgeDay};
    if (purgeScope === 'month') return {scope: 'month', value: purgeMonth};
    if (purgeScope === 'year') return {scope: 'year', value: purgeYear.trim()};
    return {scope: 'range', startDate: purgeStart, endDate: purgeEnd};
  }, [purgeScope, purgeDay, purgeMonth, purgeYear, purgeStart, purgeEnd]);

  useEffect(() => {
    if (!purgeOpen) return;
    setPurgeConfirmStep(false);
    setPurgeError('');

    const isValid =
      (currentPurgeParams.scope === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(currentPurgeParams.value || '')) ||
      (currentPurgeParams.scope === 'month' && /^\d{4}-\d{2}$/.test(currentPurgeParams.value || '')) ||
      (currentPurgeParams.scope === 'year' && /^\d{4}$/.test(currentPurgeParams.value || '')) ||
      (currentPurgeParams.scope === 'range' &&
        /^\d{4}-\d{2}-\d{2}$/.test(currentPurgeParams.startDate || '') &&
        /^\d{4}-\d{2}-\d{2}$/.test(currentPurgeParams.endDate || '') &&
        (currentPurgeParams.startDate || '') <= (currentPurgeParams.endDate || ''));

    if (!isValid) {
      setPurgeCount(null);
      return;
    }

    let cancelled = false;
    setCountingPurge(true);
    const loadCount = async () => {
      try {
        if (!navigator.onLine) {
          const c = await offlineCountScansForPurge(currentPurgeParams);
          if (!cancelled) setPurgeCount(c);
          return;
        }
        const qs = new URLSearchParams({scope: currentPurgeParams.scope});
        if (currentPurgeParams.value) qs.set('value', currentPurgeParams.value);
        if (currentPurgeParams.startDate) qs.set('startDate', currentPurgeParams.startDate);
        if (currentPurgeParams.endDate) qs.set('endDate', currentPurgeParams.endDate);
        const res = await fetch(`/api/admin/scans/count?${qs.toString()}`, {
          headers: {Authorization: `Bearer ${token}`},
        });
        if (res.ok) {
          const data = (await res.json()) as {count: number};
          if (!cancelled) setPurgeCount(data.count);
        } else if (!cancelled) {
          setPurgeCount(null);
        }
      } catch {
        const c = await offlineCountScansForPurge(currentPurgeParams);
        if (!cancelled) setPurgeCount(c);
      } finally {
        if (!cancelled) setCountingPurge(false);
      }
    };
    void loadCount();
    return () => {
      cancelled = true;
    };
  }, [purgeOpen, currentPurgeParams, token]);

  const handleConfirmPurgeScans = async () => {
    setPurgingScans(true);
    setPurgeError('');

    const runOfflinePurge = async () => {
      const {deletedCount} = await offlinePurgeScans(currentPurgeParams);
      setPurgeOpen(false);
      setPurgeConfirmStep(false);
      await Promise.all([fetchStudents(), fetchAttendance(attendanceDate)]);
      onDataChanged();
      setBanner({
        type: 'ok',
        text: `${deletedCount} scan(s) supprimé(s) hors-ligne (synchronisation auto dès retour réseau).`,
      });
    };

    try {
      if (!navigator.onLine) {
        await runOfflinePurge();
        return;
      }
      const res = await fetch('/api/admin/scans/purge', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(currentPurgeParams),
      });
      if (res.status >= 500) throw new Error('server_unreachable');
      const data = await res.json();
      if (!res.ok) {
        setPurgeError(data.error || 'Impossible de supprimer les scans pour cette période.');
        return;
      }
      await applyPurgeToLocalCache(currentPurgeParams);
      setPurgeOpen(false);
      setPurgeConfirmStep(false);
      await Promise.all([fetchStudents(), fetchAttendance(attendanceDate)]);
      onDataChanged();
      setBanner({
        type: 'ok',
        text: `${data.deletedCount} scan(s) supprimé(s) pour ${data.label}.`,
      });
    } catch {
      await runOfflinePurge();
    } finally {
      setPurgingScans(false);
    }
  };

  const openPresImageModal = () => {
    setPresImageDraft(resolvePresentationImageUrl(settings.presentationImageUrl));
    setPresImageError('');
    setPresImageModalOpen(true);
  };

  const handlePresImageFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setPresImageError('');
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp)$/i.test(file.name)) {
      setPresImageError('Sélectionnez une image valide (JPG, PNG ou WEBP).');
      return;
    }
    setProcessingPresImage(true);
    try {
      const dataUrl = await resizePresentationImageToDataUrl(file);
      setPresImageDraft(dataUrl);
    } catch (err) {
      setPresImageError(err instanceof Error ? err.message : 'Impossible de charger cette image.');
    } finally {
      setProcessingPresImage(false);
    }
  };

  const savePresentationImage = async (targetUrl: string) => {
    setSavingPresImage(true);
    setPresImageError('');
    const isReset = targetUrl === DEFAULT_PRESENTATION_IMAGE;

    const saveOfflineFallback = async () => {
      const updatedSettings = await offlineSavePresentationImage(targetUrl);
      if (updatedSettings && onSettingsUpdated) {
        onSettingsUpdated(updatedSettings);
      } else {
        onDataChanged();
      }
      setPresImageModalOpen(false);
      setBanner({
        type: 'ok',
        text: isReset
          ? 'Image par défaut rétablie hors-ligne (synchronisation auto dès retour réseau).'
          : 'Image de présentation enregistrée hors-ligne (synchronisation auto dès retour réseau).',
      });
    };

    try {
      if (!navigator.onLine) {
        await saveOfflineFallback();
        return;
      }
      const res = await fetch('/api/admin/presentation-image', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({presentationImageUrl: targetUrl}),
      });
      if (res.status >= 500) throw new Error('server_unreachable');
      const data = await res.json();
      if (!res.ok) {
        setPresImageError(data.error || 'Impossible d’enregistrer cette image.');
        return;
      }
      if (data.settings && onSettingsUpdated) {
        onSettingsUpdated(data.settings as AppSettings);
      } else {
        onDataChanged();
      }
      setPresImageModalOpen(false);
      setBanner({
        type: 'ok',
        text: isReset
          ? 'Image par défaut rétablie sur la page de présentation.'
          : 'Image de la page de présentation mise à jour avec succès.',
      });
    } catch {
      await saveOfflineFallback();
    } finally {
      setSavingPresImage(false);
    }
  };

  return (
    <div className="space-y-6 pb-10">
      {/* Header Bar */}
      <div className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-[#0E6B3D]">{settings.schoolName}</p>
          <h1 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 mt-0.5">
            Administration Base Élèves & Scolarité
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Sub-tab Segmented Control */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl">
            <button
              type="button"
              onClick={() => setSubTab('students')}
              className={`min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'students'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Base Élèves ({students.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('entryCheck')}
              className={`min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer ${
                subTab === 'entryCheck'
                  ? 'bg-white text-[#0E6B3D] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Contrôle Entrées</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('attendance')}
              className={`min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'attendance'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Présences & Absences
            </button>
          </div>

          <button
            type="button"
            onClick={openPresImageModal}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-emerald-700/30 bg-emerald-50/80 hover:bg-emerald-100 text-xs font-semibold text-[#0E6B3D] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>Image présentation</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setPurgeDay(attendanceDate);
              setPurgeMonth(attendanceDate.slice(0, 7));
              setPurgeYear(attendanceDate.slice(0, 4));
              setPurgeStart(attendanceDate);
              setPurgeEnd(attendanceDate);
              setPurgeOpen(true);
            }}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-red-200 bg-red-50/70 hover:bg-red-100 text-xs font-semibold text-red-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Purger scans</span>
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Déconnexion</span>
          </button>
        </div>
      </div>

      {banner && (
        <div
          role="status"
          className={`rounded-2xl p-4 text-sm font-medium flex items-center justify-between gap-3 border ${
            banner.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer"
            aria-label="Fermer le message"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {subTab === 'students' ? (
        <>
          {/* Admin Action Toolbar: Add + PDF + Excel Upload + Excel Template */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={openCreateModal}
                className="min-h-[44px] px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Ajouter un élève</span>
              </button>

              {/* Reusable PDF Download Button */}
              <button
                type="button"
                onClick={() => exportStudentsPdf(filteredStudents, settings, lastScanLabelByStudent)}
                className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0E6B3D] hover:bg-emerald-900 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileText className="w-4 h-4" />
                <span>Télécharger PDF</span>
              </button>

              {/* Printable QR Cards PDF */}
              <button
                type="button"
                onClick={() => void exportAccessCardsPdf(filteredStudents, settings)}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-emerald-700/30 bg-emerald-50 hover:bg-emerald-100 text-emerald-950 text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <CreditCard className="w-4 h-4" />
                <span>Cartes QR PDF</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {/* Bulk Photos Upload Button */}
              <button
                type="button"
                onClick={() => setPhotoModalOpen(true)}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-emerald-700/30 bg-white hover:bg-emerald-50 text-[#0E6B3D] text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ImagePlus className="w-4 h-4 text-[#0E6B3D]" />
                <span>Importer photos (PC)</span>
              </button>

              {/* Upload Excel Button */}
              <label className="min-h-[44px] px-4 py-2.5 rounded-xl border border-orange-300 bg-orange-50 hover:bg-orange-100 text-orange-950 text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer">
                <Upload className="w-4 h-4 text-orange-600" />
                <span>Téléverser Excel (.xlsx)</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleExcelFileSelected}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                onClick={() => downloadExcelTemplate(students)}
                className="min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4 text-[#0E6B3D]" />
                <span>Modèle Excel</span>
              </button>
            </div>
          </div>

          {/* Search & Filters */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-6 relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Rechercher par nom, prénom, matricule ou classe..."
                className="w-full min-h-[44px] pl-10 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>

            <div className="md:col-span-3">
              <select
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value)}
                aria-label="Filtrer par classe"
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-orange-500"
              >
                <option value="all">Toutes les classes</option>
                {classList.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | TuitionStatus)}
                aria-label="Filtrer par statut scolarité"
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-orange-500"
              >
                <option value="all">Tous statuts scolarité</option>
                <option value="paye">Scolarité Payée</option>
                <option value="partiel">Paiement Partiel</option>
                <option value="impaye">Scolarité Impayée</option>
              </select>
            </div>
          </div>

          {/* Student Table / Mobile Cards */}
          <div className="rounded-3xl border border-slate-200 bg-white overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-sm text-slate-500">Chargement de la base élèves...</div>
            ) : filteredStudents.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Aucun élève ne correspond à votre recherche.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3.5 px-4">Élève / Étudiant</th>
                      <th className="py-3.5 px-4">Matricule</th>
                      <th className="py-3.5 px-4">Classe</th>
                      <th className="py-3.5 px-4 text-right">Payé / Total</th>
                      <th className="py-3.5 px-4">Scolarité</th>
                      <th className="py-3.5 px-4">Date &amp; Heure Scan</th>
                      <th className="py-3.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredStudents.map((s) => {
                      const studentScans = scansByStudent.get(s.id) || [];
                      const latestScan = studentScans[0];
                      return (
                      <tr key={s.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-3">
                            <StudentAvatar src={s.photoUrl} name={`${s.prenom} ${s.nom}`} size="sm" />
                            <div>
                              <p className="font-bold text-slate-900">
                                {s.prenom} {s.nom}
                              </p>
                              <p className="text-xs text-slate-500 tabular-nums">
                                {s.telephoneParent || 'Sans contact parent'}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs font-semibold text-slate-700 tabular-nums whitespace-nowrap">
                          {s.matricule}
                        </td>
                        <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">{s.classe}</td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          <span className="font-bold text-slate-900">
                            {s.montantPaye.toLocaleString('fr-FR')}
                          </span>
                          <span className="text-slate-400">
                            {' '}
                            / {s.montantTotal.toLocaleString('fr-FR')} {settings.currency}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          {s.scolariteStatut === 'paye' ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0E6B3D]">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Payé
                            </span>
                          ) : s.scolariteStatut === 'partiel' ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-orange-600">
                              <CalendarCheck className="w-3.5 h-3.5" />
                              Partiel
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-red-700">
                              <UserX className="w-3.5 h-3.5" />
                              Impayé
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          {latestScan ? (
                            <button
                              type="button"
                              onClick={() => setHistoryStudent(s)}
                              className="text-left group cursor-pointer"
                              title="Voir l'historique complet des scans"
                            >
                              <p className="text-xs font-mono font-semibold text-slate-800 group-hover:text-orange-600 tabular-nums inline-flex items-center gap-1">
                                <Clock className="w-3 h-3 text-[#0E6B3D] shrink-0" />
                                <span>{formatScanRecordDateTime(latestScan)}</span>
                              </p>
                              <p className="text-[11px] text-slate-500 group-hover:text-orange-600">
                                {studentScans.length} scan{studentScans.length > 1 ? 's' : ''} · Voir tout
                              </p>
                            </button>
                          ) : (
                            <span className="text-xs text-slate-400">Aucun scan</span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setQrModalStudent(s)}
                              title="Afficher la carte QR"
                              className="min-w-[38px] min-h-[38px] rounded-lg border border-slate-200 hover:bg-emerald-50 hover:text-[#0E6B3D] flex items-center justify-center text-slate-600 cursor-pointer"
                              aria-label={`Carte QR de ${s.prenom} ${s.nom}`}
                            >
                              <QrCode className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(s)}
                              title="Modifier"
                              className="min-w-[38px] min-h-[38px] rounded-lg border border-slate-200 hover:bg-orange-50 hover:text-orange-600 flex items-center justify-center text-slate-600 cursor-pointer"
                              aria-label={`Modifier ${s.prenom} ${s.nom}`}
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteStudent(s)}
                              title="Supprimer"
                              className="min-w-[38px] min-h-[38px] rounded-lg border border-slate-200 hover:bg-red-50 hover:text-red-600 flex items-center justify-center text-slate-600 cursor-pointer"
                              aria-label={`Supprimer ${s.prenom} ${s.nom}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : subTab === 'entryCheck' ? (
        /* Entry Status Verification Tab (By Hour / Day / Month + Name Search Button) */
        <div className="space-y-6">
          <div className="rounded-3xl border border-slate-200 bg-white p-5 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Vérifier le statut d’entrée par heure, jour ou mois
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Contrôlez rapidement si un élève est entré durant un créneau horaire, une journée ou un mois complet.
                </p>
              </div>

              {/* Granularity Selector */}
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl self-start">
                {(
                  [
                    {id: 'hour', label: 'Par Heure'},
                    {id: 'day', label: 'Par Jour'},
                    {id: 'month', label: 'Par Mois'},
                  ] as const
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setEntryScope(mode.id)}
                    className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      entryScope === mode.id
                        ? 'bg-[#0E6B3D] text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Search by Name + Period Pickers + Filters */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setEntrySearchSubmitted(entrySearchInput.trim());
                void fetchEntryCheck(entrySearchInput.trim());
              }}
              className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end"
            >
              <div className="lg:col-span-5">
                <label
                  htmlFor="entry-search-name"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Rechercher par nom et prénoms (ou matricule)
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="entry-search-name"
                      type="text"
                      value={entrySearchInput}
                      onChange={(e) => setEntrySearchInput(e.target.value)}
                      placeholder="Ex : Kouassi Yannick..."
                      className="w-full min-h-[44px] pl-10 pr-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <button
                    type="submit"
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Search className="w-4 h-4" />
                    <span>Rechercher</span>
                  </button>
                  {(entrySearchSubmitted || entrySearchInput) && (
                    <button
                      type="button"
                      onClick={() => {
                        setEntrySearchInput('');
                        setEntrySearchSubmitted('');
                        void fetchEntryCheck('');
                      }}
                      title="Réinitialiser la recherche"
                      className="min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                    >
                      Tout
                    </button>
                  )}
                </div>
              </div>

              {entryScope === 'hour' && (
                <>
                  <div className="lg:col-span-2">
                    <label
                      htmlFor="entry-hour-date"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Date
                    </label>
                    <input
                      id="entry-hour-date"
                      type="date"
                      value={entryDate}
                      onChange={(e) => setEntryDate(e.target.value)}
                      className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                    />
                  </div>
                  <div className="lg:col-span-2">
                    <label
                      htmlFor="entry-hour-slot"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Créneau horaire
                    </label>
                    <select
                      id="entry-hour-slot"
                      value={entryHour}
                      onChange={(e) => setEntryHour(Number(e.target.value))}
                      className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm font-mono tabular-nums"
                    >
                      {Array.from({length: 24}, (_, h) => {
                        const hh = String(h).padStart(2, '0');
                        return (
                          <option key={h} value={h}>
                            {hh}h00 – {hh}h59
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </>
              )}

              {entryScope === 'day' && (
                <div className="lg:col-span-4">
                  <label
                    htmlFor="entry-day-date"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Jour sélectionné
                  </label>
                  <input
                    id="entry-day-date"
                    type="date"
                    value={entryDate}
                    onChange={(e) => setEntryDate(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
              )}

              {entryScope === 'month' && (
                <div className="lg:col-span-4">
                  <label
                    htmlFor="entry-month-val"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Mois sélectionné
                  </label>
                  <input
                    id="entry-month-val"
                    type="month"
                    value={entryMonth}
                    onChange={(e) => setEntryMonth(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
              )}

              <div className="lg:col-span-3 grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="entry-class-filter"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Classe
                  </label>
                  <select
                    id="entry-class-filter"
                    value={entryClassFilter}
                    onChange={(e) => setEntryClassFilter(e.target.value)}
                    className="w-full min-h-[44px] px-2.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-800"
                  >
                    <option value="all">Toutes</option>
                    {classList.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="entry-status-filter"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Statut d’entrée
                  </label>
                  <select
                    id="entry-status-filter"
                    value={entryStatusFilter}
                    onChange={(e) =>
                      setEntryStatusFilter(e.target.value as 'all' | EntryPresenceStatus)
                    }
                    className="w-full min-h-[44px] px-2.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-800"
                  >
                    <option value="all">Tous</option>
                    <option value="entered">Entré(e)s</option>
                    <option value="not_entered">Non entré(e)s</option>
                    <option value="justified">Justifié(e)s</option>
                  </select>
                </div>
              </div>
            </form>

            {/* Period Summary Strip */}
            {entryCheckData && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
                <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
                  <p className="text-[11px] font-semibold text-slate-500">
                    Période ({entryCheckData.periodLabel})
                  </p>
                  <p className="text-lg font-display font-extrabold text-slate-900 tabular-nums mt-0.5">
                    {entryCheckData.summary.total} élève{entryCheckData.summary.total > 1 ? 's' : ''}
                  </p>
                </div>
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
                  <p className="text-[11px] font-semibold text-[#0E6B3D]">Entré(e)s</p>
                  <p className="text-lg font-display font-extrabold text-[#0E6B3D] tabular-nums mt-0.5">
                    {entryCheckData.summary.entered}
                  </p>
                </div>
                <div className="rounded-2xl border border-red-200 bg-red-50/70 px-4 py-3">
                  <p className="text-[11px] font-semibold text-red-700">Non entré(e)s</p>
                  <p className="text-lg font-display font-extrabold text-red-700 tabular-nums mt-0.5">
                    {entryCheckData.summary.notEntered}
                  </p>
                </div>
                <div className="rounded-2xl border border-orange-200 bg-orange-50/70 px-4 py-3">
                  <p className="text-[11px] font-semibold text-orange-700">Justifié(e)s</p>
                  <p className="text-lg font-display font-extrabold text-orange-700 tabular-nums mt-0.5">
                    {entryCheckData.summary.justified}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Entry Check Results Table */}
          <div className="rounded-3xl border border-slate-200 bg-white overflow-hidden">
            {loadingEntryCheck ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Vérification du statut d’entrée en cours...
              </div>
            ) : !entryCheckData ||
              entryCheckData.rows.filter((r) => {
                if (entryClassFilter !== 'all' && r.student.classe !== entryClassFilter) return false;
                if (entryStatusFilter !== 'all' && r.entryStatus !== entryStatusFilter) return false;
                return true;
              }).length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Aucun élève trouvé pour cette recherche sur la période sélectionnée.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3.5 px-4">Élève / Étudiant</th>
                      <th className="py-3.5 px-4">Classe</th>
                      <th className="py-3.5 px-4">Statut d’entrée</th>
                      <th className="py-3.5 px-4">Scolarité</th>
                      <th className="py-3.5 px-4">Passages &amp; Horaires</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {entryCheckData.rows
                      .filter((r) => {
                        if (entryClassFilter !== 'all' && r.student.classe !== entryClassFilter) {
                          return false;
                        }
                        if (entryStatusFilter !== 'all' && r.entryStatus !== entryStatusFilter) {
                          return false;
                        }
                        return true;
                      })
                      .map((row) => {
                        const {student, entryStatus, entryCount, distinctDays, latestLog} = row;
                        return (
                          <tr key={student.id} className="hover:bg-slate-50/70 transition-colors">
                            <td className="py-3.5 px-4">
                              <div className="flex items-center gap-3">
                                <StudentAvatar
                                  src={student.photoUrl}
                                  name={`${student.prenom} ${student.nom}`}
                                  size="sm"
                                />
                                <div>
                                  <p className="font-bold text-slate-900">
                                    {student.prenom} {student.nom}
                                  </p>
                                  <p className="text-xs font-mono text-slate-500 tabular-nums">
                                    {student.matricule}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                              {student.classe}
                            </td>
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              {entryStatus === 'entered' ? (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-bold text-[#0E6B3D]">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Entré(e)
                                </span>
                              ) : entryStatus === 'justified' ? (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-orange-50 border border-orange-200 text-xs font-bold text-orange-700">
                                  <CalendarCheck className="w-3.5 h-3.5" />
                                  Justifié(e)
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-50 border border-red-200 text-xs font-bold text-red-700">
                                  <UserX className="w-3.5 h-3.5" />
                                  Non entré(e)
                                </span>
                              )}
                            </td>
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <span
                                className={`text-xs font-bold ${
                                  student.scolariteStatut === 'paye'
                                    ? 'text-[#0E6B3D]'
                                    : student.scolariteStatut === 'partiel'
                                      ? 'text-orange-600'
                                      : 'text-red-700'
                                }`}
                              >
                                {student.scolariteStatut === 'paye'
                                  ? 'Payée'
                                  : student.scolariteStatut === 'partiel'
                                    ? 'Partielle'
                                    : 'Impayée'}
                              </span>
                            </td>
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              {latestLog ? (
                                <button
                                  type="button"
                                  onClick={() => setEntryDetailRow(row)}
                                  className="text-left group cursor-pointer"
                                >
                                  <p className="text-xs font-mono font-semibold text-slate-800 group-hover:text-orange-600 tabular-nums inline-flex items-center gap-1">
                                    <Clock className="w-3 h-3 text-[#0E6B3D]" />
                                    <span>
                                      {latestLog.scannedAtLabel ||
                                        `${new Date(latestLog.timestamp).toLocaleDateString('fr-FR')} à ${new Date(
                                          latestLog.timestamp,
                                        ).toLocaleTimeString('fr-FR', {
                                          hour: '2-digit',
                                          minute: '2-digit',
                                          second: '2-digit',
                                        })}`}
                                    </span>
                                  </p>
                                  <p className="text-[11px] text-slate-500 group-hover:text-orange-600">
                                    {entryCount} entrée{entryCount > 1 ? 's' : ''}
                                    {entryScope === 'month' && distinctDays > 0
                                      ? ` · ${distinctDays} jour${distinctDays > 1 ? 's' : ''}`
                                      : ''}{' '}
                                    · Voir détails
                                  </p>
                                </button>
                              ) : (
                                <span className="text-xs text-slate-400">Aucune entrée enregistrée</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Attendance & Absences Tab */
        <div className="space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <label htmlFor="attendance-date" className="text-sm font-semibold text-slate-800">
                Date d’appel :
              </label>
              <input
                id="attendance-date"
                type="date"
                value={attendanceDate}
                onChange={(e) => setAttendanceDate(e.target.value)}
                className="min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs font-bold tabular-nums">
              <span className="text-[#0E6B3D]">Présents : {attendanceSummary.present}</span>
              <span className="text-red-700">Absents : {attendanceSummary.absent}</span>
              <span className="text-orange-600">Justifiés : {attendanceSummary.justifie}</span>
              <button
                type="button"
                onClick={() => {
                  setPurgeDay(attendanceDate);
                  setPurgeMonth(attendanceDate.slice(0, 7));
                  setPurgeYear(attendanceDate.slice(0, 4));
                  setPurgeStart(attendanceDate);
                  setPurgeEnd(attendanceDate);
                  setPurgeOpen(true);
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Supprimer des scans (période)</span>
              </button>
            </div>
          </div>

          <div className="rounded-3xl border border-slate-200 bg-white overflow-hidden">
            {loadingAttendance ? (
              <div className="p-8 text-center text-sm text-slate-500">Chargement des présences...</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3.5 px-4">Élève / Étudiant</th>
                      <th className="py-3.5 px-4">Classe</th>
                      <th className="py-3.5 px-4">Dernier pointage</th>
                      <th className="py-3.5 px-4">Statut du jour</th>
                      <th className="py-3.5 px-4 text-right">Modifier appel</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {attendanceSnapshot.map(({student, status, latestLog}) => (
                      <tr key={student.id}>
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-3">
                            <StudentAvatar
                              src={student.photoUrl}
                              name={`${student.prenom} ${student.nom}`}
                              size="sm"
                            />
                            <div>
                              <p className="font-bold text-slate-900">
                                {student.prenom} {student.nom}
                              </p>
                              <p className="text-xs font-mono text-slate-500">{student.matricule}</p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-slate-700">{student.classe}</td>
                        <td className="py-3.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {latestLog
                            ? latestLog.scannedAtLabel ||
                              `${new Date(latestLog.timestamp).toLocaleDateString('fr-FR')} à ${new Date(
                                latestLog.timestamp,
                              ).toLocaleTimeString('fr-FR', {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })}`
                            : 'Non scanné'}
                        </td>
                        <td className="py-3.5 px-4">
                          {status === 'present' ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0E6B3D]">
                              <UserCheck className="w-3.5 h-3.5" />
                              Présent
                            </span>
                          ) : status === 'justifie' ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-orange-600">
                              <CalendarCheck className="w-3.5 h-3.5" />
                              Justifié
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-red-700">
                              <UserX className="w-3.5 h-3.5" />
                              Absent
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleMarkAttendance(student.id, 'present')}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                status === 'present'
                                  ? 'bg-[#0E6B3D] text-white'
                                  : 'border border-slate-200 text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Présent
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleMarkAttendance(student.id, 'justifie')}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                status === 'justifie'
                                  ? 'bg-orange-600 text-white'
                                  : 'border border-slate-200 text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Justifié
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleMarkAttendance(student.id, 'absent')}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                status === 'absent'
                                  ? 'bg-red-700 text-white'
                                  : 'border border-slate-200 text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Absent
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {attendanceLogs.length > 0 && (
            <div className="rounded-3xl border border-slate-200 bg-white p-6">
              <h3 className="text-sm font-bold text-slate-900 mb-3">
                Journal chronologique du {attendanceDate} ({attendanceLogs.length} événements)
              </h3>
              <ul className="divide-y divide-slate-100 text-xs">
                {attendanceLogs.slice(0, 20).map((l) => (
                  <li key={l.id} className="py-2.5 flex items-center justify-between gap-3">
                    <span className="font-semibold text-slate-800">
                      {l.nomComplet} ({l.matricule}) — {l.classe}
                    </span>
                    <span className="font-mono text-slate-600 tabular-nums whitespace-nowrap">
                      {l.scannedAtLabel ||
                        `${new Date(l.timestamp).toLocaleDateString('fr-FR')} à ${new Date(
                          l.timestamp,
                        ).toLocaleTimeString('fr-FR')}`}{' '}
                      · {l.source === 'manual_admin' ? 'Appel Admin' : 'Scan QR'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Add/Edit Student Modal */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 bg-[#0E6B3D] text-white flex items-center justify-between">
              <h2 className="text-base font-bold">
                {editingStudent ? 'Modifier la fiche élève' : 'Nouvel élève / étudiant'}
              </h2>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="p-2 rounded-lg hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveStudent} className="p-6 space-y-4">
              <div className="flex items-center gap-4">
                <StudentAvatar
                  src={formState.photoUrl}
                  name={`${formState.prenom || 'E'} ${formState.nom || 'D'}`}
                  size="lg"
                />
                <label className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800 cursor-pointer inline-flex items-center gap-2">
                  <Upload className="w-4 h-4 text-orange-600" />
                  <span>Choisir une photo</span>
                  <input type="file" accept="image/*" onChange={handlePhotoUpload} className="hidden" />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Matricule *</label>
                  <input
                    required
                    value={formState.matricule}
                    onChange={(e) => setFormState((p) => ({...p, matricule: e.target.value}))}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Classe / Filière *</label>
                  <input
                    required
                    value={formState.classe}
                    onChange={(e) => setFormState((p) => ({...p, classe: e.target.value}))}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nom *</label>
                  <input
                    required
                    value={formState.nom}
                    onChange={(e) => setFormState((p) => ({...p, nom: e.target.value}))}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Prénom *</label>
                  <input
                    required
                    value={formState.prenom}
                    onChange={(e) => setFormState((p) => ({...p, prenom: e.target.value}))}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Date de naissance</label>
                  <input
                    type="date"
                    value={formState.dateNaissance}
                    onChange={(e) => setFormState((p) => ({...p, dateNaissance: e.target.value}))}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Téléphone Parent</label>
                  <input
                    value={formState.telephoneParent}
                    onChange={(e) => setFormState((p) => ({...p, telephoneParent: e.target.value}))}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Total Scolarité ({settings.currency})
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={formState.montantTotal}
                    onChange={(e) => setFormState((p) => ({...p, montantTotal: e.target.value}))}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Montant Payé ({settings.currency})
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={formState.montantPaye}
                    onChange={(e) => setFormState((p) => ({...p, montantPaye: e.target.value}))}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingStudent}
                  className="flex-1 min-h-[44px] rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  {savingStudent ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Excel Import Preview Modal */}
      {excelRows && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 bg-orange-600 text-white flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold">Confirmer l’importation Excel</h2>
                <p className="text-xs text-white/85">{excelFileName}</p>
              </div>
              <button
                type="button"
                onClick={() => setExcelRows(null)}
                className="p-2 rounded-lg hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-sm text-slate-700">
                <strong>{excelRows.length} élève(s)</strong> détecté(s). Les matricules existants seront mis
                à jour et les nouveaux seront créés dans la base de données.
              </p>

              <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                    <tr>
                      <th className="py-2 px-3">Matricule</th>
                      <th className="py-2 px-3">Nom & Prénom</th>
                      <th className="py-2 px-3">Classe</th>
                      <th className="py-2 px-3 text-right">Payé / Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {excelRows.slice(0, 15).map((r, i) => (
                      <tr key={`${r.matricule}-${i}`}>
                        <td className="py-2 px-3 font-mono">{r.matricule}</td>
                        <td className="py-2 px-3">
                          {r.prenom} {r.nom}
                        </td>
                        <td className="py-2 px-3">{r.classe}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {r.montantPaye.toLocaleString('fr-FR')} / {r.montantTotal.toLocaleString('fr-FR')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setExcelRows(null)}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={importingExcel}
                  onClick={() => void confirmExcelImport()}
                  className="flex-1 min-h-[44px] rounded-xl bg-[#0E6B3D] hover:bg-emerald-900 text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  {importingExcel ? 'Mise à jour...' : 'Actualiser la base'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Individual Student QR Access Card Modal */}
      {qrModalStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-[#0E6B3D] text-white flex items-center justify-between">
              <div>
                <p className="text-xs text-emerald-100">{settings.schoolName}</p>
                <h2 className="text-sm font-bold">Carte d’Accès Élève EDUKA</h2>
              </div>
              <button
                type="button"
                onClick={() => setQrModalStudent(null)}
                className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="h-1.5 bg-orange-600" />

            <div className="p-6 text-center space-y-4">
              <div className="flex items-center justify-center gap-3 text-left">
                <StudentAvatar
                  src={qrModalStudent.photoUrl}
                  name={`${qrModalStudent.prenom} ${qrModalStudent.nom}`}
                  size="lg"
                />
                <div>
                  <p className="text-base font-bold text-slate-900">
                    {qrModalStudent.prenom} {qrModalStudent.nom}
                  </p>
                  <p className="text-xs text-slate-600">{qrModalStudent.classe}</p>
                  <p className="text-xs font-mono font-bold text-orange-600 mt-0.5">
                    {qrModalStudent.matricule}
                  </p>
                </div>
              </div>

              {qrModalDataUrl && (
                <img
                  src={qrModalDataUrl}
                  alt={`QR ${qrModalStudent.matricule}`}
                  className="w-48 h-48 mx-auto rounded-2xl border border-slate-200 p-2 bg-white"
                />
              )}

              {qrModalDataUrl && (
                <a
                  href={qrModalDataUrl}
                  download={`carte-qr-${qrModalStudent.matricule}.png`}
                  className="w-full min-h-[44px] rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  <span>Télécharger le QR (PNG)</span>
                </a>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Purge Scans by Period Modal */}
      {purgeOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-md rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 bg-orange-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Trash2 className="w-5 h-5" />
                <div>
                  <h2 className="text-base font-bold leading-tight">Supprimer les scans par période</h2>
                  <p className="text-xs text-white/85">Nettoyage ciblé du journal des scans</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPurgeOpen(false)}
                className="p-2 rounded-lg hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5">
              <div>
                <p className="text-xs font-semibold text-slate-700 mb-2">Granularité de la période :</p>
                <div className="grid grid-cols-4 gap-1.5 p-1 bg-slate-100 rounded-xl">
                  {(
                    [
                      {id: 'day', label: 'Jour'},
                      {id: 'month', label: 'Mois'},
                      {id: 'year', label: 'Année'},
                      {id: 'range', label: 'Plage'},
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setPurgeScope(item.id)}
                      className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        purgeScope === item.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {purgeScope === 'day' && (
                <div>
                  <label htmlFor="purge-day" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Sélectionner le jour à supprimer
                  </label>
                  <input
                    id="purge-day"
                    type="date"
                    value={purgeDay}
                    onChange={(e) => setPurgeDay(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
              )}

              {purgeScope === 'month' && (
                <div>
                  <label htmlFor="purge-month" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Sélectionner le mois (AAAA-MM)
                  </label>
                  <input
                    id="purge-month"
                    type="month"
                    value={purgeMonth}
                    onChange={(e) => setPurgeMonth(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
              )}

              {purgeScope === 'year' && (
                <div>
                  <label htmlFor="purge-year" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Saisir l’année (ex : {new Date().getFullYear()})
                  </label>
                  <input
                    id="purge-year"
                    type="number"
                    min={2020}
                    max={2100}
                    value={purgeYear}
                    onChange={(e) => setPurgeYear(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
              )}

              {purgeScope === 'range' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="purge-start" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Du
                    </label>
                    <input
                      id="purge-start"
                      type="date"
                      value={purgeStart}
                      onChange={(e) => setPurgeStart(e.target.value)}
                      className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="purge-end" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Au
                    </label>
                    <input
                      id="purge-end"
                      type="date"
                      value={purgeEnd}
                      onChange={(e) => setPurgeEnd(e.target.value)}
                      className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums"
                    />
                  </div>
                </div>
              )}

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs">
                {countingPurge ? (
                  <p className="text-slate-600 font-medium">Comptage des scans sur cette période...</p>
                ) : purgeCount === null ? (
                  <p className="text-orange-700 font-medium">
                    Vérifiez la période sélectionnée pour afficher le nombre de scans.
                  </p>
                ) : purgeCount === 0 ? (
                  <p className="text-slate-600 font-medium">
                    Aucun scan ou pointage enregistré sur cette période.
                  </p>
                ) : (
                  <p className="text-red-800 font-bold">
                    {purgeCount} scan{purgeCount > 1 ? 's' : ''} / pointage{purgeCount > 1 ? 's' : ''} trouvé
                    {purgeCount > 1 ? 's' : ''} et prêt{purgeCount > 1 ? 's' : ''} à être supprimé
                    {purgeCount > 1 ? 's' : ''}.
                  </p>
                )}
              </div>

              {purgeError && (
                <p role="alert" className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                  {purgeError}
                </p>
              )}

              {purgeConfirmStep && (purgeCount ?? 0) > 0 && (
                <div className="rounded-xl bg-red-50 border border-red-200 p-3.5 text-xs text-red-900 font-semibold">
                  Action irréversible : confirmez-vous la suppression définitive de ces {purgeCount} scan
                  {(purgeCount ?? 0) > 1 ? 's' : ''} ?
                </div>
              )}

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setPurgeOpen(false);
                    setPurgeConfirmStep(false);
                  }}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                {!purgeConfirmStep ? (
                  <button
                    type="button"
                    disabled={countingPurge || !purgeCount}
                    onClick={() => setPurgeConfirmStep(true)}
                    className="flex-1 min-h-[44px] rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold cursor-pointer disabled:opacity-45"
                  >
                    Supprimer ({purgeCount ?? 0})
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={purgingScans}
                    onClick={() => void handleConfirmPurgeScans()}
                    className="flex-1 min-h-[44px] rounded-xl bg-red-700 hover:bg-red-800 text-white text-sm font-bold cursor-pointer disabled:opacity-50"
                  >
                    {purgingScans ? 'Suppression...' : 'Confirmer la suppression'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Student Scan History Modal */}
      {historyStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 bg-[#0E6B3D] text-white flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <StudentAvatar
                  src={historyStudent.photoUrl}
                  name={`${historyStudent.prenom} ${historyStudent.nom}`}
                  size="sm"
                />
                <div className="min-w-0">
                  <h2 className="text-sm font-bold truncate">
                    Historique des scans — {historyStudent.prenom} {historyStudent.nom}
                  </h2>
                  <p className="text-xs text-emerald-100 font-mono">
                    {historyStudent.matricule} · {historyStudent.classe}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHistoryStudent(null)}
                className="p-2 rounded-lg hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 max-h-[65vh] overflow-y-auto">
              {(scansByStudent.get(historyStudent.id) || []).length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-6">
                  Aucun scan enregistré pour cet élève.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {(scansByStudent.get(historyStudent.id) || []).map((rec) => (
                    <li key={rec.id} className="py-3 flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2 font-mono font-semibold text-slate-800 tabular-nums">
                        <Clock className="w-3.5 h-3.5 text-[#0E6B3D] shrink-0" />
                        <span>{formatScanRecordDateTime(rec)}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`font-bold ${
                            rec.beepType === 'paid' ? 'text-[#0E6B3D]' : 'text-orange-600'
                          }`}
                        >
                          {rec.beepType === 'paid' ? 'Scolarité OK' : 'Alerte / Impayé'}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="text-slate-500">
                          {rec.source === 'manual_admin'
                            ? 'Appel Admin'
                            : rec.source === 'qr_image'
                              ? 'Image QR'
                              : 'Caméra QR'}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Bulk Student Photos Upload Modal */}
      {photoModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 bg-[#0E6B3D] text-white flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                  <ImagePlus className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold leading-tight">
                    Téléverser les photos des élèves depuis un ordinateur
                  </h2>
                  <p className="text-xs text-emerald-100">
                    Association automatique par matricule, nom/prénoms/date de naissance ou autre identifiant
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPhotoModalOpen(false)}
                className="p-2 rounded-lg hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5">
              {/* Matching Rule Selector + File Pickers */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                <div className="md:col-span-7">
                  <label
                    htmlFor="photo-match-strategy"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Critère d’association des fichiers photos :
                  </label>
                  <select
                    id="photo-match-strategy"
                    value={photoStrategy}
                    onChange={(e) => handleBulkPhotoStrategyChange(e.target.value as PhotoMatchStrategy)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  >
                    {PHOTO_MATCH_STRATEGY_LABELS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    {PHOTO_MATCH_STRATEGY_LABELS.find((o) => o.value === photoStrategy)?.hint}
                  </p>
                </div>

                <div className="md:col-span-5 flex flex-wrap gap-2">
                  <label className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer">
                    <Upload className="w-4 h-4 shrink-0" />
                    <span>Choisir des photos</span>
                    <input
                      type="file"
                      multiple
                      accept="image/*"
                      onChange={handleBulkPhotoFilesSelected}
                      className="hidden"
                    />
                  </label>
                  {photoQueue.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setPhotoQueue([])}
                      className="min-h-[44px] px-3 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Vider
                    </button>
                  )}
                </div>
              </div>

              {/* Dropzone / Preview List */}
              {photoQueue.length === 0 ? (
                <label
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (e.dataTransfer.files?.length) {
                      void processBulkPhotoFiles(e.dataTransfer.files);
                    }
                  }}
                  className="block rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/70 hover:border-orange-400 hover:bg-orange-50/40 transition-colors p-8 text-center cursor-pointer"
                >
                  <ImagePlus className="w-10 h-10 text-orange-500 mx-auto mb-2.5" />
                  <p className="text-sm font-bold text-slate-800">
                    Cliquez ou glissez-déposez plusieurs photos d’élèves ici
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                    Nommez vos fichiers selon le <strong>matricule</strong> (ex :{' '}
                    <span className="font-mono">EDU-2026-001.jpg</span>), le{' '}
                    <strong>nom, prénom et date de naissance</strong> (ex :{' '}
                    <span className="font-mono">KOUASSI_Yannick_2008-04-12.jpg</span>) ou le{' '}
                    <strong>téléphone / identifiant</strong>.
                  </p>
                  <input
                    type="file"
                    multiple
                    accept="image/*"
                    onChange={handleBulkPhotoFilesSelected}
                    className="hidden"
                  />
                </label>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-700">
                      {photoQueue.length} image{photoQueue.length > 1 ? 's' : ''} chargée
                      {photoQueue.length > 1 ? 's' : ''} ·{' '}
                      <strong className="text-[#0E6B3D]">
                        {photoQueue.filter((i) => i.studentId).length} associée
                        {photoQueue.filter((i) => i.studentId).length > 1 ? 's' : ''}
                      </strong>
                    </span>
                    {processingPhotos && (
                      <span className="text-orange-600 font-semibold">Traitement des images...</span>
                    )}
                  </div>

                  <div className="max-h-72 overflow-y-auto rounded-2xl border border-slate-200 divide-y divide-slate-100">
                    {photoQueue.map((item) => (
                      <div
                        key={item.id}
                        className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <img
                            src={item.photoUrl}
                            alt={item.fileName}
                            className="w-12 h-12 rounded-xl object-cover border border-slate-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-mono font-semibold text-slate-800 truncate">
                              {item.fileName}
                            </p>
                            <p
                              className={`text-[11px] font-semibold mt-0.5 ${
                                item.studentId ? 'text-[#0E6B3D]' : 'text-orange-600'
                              }`}
                            >
                              {item.studentId
                                ? `Associé via : ${item.matchedBy}`
                                : `${item.matchedBy} — choisissez manuellement`}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 sm:w-72">
                          <select
                            value={item.studentId || ''}
                            onChange={(e) => {
                              const val = e.target.value || null;
                              setPhotoQueue((prev) =>
                                prev.map((q) =>
                                  q.id === item.id
                                    ? {
                                        ...q,
                                        studentId: val,
                                        matchedBy: val ? 'Sélection manuelle' : 'Ignoré',
                                        manualOverride: true,
                                      }
                                    : q,
                                ),
                              );
                            }}
                            aria-label={`Élève associé à ${item.fileName}`}
                            className="flex-1 min-h-[38px] px-2.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                          >
                            <option value="">-- Ne pas associer --</option>
                            {students.map((st) => (
                              <option key={st.id} value={st.id}>
                                {st.matricule} · {st.prenom} {st.nom}
                                {st.dateNaissance ? ` (${st.dateNaissance})` : ''}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() =>
                              setPhotoQueue((prev) => prev.filter((q) => q.id !== item.id))
                            }
                            className="p-2 rounded-lg border border-slate-200 text-slate-500 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                            aria-label={`Retirer ${item.fileName}`}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setPhotoModalOpen(false)}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={
                    savingBulkPhotos ||
                    processingPhotos ||
                    photoQueue.filter((i) => i.studentId).length === 0
                  }
                  onClick={() => void confirmBulkPhotoUpload()}
                  className="flex-1 min-h-[44px] rounded-xl bg-[#0E6B3D] hover:bg-emerald-900 text-white text-sm font-semibold cursor-pointer disabled:opacity-45"
                >
                  {savingBulkPhotos
                    ? 'Enregistrement...'
                    : `Enregistrer ${photoQueue.filter((i) => i.studentId).length} photo(s)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Entry Check Detail Modal */}
      {entryDetailRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 bg-[#0E6B3D] text-white flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <StudentAvatar
                  src={entryDetailRow.student.photoUrl}
                  name={`${entryDetailRow.student.prenom} ${entryDetailRow.student.nom}`}
                  size="sm"
                />
                <div className="min-w-0">
                  <h2 className="text-sm font-bold truncate">
                    Passages — {entryDetailRow.student.prenom} {entryDetailRow.student.nom}
                  </h2>
                  <p className="text-xs text-emerald-100 font-mono">
                    {entryCheckData?.periodLabel} · {entryDetailRow.student.matricule}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEntryDetailRow(null)}
                className="p-2 rounded-lg hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 max-h-[65vh] overflow-y-auto">
              {entryDetailRow.logs.length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-6">
                  Aucune entrée enregistrée sur cette période.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {entryDetailRow.logs.map((l) => (
                    <li key={l.id} className="py-3 flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2 font-mono font-semibold text-slate-800 tabular-nums">
                        <Clock className="w-3.5 h-3.5 text-[#0E6B3D] shrink-0" />
                        <span>
                          {l.scannedAtLabel ||
                            `${new Date(l.timestamp).toLocaleDateString('fr-FR')} à ${new Date(
                              l.timestamp,
                            ).toLocaleTimeString('fr-FR', {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}`}
                        </span>
                      </div>
                      <span
                        className={`font-bold ${
                          l.status === 'present'
                            ? 'text-[#0E6B3D]'
                            : l.status === 'justifie'
                              ? 'text-orange-600'
                              : 'text-red-700'
                        }`}
                      >
                        {l.status === 'present'
                          ? 'Entré(e)'
                          : l.status === 'justifie'
                            ? 'Justifié(e)'
                            : 'Absent(e)'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Presentation Hero Image Modal */}
      {presImageModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pres-image-modal-title"
            className="w-full max-w-xl rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto"
          >
            <div className="px-6 py-4 bg-[#0E6B3D] text-white flex items-center justify-between">
              <div>
                <h2 id="pres-image-modal-title" className="text-base font-bold">
                  Image de la page de présentation
                </h2>
                <p className="text-xs text-emerald-100">
                  Remplacez l’image principale affichée à l’accueil de l’application
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPresImageModalOpen(false)}
                className="p-2 rounded-lg hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5">
              {/* Live Hero Preview */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-700">
                  Aperçu sur la page de présentation
                </p>
                <div className="relative h-56 rounded-2xl overflow-hidden bg-emerald-950 border border-slate-200">
                  <img
                    src={resolvePresentationImageUrl(presImageDraft)}
                    alt="Aperçu de la page de présentation"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-emerald-950/90 via-emerald-950/30 to-transparent flex flex-col justify-end p-4 text-white">
                    <div className="flex items-center gap-2.5">
                      <img
                        src="/assets/aistudio/logo_cc8b6b33.jpg"
                        alt="Logo EDUKA"
                        className="w-9 h-9 rounded-lg object-cover bg-white p-0.5 border border-white/40"
                      />
                      <div>
                        <p className="text-xs font-bold leading-tight">EDUKA Mobile</p>
                        <p className="text-[11px] text-emerald-100">{settings.schoolName}</p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* File Picker / Dropzone */}
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handlePresImageFileSelected(e.dataTransfer.files?.[0]);
                }}
                className="block rounded-2xl border-2 border-dashed border-emerald-300 bg-emerald-50/40 hover:bg-emerald-50 transition-colors p-5 text-center cursor-pointer"
              >
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,.jpg,.jpeg,.png,.webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    void handlePresImageFileSelected(file);
                  }}
                  className="hidden"
                />
                <Upload className="w-6 h-6 text-[#0E6B3D] mx-auto mb-2" />
                <p className="text-sm font-bold text-slate-900">
                  {processingPresImage
                    ? 'Préparation de l’image en cours...'
                    : 'Cliquez ou déposez une image ici'}
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Depuis votre ordinateur ou téléphone (JPG, PNG, WEBP — redimensionnement automatique)
                </p>
              </label>

              {presImageError && (
                <p className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                  {presImageError}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={
                    savingPresImage ||
                    processingPresImage ||
                    presImageDraft === DEFAULT_PRESENTATION_IMAGE
                  }
                  onClick={() => {
                    setPresImageDraft(DEFAULT_PRESENTATION_IMAGE);
                    void savePresentationImage(DEFAULT_PRESENTATION_IMAGE);
                  }}
                  className="min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:opacity-45 cursor-pointer"
                >
                  Image par défaut
                </button>

                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    onClick={() => setPresImageModalOpen(false)}
                    className="min-h-[42px] px-4 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    disabled={savingPresImage || processingPresImage}
                    onClick={() => void savePresentationImage(presImageDraft)}
                    className="min-h-[42px] px-5 rounded-xl bg-[#0E6B3D] hover:bg-emerald-900 text-white text-xs font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    {savingPresImage ? 'Enregistrement...' : 'Enregistrer et appliquer'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
