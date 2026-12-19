import type { GeneratedAsset } from '~/lib/stores/generated-assets';

const OPTIMIZABLE_IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g);base64,/i;
const MIN_OPTIMIZE_CHARS = 350_000;

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not decode image asset.'));
    image.src = dataUrl;
  });
}

async function optimizeImageAsset(asset: GeneratedAsset): Promise<GeneratedAsset> {
  if (!OPTIMIZABLE_IMAGE_DATA_URL.test(asset.dataUrl) || asset.dataUrl.length < MIN_OPTIMIZE_CHARS) {
    return asset;
  }

  try {
    const image = await loadImage(asset.dataUrl);
    const width = image.naturalWidth;
    const height = image.naturalHeight;

    if (!width || !height) {
      return asset;
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');

    if (!ctx) {
      return asset;
    }

    ctx.drawImage(image, 0, 0);

    let best = asset.dataUrl;

    for (const quality of [0.92, 0.82]) {
      const candidate = canvas.toDataURL('image/webp', quality);

      if (candidate.startsWith('data:image/webp') && candidate.length < best.length) {
        best = candidate;
      }
    }

    if (best.length >= asset.dataUrl.length * 0.98) {
      return asset;
    }

    return {
      ...asset,
      dataUrl: best,
      byteLength: Math.floor(((best.length - best.indexOf(',') - 1) * 3) / 4),
    };
  } catch {
    return asset;
  }
}

/**
 * Large PNG/JPEG assets dominate the published single-file HTML. Re-encode
 * them to WebP in the browser (same dimensions and alpha) when that makes the
 * file smaller, so the upload fits Appwrite's per-file limit. Game source
 * files keep their original paths; data URL MIME types work in img, CSS, and
 * canvas/WebGL loaders.
 */
export async function optimizePublishAssets(
  assets: Record<string, GeneratedAsset>,
): Promise<{ assets: Record<string, GeneratedAsset>; savedChars: number }> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { assets, savedChars: 0 };
  }

  const entries = await Promise.all(
    Object.entries(assets).map(async ([path, asset]) => {
      const optimized = await optimizeImageAsset(asset);
      return [path, optimized] as const;
    }),
  );
  const next = Object.fromEntries(entries);
  const savedChars = Object.entries(assets).reduce(
    (total, [path, asset]) => total + Math.max(0, asset.dataUrl.length - (next[path]?.dataUrl.length || 0)),
    0,
  );

  return { assets: next, savedChars };
}
