import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  Flashlight,
  ImageUp,
  Lock,
  QrCode,
  RefreshCw,
  Search,
  Sun,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import type {AttendanceLog, PublicBootstrapData, PublicStudentCard, ScanResponse} from '../types';
import {playBeepSignal, unlockAudioContext} from '../utils/audioEngine';
import {performOfflineScan} from '../utils/offlineStore';
import {
  decodeQrFromImage,
  decodeQrFromVideoFrame,
  generateHighContrastQr,
  getNativeQrDetector,
} from '../utils/qrEngine';
import {StudentAvatar} from './StudentAvatar';

interface ScannerViewProps {
  data: PublicBootstrapData;
  onScanRecorded: (log?: AttendanceLog) => void;
  onLockScanner?: () => void;
}

export const ScannerView: React.FC<ScannerViewProps> = ({
  data,
  onScanRecorded,
  onLockScanner,
}) => {
  const {settings, period, recentLogs, demoCards} = data;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const decodingFrameRef = useRef(false);
  const lastDetectTickRef = useRef(0);
  const passIndexRef = useRef(0);
  const lastScanRef = useRef<{code: string; time: number}>({code: '', time: 0});
  const scanningBusyRef = useRef(false);

  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [fillLight, setFillLight] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [scanResult, setScanResult] = useState<ScanResponse | null>(null);
  const [spotlightScan, setSpotlightScan] = useState<{id: number; result: ScanResponse} | null>(
    null,
  );
  const spotlightTimerRef = useRef<number | null>(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [qrThumbnails, setQrThumbnails] = useState<Record<string, string>>({});

  const dismissSpotlight = useCallback(() => {
    if (spotlightTimerRef.current !== null) {
      window.clearTimeout(spotlightTimerRef.current);
      spotlightTimerRef.current = null;
    }
    setSpotlightScan(null);
  }, []);

  const showSpotlight = useCallback((result: ScanResponse) => {
    if (spotlightTimerRef.current !== null) {
      window.clearTimeout(spotlightTimerRef.current);
    }
    setSpotlightScan({id: Date.now(), result});
    spotlightTimerRef.current = window.setTimeout(() => {
      setSpotlightScan(null);
      spotlightTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (spotlightTimerRef.current !== null) {
        window.clearTimeout(spotlightTimerRef.current);
      }
    };
  }, []);

  // Warm up native hardware BarcodeDetector on mount
  useEffect(() => {
    void getNativeQrDetector();
  }, []);

  const demoCardsKey = useMemo(
    () => demoCards.map((c) => `${c.id}:${c.qrCode}`).join('|'),
    [demoCards],
  );

  // Pre-generate high-contrast QR thumbnails only when card list changes (never on scan logs)
  useEffect(() => {
    let cancelled = false;
    async function buildQrs() {
      const next: Record<string, string> = {};
      for (const card of demoCards) {
        try {
          next[card.id] = await generateHighContrastQr(card.qrCode, 160);
        } catch {
          // ignore
        }
      }
      if (!cancelled) {
        setQrThumbnails(next);
      }
    }
    void buildQrs();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoCardsKey]);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    decodingFrameRef.current = false;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchSupported(false);
    setTorchOn(false);
    setCameraActive(false);
  }, []);

  const submitScanPayload = useCallback(
    async (qrPayload: string, source: 'qr_front_camera' | 'qr_image' | 'manual_admin') => {
      const cleaned = qrPayload.trim();
      if (!cleaned || scanningBusyRef.current) return;

      scanningBusyRef.current = true;
      setScanLoading(true);
      unlockAudioContext();

      try {
        let payload: ScanResponse | null = null;

        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          payload = await performOfflineScan(cleaned, source);
        } else {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 2500);
            const res = await fetch('/api/scan', {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({qrPayload: cleaned, source}),
              signal: controller.signal,
            });
            clearTimeout(timer);
            if (res.status >= 500) {
              throw new Error('server_unreachable');
            }
            payload = (await res.json()) as ScanResponse;
          } catch {
            // Network down or timeout -> seamless offline local scan + sync queue
            payload = await performOfflineScan(cleaned, source);
          }
        }

        setScanResult(payload);
        showSpotlight(payload);

        if (payload.found && payload.beepType) {
          playBeepSignal(payload.beepType, payload.sound || settings.sound);
          onScanRecorded(payload.log);
        } else {
          playBeepSignal('unknown', payload.sound || settings.sound);
        }
      } finally {
        setScanLoading(false);
        setTimeout(() => {
          scanningBusyRef.current = false;
        }, 160);
      }
    },
    [onScanRecorded, settings.sound, showSpotlight],
  );

  const scanFrameLoop = useCallback(() => {
    const video = videoRef.current;
    if (!video || !streamRef.current) return;

    const now = performance.now();
    if (!decodingFrameRef.current && !scanningBusyRef.current && now - lastDetectTickRef.current >= 42) {
      lastDetectTickRef.current = now;
      decodingFrameRef.current = true;
      const pass = passIndexRef.current++;

      void decodeQrFromVideoFrame(video, pass)
        .then((decodedValue) => {
          if (!decodedValue) return;
          const stamp = Date.now();
          const isSameRecent =
            decodedValue === lastScanRef.current.code && stamp - lastScanRef.current.time < 3500;
          if (!isSameRecent && !scanningBusyRef.current) {
            lastScanRef.current = {code: decodedValue, time: stamp};
            void submitScanPayload(decodedValue, 'qr_front_camera');
          }
        })
        .finally(() => {
          decodingFrameRef.current = false;
        });
    }

    rafRef.current = requestAnimationFrame(scanFrameLoop);
  }, [submitScanPayload]);

  const startCamera = useCallback(
    async (mode: 'user' | 'environment' = facingMode) => {
      unlockAudioContext();
      stopCamera();
      setCameraError('');

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Votre navigateur ne supporte pas l’accès caméra direct. Utilisez le scan d’image QR ou le matricule manuel.',
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: {ideal: mode},
            width: {ideal: 1280},
            height: {ideal: 720},
            frameRate: {ideal: 30, max: 60},
          },
          audio: false,
        });
        streamRef.current = stream;

        // Enable continuous autofocus, auto-exposure, and detect torch capability
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          try {
            const caps =
              typeof videoTrack.getCapabilities === 'function'
                ? (videoTrack.getCapabilities() as MediaTrackCapabilities & {
                    focusMode?: string[];
                    exposureMode?: string[];
                    torch?: boolean;
                  })
                : null;
            if (caps?.torch) {
              setTorchSupported(true);
            }
            const advanced: Record<string, unknown>[] = [];
            if (caps?.focusMode?.includes('continuous')) {
              advanced.push({focusMode: 'continuous'});
            }
            if (caps?.exposureMode?.includes('continuous')) {
              advanced.push({exposureMode: 'continuous'});
            }
            if (advanced.length > 0 && typeof videoTrack.applyConstraints === 'function') {
              await videoTrack.applyConstraints({advanced} as MediaTrackConstraints);
            }
          } catch {
            // Optional camera hardware constraint; continue normally
          }
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);
        rafRef.current = requestAnimationFrame(scanFrameLoop);
      } catch (err) {
        const message = err instanceof Error ? err.message : '';
        if (message.toLowerCase().includes('permission') || message.toLowerCase().includes('denied')) {
          setCameraError(
            'Autorisation caméra refusée. Activez la caméra dans les paramètres du navigateur pour scanner les cartes.',
          );
        } else {
          setCameraError(
            'Caméra frontale indisponible sur cet appareil. Vous pouvez importer une image QR ou utiliser les cartes de test ci-dessous.',
          );
        }
      }
    },
    [facingMode, scanFrameLoop, stopCamera],
  );

  // Auto-attempt front camera startup when scanner view opens
  useEffect(() => {
    if (period.isOpen) {
      void startCamera('user');
    }
    return () => {
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFlipCamera = () => {
    const next = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(next);
    void startCamera(next);
  };

  const handleToggleLight = async () => {
    const videoTrack = streamRef.current?.getVideoTracks()[0];
    if (torchSupported && videoTrack && typeof videoTrack.applyConstraints === 'function') {
      const next = !torchOn;
      try {
        await videoTrack.applyConstraints({
          advanced: [{torch: next}],
        } as unknown as MediaTrackConstraints);
        setTorchOn(next);
        return;
      } catch {
        // fallback to screen fill-light
      }
    }
    setFillLight((prev) => !prev);
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    unlockAudioContext();
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = async () => {
      try {
        const decodedValue = await decodeQrFromImage(img);
        if (decodedValue) {
          void submitScanPayload(decodedValue, 'qr_image');
        } else {
          playBeepSignal('unknown', settings.sound);
          setScanResult({
            found: false,
            message: 'Aucun code QR valide détecté dans cette image.',
          });
        }
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.src = objectUrl;
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    void submitScanPayload(manualCode, 'manual_admin');
    setManualCode('');
  };

  const formatDateTime = (iso?: string, fallbackLabel?: string) => {
    if (fallbackLabel) return fallbackLabel;
    if (!iso) return '--/--/---- à --:--:--';
    try {
      const dt = new Date(iso);
      return `${dt.toLocaleDateString('fr-FR')} à ${dt.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })}`;
    } catch {
      return '--/--/---- à --:--:--';
    }
  };

  return (
    <div className="space-y-6 pb-10">
      {!period.isOpen && (
        <div role="alert" className="rounded-2xl bg-red-50 border border-red-200 p-4 text-sm text-red-900">
          <strong>Période inactive :</strong> {period.reason}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Front Camera QR Viewfinder */}
        <section className="lg:col-span-6 rounded-3xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                {facingMode === 'user' ? 'Caméra Avant Active' : 'Caméra Arrière Active'}
              </h2>
              <p className="text-xs text-slate-500">
                Placez simplement la carte d’accès QR devant le téléphone
              </p>
            </div>
            <div className="flex items-center gap-2">
              {cameraActive && (
                <button
                  type="button"
                  onClick={() => void handleToggleLight()}
                  title={torchSupported ? 'Activer le flash' : 'Éclairage d’appoint par écran'}
                  className={`min-h-[40px] px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                    torchOn || fillLight
                      ? 'border-orange-500 bg-orange-50 text-orange-800'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {torchSupported ? <Flashlight className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
                  <span>{torchSupported ? 'Flash' : 'Éclairage'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleFlipCamera}
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{facingMode === 'user' ? 'Arrière' : 'Avant'}</span>
              </button>
              <button
                type="button"
                onClick={() => (cameraActive ? stopCamera() : void startCamera(facingMode))}
                className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                  cameraActive
                    ? 'bg-slate-900 text-white hover:bg-slate-800'
                    : 'bg-orange-600 text-white hover:bg-orange-700'
                }`}
              >
                {cameraActive ? <CameraOff className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
                <span>{cameraActive ? 'Pause' : 'Activer'}</span>
              </button>
              {onLockScanner && (
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    onLockScanner();
                  }}
                  title="Verrouiller et fermer le scanner"
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-100 flex items-center gap-1.5 cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Verrouiller</span>
                </button>
              )}
            </div>
          </div>

          <div
            className={`relative aspect-[4/3] bg-slate-950 flex items-center justify-center overflow-hidden transition-all ${
              fillLight && cameraActive ? 'ring-[14px] ring-inset ring-white bg-white' : ''
            }`}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${
                facingMode === 'user' ? 'scale-x-[-1]' : ''
              } ${cameraActive ? 'opacity-100' : 'opacity-20'}`}
            />

            {/* Viewfinder Target Corners */}
            {cameraActive && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-56 h-56 sm:w-64 sm:h-64 relative">
                  <span className="absolute top-0 left-0 w-9 h-9 border-t-4 border-l-4 border-orange-500 rounded-tl-xl" />
                  <span className="absolute top-0 right-0 w-9 h-9 border-t-4 border-r-4 border-orange-500 rounded-tr-xl" />
                  <span className="absolute bottom-0 left-0 w-9 h-9 border-b-4 border-l-4 border-emerald-400 rounded-bl-xl" />
                  <span className="absolute bottom-0 right-0 w-9 h-9 border-b-4 border-r-4 border-emerald-400 rounded-br-xl" />
                </div>
              </div>
            )}

            {!cameraActive && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center text-white">
                <div className="w-14 h-14 rounded-2xl bg-white/10 flex items-center justify-center mb-3">
                  <QrCode className="w-7 h-7 text-orange-400" />
                </div>
                <p className="text-sm font-semibold max-w-xs">
                  {cameraError || 'Caméra en pause — appuyez sur Activer pour démarrer le scan automatique'}
                </p>
                <button
                  type="button"
                  onClick={() => void startCamera(facingMode)}
                  className="mt-4 min-h-[44px] px-5 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold cursor-pointer"
                >
                  Démarrer la caméra avant
                </button>
              </div>
            )}

            {scanLoading && (
              <div className="absolute top-3 right-3 rounded-xl bg-slate-900/85 text-white px-3 py-1.5 text-xs font-semibold">
                Analyse en cours...
              </div>
            )}

            {scanResult && !scanResult.found && scanResult.notRegistered && (
              <div
                role="alert"
                className="absolute inset-x-3 bottom-3 rounded-2xl bg-red-600/95 text-white px-4 py-3 shadow-lg flex items-center gap-3 border border-red-400"
              >
                <XCircle className="w-6 h-6 shrink-0" />
                <div className="min-w-0">
                  <p className="text-base font-display font-extrabold tracking-wide uppercase">
                    NON ENREGISTRE
                  </p>
                  <p className="text-xs text-red-50 truncate">
                    Élève ou étudiant absent de la base de données
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Secondary Scan Controls: Upload QR Image + Manual Matricule + Sound Check */}
          <div className="p-4 bg-slate-50 border-t border-slate-200 space-y-3">
            <form onSubmit={handleManualSubmit} className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  placeholder="Saisir un matricule (ex: EDU-2026-001)"
                  className="w-full min-h-[44px] pl-10 pr-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
              <button
                type="submit"
                className="min-h-[44px] px-4 rounded-xl bg-[#0E6B3D] hover:bg-emerald-900 text-white text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                Vérifier
              </button>
            </form>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer">
                <ImageUp className="w-4 h-4 text-orange-600" />
                <span>Importer image QR</span>
                <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" />
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    unlockAudioContext();
                    playBeepSignal('paid', settings.sound);
                  }}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-900 font-semibold inline-flex items-center gap-1.5 hover:bg-emerald-100 cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Bip Payé</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    unlockAudioContext();
                    playBeepSignal('unpaid', settings.sound);
                  }}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-orange-300 bg-orange-50 text-orange-900 font-semibold inline-flex items-center gap-1.5 hover:bg-orange-100 cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Bip Impayé</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Right: Scanned Student Card + Recent Logs */}
        <section className="lg:col-span-6 space-y-6">
          {/* Student Scan Result Card */}
          <div className="rounded-3xl border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h2 className="text-base font-bold text-slate-900">Fiche Élève Scannée</h2>
              {(scanResult?.log || scanResult?.scannedAt) && (
                <span className="text-xs font-mono font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg tabular-nums inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#0E6B3D]" />
                  <span>
                    Enregistré le{' '}
                    {formatDateTime(
                      scanResult.log?.timestamp || scanResult.scannedAt,
                      scanResult.log?.scannedAtLabel || scanResult.scannedAtLabel,
                    )}
                  </span>
                </span>
              )}
            </div>

            {!scanResult && (
              <div className="py-10 text-center space-y-2 border border-dashed border-slate-200 rounded-2xl bg-slate-50/50">
                <QrCode className="w-10 h-10 text-slate-300 mx-auto" />
                <p className="text-sm font-semibold text-slate-700">En attente d’une carte d’accès</p>
                <p className="text-xs text-slate-500 max-w-xs mx-auto">
                  Dès qu’un code QR est détecté, l’identité complète, la scolarité et le bip sonore
                  s’exécutent automatiquement.
                </p>
              </div>
            )}

            {scanResult && !scanResult.found && (
              <div
                role="alert"
                className="rounded-2xl border-2 border-red-300 bg-red-50 p-5 flex items-start gap-3.5"
              >
                <XCircle className="w-7 h-7 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-lg font-display font-extrabold tracking-wide text-red-900 uppercase">
                    {scanResult.periodBlocked ? 'Accès bloqué' : 'NON ENREGISTRE'}
                  </p>
                  <p className="text-xs font-medium text-red-800 mt-1">{scanResult.message}</p>
                  {(scanResult.scannedAt || scanResult.scannedAtLabel) && (
                    <p className="text-[11px] font-mono text-red-700 mt-1.5 tabular-nums">
                      Scanné le {formatDateTime(scanResult.scannedAt, scanResult.scannedAtLabel)}
                    </p>
                  )}
                </div>
              </div>
            )}

            {scanResult?.found && scanResult.student && (
              <div className="space-y-5">
                {/* Payment Beep Banner */}
                <div
                  className={`rounded-2xl p-4 flex items-center justify-between gap-3 border ${
                    scanResult.beepType === 'paid'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-orange-50 border-orange-300 text-orange-950'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    {scanResult.beepType === 'paid' ? (
                      <CheckCircle2 className="w-6 h-6 text-[#0E6B3D] shrink-0" />
                    ) : (
                      <AlertCircle className="w-6 h-6 text-orange-600 shrink-0" />
                    )}
                    <div>
                      <p className="text-sm font-bold">
                        {scanResult.beepType === 'paid'
                          ? 'Bip Paiement Réglé — Accès Validé'
                          : 'Bip Non-Paiement — Scolarité à régulariser'}
                      </p>
                      <p className="text-xs opacity-85 mt-0.5">{scanResult.message}</p>
                    </div>
                  </div>
                </div>

                {/* Student Identity */}
                <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                  <StudentAvatar
                    src={scanResult.student.photoUrl}
                    name={`${scanResult.student.prenom} ${scanResult.student.nom}`}
                    size="xl"
                  />
                  <div className="space-y-1 min-w-0">
                    <p className="text-xs font-mono font-semibold text-orange-600 tabular-nums">
                      {scanResult.student.matricule}
                    </p>
                    <h3 className="text-xl font-display font-extrabold text-slate-900 truncate">
                      {scanResult.student.prenom} {scanResult.student.nom}
                    </h3>
                    <p className="text-sm font-medium text-slate-700">{scanResult.student.classe}</p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 pt-1">
                      {scanResult.student.dateNaissance && (
                        <span>Né(e) le {scanResult.student.dateNaissance}</span>
                      )}
                      {scanResult.student.telephoneParent && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">Parent : {scanResult.student.telephoneParent}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Tuition Breakdown */}
                <div className="grid grid-cols-3 gap-3 pt-4 border-t border-slate-100">
                  <div>
                    <p className="text-xs text-slate-500">Montant payé</p>
                    <p className="text-sm font-bold text-[#0E6B3D] font-mono tabular-nums mt-0.5">
                      {scanResult.student.montantPaye.toLocaleString('fr-FR')} {settings.currency}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Total scolarité</p>
                    <p className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                      {scanResult.student.montantTotal.toLocaleString('fr-FR')} {settings.currency}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Reste à payer</p>
                    <p className="text-sm font-bold text-orange-600 font-mono tabular-nums mt-0.5">
                      {Math.max(
                        0,
                        scanResult.student.montantTotal - scanResult.student.montantPaye,
                      ).toLocaleString('fr-FR')}{' '}
                      {settings.currency}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Today's Real-time Scan Log */}
          <div className="rounded-3xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-slate-900">Derniers passages enregistrés</h2>
              <span className="text-xs font-semibold text-slate-500 tabular-nums">
                {recentLogs.length} pointage{recentLogs.length > 1 ? 's' : ''}
              </span>
            </div>

            {recentLogs.length === 0 ? (
              <p className="text-sm text-slate-500 py-4">Aucun élève scanné aujourd’hui.</p>
            ) : (
              <ul className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {recentLogs.slice(0, 8).map((log) => (
                  <li key={log.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <StudentAvatar src={log.photoUrl} name={log.nomComplet} size="sm" />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">{log.nomComplet}</p>
                        <p className="text-xs text-slate-500 truncate">
                          {log.classe} · <span className="font-mono">{log.matricule}</span>
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`text-xs font-bold ${
                          log.beepType === 'paid' ? 'text-[#0E6B3D]' : 'text-orange-600'
                        }`}
                      >
                        {log.beepType === 'paid' ? 'Scolarité OK' : 'Impayé / Alerte'}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 tabular-nums inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatDateTime(log.timestamp, log.scannedAtLabel)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      {/* Scannable Demo Cards Section */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Cartes d’Accès QR Actives (Test Caméra ou Simulation)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Présentez l’un de ces codes QR devant la caméra avant d’un mobile ou cliquez pour simuler le scan
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {demoCards.map((card: PublicStudentCard) => (
            <div
              key={card.id}
              className="rounded-2xl border border-slate-200 p-4 flex items-center justify-between gap-3 bg-slate-50/40"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2.5">
                  <StudentAvatar src={card.photoUrl} name={`${card.prenom} ${card.nom}`} size="sm" />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {card.prenom} {card.nom}
                    </p>
                    <p className="text-xs text-slate-500 truncate">{card.classe}</p>
                  </div>
                </div>
                <p className="text-xs font-mono text-slate-700 tabular-nums">{card.matricule}</p>
                <p
                  className={`text-xs font-semibold ${
                    card.scolariteStatut === 'paye'
                      ? 'text-[#0E6B3D]'
                      : card.scolariteStatut === 'partiel'
                        ? 'text-orange-600'
                        : 'text-red-600'
                  }`}
                >
                  {card.scolariteStatut === 'paye'
                    ? 'Scolarité Payée'
                    : card.scolariteStatut === 'partiel'
                      ? 'Paiement Partiel'
                      : 'Scolarité Impayée'}
                </p>
                <button
                  type="button"
                  onClick={() => void submitScanPayload(card.qrCode, 'qr_front_camera')}
                  className="mt-1 min-h-[38px] px-3 py-1.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Simuler ce scan
                </button>
              </div>
              {qrThumbnails[card.id] && (
                <img
                  src={qrThumbnails[card.id]}
                  alt={`QR Code ${card.matricule}`}
                  className="w-24 h-24 rounded-xl border border-slate-200 bg-white p-1 shrink-0"
                />
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Fullscreen Large Scan Result Spotlight (auto-closes after 4.5s) */}
      {spotlightScan && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Résultat du scan élève"
          onClick={dismissSpotlight}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4 sm:p-6"
        >
          <div
            key={spotlightScan.id}
            onClick={(e) => e.stopPropagation()}
            className={`relative w-full max-w-2xl rounded-3xl bg-white shadow-2xl overflow-hidden border-4 ${
              !spotlightScan.result.found
                ? 'border-red-500'
                : spotlightScan.result.beepType === 'paid'
                  ? 'border-emerald-500'
                  : spotlightScan.result.student?.scolariteStatut === 'partiel'
                    ? 'border-orange-500'
                    : 'border-red-500'
            }`}
          >
            {spotlightScan.result.found && spotlightScan.result.student ? (
              (() => {
                const st = spotlightScan.result.student;
                const isPaidBeep = spotlightScan.result.beepType === 'paid';
                const isPartial = st.scolariteStatut === 'partiel';
                const remaining = Math.max(0, st.montantTotal - st.montantPaye);

                const headerBg = isPaidBeep
                  ? 'bg-[#0E6B3D] text-white'
                  : isPartial
                    ? 'bg-orange-600 text-white'
                    : 'bg-red-600 text-white';

                const symbolTitle = isPaidBeep
                  ? isPartial
                    ? 'PAIEMENT PARTIEL VALIDÉ'
                    : 'SCOLARITÉ PAYÉE'
                  : isPartial
                    ? 'NON-PAIEMENT COMPLET'
                    : 'NON-PAIEMENT — IMPAYÉ';

                const symbolSubtitle = isPaidBeep
                  ? 'Accès autorisé · Présence enregistrée'
                  : 'Accès signalé · Scolarité à régulariser';

                return (
                  <>
                    {/* Big Status Banner with Prominent Payment / Non-Payment Symbol */}
                    <div className={`px-6 py-5 flex items-center justify-between gap-4 ${headerBg}`}>
                      <div className="flex items-center gap-4 min-w-0">
                        <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                          {isPaidBeep ? (
                            <CheckCircle2 className="w-10 h-10 sm:w-11 sm:h-11 text-white" />
                          ) : isPartial ? (
                            <AlertTriangle className="w-10 h-10 sm:w-11 sm:h-11 text-white" />
                          ) : (
                            <XCircle className="w-10 h-10 sm:w-11 sm:h-11 text-white" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xl sm:text-2xl font-display font-extrabold tracking-wide uppercase leading-tight">
                            {symbolTitle}
                          </p>
                          <p className="text-xs sm:text-sm text-white/90 font-medium mt-0.5">
                            {symbolSubtitle}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={dismissSpotlight}
                        aria-label="Fermer l’aperçu"
                        className="min-w-[42px] min-h-[42px] rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center shrink-0 cursor-pointer"
                      >
                        <X className="w-5 h-5" />
                      </button>
                    </div>

                    {/* Large Student Portrait + Details */}
                    <div className="p-6 sm:p-8 space-y-6">
                      <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6 text-center sm:text-left">
                        {/* Photo + Corner Payment Symbol Stamp */}
                        <div className="relative shrink-0">
                          <StudentAvatar
                            src={st.photoUrl}
                            name={`${st.prenom} ${st.nom}`}
                            size="2xl"
                            className={`rounded-3xl ring-4 shadow-lg ${
                              isPaidBeep
                                ? 'ring-emerald-500'
                                : isPartial
                                  ? 'ring-orange-500'
                                  : 'ring-red-500'
                            }`}
                          />
                          <div
                            className={`absolute -bottom-3 -right-3 w-12 h-12 rounded-2xl flex items-center justify-center shadow-lg border-4 border-white ${
                              isPaidBeep
                                ? 'bg-[#0E6B3D] text-white'
                                : isPartial
                                  ? 'bg-orange-600 text-white'
                                  : 'bg-red-600 text-white'
                            }`}
                            aria-hidden="true"
                          >
                            {isPaidBeep ? (
                              <CheckCircle2 className="w-7 h-7" />
                            ) : isPartial ? (
                              <AlertTriangle className="w-7 h-7" />
                            ) : (
                              <XCircle className="w-7 h-7" />
                            )}
                          </div>
                        </div>

                        <div className="flex-1 min-w-0 space-y-2">
                          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                            <span className="px-3 py-1 rounded-lg bg-orange-50 border border-orange-200 text-orange-700 text-xs sm:text-sm font-mono font-bold tabular-nums">
                              {st.matricule}
                            </span>
                            <span className="px-3 py-1 rounded-lg bg-slate-100 text-slate-800 text-xs sm:text-sm font-bold">
                              {st.classe}
                            </span>
                          </div>

                          <h3 className="text-2xl sm:text-4xl font-display font-extrabold text-slate-900 leading-tight break-words">
                            {st.prenom} {st.nom}
                          </h3>

                          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-4 gap-y-1 text-xs sm:text-sm text-slate-600 pt-1">
                            {st.dateNaissance && <span>Né(e) le {st.dateNaissance}</span>}
                            {st.telephoneParent && (
                              <span className="tabular-nums font-medium">
                                Tél. parent : {st.telephoneParent}
                              </span>
                            )}
                          </div>

                          <div className="pt-1 flex justify-center sm:justify-start">
                            <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-lg tabular-nums">
                              <Clock className="w-3.5 h-3.5 text-[#0E6B3D]" />
                              <span>
                                Scanné le{' '}
                                {formatDateTime(
                                  spotlightScan.result.log?.timestamp || spotlightScan.result.scannedAt,
                                  spotlightScan.result.log?.scannedAtLabel ||
                                    spotlightScan.result.scannedAtLabel,
                                )}
                              </span>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Tuition Breakdown */}
                      <div className="grid grid-cols-3 gap-3 rounded-2xl bg-slate-50 border border-slate-200 p-4 text-center sm:text-left">
                        <div>
                          <p className="text-[11px] sm:text-xs font-medium text-slate-500">
                            Montant payé
                          </p>
                          <p className="text-sm sm:text-lg font-extrabold text-[#0E6B3D] font-mono tabular-nums mt-0.5">
                            {st.montantPaye.toLocaleString('fr-FR')} {settings.currency}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] sm:text-xs font-medium text-slate-500">
                            Total scolarité
                          </p>
                          <p className="text-sm sm:text-lg font-extrabold text-slate-900 font-mono tabular-nums mt-0.5">
                            {st.montantTotal.toLocaleString('fr-FR')} {settings.currency}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] sm:text-xs font-medium text-slate-500">
                            Reste à payer
                          </p>
                          <p
                            className={`text-sm sm:text-lg font-extrabold font-mono tabular-nums mt-0.5 ${
                              remaining > 0 ? 'text-red-600' : 'text-[#0E6B3D]'
                            }`}
                          >
                            {remaining.toLocaleString('fr-FR')} {settings.currency}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Smooth 4.5s auto-dismiss progress bar */}
                    <div className="h-1.5 w-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full w-full animate-scan-countdown ${
                          isPaidBeep
                            ? 'bg-[#0E6B3D]'
                            : isPartial
                              ? 'bg-orange-600'
                              : 'bg-red-600'
                        }`}
                      />
                    </div>
                  </>
                );
              })()
            ) : (
              <>
                <div className="bg-red-600 text-white px-6 py-5 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                      <XCircle className="w-10 h-10 sm:w-11 sm:h-11 text-white" />
                    </div>
                    <div>
                      <p className="text-xl sm:text-2xl font-display font-extrabold tracking-wide uppercase">
                        {spotlightScan.result.periodBlocked ? 'ACCÈS BLOQUÉ' : 'NON ENREGISTRE'}
                      </p>
                      <p className="text-xs sm:text-sm text-red-50 font-medium mt-0.5">
                        Carte ou matricule absent de la base de données
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={dismissSpotlight}
                    aria-label="Fermer l’aperçu"
                    className="min-w-[42px] min-h-[42px] rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="p-6 sm:p-8 text-center space-y-3">
                  <p className="text-base sm:text-lg font-bold text-slate-900">
                    {spotlightScan.result.message}
                  </p>
                  {(spotlightScan.result.scannedAt || spotlightScan.result.scannedAtLabel) && (
                    <p className="text-xs font-mono text-red-700 tabular-nums inline-flex items-center gap-1.5 bg-red-50 border border-red-200 px-3 py-1 rounded-lg">
                      <Clock className="w-3.5 h-3.5" />
                      <span>
                        Scanné le{' '}
                        {formatDateTime(
                          spotlightScan.result.scannedAt,
                          spotlightScan.result.scannedAtLabel,
                        )}
                      </span>
                    </p>
                  )}
                </div>

                <div className="h-1.5 w-full bg-slate-100 overflow-hidden">
                  <div className="h-full w-full bg-red-600 animate-scan-countdown" />
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
