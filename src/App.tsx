import {useCallback, useEffect, useState} from 'react';
import {Code2, Home, ScanFace, ShieldCheck} from 'lucide-react';
import {AdminDashboard} from './components/AdminDashboard';
import {AuthModal, type AuthModalPurpose} from './components/AuthModal';
import {DeveloperPanel} from './components/DeveloperPanel';
import {EdukaLogo} from './components/EdukaLogo';
import {OfflineIndicator} from './components/PWAInstallButton';
import {PresentationView} from './components/PresentationView';
import {ScannerView} from './components/ScannerView';
import type {
  AppSettings,
  AttendanceLog,
  AuthRole,
  AuthStatusResponse,
  OfflinePackResponse,
  PublicBootstrapData,
} from './types';
import {
  appendLogToOfflineCache,
  flushOfflineQueues,
  loadOfflineBootstrap,
  refreshPendingCount,
  saveOfflineBootstrap,
  saveOfflinePack,
} from './utils/offlineStore';

type ActiveView = 'presentation' | 'scanner' | 'admin' | 'dev';

export default function App() {
  const [view, setView] = useState<ActiveView>('presentation');
  const [bootstrap, setBootstrap] = useState<PublicBootstrapData | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse>({
    adminConfigured: false,
    devConfigured: false,
    adminFromEnv: false,
    devFromEnv: false,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Session tokens held strictly in React memory
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [devToken, setDevToken] = useState<string | null>(null);
  const [scannerUnlocked, setScannerUnlocked] = useState(false);
  const [authPrompt, setAuthPrompt] = useState<{
    role: AuthRole;
    purpose: AuthModalPurpose;
  } | null>(null);

  const loadBootstrap = useCallback(async () => {
    // True Offline-First: render local IndexedDB snapshot immediately (<50ms)
    let hasCached = false;
    const cached = await loadOfflineBootstrap();
    if (cached) {
      hasCached = true;
      setBootstrap(cached);
      setLoadError('');
      setLoading(false);
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (!hasCached) {
        setLoadError('Mode hors-ligne : ouvrez EDUKA une première fois avec connexion.');
        setLoading(false);
      }
      return;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4500);
      const [bootRes, authRes] = await Promise.all([
        fetch('/api/public/bootstrap', {signal: controller.signal}),
        fetch('/api/auth/status', {signal: controller.signal}),
      ]);
      clearTimeout(timeoutId);

      if (bootRes.status >= 500) {
        throw new Error('Serveur temporairement inaccessible.');
      }
      if (!bootRes.ok) {
        throw new Error('Impossible de charger les données de l’établissement.');
      }
      const bootData = (await bootRes.json()) as PublicBootstrapData;
      setBootstrap(bootData);
      void saveOfflineBootstrap(bootData);

      if (authRes.ok) {
        setAuthStatus((await authRes.json()) as AuthStatusResponse);
      }
      setLoadError('');

      // Download full student roster in background for complete offline scanning
      fetch('/api/public/offline-pack')
        .then((r) => (r.ok ? (r.json() as Promise<OfflinePackResponse>) : null))
        .then((pack) => {
          if (pack) {
            return saveOfflinePack(pack);
          }
          return undefined;
        })
        .catch(() => {});
    } catch (err) {
      if (!hasCached) {
        const retryCached = await loadOfflineBootstrap();
        if (retryCached) {
          setBootstrap(retryCached);
          setLoadError('');
        } else {
          setLoadError(
            err instanceof Error ? err.message : 'Erreur de connexion au serveur EDUKA.',
          );
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const syncNow = useCallback(async () => {
    const synced = await flushOfflineQueues({adminToken, devToken});
    if (synced) {
      await loadBootstrap();
    }
  }, [adminToken, devToken, loadBootstrap]);

  // Automatically flush offline queues on reconnect, focus, visibility return, and periodic check
  useEffect(() => {
    const handleSyncTrigger = () => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        void syncNow();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleSyncTrigger();
      }
    };

    handleSyncTrigger();
    window.addEventListener('online', handleSyncTrigger);
    window.addEventListener('focus', handleSyncTrigger);
    document.addEventListener('visibilitychange', handleVisibility);

    const intervalId = window.setInterval(() => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void refreshPendingCount().then((pending) => {
        if (pending > 0) {
          void syncNow();
        }
      });
    }, 20000);

    return () => {
      window.removeEventListener('online', handleSyncTrigger);
      window.removeEventListener('focus', handleSyncTrigger);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(intervalId);
    };
  }, [syncNow]);

  const openPresentation = () => {
    setScannerUnlocked(false);
    setView('presentation');
  };

  const requestOpenScanner = () => {
    if (view === 'scanner' && scannerUnlocked) {
      return;
    }
    setAuthPrompt({role: 'admin', purpose: 'scanner'});
  };

  const navigateToRole = (role: AuthRole) => {
    if (role === 'admin' && adminToken) {
      setScannerUnlocked(false);
      setView('admin');
      return;
    }
    if (role === 'dev' && devToken) {
      setScannerUnlocked(false);
      setView('dev');
      return;
    }
    setAuthPrompt({role, purpose: 'dashboard'});
  };

  const handleAuthenticated = (
    role: AuthRole,
    token: string,
    nextStatus?: AuthStatusResponse,
  ) => {
    if (nextStatus) setAuthStatus(nextStatus);
    const purpose = authPrompt?.purpose || 'dashboard';

    if (purpose === 'scanner') {
      setScannerUnlocked(true);
      setView('scanner');
      setAuthPrompt(null);
      return;
    }

    setScannerUnlocked(false);
    if (role === 'admin') {
      setAdminToken(token);
      setView('admin');
      void flushOfflineQueues({adminToken: token, devToken}).then((synced) => {
        if (synced) void loadBootstrap();
      });
    } else {
      setDevToken(token);
      setView('dev');
      void flushOfflineQueues({adminToken, devToken: token}).then((synced) => {
        if (synced) void loadBootstrap();
      });
    }
    setAuthPrompt(null);
  };

  const handleSettingsUpdated = (nextSettings: AppSettings) => {
    setBootstrap((prev) => {
      if (!prev) return prev;
      const updated = {...prev, settings: nextSettings};
      void saveOfflineBootstrap(updated);
      return updated;
    });
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void loadBootstrap();
    }
  };

  const handleScanRecorded = useCallback(
    (log?: AttendanceLog) => {
      if (!log) {
        void loadBootstrap();
        return;
      }
      void appendLogToOfflineCache(log);
      setBootstrap((prev) => {
        if (!prev) return prev;
        const alreadyPresentToday = prev.recentLogs.some(
          (existing) => existing.studentId === log.studentId && existing.date === prev.todayDate,
        );
        const nextLogs = [log, ...prev.recentLogs.filter((l) => l.id !== log.id)].slice(0, 25);
        const nextPresent = alreadyPresentToday
          ? prev.stats.presentToday
          : Math.min(prev.stats.totalStudents, prev.stats.presentToday + 1);
        return {
          ...prev,
          recentLogs: nextLogs,
          stats: {
            ...prev.stats,
            presentToday: nextPresent,
            absentToday: Math.max(0, prev.stats.totalStudents - nextPresent),
          },
        };
      });
    },
    [loadBootstrap],
  );

  return (
    <div className="min-h-screen bg-[#F8FAF9] text-slate-900 flex flex-col">
      {/* Sticky Top Bar (3-zone contract) */}
      <header className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={openPresentation}
            className="whitespace-nowrap shrink-0 cursor-pointer flex items-center"
            aria-label="Accueil EDUKA"
          >
            <EdukaLogo size={34} />
          </button>

          {/* Zone 2: Clean single-line text nav links */}
          <nav aria-label="Navigation principale" className="hidden md:flex items-center gap-7 text-sm font-medium">
            <button
              type="button"
              onClick={openPresentation}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                view === 'presentation'
                  ? 'border-orange-600 text-slate-900 font-semibold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Présentation
            </button>
            <button
              type="button"
              onClick={requestOpenScanner}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                view === 'scanner'
                  ? 'border-orange-600 text-slate-900 font-semibold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Scanner QR
            </button>
            <button
              type="button"
              onClick={() => navigateToRole('admin')}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                view === 'admin'
                  ? 'border-orange-600 text-slate-900 font-semibold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Administrateur
            </button>
            <button
              type="button"
              onClick={() => navigateToRole('dev')}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                view === 'dev'
                  ? 'border-orange-600 text-slate-900 font-semibold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Développeur
            </button>
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={requestOpenScanner}
              className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ScanFace className="w-4 h-4 shrink-0" />
              <span>Scanner</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 pt-6 pb-24 md:pb-12">
        {loading && !bootstrap ? (
          <div className="rounded-3xl border border-slate-200 bg-white p-12 text-center">
            <p className="text-sm font-semibold text-slate-700">Initialisation de l’application EDUKA...</p>
          </div>
        ) : loadError && !bootstrap ? (
          <div className="rounded-3xl border border-red-200 bg-red-50 p-8 text-center space-y-3">
            <p className="text-sm font-bold text-red-900">{loadError}</p>
            <button
              type="button"
              onClick={() => void loadBootstrap()}
              className="px-4 py-2 rounded-xl bg-orange-600 text-white text-xs font-semibold cursor-pointer"
            >
              Réessayer
            </button>
          </div>
        ) : bootstrap ? (
          <>
            {view === 'presentation' && (
              <PresentationView
                data={bootstrap}
                onOpenScanner={requestOpenScanner}
                onRequestAdmin={() => navigateToRole('admin')}
                onRequestDev={() => navigateToRole('dev')}
              />
            )}

            {view === 'scanner' && scannerUnlocked && (
              <ScannerView
                data={bootstrap}
                onScanRecorded={handleScanRecorded}
                onLockScanner={openPresentation}
              />
            )}

            {view === 'admin' && adminToken && (
              <AdminDashboard
                token={adminToken}
                settings={bootstrap.settings}
                onDataChanged={() => void loadBootstrap()}
                onSettingsUpdated={handleSettingsUpdated}
                onLogout={() => {
                  setAdminToken(null);
                  openPresentation();
                }}
              />
            )}

            {view === 'dev' && devToken && (
              <DeveloperPanel
                token={devToken}
                initialSettings={bootstrap.settings}
                authStatus={authStatus}
                onSettingsUpdated={handleSettingsUpdated}
                onLogout={() => {
                  setDevToken(null);
                  openPresentation();
                }}
              />
            )}
          </>
        ) : null}
      </main>

      {/* Mobile Bottom Thumb Navigation */}
      <nav
        aria-label="Navigation mobile"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
      >
        <div className="grid grid-cols-4 h-16 items-center">
          <button
            type="button"
            onClick={openPresentation}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 cursor-pointer ${
              view === 'presentation' ? 'text-orange-600' : 'text-slate-500'
            }`}
          >
            <Home className="w-5 h-5" />
            <span className="text-[11px] font-semibold leading-none">Accueil</span>
          </button>

          <button
            type="button"
            onClick={requestOpenScanner}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 cursor-pointer ${
              view === 'scanner' ? 'text-orange-600' : 'text-slate-500'
            }`}
          >
            <ScanFace className="w-5 h-5" />
            <span className="text-[11px] font-semibold leading-none">Scanner</span>
          </button>

          <button
            type="button"
            onClick={() => navigateToRole('admin')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 cursor-pointer ${
              view === 'admin' ? 'text-[#0E6B3D]' : 'text-slate-500'
            }`}
          >
            <ShieldCheck className="w-5 h-5" />
            <span className="text-[11px] font-semibold leading-none">Admin</span>
          </button>

          <button
            type="button"
            onClick={() => navigateToRole('dev')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 cursor-pointer ${
              view === 'dev' ? 'text-orange-600' : 'text-slate-500'
            }`}
          >
            <Code2 className="w-5 h-5" />
            <span className="text-[11px] font-semibold leading-none">Développeur</span>
          </button>
        </div>
      </nav>

      {/* Authentication Modal for Admin / Developer / Scanner Lock */}
      <AuthModal
        role={authPrompt?.role ?? null}
        purpose={authPrompt?.purpose ?? 'dashboard'}
        authStatus={authStatus}
        onClose={() => setAuthPrompt(null)}
        onAuthenticated={handleAuthenticated}
      />

      <OfflineIndicator onSyncNow={() => void syncNow()} />
    </div>
  );
}
