import type {BeepDefinition, BeepWaveform, SoundProfile, SoundSettings} from '../types';

let sharedAudioCtx: AudioContext | null = null;
let masterBusInput: GainNode | null = null;
let masterBusCtx: AudioContext | null = null;

function createSoftLimiterCurve(): Float32Array<ArrayBuffer> {
  const samples = 2048;
  const buffer = new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT);
  const curve = new Float32Array(buffer);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Soft saturation prevents harsh digital clipping while maximizing perceived loudness
    curve[i] = Math.tanh(x * 1.35) / Math.tanh(1.35);
  }
  return curve;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

function getMasterBus(ctx: AudioContext): AudioNode {
  if (masterBusInput && masterBusCtx === ctx) {
    return masterBusInput;
  }

  const inputGain = ctx.createGain();
  inputGain.gain.value = 1.0;

  // Dynamics compressor maximizes RMS loudness on smartphone/tablet speakers
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-16, ctx.currentTime);
  compressor.knee.setValueAtTime(10, ctx.currentTime);
  compressor.ratio.setValueAtTime(8, ctx.currentTime);
  compressor.attack.setValueAtTime(0.002, ctx.currentTime);
  compressor.release.setValueAtTime(0.1, ctx.currentTime);

  const makeupGain = ctx.createGain();
  makeupGain.gain.value = 1.45;

  const softLimiter = ctx.createWaveShaper();
  softLimiter.curve = createSoftLimiterCurve();
  softLimiter.oversample = '2x';

  inputGain.connect(compressor);
  compressor.connect(makeupGain);
  makeupGain.connect(softLimiter);
  softLimiter.connect(ctx.destination);

  masterBusInput = inputGain;
  masterBusCtx = ctx;
  return inputGain;
}

export function unlockAudioContext(): void {
  const ctx = getAudioContext();
  if (ctx) {
    getMasterBus(ctx);
  }
}

function normalizeVolumeFactor(volumePercent: number): number {
  const raw = Number.isFinite(volumePercent) ? volumePercent : 100;
  return Math.min(1.5, Math.max(0, raw / 100));
}

function scheduleOscillatorTone(
  ctx: AudioContext,
  destination: AudioNode,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  peakGain: number,
  type: OscillatorType,
): void {
  const start = ctx.currentTime + startOffsetSec;
  const stop = start + Math.max(0.04, durationSec);
  const attackEnd = Math.min(stop - 0.01, start + 0.004);
  const sustainEnd = Math.max(attackEnd + 0.005, stop - 0.016);

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);

  // Fast attack + full sustain plateau so short scanner beeps hit loud & clear
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(Math.max(0.001, peakGain), attackEnd);
  gain.gain.setValueAtTime(Math.max(0.001, peakGain * 0.96), sustainEnd);
  gain.gain.exponentialRampToValueAtTime(0.0001, stop);

  osc.connect(gain);
  gain.connect(destination);
  osc.start(start);
  osc.stop(stop + 0.02);
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  gainLevel: number,
  type: OscillatorType,
): void {
  const bus = getMasterBus(ctx);
  scheduleOscillatorTone(ctx, bus, freq, startOffsetSec, durationSec, gainLevel, type);

  // Add upper harmonic presence so sine/triangle & low frequencies project loudly on mobile speakers
  const overtoneFreq = freq * 2;
  if (overtoneFreq <= 4400) {
    let overtoneRatio = 0;
    if (type === 'sine') {
      overtoneRatio = 0.38;
    } else if (type === 'triangle') {
      overtoneRatio = 0.3;
    } else if (freq < 360) {
      overtoneRatio = 0.42;
    }
    if (overtoneRatio > 0) {
      scheduleOscillatorTone(
        ctx,
        bus,
        overtoneFreq,
        startOffsetSec,
        durationSec,
        gainLevel * overtoneRatio,
        'triangle',
      );
    }
  }
}

let activeCustomAudio: HTMLAudioElement | null = null;
let activeBufferSource: AudioBufferSourceNode | null = null;
const decodedAudioBufferCache = new Map<string, AudioBuffer>();

function stopActiveCustomPlayback(): void {
  if (activeCustomAudio) {
    try {
      activeCustomAudio.pause();
      activeCustomAudio.currentTime = 0;
    } catch {
      // ignore
    }
    activeCustomAudio = null;
  }
  if (activeBufferSource) {
    try {
      activeBufferSource.stop();
    } catch {
      // ignore
    }
    activeBufferSource = null;
  }
}

function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const meta = dataUrl.slice(0, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  if (!/;base64/i.test(meta)) return null;
  const binary = atob(payload);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function playCustomAudioAmplified(
  dataUrl: string,
  volFactor: number,
  fallbackBeep: BeepDefinition,
): Promise<void> {
  const ctx = getAudioContext();
  if (ctx) {
    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      let buffer = decodedAudioBufferCache.get(dataUrl);
      if (!buffer) {
        let arrayBuf = dataUrlToArrayBuffer(dataUrl);
        if (!arrayBuf) {
          const resp = await fetch(dataUrl);
          arrayBuf = await resp.arrayBuffer();
        }
        buffer = await ctx.decodeAudioData(arrayBuf.slice(0));
        if (decodedAudioBufferCache.size > 20) {
          decodedAudioBufferCache.clear();
        }
        decodedAudioBufferCache.set(dataUrl, buffer);
      }

      stopActiveCustomPlayback();
      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const gain = ctx.createGain();
      gain.gain.value = Math.min(2.8, volFactor * 1.85);

      const bus = getMasterBus(ctx);
      source.connect(gain);
      gain.connect(bus);

      activeBufferSource = source;
      source.onended = () => {
        if (activeBufferSource === source) {
          activeBufferSource = null;
        }
      };
      source.start(0);
      return;
    } catch {
      // Fall back to HTMLAudioElement below
    }
  }

  if (typeof Audio !== 'undefined') {
    try {
      stopActiveCustomPlayback();
      const audio = new Audio(dataUrl);
      audio.volume = Math.min(1, volFactor);
      activeCustomAudio = audio;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          playSynthesizedBeep(fallbackBeep, volFactor);
        });
      }
      return;
    } catch {
      playSynthesizedBeep(fallbackBeep, volFactor);
      return;
    }
  }

  playSynthesizedBeep(fallbackBeep, volFactor);
}

export const MAX_BEEP_AUDIO_BYTES = 1_800_000;

export function readAudioFileAsDataUrl(file: File): Promise<{dataUrl: string; fileName: string}> {
  return new Promise((resolve, reject) => {
    const extAllowed = /\.(mp3|wav|ogg|m4a|aac|webm|flac|opus)$/i.test(file.name);
    if (!file.type.startsWith('audio/') && !extAllowed) {
      reject(new Error('Format non reconnu. Choisissez un fichier audio (MP3, WAV, OGG, M4A, AAC).'));
      return;
    }
    if (file.size > MAX_BEEP_AUDIO_BYTES) {
      reject(new Error('Le fichier audio dépasse 1,8 Mo. Choisissez un bip court plus léger.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Impossible de lire ce fichier audio.'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result.startsWith('data:')) {
        reject(new Error('Fichier audio invalide.'));
        return;
      }
      resolve({dataUrl: result, fileName: file.name.slice(0, 80)});
    };
    reader.readAsDataURL(file);
  });
}

function playSynthesizedBeep(beep: BeepDefinition, volFactor: number): void {
  const ctx = getAudioContext();
  if (!ctx || volFactor <= 0.005) return;

  const pulses = Math.min(4, Math.max(1, Math.round(beep.pulseCount || 1)));
  const pulseSec = Math.max(0.05, (beep.durationMs || 180) / 1000);
  const gapSec = Math.max(0.03, (beep.gapMs || 70) / 1000);
  const f1 = Math.min(3000, Math.max(100, beep.frequencyHz || 880));
  const f2 = beep.secondFrequencyHz > 0 ? Math.min(3000, Math.max(100, beep.secondFrequencyHz)) : f1;
  // Drive strongly into master dynamics compressor + soft limiter for loud, clear speaker output
  const vol = Math.min(2.4, volFactor * 1.65);
  const wave: OscillatorType = beep.waveform || 'sine';

  for (let i = 0; i < pulses; i++) {
    const offset = i * (pulseSec + gapSec);
    const freq = i % 2 === 1 && f2 !== f1 ? f2 : f1;
    playTone(ctx, freq, offset, pulseSec, vol, wave);
  }
}

export function playBeepDefinition(
  beep: BeepDefinition,
  volumePercent: number,
  vibrateEnabled = false,
): void {
  const volFactor = normalizeVolumeFactor(volumePercent);

  if (vibrateEnabled && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    if (beep.category === 'paid') {
      navigator.vibrate(90);
    } else {
      navigator.vibrate([180, 90, 220]);
    }
  }

  if (volFactor <= 0.005) return;

  if (beep.audioDataUrl) {
    void playCustomAudioAmplified(beep.audioDataUrl, volFactor, beep);
    return;
  }

  playSynthesizedBeep(beep, volFactor);
}

function sampleWave(type: BeepWaveform, phase: number): number {
  const p = phase - Math.floor(phase);
  switch (type) {
    case 'square':
      return p < 0.5 ? 1 : -1;
    case 'sawtooth':
      return 2 * p - 1;
    case 'triangle':
      return 1 - 4 * Math.abs(Math.round(p - 0.25) - (p - 0.25));
    case 'sine':
    default:
      return Math.sin(2 * Math.PI * p);
  }
}

function buildSynthesizedWavBlob(beep: BeepDefinition): Blob {
  const sampleRate = 22050;
  const pulses = Math.min(4, Math.max(1, Math.round(beep.pulseCount || 1)));
  const pulseSec = Math.max(0.05, (beep.durationMs || 180) / 1000);
  const gapSec = Math.max(0.03, (beep.gapMs || 70) / 1000);
  const f1 = Math.min(3000, Math.max(100, beep.frequencyHz || 880));
  const f2 = beep.secondFrequencyHz > 0 ? Math.min(3000, Math.max(100, beep.secondFrequencyHz)) : f1;
  const wave: BeepWaveform = beep.waveform || 'sine';

  const totalDurationSec = pulses * pulseSec + Math.max(0, pulses - 1) * gapSec + 0.04;
  const numSamples = Math.max(1, Math.ceil(totalDurationSec * sampleRate));
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let val = 0;
    for (let pIdx = 0; pIdx < pulses; pIdx++) {
      const start = pIdx * (pulseSec + gapSec);
      const end = start + pulseSec;
      if (t >= start && t <= end) {
        const localT = t - start;
        const freq = pIdx % 2 === 1 && f2 !== f1 ? f2 : f1;
        const attack = Math.min(1, localT / 0.005);
        const release = Math.min(1, (pulseSec - localT) / 0.015);
        const env = Math.max(0, Math.min(attack, release));
        const fundamental = sampleWave(wave, localT * freq);
        const overtone =
          (wave === 'sine' || wave === 'triangle') && freq * 2 <= 4400
            ? sampleWave('triangle', localT * freq * 2) * 0.35
            : 0;
        val = Math.tanh((fundamental + overtone) * 1.4) * env * 0.94;
        break;
      }
    }
    const clamped = Math.max(-1, Math.min(1, val));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }

  return new Blob([buffer], {type: 'audio/wav'});
}

export function downloadBeepToDevice(beep: BeepDefinition): void {
  if (typeof document === 'undefined') return;
  const slug =
    beep.label
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'bip-eduka';

  if (beep.audioDataUrl) {
    const link = document.createElement('a');
    link.href = beep.audioDataUrl;
    link.download = beep.audioFileName || `${slug}.mp3`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }

  const wavBlob = buildSynthesizedWavBlob(beep);
  const url = URL.createObjectURL(wavBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${slug}.wav`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function playBeepSignal(
  kind: 'paid' | 'unpaid' | 'unknown',
  settings: SoundSettings,
): void {
  if (kind === 'unknown') {
    const ctx = getAudioContext();
    const volFactor = normalizeVolumeFactor(settings.volume);
    if (settings.vibrateEnabled && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate([120, 60, 120]);
    }
    if (ctx && volFactor > 0.005) {
      const vol = Math.min(2.2, volFactor * 1.5);
      playTone(ctx, 440, 0, 0.13, vol, 'sawtooth');
      playTone(ctx, 330, 0.17, 0.18, vol, 'sawtooth');
    }
    return;
  }

  const targetId = kind === 'paid' ? settings.paidBeepId : settings.unpaidBeepId;
  const matched = Array.isArray(settings.beeps)
    ? settings.beeps.find((b) => b.id === targetId) || settings.beeps.find((b) => b.category === kind)
    : undefined;

  if (matched) {
    playBeepDefinition(matched, settings.volume, settings.vibrateEnabled);
    return;
  }

  // Fallback for legacy sound profile
  const ctx = getAudioContext();
  const volFactor = normalizeVolumeFactor(settings.volume);
  if (!ctx || volFactor <= 0.005) return;

  const profile: SoundProfile = kind === 'paid' ? settings.paidBeep : settings.unpaidBeep;
  const f = profile.frequencyHz;
  const d = Math.max(0.06, profile.durationMs / 1000);
  const vol = Math.min(2.4, volFactor * 1.65);
  playTone(ctx, f, 0, d, vol, kind === 'paid' ? 'sine' : 'sawtooth');
}

export const WAVEFORM_LABELS: Array<{value: BeepWaveform; label: string}> = [
  {value: 'sine', label: 'Doux (Sinusoïde)'},
  {value: 'triangle', label: 'Clair (Triangle)'},
  {value: 'square', label: 'Net (Carré)'},
  {value: 'sawtooth', label: 'Alerte (Dent de scie)'},
];

export const PAID_PRESET_LABELS: Array<{value: SoundProfile['preset']; label: string}> = [
  {value: 'crystal_double', label: 'Double Bip Cristallin'},
  {value: 'positive_chord', label: 'Accord Positif Harmonieux'},
  {value: 'sharp_beep', label: 'Bip Court Direct'},
  {value: 'soft_chime', label: 'Carillon Doux'},
];

export const UNPAID_PRESET_LABELS: Array<{value: SoundProfile['preset']; label: string}> = [
  {value: 'alert_double', label: 'Double Alerte Grave'},
  {value: 'urgent_alarm', label: 'Alarme Stridente 3 Temps'},
  {value: 'low_buzz', label: 'Bourdonnement Bas Continu'},
  {value: 'triple_warn', label: 'Triple Bip Rappel'},
];
