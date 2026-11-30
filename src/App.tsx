import {useCallback, useEffect, useState} from 'react';
import {Code2, Home, QrCode, ScanFace, ShieldCheck} from 'lucide-react';
import {AdminDashboard} from './components/AdminDashboard';
import {AuthModal} from './components/AuthModal';
import {DeveloperPanel} from './components/DeveloperPanel';
import {OfflineIndicator} from './components/PWAInstallButton';
import {PresentationView} from './components/PresentationView';
import {ScannerView} from './components/ScannerView';
import type {AppSettings, AuthRole, AuthStatusResponse, PublicBootstrapData} from './types';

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
  const [authModalRole, setAuthModalRole] = useState<AuthRole | null>(null);

  const loadBootstrap = useCallback(async () => {
    try {
      const [bootRes, authRes] = await Promise.all([
        fetch('/api/public/bootstrap'),
        fetch('/api/auth/status'),
      ]);
      if (!bootRes.ok) {
        throw new Error('Impossible de charger les données de l’établissement.');
      }
      const bootData = (await bootRes.json()) as PublicBootstrapData;
      setBootstrap(bootData);
      if (authRes.ok) {
        setAuthStatus((await authRes.json()) as AuthStatusResponse);
      }
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Erreur de connexion au serveur EDU.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const navigateToRole = (role: AuthRole) => {
    if (role === 'admin' && adminToken) {
      setView('admin');
      return;
    }
    if (role === 'dev' && devToken) {
      setView('dev');
      return;
    }
    setAuthModalRole(role);
  };

  const handleAuthenticated = (
    role: AuthRole,
    token: string,
    nextStatus?: AuthStatusResponse,
  ) => {
    if (nextStatus) setAuthStatus(nextStatus);
    if (role === 'admin') {
      setAdminToken(token);
      setView('admin');
    } else {
      setDevToken(token);
      setView('dev');
    }
    setAuthModalRole(null);
  };

  const handleSettingsUpdated = (nextSettings: AppSettings) => {
    setBootstrap((prev) => (prev ? {...prev, settings: nextSettings} : prev));
    void loadBootstrap();
  };

  return (
    <div className="min-h-screen bg-[#F8FAF9] text-slate-900 flex flex-col">
      {/* Sticky Top Bar (3-zone contract) */}
      <header className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setView('presentation')}
            className="text-xl font-display font-extrabold tracking-tight text-[#0E6B3D] whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2"
          >
            <span className="inline-flex w-7 h-7 rounded-lg bg-[#0E6B3D] text-white items-center justify-center text-xs font-extrabold">
              <QrCode className="w-4 h-4 text-orange-400" />
            </span>
            <span>EDU</span>
          </button>

          {/* Zone 2: Clean single-line text nav links */}
          <nav aria-label="Navigation principale" className="hidden md:flex items-center gap-7 text-sm font-medium">
            <button
              type="button"
              onClick={() => setView('presentation')}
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
              onClick={() => setView('scanner')}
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
              onClick={() => setView('scanner')}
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
            <p className="text-sm font-semibold text-slate-700">Initialisation de l’application EDU...</p>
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
                onOpenScanner={() => setView('scanner')}
                onRequestAdmin={() => navigateToRole('admin')}
                onRequestDev={() => navigateToRole('dev')}
              />
            )}

            {view === 'scanner' && (
              <ScannerView data={bootstrap} onScanRecorded={() => void loadBootstrap()} />
            )}

            {view === 'admin' && adminToken && (
              <AdminDashboard
                token={adminToken}
                settings={bootstrap.settings}
                onDataChanged={() => void loadBootstrap()}
                onLogout={() => {
                  setAdminToken(null);
                  setView('presentation');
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
                  setView('presentation');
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
            onClick={() => setView('presentation')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 cursor-pointer ${
              view === 'presentation' ? 'text-orange-600' : 'text-slate-500'
            }`}
          >
            <Home className="w-5 h-5" />
            <span className="text-[11px] font-semibold leading-none">Accueil</span>
          </button>

          <button
            type="button"
            onClick={() => setView('scanner')}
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

      {/* Authentication Modal for Admin / Developer */}
      <AuthModal
        role={authModalRole}
        authStatus={authStatus}
        onClose={() => setAuthModalRole(null)}
        onAuthenticated={handleAuthenticated}
      />

      <OfflineIndicator />
    </div>
  );
}
