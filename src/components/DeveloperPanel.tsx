import React, {useRef, useState} from 'react';
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  KeyRound,
  LogOut,
  Music,
  Plus,
  Save,
  Sliders,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  AuthStatusResponse,
  BeepDefinition,
  BeepWaveform,
  ClockSettings,
} from '../types';
import {
  downloadBeepToDevice,
  playBeepDefinition,
  playBeepSignal,
  readAudioFileAsDataUrl,
  unlockAudioContext,
  WAVEFORM_LABELS,
} from '../utils/audioEngine';
import {offlineSaveDevSettings, saveAdminOfflineVerifier} from '../utils/offlineStore';
import {PresentationClock, resolveClockSettings} from './PresentationClock';

const MAX_BEEPS = 10;

interface DeveloperPanelProps {
  token: string;
  initialSettings: AppSettings;
  authStatus: AuthStatusResponse;
  onSettingsUpdated: (settings: AppSettings) => void;
  onLogout: () => void;
}

export const DeveloperPanel: React.FC<DeveloperPanelProps> = ({
  token,
  initialSettings,
  authStatus,
  onSettingsUpdated,
  onLogout,
}) => {
  const [form, setForm] = useState<AppSettings>(() => {
    const cloned = structuredClone(initialSettings);
    const resolvedClock = resolveClockSettings(cloned);
    return {
      ...cloned,
      showDigitalClock: resolvedClock.enabled,
      clockSettings: resolvedClock,
    };
  });
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{type: 'ok' | 'err'; text: string} | null>(null);

  // Custom beep editor state
  const [editingBeep, setEditingBeep] = useState<BeepDefinition | null>(null);
  const [isNewBeep, setIsNewBeep] = useState(false);
  const [beepError, setBeepError] = useState('');
  const catalogAudioInputRef = useRef<HTMLInputElement | null>(null);
  const modalAudioInputRef = useRef<HTMLInputElement | null>(null);

  // Passcode update states
  const [newAdminPass, setNewAdminPass] = useState('');
  const [newDevPass, setNewDevPass] = useState('');
  const [passMsg, setPassMsg] = useState('');

  const beeps = form.sound.beeps || [];
  const clock = resolveClockSettings(form);

  const updateClockSettings = (patch: Partial<ClockSettings>) => {
    setForm((prev) => {
      const nextClock: ClockSettings = {
        ...resolveClockSettings(prev),
        ...patch,
      };
      return {
        ...prev,
        showDigitalClock: nextClock.enabled,
        clockSettings: nextClock,
      };
    });
  };

  const persistSettings = async (nextSettings: AppSettings, successText: string): Promise<boolean> => {
    setSaving(true);
    setFeedback(null);
    setBeepError('');

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await offlineSaveDevSettings(nextSettings);
      setForm(nextSettings);
      onSettingsUpdated(nextSettings);
      setFeedback({
        type: 'ok',
        text: `${successText} (Enregistré hors-ligne — synchronisation automatique dès le retour du réseau.)`,
      });
      setSaving(false);
      return true;
    }

    try {
      const res = await fetch('/api/dev/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(nextSettings),
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error || 'Échec de l’enregistrement.';
        setFeedback({type: 'err', text: msg});
        setBeepError(msg);
        return false;
      }
      const normalizedClock = resolveClockSettings(data.settings);
      const normalizedSettings: AppSettings = {
        ...data.settings,
        showDigitalClock: normalizedClock.enabled,
        clockSettings: normalizedClock,
      };
      setForm(normalizedSettings);
      onSettingsUpdated(normalizedSettings);
      setFeedback({type: 'ok', text: successText});
      return true;
    } catch {
      await offlineSaveDevSettings(nextSettings);
      setForm(nextSettings);
      onSettingsUpdated(nextSettings);
      setFeedback({
        type: 'ok',
        text: `${successText} (Sauvegardé en mode hors-ligne — synchronisation en attente.)`,
      });
      return true;
    } finally {
      setSaving(false);
    }
  };

  const openCustomizeBeep = (beep: BeepDefinition) => {
    setBeepError('');
    setIsNewBeep(false);
    setEditingBeep({...beep});
  };

  const openCreateBeep = () => {
    if (beeps.length >= MAX_BEEPS) return;
    setBeepError('');
    setIsNewBeep(true);
    setEditingBeep({
      id: `bip-custom-${Date.now().toString(36)}`,
      label: `Bip personnalisé ${beeps.length + 1}`,
      category: 'paid',
      waveform: 'sine',
      frequencyHz: 960,
      secondFrequencyHz: 1280,
      durationMs: 160,
      pulseCount: 2,
      gapMs: 65,
    });
  };

  const handleCatalogAudioImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBeepError('');

    if (beeps.length >= MAX_BEEPS) {
      setBeepError(`La base est déjà à ${MAX_BEEPS} / ${MAX_BEEPS} bips. Supprimez-en un ou personnalisez un bip existant.`);
      return;
    }

    try {
      const {dataUrl, fileName} = await readAudioFileAsDataUrl(file);
      const baseName = fileName.replace(/\.[^.]+$/, '').slice(0, 48) || `Bip importé ${beeps.length + 1}`;
      const newBeep: BeepDefinition = {
        id: `bip-audio-${Date.now().toString(36)}`,
        label: baseName,
        category: 'paid',
        waveform: 'sine',
        frequencyHz: 960,
        secondFrequencyHz: 1280,
        durationMs: 180,
        pulseCount: 1,
        gapMs: 60,
        audioDataUrl: dataUrl,
        audioFileName: fileName,
      };
      const nextSettings: AppSettings = {
        ...form,
        sound: {
          ...form.sound,
          beeps: [...beeps, newBeep],
        },
      };
      setForm(nextSettings);
      const savedOk = await persistSettings(
        nextSettings,
        `Bip « ${baseName} » importé et enregistré dans la base développeur.`,
      );
      if (savedOk) {
        unlockAudioContext();
        playBeepDefinition(newBeep, nextSettings.sound.volume, nextSettings.sound.vibrateEnabled);
      }
    } catch (err) {
      setBeepError(err instanceof Error ? err.message : 'Erreur lors de l’importation audio.');
    }
  };

  const handleModalAudioImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editingBeep) return;
    setBeepError('');
    try {
      const {dataUrl, fileName} = await readAudioFileAsDataUrl(file);
      const updated: BeepDefinition = {
        ...editingBeep,
        audioDataUrl: dataUrl,
        audioFileName: fileName,
      };
      setEditingBeep(updated);
      unlockAudioContext();
      playBeepDefinition(updated, form.sound.volume, form.sound.vibrateEnabled);
    } catch (err) {
      setBeepError(err instanceof Error ? err.message : 'Impossible de charger ce fichier audio.');
    }
  };

  const applyEditedBeep = async () => {
    if (!editingBeep) return;
    const trimmedLabel = editingBeep.label.trim() || 'Bip personnalisé';
    const nextBeep: BeepDefinition = {...editingBeep, label: trimmedLabel};

    const current = form.sound.beeps || [];
    let nextList: BeepDefinition[];
    if (isNewBeep) {
      if (current.length >= MAX_BEEPS) return;
      nextList = [...current, nextBeep];
    } else {
      nextList = current.map((b) => (b.id === nextBeep.id ? nextBeep : b));
    }

    const nextSettings: AppSettings = {
      ...form,
      sound: {
        ...form.sound,
        beeps: nextList,
      },
    };
    setForm(nextSettings);
    setEditingBeep(null);
    await persistSettings(nextSettings, `Bip « ${trimmedLabel} » enregistré dans la base de données.`);
  };

  const deleteBeep = async (id: string) => {
    if (beeps.length <= 2) return;
    const nextList = (form.sound.beeps || []).filter((b) => b.id !== id);
    const nextPaid =
      form.sound.paidBeepId === id
        ? nextList.find((b) => b.category === 'paid')?.id || nextList[0]?.id || ''
        : form.sound.paidBeepId;
    const nextUnpaid =
      form.sound.unpaidBeepId === id
        ? nextList.find((b) => b.category === 'unpaid')?.id || nextList[0]?.id || ''
        : form.sound.unpaidBeepId;
    const nextSettings: AppSettings = {
      ...form,
      sound: {
        ...form.sound,
        beeps: nextList,
        paidBeepId: nextPaid,
        unpaidBeepId: nextUnpaid,
      },
    };
    setForm(nextSettings);
    await persistSettings(nextSettings, 'Bip supprimé de la base de données.');
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await persistSettings(form, 'Paramètres développeur enregistrés et appliqués immédiatement.');
  };

  const handleUpdatePasscode = async (role: 'admin' | 'dev', value: string) => {
    setPassMsg('');
    if (value.trim().length < 4) {
      setPassMsg('Le code doit contenir au moins 4 caractères.');
      return;
    }
    try {
      const res = await fetch('/api/auth/change-passcode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({role, newPasscode: value}),
      });
      const data = await res.json();
      if (!res.ok) {
        setPassMsg(data.error || 'Impossible de modifier ce code.');
        return;
      }
      if (role === 'admin') {
        void saveAdminOfflineVerifier(value.trim());
        setNewAdminPass('');
      } else {
        setNewDevPass('');
      }
      setPassMsg(
        role === 'admin'
          ? 'Mot de passe administrateur mis à jour.'
          : 'Code d’accès développeur mis à jour.',
      );
    } catch {
      setPassMsg('Erreur réseau.');
    }
  };

  return (
    <div className="space-y-6 pb-12">
      <div className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-orange-600">Espace Développeur EDUKA</p>
          <h1 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 mt-0.5">
            Paramétrage Établissement, Période & Signaux Sonores
          </h1>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          <span>Quitter mode Développeur</span>
        </button>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-2xl p-4 text-sm font-medium flex items-center gap-2 border ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      )}

      <form onSubmit={handleSaveSettings} className="space-y-6">
        {/* 1. Establishment Information */}
        <section className="rounded-3xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
            <Building2 className="w-5 h-5 text-[#0E6B3D]" />
            <h2 className="text-base font-bold text-slate-900">Informations de l’établissement</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nom de l’établissement
              </label>
              <input
                required
                value={form.schoolName}
                onChange={(e) => setForm((p) => ({...p, schoolName: e.target.value}))}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-semibold"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Sous-titre / Devise académique
              </label>
              <input
                value={form.schoolSubtitle}
                onChange={(e) => setForm((p) => ({...p, schoolSubtitle: e.target.value}))}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Adresse</label>
              <input
                value={form.schoolAddress}
                onChange={(e) => setForm((p) => ({...p, schoolAddress: e.target.value}))}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Téléphone</label>
              <input
                value={form.schoolPhone}
                onChange={(e) => setForm((p) => ({...p, schoolPhone: e.target.value}))}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Email</label>
              <input
                type="email"
                value={form.schoolEmail}
                onChange={(e) => setForm((p) => ({...p, schoolEmail: e.target.value}))}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Année scolaire</label>
                <input
                  value={form.academicYear}
                  onChange={(e) => setForm((p) => ({...p, academicYear: e.target.value}))}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Devise</label>
                <input
                  value={form.currency}
                  onChange={(e) => setForm((p) => ({...p, currency: e.target.value}))}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
            </div>

          </div>
        </section>

        {/* 1 bis. Presentation Page Clock Settings */}
        <section className="rounded-3xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <Clock className="w-5 h-5 text-orange-600" />
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Horloge de la page de présentation
                </h2>
                <p className="text-xs text-slate-500">
                  Personnalisez l’affichage, le fuseau/décalage, la date fixe, les secondes et le libellé de l’horloge.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                void persistSettings(
                  form,
                  'Configuration de l’horloge enregistrée et appliquée sur la page de présentation.',
                )
              }
              className="min-h-[38px] px-4 py-2 rounded-xl bg-[#0E6B3D] hover:bg-emerald-900 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Enregistrer l’horloge</span>
            </button>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-600">Aperçu en direct sur la page de présentation</p>
            {clock.enabled ? (
              <PresentationClock settings={form} />
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-xs text-slate-500">
                Horloge masquée sur la page de présentation. Activez l’option ci-dessous pour la réafficher.
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center gap-5 pt-1">
              <label className="inline-flex items-center gap-2.5 text-sm font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={clock.enabled}
                  onChange={(e) => updateClockSettings({enabled: e.target.checked})}
                  className="w-4 h-4 accent-[#0E6B3D]"
                />
                <span>Afficher l’horloge sur la page de présentation</span>
              </label>

              <label className="inline-flex items-center gap-2.5 text-sm font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={clock.showDate}
                  onChange={(e) => updateClockSettings({showDate: e.target.checked})}
                  className="w-4 h-4 accent-[#0E6B3D]"
                />
                <span>Afficher la date complète</span>
              </label>

              <label className="inline-flex items-center gap-2.5 text-sm font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={clock.showSeconds}
                  onChange={(e) => updateClockSettings({showSeconds: e.target.checked})}
                  className="w-4 h-4 accent-[#0E6B3D]"
                />
                <span>Afficher les secondes</span>
              </label>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Mode de l’horloge</label>
              <select
                value={clock.mode}
                onChange={(e) =>
                  updateClockSettings({mode: e.target.value as ClockSettings['mode']})
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value="live">Automatique (heure de l’appareil)</option>
                <option value="offset">Ajustée par décalage (+/- minutes)</option>
                <option value="fixed">Date et heure fixes personnalisées</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Format horaire</label>
              <select
                value={clock.timeFormat}
                onChange={(e) =>
                  updateClockSettings({timeFormat: e.target.value as ClockSettings['timeFormat']})
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value="24h">Format 24 heures (ex: 14:30)</option>
                <option value="12h">Format 12 heures (AM/PM)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Couleur visuelle</label>
              <select
                value={clock.theme}
                onChange={(e) =>
                  updateClockSettings({theme: e.target.value as ClockSettings['theme']})
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value="emerald">Vert EDUKA</option>
                <option value="orange">Orange Alerte</option>
                <option value="slate">Gris Neutre</option>
              </select>
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Libellé affiché au-dessus de l’heure
              </label>
              <input
                type="text"
                maxLength={48}
                placeholder="Ex: Heure actuelle, Ouverture portail..."
                value={clock.label}
                onChange={(e) => updateClockSettings({label: e.target.value})}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            {clock.mode === 'offset' && (
              <div className="sm:col-span-2 lg:col-span-3 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-slate-900">
                      Décalage manuel par rapport à l’heure de l’appareil
                    </p>
                    <p className="text-[11px] text-slate-600">
                      Actuel : {clock.offsetMinutes > 0 ? `+${clock.offsetMinutes}` : clock.offsetMinutes}{' '}
                      minute(s)
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[-60, -15, -1, 0, 1, 15, 60].map((delta) => (
                      <button
                        key={delta}
                        type="button"
                        onClick={() =>
                          updateClockSettings({
                            offsetMinutes:
                              delta === 0
                                ? 0
                                : Math.max(-1440, Math.min(1440, clock.offsetMinutes + delta)),
                          })
                        }
                        className={`min-h-[34px] px-2.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                          delta === 0
                            ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                            : 'border-emerald-300 bg-white text-[#0E6B3D] hover:bg-emerald-100'
                        }`}
                      >
                        {delta === 0 ? 'Réinitialiser (0)' : delta > 0 ? `+${delta}m` : `${delta}m`}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Décalage exact en minutes (-1440 à +1440)
                  </label>
                  <input
                    type="number"
                    min={-1440}
                    max={1440}
                    value={clock.offsetMinutes}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      updateClockSettings({
                        offsetMinutes: Number.isFinite(val)
                          ? Math.max(-1440, Math.min(1440, Math.round(val)))
                          : 0,
                      });
                    }}
                    className="w-full sm:w-56 min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white text-sm tabular-nums"
                  />
                </div>
              </div>
            )}

            {clock.mode === 'fixed' && (
              <div className="sm:col-span-2 lg:col-span-3 rounded-2xl border border-orange-200 bg-orange-50/50 p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Date fixe</label>
                  <input
                    type="date"
                    value={clock.customDate}
                    onChange={(e) => updateClockSettings({customDate: e.target.value})}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Heure fixe</label>
                  <input
                    type="time"
                    value={clock.customTime}
                    onChange={(e) => updateClockSettings({customTime: e.target.value})}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white text-sm"
                  />
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 2. Usage Period Settings */}
        <section className="rounded-3xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
            <CalendarClock className="w-5 h-5 text-orange-600" />
            <h2 className="text-base font-bold text-slate-900">Période d’utilisation de l’application</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Mode de fonctionnement</label>
              <select
                value={form.usagePeriod.mode}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    usagePeriod: {
                      ...p.usagePeriod,
                      mode: e.target.value as AppSettings['usagePeriod']['mode'],
                    },
                  }))
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value="active">Actif en continu</option>
                <option value="auto_period">Contrôlé par dates de période</option>
                <option value="maintenance">Maintenance (Scan verrouillé)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Date de début</label>
              <input
                type="date"
                value={form.usagePeriod.startDate}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    usagePeriod: {...p.usagePeriod, startDate: e.target.value},
                  }))
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Date de fin</label>
              <input
                type="date"
                value={form.usagePeriod.endDate}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    usagePeriod: {...p.usagePeriod, endDate: e.target.value},
                  }))
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 text-sm font-mono"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Message affiché si période expirée
              </label>
              <input
                value={form.usagePeriod.expiredMessage}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    usagePeriod: {...p.usagePeriod, expiredMessage: e.target.value},
                  }))
                }
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div className="md:col-span-3">
              <label className="inline-flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.usagePeriod.allowPartialTuitionBeepPositive}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      usagePeriod: {...p.usagePeriod, allowPartialTuitionBeepPositive: e.target.checked},
                    }))
                  }
                  className="w-4 h-4 accent-[#0E6B3D]"
                />
                <span>Autoriser le bip positif de paiement pour les élèves en règlement partiel</span>
              </label>
            </div>
          </div>
        </section>

        {/* 3. Scan Audio Signals & Volume */}
        <section className="rounded-3xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
            <Volume2 className="w-5 h-5 text-orange-600" />
            <h2 className="text-base font-bold text-slate-900">
              Signaux sonores des bips de scan & Volume
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
            <div>
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-1.5">
                <span>Volume principal des bips</span>
                <span className="font-mono text-orange-600 tabular-nums">
                  {form.sound.volume}%
                  {form.sound.volume > 100 ? ' (Amplifié)' : ''}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={150}
                value={form.sound.volume}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    sound: {...p.sound, volume: Number(e.target.value)},
                  }))
                }
                className="w-full accent-orange-600 cursor-pointer"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Compression acoustique active · 101–150% pour environnement bruyant.
              </p>
            </div>

            <div className="pt-2 md:pt-5">
              <label className="inline-flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.sound.vibrateEnabled}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      sound: {...p.sound, vibrateEnabled: e.target.checked},
                    }))
                  }
                  className="w-4 h-4 accent-[#0E6B3D]"
                />
                <span>Activer la vibration mobile lors du scan QR</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-2">
            {/* Active Paid Beep Selector */}
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#0E6B3D]">Bip actif — Paiement Réglé</h3>
                <button
                  type="button"
                  onClick={() => {
                    unlockAudioContext();
                    playBeepSignal('paid', form.sound);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#0E6B3D] hover:bg-emerald-900 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Tester</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={form.sound.paidBeepId}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      sound: {...p.sound, paidBeepId: e.target.value},
                    }))
                  }
                  aria-label="Sélectionner le bip de paiement réglé"
                  className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
                >
                  {beeps.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label} ({b.frequencyHz} Hz · {b.pulseCount}x)
                    </option>
                  ))}
                </select>
                {(() => {
                  const activePaid = beeps.find((b) => b.id === form.sound.paidBeepId) || beeps[0];
                  return activePaid ? (
                    <button
                      type="button"
                      onClick={() => openCustomizeBeep(activePaid)}
                      className="min-h-[42px] px-3 rounded-xl border border-emerald-700/30 bg-white hover:bg-emerald-100 text-xs font-semibold text-[#0E6B3D] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      <Sliders className="w-3.5 h-3.5" />
                      <span>Personnaliser</span>
                    </button>
                  ) : null;
                })()}
              </div>
            </div>

            {/* Active Unpaid Beep Selector */}
            <div className="rounded-2xl border border-orange-200 bg-orange-50/50 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-orange-800">Bip actif — Non-Paiement</h3>
                <button
                  type="button"
                  onClick={() => {
                    unlockAudioContext();
                    playBeepSignal('unpaid', form.sound);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Tester</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={form.sound.unpaidBeepId}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      sound: {...p.sound, unpaidBeepId: e.target.value},
                    }))
                  }
                  aria-label="Sélectionner le bip de non-paiement"
                  className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
                >
                  {beeps.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label} ({b.frequencyHz} Hz · {b.pulseCount}x)
                    </option>
                  ))}
                </select>
                {(() => {
                  const activeUnpaid = beeps.find((b) => b.id === form.sound.unpaidBeepId) || beeps[0];
                  return activeUnpaid ? (
                    <button
                      type="button"
                      onClick={() => openCustomizeBeep(activeUnpaid)}
                      className="min-h-[42px] px-3 rounded-xl border border-orange-300 bg-white hover:bg-orange-100 text-xs font-semibold text-orange-900 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      <Sliders className="w-3.5 h-3.5" />
                      <span>Personnaliser</span>
                    </button>
                  ) : null;
                })()}
              </div>
            </div>
          </div>

          {/* Database Beep Library (Max 10) */}
          <div className="pt-3 border-t border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Base de données des bips ({beeps.length} / {MAX_BEEPS} maximum)
                </h3>
                <p className="text-xs text-slate-500">
                  Importez un fichier audio depuis votre téléphone ou ordinateur (MP3, WAV, M4A, OGG) ou personnalisez un bip. {beeps.length >= MAX_BEEPS ? 'Cliquez sur « Personnaliser » sur un bip pour remplacer son son, ou supprimez-en un pour libérer un emplacement.' : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={catalogAudioInputRef}
                  type="file"
                  accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.webm"
                  onChange={handleCatalogAudioImport}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={beeps.length >= MAX_BEEPS || saving}
                  onClick={() => catalogAudioInputRef.current?.click()}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl border border-orange-300 bg-orange-50 hover:bg-orange-100 text-orange-800 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>Importer audio (Téléphone / PC)</span>
                </button>

                <button
                  type="button"
                  disabled={beeps.length >= MAX_BEEPS || saving}
                  onClick={openCreateBeep}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#0E6B3D] hover:bg-emerald-900 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>
                    {beeps.length >= MAX_BEEPS ? 'Limite 10 / 10 atteinte' : 'Nouveau bip personnalisé'}
                  </span>
                </button>
              </div>
            </div>

            {beepError && !editingBeep && (
              <p className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                {beepError}
              </p>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {beeps.map((b) => {
                const isPaidActive = b.id === form.sound.paidBeepId;
                const isUnpaidActive = b.id === form.sound.unpaidBeepId;
                return (
                  <div
                    key={b.id}
                    className="rounded-2xl border border-slate-200 bg-slate-50/50 p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate flex items-center gap-1.5">
                        {b.audioDataUrl && <Music className="w-3.5 h-3.5 text-orange-600 shrink-0" />}
                        <span className="truncate">{b.label}</span>
                      </p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5 truncate">
                        {b.audioDataUrl
                          ? `Audio importé · ${b.audioFileName || 'fichier personnalisé'}`
                          : `${b.frequencyHz} Hz${b.secondFrequencyHz > 0 ? `→${b.secondFrequencyHz} Hz` : ''} · ${b.pulseCount}x · ${b.durationMs} ms`}
                      </p>
                      {(isPaidActive || isUnpaidActive) && (
                        <p className="text-[11px] font-semibold mt-1 text-[#0E6B3D]">
                          {isPaidActive && isUnpaidActive
                            ? 'Actif : Paiement & Impayé'
                            : isPaidActive
                              ? 'Actif : Paiement réglé'
                              : 'Actif : Non-paiement'}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          unlockAudioContext();
                          playBeepDefinition(b, form.sound.volume, form.sound.vibrateEnabled);
                        }}
                        title="Écouter"
                        aria-label={`Écouter ${b.label}`}
                        className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-200 bg-white hover:bg-emerald-50 text-slate-700 hover:text-[#0E6B3D] flex items-center justify-center cursor-pointer"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadBeepToDevice(b)}
                        title="Télécharger sur votre appareil"
                        aria-label={`Télécharger ${b.label}`}
                        className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-200 bg-white hover:bg-emerald-50 text-slate-700 hover:text-[#0E6B3D] flex items-center justify-center cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openCustomizeBeep(b)}
                        title="Personnaliser ou remplacer par un fichier audio"
                        aria-label={`Personnaliser ${b.label}`}
                        className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-orange-50 text-xs font-semibold text-slate-700 hover:text-orange-700 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Sliders className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Personnaliser</span>
                      </button>
                      <button
                        type="button"
                        disabled={beeps.length <= 2 || saving}
                        onClick={() => void deleteBeep(b.id)}
                        title="Supprimer ce bip"
                        aria-label={`Supprimer ${b.label}`}
                        className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-200 bg-white hover:bg-red-50 text-slate-500 hover:text-red-600 flex items-center justify-center disabled:opacity-35 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="min-h-[48px] px-6 py-3 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Enregistrement...' : 'Enregistrer toute la configuration'}</span>
          </button>
        </div>
      </form>

      {/* Security Passcode Management */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <KeyRound className="w-5 h-5 text-slate-700" />
          <h2 className="text-base font-bold text-slate-900">Codes d’accès de l’application</h2>
        </div>

        {passMsg && <p className="text-xs font-semibold text-[#0E6B3D]">{passMsg}</p>}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700">
              Nouveau mot de passe Administrateur
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                disabled={authStatus.adminFromEnv}
                value={newAdminPass}
                onChange={(e) => setNewAdminPass(e.target.value)}
                placeholder={authStatus.adminFromEnv ? 'Géré via Secrets serveur' : 'Minimum 4 caractères'}
                className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm disabled:bg-slate-100"
              />
              <button
                type="button"
                disabled={authStatus.adminFromEnv}
                onClick={() => void handleUpdatePasscode('admin', newAdminPass)}
                className="min-h-[42px] px-4 rounded-xl bg-[#0E6B3D] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
              >
                Mettre à jour
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700">
              Nouveau code d’accès Développeur
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                disabled={authStatus.devFromEnv}
                value={newDevPass}
                onChange={(e) => setNewDevPass(e.target.value)}
                placeholder={authStatus.devFromEnv ? 'Géré via Secrets serveur' : 'Minimum 4 caractères'}
                className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm disabled:bg-slate-100"
              />
              <button
                type="button"
                disabled={authStatus.devFromEnv}
                onClick={() => void handleUpdatePasscode('dev', newDevPass)}
                className="min-h-[42px] px-4 rounded-xl bg-orange-600 text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
              >
                Mettre à jour
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Beep Customization Modal */}
      {editingBeep && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="beep-editor-title"
            className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto"
          >
            <div className="px-6 py-4 bg-[#0E6B3D] text-white flex items-center justify-between">
              <div>
                <h2 id="beep-editor-title" className="text-base font-bold">
                  {isNewBeep ? 'Nouveau bip personnalisé' : 'Personnaliser le bip sonore'}
                </h2>
                <p className="text-xs text-emerald-100">
                  Réglage en direct · Base limitée à {MAX_BEEPS} bips
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingBeep(null)}
                className="p-2 rounded-lg hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {/* Device Audio Upload Box */}
              <div className="rounded-2xl border border-orange-200 bg-orange-50/50 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-slate-900">
                      Fichier audio depuis téléphone ou ordinateur
                    </p>
                    <p className="text-[11px] text-slate-600">
                      {editingBeep.audioDataUrl
                        ? `Fichier actif : ${editingBeep.audioFileName || 'Audio personnalisé'}`
                        : 'Optionnel : remplacez le son synthétisé par un fichier MP3, WAV, M4A ou OGG (max 1,8 Mo).'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      ref={modalAudioInputRef}
                      type="file"
                      accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.webm"
                      onChange={handleModalAudioImport}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => modalAudioInputRef.current?.click()}
                      className="min-h-[36px] px-3 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>{editingBeep.audioDataUrl ? 'Changer le fichier' : 'Choisir un audio'}</span>
                    </button>
                    {editingBeep.audioDataUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditingBeep((p) =>
                            p ? {...p, audioDataUrl: undefined, audioFileName: undefined} : p,
                          )
                        }
                        className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                      >
                        Son synthétisé
                      </button>
                    )}
                  </div>
                </div>

                {beepError && (
                  <p className="text-xs font-semibold text-red-700">{beepError}</p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nom du bip</label>
                  <input
                    value={editingBeep.label}
                    onChange={(e) => setEditingBeep((p) => (p ? {...p, label: e.target.value} : p))}
                    maxLength={60}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-semibold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Usage principal</label>
                  <select
                    value={editingBeep.category}
                    onChange={(e) =>
                      setEditingBeep((p) =>
                        p ? {...p, category: e.target.value as 'paid' | 'unpaid'} : p,
                      )
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
                  >
                    <option value="paid">Paiement réglé</option>
                    <option value="unpaid">Non-paiement / Alerte</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Forme d’onde</label>
                  <select
                    disabled={Boolean(editingBeep.audioDataUrl)}
                    value={editingBeep.waveform}
                    onChange={(e) =>
                      setEditingBeep((p) =>
                        p ? {...p, waveform: e.target.value as BeepWaveform} : p,
                      )
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm disabled:bg-slate-100 disabled:text-slate-400"
                  >
                    {WAVEFORM_LABELS.map((w) => (
                      <option key={w.value} value={w.value}>
                        {w.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Fréquence 1 (Hz)
                  </label>
                  <input
                    type="number"
                    disabled={Boolean(editingBeep.audioDataUrl)}
                    min={100}
                    max={3000}
                    step={10}
                    value={editingBeep.frequencyHz}
                    onChange={(e) =>
                      setEditingBeep((p) =>
                        p ? {...p, frequencyHz: Number(e.target.value)} : p,
                      )
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Fréquence 2 (Hz, 0 = mono)
                  </label>
                  <input
                    type="number"
                    disabled={Boolean(editingBeep.audioDataUrl)}
                    min={0}
                    max={3000}
                    step={10}
                    value={editingBeep.secondFrequencyHz}
                    onChange={(e) =>
                      setEditingBeep((p) =>
                        p ? {...p, secondFrequencyHz: Number(e.target.value)} : p,
                      )
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nombre de bips (1 à 4)
                  </label>
                  <input
                    type="number"
                    disabled={Boolean(editingBeep.audioDataUrl)}
                    min={1}
                    max={4}
                    value={editingBeep.pulseCount}
                    onChange={(e) =>
                      setEditingBeep((p) =>
                        p ? {...p, pulseCount: Number(e.target.value)} : p,
                      )
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Durée par bip (ms)
                  </label>
                  <input
                    type="number"
                    disabled={Boolean(editingBeep.audioDataUrl)}
                    min={50}
                    max={1500}
                    step={10}
                    value={editingBeep.durationMs}
                    onChange={(e) =>
                      setEditingBeep((p) =>
                        p ? {...p, durationMs: Number(e.target.value)} : p,
                      )
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Pause entre deux bips (ms)
                  </label>
                  <input
                    type="number"
                    disabled={Boolean(editingBeep.audioDataUrl)}
                    min={30}
                    max={500}
                    step={10}
                    value={editingBeep.gapMs}
                    onChange={(e) =>
                      setEditingBeep((p) => (p ? {...p, gapMs: Number(e.target.value)} : p))
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      unlockAudioContext();
                      playBeepDefinition(editingBeep, form.sound.volume, form.sound.vibrateEnabled);
                    }}
                    className="min-h-[42px] px-3.5 rounded-xl border border-emerald-700/30 bg-emerald-50 hover:bg-emerald-100 text-[#0E6B3D] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Volume2 className="w-4 h-4" />
                    <span>Écouter</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadBeepToDevice(editingBeep)}
                    className="min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Exporter</span>
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setEditingBeep(null)}
                    className="min-h-[42px] px-4 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void applyEditedBeep()}
                    className="min-h-[42px] px-4 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Appliquer & Enregistrer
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
