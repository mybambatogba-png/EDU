import jsQR from 'jsqr';
import QRCode from 'qrcode';

interface BarcodeDetectorResult {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<BarcodeDetectorResult[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: {formats?: string[]}): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

let nativeDetectorPromise: Promise<NativeBarcodeDetector | null> | null = null;

export function getNativeQrDetector(): Promise<NativeBarcodeDetector | null> {
  if (nativeDetectorPromise) return nativeDetectorPromise;

  nativeDetectorPromise = (async () => {
    if (typeof window === 'undefined') return null;
    const ctor = (window as unknown as {BarcodeDetector?: BarcodeDetectorConstructor})
      .BarcodeDetector;
    if (!ctor) return null;

    try {
      if (typeof ctor.getSupportedFormats === 'function') {
        const formats = await ctor.getSupportedFormats();
        if (!formats.includes('qr_code')) {
          return null;
        }
      }
      return new ctor({formats: ['qr_code']});
    } catch {
      return null;
    }
  })();

  return nativeDetectorPromise;
}

export async function generateHighContrastQr(payload: string, width = 220): Promise<string> {
  return QRCode.toDataURL(payload, {
    width,
    margin: 3,
    errorCorrectionLevel: 'H',
    color: {dark: '#000000', light: '#FFFFFF'},
  });
}

// Reusable offscreen canvases to avoid per-frame allocations
let fullCanvas: HTMLCanvasElement | null = null;
let roiCanvas: HTMLCanvasElement | null = null;

function getCanvas(kind: 'full' | 'roi', w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  let canvas = kind === 'full' ? fullCanvas : roiCanvas;
  if (!canvas) {
    canvas = document.createElement('canvas');
    if (kind === 'full') fullCanvas = canvas;
    else roiCanvas = canvas;
  }
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  return canvas;
}

/**
 * Stretches luminance contrast and boosts dark scenes (low light) or bright scenes (glare)
 * directly in-place on an RGBA ImageData buffer.
 */
function enhanceContrastInPlace(data: Uint8ClampedArray, width: number, height: number): void {
  const totalPixels = width * height;
  if (totalPixels === 0) return;

  const luma = new Uint8Array(totalPixels);
  let sum = 0;
  let min = 255;
  let max = 0;

  // Sample min/max with 1% robustness using a quick 256-bin histogram
  const hist = new Int32Array(256);
  for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
    // Rec. 601 fast integer luminance
    const y = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    luma[i] = y;
    hist[y]++;
    sum += y;
    if (y < min) min = y;
    if (y > max) max = y;
  }

  const lowTarget = Math.floor(totalPixels * 0.02);
  const highTarget = Math.floor(totalPixels * 0.98);
  let acc = 0;
  let p2 = min;
  let p98 = max;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= lowTarget) {
      p2 = b;
      break;
    }
  }
  acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= highTarget) {
      p98 = b;
      break;
    }
  }

  const range = Math.max(16, p98 - p2);
  const mean = sum / totalPixels;
  const isDark = mean < 95;
  const scale = 255 / range;

  for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
    let v = (luma[i] - p2) * scale;
    if (v < 0) v = 0;
    else if (v > 255) v = 255;

    if (isDark) {
      // Mild gamma lift (~0.7) for dimly lit rooms
      v = Math.pow(v / 255, 0.72) * 255;
    }
    const out = v | 0;
    data[p] = out;
    data[p + 1] = out;
    data[p + 2] = out;
    data[p + 3] = 255;
  }
}

/**
 * O(N) Integral-image local adaptive thresholding.
 * Handles harsh shadows, uneven lighting, and screen glare reliably.
 */
function adaptiveThresholdInPlace(data: Uint8ClampedArray, width: number, height: number): void {
  const totalPixels = width * height;
  if (totalPixels === 0) return;

  const gray = new Uint8Array(totalPixels);
  for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
    gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }

  // 1-indexed integral image of size (width + 1) x (height + 1)
  const stride = width + 1;
  const integral = new Int32Array(stride * (height + 1));

  for (let y = 1; y <= height; y++) {
    let rowSum = 0;
    const gOffset = (y - 1) * width;
    const iOffset = y * stride;
    const prevOffset = (y - 1) * stride;
    for (let x = 1; x <= width; x++) {
      rowSum += gray[gOffset + x - 1];
      integral[iOffset + x] = integral[prevOffset + x] + rowSum;
    }
  }

  const radius = Math.max(9, Math.min(18, Math.round(Math.min(width, height) / 22)));
  const bias = 7;

  for (let y = 0; y < height; y++) {
    const y1 = Math.max(0, y - radius);
    const y2 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const x1 = Math.max(0, x - radius);
      const x2 = Math.min(width - 1, x + radius);
      const count = (x2 - x1 + 1) * (y2 - y1 + 1);

      const sum =
        integral[(y2 + 1) * stride + (x2 + 1)] -
        integral[y1 * stride + (x2 + 1)] -
        integral[(y2 + 1) * stride + x1] +
        integral[y1 * stride + x1];

      const idx = y * width + x;
      const p = idx * 4;
      const val = gray[idx] * count < sum - bias * count ? 0 : 255;
      data[p] = val;
      data[p + 1] = val;
      data[p + 2] = val;
      data[p + 3] = 255;
    }
  }
}

function tryJsQr(imageData: ImageData): string | null {
  const result = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  });
  return result?.data?.trim() ? result.data.trim() : null;
}

/**
 * Decodes a QR code from a live video stream as fast as possible:
 * 1) Hardware BarcodeDetector (~5-15ms) if available
 * 2) Downscaled full-frame + viewfinder ROI + low-light/glare enhancement jsQR fallback
 */
export async function decodeQrFromVideoFrame(
  video: HTMLVideoElement,
  passIndex: number,
): Promise<string | null> {
  if (video.readyState < video.HAVE_ENOUGH_DATA || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }

  // 1. Hardware-accelerated BarcodeDetector fast-path (Android Chrome / WebView / Edge)
  const detector = await getNativeQrDetector();
  if (detector) {
    try {
      const results = await detector.detect(video);
      for (const item of results) {
        const val = item.rawValue?.trim();
        if (val) return val;
      }
    } catch {
      // Fall back cleanly to jsQR pipeline below
    }
  }

  // Even when BarcodeDetector exists, every 3rd miss run enhanced ROI jsQR for extreme lighting
  if (detector && passIndex % 3 !== 2) {
    return null;
  }

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const strategy = passIndex % 3;

  if (strategy === 0) {
    // Fast downscaled full frame (~480px max width = ~7x fewer pixels than 720p)
    const maxW = 480;
    const scale = Math.min(1, maxW / vw);
    const w = Math.max(160, Math.round(vw * scale));
    const h = Math.max(120, Math.round(vh * scale));
    const canvas = getCanvas('full', w, h);
    if (!canvas) return null;
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    return tryJsQr(imgData);
  }

  // Centered viewfinder ROI crop (higher effective DPI on the card area)
  const cropSide = Math.round(Math.min(vw, vh) * 0.66);
  const sx = Math.max(0, Math.floor((vw - cropSide) / 2));
  const sy = Math.max(0, Math.floor((vh - cropSide) / 2));
  const targetSide = Math.min(380, cropSide);
  const canvas = getCanvas('roi', targetSide, targetSide);
  if (!canvas) return null;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) return null;

  ctx.drawImage(video, sx, sy, cropSide, cropSide, 0, 0, targetSide, targetSide);
  const imgData = ctx.getImageData(0, 0, targetSide, targetSide);

  const rawHit = tryJsQr(imgData);
  if (rawHit) return rawHit;

  if (strategy === 1) {
    enhanceContrastInPlace(imgData.data, targetSide, targetSide);
    return tryJsQr(imgData);
  }

  adaptiveThresholdInPlace(imgData.data, targetSide, targetSide);
  return tryJsQr(imgData);
}

/**
 * Multi-pass decoder for uploaded QR images (handles huge mobile photos, low light, shadows, blur).
 */
export async function decodeQrFromImage(img: HTMLImageElement): Promise<string | null> {
  const detector = await getNativeQrDetector();
  if (detector) {
    try {
      const results = await detector.detect(img);
      for (const item of results) {
        const val = item.rawValue?.trim();
        if (val) return val;
      }
    } catch {
      // continue to jsQR multi-pass
    }
  }

  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (iw <= 0 || ih <= 0) return null;

  const scales = [900, 520];
  for (const maxDim of scales) {
    const ratio = Math.min(1, maxDim / Math.max(iw, ih));
    const w = Math.max(120, Math.round(iw * ratio));
    const h = Math.max(120, Math.round(ih * ratio));
    const canvas = getCanvas('full', w, h);
    if (!canvas) continue;
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) continue;

    ctx.drawImage(img, 0, 0, w, h);
    const baseData = ctx.getImageData(0, 0, w, h);
    const direct = tryJsQr(baseData);
    if (direct) return direct;

    // Contrast-enhanced pass
    const contrastCopy = new ImageData(new Uint8ClampedArray(baseData.data), w, h);
    enhanceContrastInPlace(contrastCopy.data, w, h);
    const contrastHit = tryJsQr(contrastCopy);
    if (contrastHit) return contrastHit;

    // Local adaptive threshold pass
    const adaptiveCopy = new ImageData(new Uint8ClampedArray(baseData.data), w, h);
    adaptiveThresholdInPlace(adaptiveCopy.data, w, h);
    const adaptiveHit = tryJsQr(adaptiveCopy);
    if (adaptiveHit) return adaptiveHit;
  }

  // Centered ROI pass for distant photos
  const cropSide = Math.round(Math.min(iw, ih) * 0.65);
  const sx = Math.max(0, Math.floor((iw - cropSide) / 2));
  const sy = Math.max(0, Math.floor((ih - cropSide) / 2));
  const target = Math.min(520, cropSide);
  const roi = getCanvas('roi', target, target);
  if (roi) {
    const ctx = roi.getContext('2d', {willReadFrequently: true});
    if (ctx) {
      ctx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, target, target);
      const roiData = ctx.getImageData(0, 0, target, target);
      const hit = tryJsQr(roiData);
      if (hit) return hit;

      adaptiveThresholdInPlace(roiData.data, target, target);
      const adaptiveHit = tryJsQr(roiData);
      if (adaptiveHit) return adaptiveHit;
    }
  }

  return null;
}
