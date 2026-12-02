import React, {useEffect, useState} from 'react';
import {Download, RefreshCw, Smartphone, WifiOff, X} from 'lucide-react';
import {useOnlineStatus, usePWAInstall} from '../hooks/usePWAInstall';
import {subscribeOfflineSyncState, type OfflineSyncState} from '../utils/offlineStore';

export const PWAInstallButton: React.FC<{variant?: 'compact' | 'full'}> = ({variant = 'compact'}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={`inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-800 hover:bg-emerald-900 text-white font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
          variant === 'full' ? 'px-5 py-3 text-sm min-h-[46px]' : 'px-3.5 py-2 text-xs min-h-[40px]'
        }`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>Installer sur Android</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-700/30 bg-white hover:bg-emerald-50 text-emerald-900 font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            variant === 'full' ? 'px-5 py-3 text-sm min-h-[46px]' : 'px-3.5 py-2 text-xs min-h-[40px]'
          }`}
        >
          <Smartphone className="w-4 h-4 shrink-0" />
          <span>Installer l’App</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl border border-slate-200">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-base font-bold text-slate-900">Installer EDUKA sur mobile</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                  aria-label="Fermer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="space-y-2 text-sm text-slate-600 list-decimal pl-4">
                <li>Appuyez sur le bouton <strong>Partager</strong> dans la barre Safari.</li>
                <li>Faites défiler vers le bas et choisissez <strong>Sur l’écran d’accueil</strong>.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-xl bg-emerald-800 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900 transition-colors cursor-pointer"
              >
                Compris
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC<{onSyncNow?: () => void}> = ({onSyncNow}) => {
  const isOnline = useOnlineStatus();
  const [syncState, setSyncState] = useState<OfflineSyncState>({
    pendingCount: 0,
    syncing: false,
    lastSyncedAt: null,
    lastSyncedCount: 0,
  });
  const [showSyncedBanner, setShowSyncedBanner] = useState(false);

  useEffect(() => {
    return subscribeOfflineSyncState(setSyncState);
  }, []);

  useEffect(() => {
    if (!syncState.lastSyncedAt || syncState.lastSyncedCount <= 0) return;
    setShowSyncedBanner(true);
    const timer = window.setTimeout(() => setShowSyncedBanner(false), 3500);
    return () => window.clearTimeout(timer);
  }, [syncState.lastSyncedAt, syncState.lastSyncedCount]);

  if (isOnline && !syncState.syncing && syncState.pendingCount === 0 && !showSyncedBanner) {
    return null;
  }

  return (
    <div
      className={`fixed bottom-20 lg:bottom-5 left-4 z-50 flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold text-white shadow-lg ${
        isOnline ? 'bg-[#0E6B3D]' : 'bg-orange-600'
      }`}
    >
      {isOnline ? (
        syncState.syncing ? (
          <>
            <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
            <span>
              Synchronisation ({syncState.pendingCount} élément{syncState.pendingCount > 1 ? 's' : ''})...
            </span>
          </>
        ) : syncState.pendingCount > 0 ? (
          <>
            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
            <span>
              {syncState.pendingCount} élément{syncState.pendingCount > 1 ? 's' : ''} à synchroniser
            </span>
            {onSyncNow && (
              <button
                type="button"
                onClick={onSyncNow}
                className="ml-1 px-2 py-0.5 rounded-lg bg-white/20 hover:bg-white/30 text-[11px] font-bold cursor-pointer"
              >
                Synchroniser
              </button>
            )}
          </>
        ) : (
          <>
            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
            <span>
              Synchronisé ({syncState.lastSyncedCount} élément
              {syncState.lastSyncedCount > 1 ? 's' : ''})
            </span>
          </>
        )
      ) : (
        <>
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span>
            Mode hors ligne — Cache local actif
            {syncState.pendingCount > 0
              ? ` · ${syncState.pendingCount} en attente`
              : ''}
          </span>
        </>
      )}
    </div>
  );
};
