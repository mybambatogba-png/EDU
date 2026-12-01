import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {generateHighContrastQr} from '../utils/qrEngine';
import {
  CalendarCheck,
  CheckCircle2,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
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
import type {AppSettings, AttendanceLog, AttendanceStatus, Student, TuitionStatus} from '../types';
import {downloadExcelTemplate, parseExcelStudentsFile, type ParsedExcelRow} from '../utils/excelImport';
import {
  loadOfflineStudents,
  offlineBuildAttendanceForDate,
  offlineDeleteStudent,
  offlineImportExcelStudents,
  offlineMarkAttendance,
  offlineSaveStudent,
  saveOfflineStudents,
} from '../utils/offlineStore';
import {exportAccessCardsPdf, exportStudentsPdf} from '../utils/pdfExport';
import {StudentAvatar} from './StudentAvatar';

interface AdminDashboardProps {
  token: string;
  settings: AppSettings;
  onDataChanged: () => void;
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

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  token,
  settings,
  onDataChanged,
  onLogout,
}) => {
  const [subTab, setSubTab] = useState<'students' | 'attendance'>('students');
  const [students, setStudents] = useState<Student[]>([]);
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

  // Attendance tab
  const [attendanceDate, setAttendanceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [attendanceSnapshot, setAttendanceSnapshot] = useState<AttendanceSnapshotRow[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>([]);
  const [loadingAttendance, setLoadingAttendance] = useState(false);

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
        const cached = await loadOfflineStudents();
        setStudents(cached);
        return;
      }
      const res = await fetch('/api/admin/students', {headers: {Authorization: `Bearer ${token}`}});
      const data = await res.json();
      if (res.ok) {
        const list = data.students || [];
        setStudents(list);
        void saveOfflineStudents(list);
      } else {
        setBanner({type: 'err', text: data.error || 'Erreur chargement base élèves.'});
      }
    } catch {
      const cached = await loadOfflineStudents();
      if (cached.length > 0) {
        setStudents(cached);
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

  useEffect(() => {
    void fetchStudents();
  }, [fetchStudents]);

  useEffect(() => {
    if (subTab === 'attendance') {
      void fetchAttendance(attendanceDate);
    }
  }, [subTab, attendanceDate, fetchAttendance]);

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
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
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
                onClick={() => exportStudentsPdf(filteredStudents, settings)}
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
                      <th className="py-3.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredStudents.map((s) => (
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
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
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
                        <td className="py-3.5 px-4 font-mono text-xs text-slate-500 tabular-nums">
                          {latestLog
                            ? new Date(latestLog.timestamp).toLocaleTimeString('fr-FR', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })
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
                    <span className="font-mono text-slate-500 tabular-nums">
                      {new Date(l.timestamp).toLocaleTimeString('fr-FR')} ·{' '}
                      {l.source === 'manual_admin' ? 'Appel Admin' : 'Scan QR'}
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
    </div>
  );
};
