import type { GeneratedAsset } from '~/lib/stores/generated-assets';

/** Raster images that can be re-encoded as WebP in the browser. */
const OPTIMIZABLE_IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g|webp);base64,/i;

/*
 * Small images are not worth a decode/encode round trip. Anything above about
 * 9 KB of image bytes is optimized: game bundles often carry hundreds of
 * mid-size frames, and skipping them left 40+ MB inside the published HTML.
 */
const MIN_OPTIMIZE_CHARS = 12_000;

/*
 * Keep the whole embedded image set under this many base64 characters (about
 * 12 MB of bytes). Larger bundles take too long to download; players give up
 * before the game starts.
 */
const MAX_TOTAL_IMAGE_CHARS = 16_000_000;

type EncodeSettings = {
  maxSide: number;
  quality: number;
};

/*
 * The first pass uses normal settings. If the bundle is still too heavy, the
 * biggest images are re-encoded with the next, stronger setting until it fits.
 */
const PASS_SETTINGS: EncodeSettings[] = [
  { maxSide: 1280, quality: 0.78 },
  { maxSide: 1024, quality: 0.7 },
  { maxSide: 800, quality: 0.62 },
  { maxSide: 640, quality: 0.55 },
];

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

function dataUrlBytes(dataUrl: string): number {
  return Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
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

function encodeWebp(canvas: HTMLCanvasElement, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(canvas.toDataURL('image/webp', quality));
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
      quality,
    );
  });
}

async function optimizeImageAsset(asset: GeneratedAsset, settings: EncodeSettings): Promise<GeneratedAsset> {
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

    /* Large textures and frames shrink a lot when their longest side is
     * capped; games draw them at screen size, not at full source size. */
    const scale = Math.min(1, settings.maxSide / Math.max(width, height));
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

    const candidate = await encodeWebp(canvas, settings.quality);

    if (!candidate.startsWith('data:image/webp') || candidate.length >= asset.dataUrl.length * 0.98) {
      return asset;
    }

    return {
      ...asset,
      dataUrl: candidate,
      byteLength: dataUrlBytes(candidate),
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

function totalDataUrlChars(assets: Record<string, GeneratedAsset>): number {
  return Object.values(assets).reduce((sum, asset) => sum + (asset?.dataUrl?.length || 0), 0);
}

/**
 * Raster assets dominate the published single-file HTML. Re-encode them to
 * WebP one at a time in the browser (same aspect ratio and alpha) when that
 * makes the file smaller, so the upload stays under Appwrite's per-file limit
 * without freezing or crashing the tab. If the image set is still too heavy
 * after the first pass, the largest images are shrunk further until the
 * bundle fits the budget. Game source files keep their original paths; data
 * URL MIME types work in img, CSS, and canvas/WebGL loaders.
 */
export async function optimizePublishAssets(
  assets: Record<string, GeneratedAsset>,
  options: { onProgress?: (progress: PublishAssetProgress) => void } = {},
): Promise<{ assets: Record<string, GeneratedAsset>; savedChars: number }> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { assets, savedChars: 0 };
  }

  const next: Record<string, GeneratedAsset> = { ...assets };
  const originalTotalChars = totalDataUrlChars(assets);
  const candidates = Object.entries(assets)
    .filter(([, asset]) => OPTIMIZABLE_IMAGE_DATA_URL.test(asset.dataUrl) && asset.dataUrl.length >= MIN_OPTIMIZE_CHARS)
    .sort((left, right) => right[1].dataUrl.length - left[1].dataUrl.length);
  const originals = new Map<string, GeneratedAsset>(candidates);
  const total = candidates.length;
  let processed = 0;

  if (total > 0) {
    options.onProgress?.({ processed, total, path: candidates[0][0] });
  }

  /* First pass: re-encode every raster image with the normal settings. */
  for (const [path, asset] of candidates) {
    await yieldToBrowser();

    next[path] = await optimizeImageAsset(asset, PASS_SETTINGS[0]);
    processed += 1;
    options.onProgress?.({ processed, total, path });
  }

  /* Extra passes: shrink the biggest remaining images step by step until the
   * embedded image set fits the bundle budget. Each image is re-encoded from
   * its original bytes, never from an already compressed copy. */
  let currentTotalChars = totalDataUrlChars(next);

  for (let stepIndex = 1; stepIndex < PASS_SETTINGS.length && currentTotalChars > MAX_TOTAL_IMAGE_CHARS; stepIndex++) {
    const settings = PASS_SETTINGS[stepIndex];
    const pathsBySize = [...originals.keys()].sort(
      (left, right) => (next[right]?.dataUrl.length || 0) - (next[left]?.dataUrl.length || 0),
    );

    for (const path of pathsBySize) {
      if (currentTotalChars <= MAX_TOTAL_IMAGE_CHARS) {
        break;
      }

      await yieldToBrowser();

      const original = originals.get(path);

      if (!original) {
        continue;
      }

      const current = next[path] || original;
      const stronger = await optimizeImageAsset(original, settings);

      if (stronger.dataUrl.length < current.dataUrl.length) {
        next[path] = stronger;
        currentTotalChars -= current.dataUrl.length - stronger.dataUrl.length;
      }
    }
  }

  return {
    assets: next,
    savedChars: Math.max(0, originalTotalChars - totalDataUrlChars(next)),
  };
}
