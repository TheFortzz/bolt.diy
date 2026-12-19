import { map } from 'nanostores';

export interface GeneratedAsset {
  id: string;
  path: string;
  dataUrl: string;
  byteLength: number;
}

// Binary payloads stay out of agent context; the preview uses these URLs only.
export const generatedAssets = map<Record<string, GeneratedAsset>>({});

function normalizeAssetReference(value: string): string {
  let path = value.trim();

  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep malformed percent-encoded references as-is.
  }

  path = path
    .replace(/[?#].*$/, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
  return path;
}

export function inlineGeneratedAssetUrls(html: string, assets: Record<string, GeneratedAsset>) {
  const urls = new Map<string, string>();

  for (const asset of Object.values(assets)) {
    const normalized = normalizeAssetReference(asset.path);
    if (!normalized) {
      continue;
    }

    urls.set(normalized, asset.dataUrl);

    // Files under public/ are served from the site root: /art/logo.png and
    // ./art/logo.png both mean public/art/logo.png.
    if (normalized.startsWith('public/') && !urls.has(normalized.slice('public/'.length))) {
      urls.set(normalized.slice('public/'.length), asset.dataUrl);
    }

    const base = normalized.split('/').pop();
    if (base && !urls.has(base)) {
      let baseIsUnique = true;
      for (const other of Object.values(assets)) {
        if (normalizeAssetReference(other.path).split('/').pop() === base && normalizeAssetReference(other.path) !== normalized) {
          baseIsUnique = false;
          break;
        }
      }
      if (baseIsUnique) {
        urls.set(base, asset.dataUrl);
      }
    }
  }

  const replacePath = (rawPath: string) => urls.get(normalizeAssetReference(rawPath));

  let output = html.replace(/([\"'`])([^\"'`\n]+)\1/g, (match, quote: string, path: string) => {
    const url = replacePath(path);
    return url ? `${quote}${url}${quote}` : match;
  });

  output = output.replace(/url\(\s*([\"']?)([^\"'()\s]+)\1\s*\)/gi, (match, _quote: string, path: string) => {
    const url = replacePath(path);
    return url ? `url(\"${url}\")` : match;
  });

  return output;
}
