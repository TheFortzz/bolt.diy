import type { GeneratedAsset } from '~/lib/stores/generated-assets';

const OPTIMIZABLE_IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g);base64,/i;
const MIN_OPTIMIZE_CHARS = 350_000;
const MAX_IMAGE_SIDE = 2048;
const WEBP_QUALITY = 0.82;

export type PublishAssetProgress = {
  processed: number;
  total: number;
  path: string;
};

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not decode image asset.'));
    image.src = dataUrl;
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the optimized image.'));
    reader.readAsDataURL(blob);
  });
}

function encodeWebp(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(canvas.toDataURL('image/webp', WEBP_QUALITY));
      return;
    }

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Could not encode image asset.'));
          return;
        }

        blobToDataUrl(blob).then(resolve, reject);
      },
      'image/webp',
      WEBP_QUALITY,
    );
  });
}

async function optimizeImageAsset(asset: GeneratedAsset): Promise<GeneratedAsset> {
  if (!OPTIMIZABLE_IMAGE_DATA_URL.test(asset.dataUrl) || asset.dataUrl.length < MIN_OPTIMIZE_CHARS) {
    return asset;
  }

  let canvas: HTMLCanvasElement | undefined;

  try {
    const image = await loadImage(asset.dataUrl);
    const width = image.naturalWidth;
    const height = image.naturalHeight;

    if (!width || !height) {
      return asset;
    }

    /* Large textures and backgrounds shrink a lot when their longest side is
     * capped; the game only displays them at screen size anyway. */
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext('2d', { alpha: true });

    if (!ctx) {
      return asset;
    }

    ctx.imageSmoothingEnabled = scale < 1;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, targetWidth, targetHeight);
    image.src = '';

    const candidate = await encodeWebp(canvas);

    if (!candidate.startsWith('data:image/webp') || candidate.length >= asset.dataUrl.length * 0.98) {
      return asset;
    }

    return {
      ...asset,
      dataUrl: candidate,
      byteLength: Math.floor(((candidate.length - candidate.indexOf(',') - 1) * 3) / 4),
    };
  } catch {
    return asset;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

/**
 * Large PNG/JPEG assets dominate the published single-file HTML. Re-encode
 * them to WebP one at a time in the browser (same aspect ratio and alpha) when
 * that makes the file smaller, so the upload fits Appwrite's per-file limit
 * without freezing or crashing the tab. Game source files keep their original
 * paths; data URL MIME types work in img, CSS, and canvas/WebGL loaders.
 */
export async function optimizePublishAssets(
  assets: Record<string, GeneratedAsset>,
  options: { onProgress?: (progress: PublishAssetProgress) => void } = {},
): Promise<{ assets: Record<string, GeneratedAsset>; savedChars: number }> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { assets, savedChars: 0 };
  }

  const next: Record<string, GeneratedAsset> = { ...assets };
  const candidates = Object.entries(assets)
    .filter(([, asset]) => OPTIMIZABLE_IMAGE_DATA_URL.test(asset.dataUrl) && asset.dataUrl.length >= MIN_OPTIMIZE_CHARS)
    .sort((left, right) => right[1].dataUrl.length - left[1].dataUrl.length);
  const total = candidates.length;
  let processed = 0;
  let savedChars = 0;

  if (total > 0) {
    options.onProgress?.({ processed, total, path: candidates[0][0] });
  }

  for (const [path, asset] of candidates) {
    await yieldToBrowser();

    const optimized = await optimizeImageAsset(asset);
    next[path] = optimized;
    savedChars += Math.max(0, asset.dataUrl.length - optimized.dataUrl.length);
    processed += 1;
    options.onProgress?.({ processed, total, path });
  }

  return { assets: next, savedChars };
}
