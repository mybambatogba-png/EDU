import React, {useEffect, useState} from 'react';
import {Code2, Eye, EyeOff, KeyRound, Lock, ScanFace, ShieldCheck, X} from 'lucide-react';
import type {AuthRole, AuthStatusResponse} from '../types';
import {
  hasAdminOfflineVerifier,
  saveAdminOfflineVerifier,
  verifyAdminPasscodeOffline,
} from '../utils/offlineStore';

export type AuthModalPurpose = 'dashboard' | 'scanner';

interface AuthModalProps {
  role: AuthRole | null;
  purpose?: AuthModalPurpose;
  authStatus: AuthStatusResponse;
  onClose: () => void;
  onAuthenticated: (role: AuthRole, token: string, nextStatus?: AuthStatusResponse) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  role,
  purpose = 'dashboard',
  authStatus,
  onClose,
  onAuthenticated,
}) => {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setPasscode('');
    setConfirmPasscode('');
    setError('');
    setShowPass(false);
  }, [role, purpose]);

  if (!role) return null;

  const isAdmin = role === 'admin';
  const isScannerUnlock = isAdmin && purpose === 'scanner';
  const isConfigured = isAdmin ? authStatus.adminConfigured : authStatus.devConfigured;

  const tryOfflineScannerVerify = async (enteredPasscode: string): Promise<boolean> => {
    const hasLocal = await hasAdminOfflineVerifier();
    if (!hasLocal) {
      setError(
        'Mode hors-ligne : connectez-vous une première fois en ligne avec le mot de passe administrateur pour activer l’ouverture hors-ligne du scanner.',
      );
      return false;
    }
    const validOffline = await verifyAdminPasscodeOffline(enteredPasscode);
    if (!validOffline) {
      setError('Mot de passe administrateur incorrect.');
      return false;
    }
    onAuthenticated('admin', '');
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!passcode.trim()) {
      setError('Veuillez saisir un code d’accès.');
      return;
    }

    if (!isConfigured && (typeof navigator === 'undefined' || navigator.onLine)) {
      if (passcode.trim().length < 4) {
        setError('Le code doit contenir au moins 4 caractères.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Les deux codes ne correspondent pas.');
        return;
      }
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (isScannerUnlock) {
        setLoading(true);
        try {
          await tryOfflineScannerVerify(passcode);
        } finally {
          setLoading(false);
        }
        return;
      }
      setError(
        'Mode hors-ligne détecté : une connexion au serveur est requise pour déverrouiller cet espace.',
      );
      return;
    }

    setLoading(true);
    try {
      const endpoint = isConfigured ? '/api/auth/login' : '/api/auth/claim';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({role, passcode}),
      });
      if (res.status >= 500 && isScannerUnlock) {
        await tryOfflineScannerVerify(passcode);
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Échec de l’authentification.');
        return;
      }
      if (isAdmin) {
        void saveAdminOfflineVerifier(passcode);
      }
      onAuthenticated(role, data.token, data.status);
    } catch {
      if (isScannerUnlock) {
        await tryOfflineScannerVerify(passcode);
        return;
      }
      setError('Serveur hors ligne ou inaccessible.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden"
      >
        <div
          className={`px-6 py-5 flex items-center justify-between text-white ${
            isScannerUnlock ? 'bg-orange-600' : isAdmin ? 'bg-[#0E6B3D]' : 'bg-orange-600'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center">
              {isScannerUnlock ? (
                <ScanFace className="w-5 h-5" />
              ) : isAdmin ? (
                <ShieldCheck className="w-5 h-5" />
              ) : (
                <Code2 className="w-5 h-5" />
              )}
            </div>
            <div>
              <h2 id="auth-modal-title" className="text-base font-bold leading-tight">
                {isScannerUnlock
                  ? 'Ouverture du Scanner QR'
                  : isAdmin
                    ? 'Accès Administrateur'
                    : 'Accès Développeur'}
              </h2>
              <p className="text-xs text-white/85 mt-0.5">
                {isScannerUnlock
                  ? isConfigured
                    ? 'Mot de passe administrateur requis à chaque ouverture'
                    : 'Première configuration — Définissez le mot de passe administrateur'
                  : isConfigured
                    ? 'Saisissez votre code sécurisé pour continuer'
                    : 'Première configuration — Définissez votre code'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-white/85 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {!isConfigured && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5 text-xs text-emerald-900 leading-relaxed">
              Aucun code n’est encore défini sur le serveur. Créez maintenant le{' '}
              <strong>{isAdmin ? 'mot de passe administrateur' : 'code d’accès développeur'}</strong> pour
              {isScannerUnlock ? ' protéger l’ouverture du scanner et l’espace administrateur.' : ' verrouiller cet espace.'}
            </div>
          )}

          <div>
            <label htmlFor="passcode-input" className="block text-sm font-semibold text-slate-800 mb-1.5">
              {isAdmin ? 'Mot de passe Administrateur' : 'Code d’accès Développeur'}
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                {isAdmin ? <Lock className="w-4 h-4" /> : <KeyRound className="w-4 h-4" />}
              </div>
              <input
                id="passcode-input"
                type={showPass ? 'text' : 'password'}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                autoFocus
                placeholder={isConfigured ? 'Entrez le mot de passe...' : 'Minimum 4 caractères'}
                className="w-full min-h-[46px] pl-10 pr-12 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
                aria-label={showPass ? 'Masquer' : 'Afficher'}
              >
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {!isConfigured && (
            <div>
              <label htmlFor="confirm-passcode-input" className="block text-sm font-semibold text-slate-800 mb-1.5">
                Confirmer le code
              </label>
              <input
                id="confirm-passcode-input"
                type={showPass ? 'text' : 'password'}
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="Saisissez à nouveau le code"
                className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
              {error}
            </p>
          )}

          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[46px] rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={loading}
              className={`flex-1 min-h-[46px] rounded-xl text-white text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                isScannerUnlock
                  ? 'bg-orange-600 hover:bg-orange-700'
                  : isAdmin
                    ? 'bg-[#0E6B3D] hover:bg-emerald-900'
                    : 'bg-orange-600 hover:bg-orange-700'
              }`}
            >
              {loading
                ? 'Vérification...'
                : isScannerUnlock
                  ? isConfigured
                    ? 'Ouvrir le Scanner'
                    : 'Enregistrer & Ouvrir'
                  : isConfigured
                    ? 'Déverrouiller'
                    : 'Enregistrer & Ouvrir'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
