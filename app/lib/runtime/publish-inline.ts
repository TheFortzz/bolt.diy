/*
 * Make module-relative URL references survive single-file publishing.
 *
 * A game served from its folder can use `new URL('./worker.js',
 * import.meta.url)` or `new Worker('./x.js')`. After publishing, only one HTML
 * file exists, so `import.meta.url` is the HTML page URL and the worker is gone.
 * Rewrite those references to Blob/data URLs built from the project files.
 */

const EXTERNAL_SPEC = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

const MIME_BY_EXTENSION: Record<string, string> = {
  css: 'text/css',
  gif: 'image/gif',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  html: 'text/html',
  htm: 'text/html',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  js: 'text/javascript',
  json: 'application/json',
  m4a: 'audio/mp4',
  mjs: 'text/javascript',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  png: 'image/png',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  wav: 'audio/wav',
  webm: 'video/webm',
  webp: 'image/webp',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

function mimeFor(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase() || '';
  return MIME_BY_EXTENSION[extension] || 'application/octet-stream';
}

function resolveDotPath(path: string): string | null {
  const parts: string[] = [];

  for (const segment of path.split('/')) {
    if (!segment || segment === '.') {
      continue;
    }

    if (segment === '..') {
      if (!parts.length) {
        return null;
      }
      parts.pop();
      continue;
    }

    parts.push(segment);
  }

  return parts.join('/');
}

function resolveRelativePath(fromPath: string, spec: string): string | null {
  const clean = spec.split(/[?#]/, 1)[0];
  if (!clean) {
    return null;
  }

  if (clean.startsWith('/')) {
    return resolveDotPath(clean.slice(1));
  }

  const base = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1) : '';
  return resolveDotPath(base + clean);
}

function jsString(value: string): string {
  return JSON.stringify(value).replace(/<\//g, '<\\/');
}

function blobUrlExpression(source: string, mimeType: string): string {
  return `URL.createObjectURL(new Blob([${jsString(source)}], { type: ${jsString(mimeType)} }))`;
}

export type ModuleUrlFile = { text?: string; dataUrl?: string };

export type ModuleUrlRewrite = { from: string; spec: string; target: string };

export function inlineModuleRelativeUrls(
  source: string,
  fromPath: string,
  lookup: (resolvedPath: string) => ModuleUrlFile | undefined,
  depth = 0,
): { code: string; rewrites: ModuleUrlRewrite[] } {
  if (!source || depth > 2) {
    return { code: source, rewrites: [] };
  }

  const rewrites: ModuleUrlRewrite[] = [];

  const targetFor = (spec: string): { target: string; file: ModuleUrlFile } | null => {
    const trimmed = spec.trim();
    if (!trimmed || EXTERNAL_SPEC.test(trimmed)) {
      return null;
    }

    const target = resolveRelativePath(fromPath, trimmed);
    if (!target) {
      return null;
    }

    const file = lookup(target);
    if (!file || (file.text === undefined && !file.dataUrl)) {
      return null;
    }

    return { target, file };
  };

  const moduleOrDataExpression = (target: string, file: ModuleUrlFile, scriptMode: 'blob' | 'string'): string | null => {
    if (file.dataUrl && file.text === undefined) {
      return scriptMode === 'blob' ? `new URL(${jsString(file.dataUrl)})` : jsString(file.dataUrl);
    }

    if (file.text === undefined) {
      return null;
    }

    if (/\.(?:m?js|cjs|jsx)$/i.test(target)) {
      const nested = inlineModuleRelativeUrls(file.text, target, lookup, depth + 1);
      const expression = blobUrlExpression(nested.code, 'text/javascript');
      return scriptMode === 'blob' ? `new URL(${expression})` : expression;
    }

    const dataUrl = `data:${mimeFor(target)};charset=utf-8,${encodeURIComponent(file.text)}`;
    return scriptMode === 'blob' ? `new URL(${jsString(dataUrl)})` : jsString(dataUrl);
  };

  let code = source;

  code = code.replace(
    /\bnew\s+URL\s*\(\s*(["'])([^"']+)\1\s*,\s*import\.meta\.url\s*\)/g,
    (match, _quote: string, spec: string) => {
      const resolved = targetFor(spec);
      if (!resolved) {
        return match;
      }

      const expression = moduleOrDataExpression(resolved.target, resolved.file, 'blob');
      if (!expression) {
        return match;
      }

      rewrites.push({ from: fromPath, spec, target: resolved.target });
      return expression;
    },
  );

  code = code.replace(
    /\bnew\s+Worker\s*\(\s*(["'])([^"']+)\1/g,
    (match, _quote: string, spec: string) => {
      const resolved = targetFor(spec);
      if (!resolved) {
        return match;
      }

      const expression = moduleOrDataExpression(resolved.target, resolved.file, 'string');
      if (!expression) {
        return match;
      }

      rewrites.push({ from: fromPath, spec, target: resolved.target });
      return `new Worker(${expression}`;
    },
  );

  code = code.replace(
    /\baddModule\s*\(\s*(["'])([^"']+)\1/g,
    (match, _quote: string, spec: string) => {
      const resolved = targetFor(spec);
      if (!resolved) {
        return match;
      }

      const expression = moduleOrDataExpression(resolved.target, resolved.file, 'string');
      if (!expression) {
        return match;
      }

      rewrites.push({ from: fromPath, spec, target: resolved.target });
      return `addModule(${expression}`;
    },
  );

  return { code, rewrites };
}
