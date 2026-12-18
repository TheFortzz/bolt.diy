/*
 * Temporary upload/publish diagnostics.
 *
 * Every step from "game uploaded" to "game published" prints one readable
 * "[FortzDiag] step :: {json}" line in the browser console. The full report is
 * kept on window.__FORTZ_DIAG__ and can be copied with
 *   copy(window.__FORTZ_DIAG_REPORT__())
 */

export type FortzDiagEntry = { time: string; step: string; data: unknown };

const MAX_LOG_CHARS = 60_000;
const MAX_REFS = 120;

const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'avif',
  'ico',
  'bmp',
  'mp3',
  'wav',
  'ogg',
  'm4a',
  'mp4',
  'webm',
  'glb',
  'fbx',
  'bin',
  'wasm',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'ktx2',
]);

function safeStringify(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  try {
    const json = JSON.stringify(value, (_key, item) => {
      if (item instanceof Uint8Array) {
        return `<Uint8Array ${item.length} bytes>`;
      }

      return item;
    });

    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

export function fortzDiag(step: string, data?: unknown): void {
  try {
    if (typeof window !== 'undefined') {
      const target = window as typeof window & {
        __FORTZ_DIAG__?: FortzDiagEntry[];
        __FORTZ_DIAG_REPORT__?: () => string;
        __FORTZ_DIAG_COPY__?: () => Promise<string>;
      };

      if (!Array.isArray(target.__FORTZ_DIAG__)) {
        target.__FORTZ_DIAG__ = [];
      }

      target.__FORTZ_DIAG__.push({ time: new Date().toISOString(), step, data });
      target.__FORTZ_DIAG_REPORT__ = () => JSON.stringify(target.__FORTZ_DIAG__, null, 2);
      target.__FORTZ_DIAG_COPY__ = async () => {
        const report = target.__FORTZ_DIAG_REPORT__?.() || '[]';

        try {
          await navigator.clipboard.writeText(report);
        } catch {
          // Clipboard can be blocked; the report stays in the console.
        }

        return report;
      };
    }

    let text = safeStringify(data);

    if (text.length > MAX_LOG_CHARS) {
      text = `${text.slice(0, MAX_LOG_CHARS)}… [truncated ${text.length - MAX_LOG_CHARS} chars; use copy(window.__FORTZ_DIAG_REPORT__())]`;
    }

    // eslint-disable-next-line no-console
    console.log(`[FortzDiag] ${step} :: ${text}`);
  } catch (error) {
    try {
      // eslint-disable-next-line no-console
      console.log('[FortzDiag] log failed', step, error);
    } catch {
      // ignore
    }
  }
}

function normalizePath(rawPath: string): string {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^(?:\/home\/project\/|\/project\/|home\/project\/|project\/|\/|\.\/)+/, '')
    .replace(/^\.\//, '');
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

function extensionOf(path: string): string {
  const name = path.split('/').pop() || '';
  const index = name.lastIndexOf('.');
  return index < 0 ? '' : name.slice(index + 1).toLowerCase();
}

function isBinaryExtension(path: string): boolean {
  return BINARY_EXTENSIONS.has(extensionOf(path));
}

function utf8Length(text: string): number {
  try {
    return new TextEncoder().encode(text).byteLength;
  } catch {
    return text.length;
  }
}

function cleanDataUrlBytes(value: string): number {
  const comma = value.indexOf(',');
  return comma < 0 ? 0 : Math.floor(((value.length - comma - 1) * 3) / 4);
}

export type FortzFileSummary = {
  path: string;
  kind: string;
  bytes: number;
  hasContent: boolean;
};

export type FortzTextFiles = Record<string, string>;

/**
 * Accepts the shapes used by uploads ({ path, bytes, mimeType }[]),
 * the workbench store ({ [path]: Dirent | string | Uint8Array }) and the
 * raw postMessage payload ({ [path]: string | { content } }).
 */
export function summarizeFortzFiles(input: unknown): FortzFileSummary[] {
  const result: FortzFileSummary[] = [];

  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== 'object') {
        continue;
      }

      const entry = item as { path?: unknown; bytes?: unknown; mimeType?: unknown };
      const path = normalizePath(String(entry.path || ''));
      if (!path) {
        continue;
      }

      if (entry.bytes instanceof Uint8Array) {
        result.push({
          path,
          kind: isBinaryExtension(path) ? 'binary' : 'bytes',
          bytes: entry.bytes.length,
          hasContent: entry.bytes.length > 0,
        });
      } else if (typeof entry.bytes === 'number') {
        result.push({
          path,
          kind: isBinaryExtension(path) ? 'binary' : 'bytes',
          bytes: entry.bytes,
          hasContent: entry.bytes > 0,
        });
      } else {
        result.push({ path, kind: 'unknown', bytes: 0, hasContent: false });
      }
    }

    return result.sort((left, right) => left.path.localeCompare(right.path));
  }

  if (!input || typeof input !== 'object') {
    return result;
  }

  for (const [rawPath, rawValue] of Object.entries(input as Record<string, unknown>)) {
    const path = normalizePath(rawPath);
    if (!path || rawPath.startsWith('/home/project/.')) {
      continue;
    }

    const binaryByExtension = isBinaryExtension(path);
    let kind = 'unknown';
    let bytes = 0;
    let hasContent = false;

    if (typeof rawValue === 'string') {
      hasContent = rawValue.length > 0;
      if (/^data:[^,]*;base64,/.test(rawValue)) {
        kind = 'data-url';
        bytes = cleanDataUrlBytes(rawValue);
      } else {
        kind = binaryByExtension ? 'binary-string' : 'text';
        bytes = utf8Length(rawValue);
      }
    } else if (rawValue instanceof Uint8Array) {
      kind = binaryByExtension ? 'binary' : 'bytes';
      bytes = rawValue.length;
      hasContent = bytes > 0;
    } else if (rawValue && typeof rawValue === 'object') {
      const dirent = rawValue as { type?: unknown; isBinary?: unknown; content?: unknown };

      if (typeof dirent.content === 'string') {
        const content = dirent.content;
        hasContent = content.length > 0;
        if (/^data:[^,]*;base64,/.test(content)) {
          kind = 'data-url';
          bytes = cleanDataUrlBytes(content);
        } else if (dirent.isBinary || binaryByExtension) {
          kind = hasContent ? 'binary-string' : 'binary-empty';
          bytes = hasContent ? utf8Length(content) : 0;
        } else {
          kind = 'text';
          bytes = utf8Length(content);
        }
      } else if (dirent.content instanceof Uint8Array) {
        kind = 'binary';
        bytes = dirent.content.length;
        hasContent = bytes > 0;
      } else if (dirent.type === 'directory') {
        kind = 'dir';
      } else if (dirent.isBinary) {
        kind = 'binary-empty';
      }
    }

    result.push({ path, kind, bytes, hasContent });
  }

  return result.sort((left, right) => left.path.localeCompare(right.path));
}

export function extractFortzTextFiles(input: unknown): FortzTextFiles {
  const files: FortzTextFiles = {};

  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== 'object') {
        continue;
      }

      const entry = item as { path?: unknown; bytes?: unknown };
      const path = normalizePath(String(entry.path || ''));

      if (!path || isBinaryExtension(path) || !(entry.bytes instanceof Uint8Array)) {
        continue;
      }

      try {
        files[path] = new TextDecoder().decode(entry.bytes);
      } catch {
        // ignore undecodable file
      }
    }

    return files;
  }

  if (!input || typeof input !== 'object') {
    return files;
  }

  for (const [rawPath, rawValue] of Object.entries(input as Record<string, unknown>)) {
    const path = normalizePath(rawPath);
    if (!path || isBinaryExtension(path)) {
      continue;
    }

    if (typeof rawValue === 'string' && !/^data:[^,]*;base64,/.test(rawValue)) {
      files[path] = rawValue;
    } else if (rawValue instanceof Uint8Array) {
      try {
        files[path] = new TextDecoder().decode(rawValue);
      } catch {
        // ignore
      }
    } else if (rawValue && typeof rawValue === 'object') {
      const content = (rawValue as { content?: unknown }).content;
      if (typeof content === 'string' && !/^data:[^,]*;base64,/.test(content)) {
        files[path] = content;
      } else if (content instanceof Uint8Array) {
        try {
          files[path] = new TextDecoder().decode(content);
        } catch {
          // ignore
        }
      }
    }
  }

  return files;
}

type ResolvedRef = {
  ref: string;
  from?: string;
  via?: string;
  status: 'found' | 'missing' | 'ambiguous' | 'external' | 'empty';
  path?: string;
  how?: string;
  candidates?: string[];
};

function isExternalRef(ref: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref) || ref.startsWith('#');
}

export function analyzeFortzProjectFiles(input: unknown, extraAvailablePaths: string[] = []) {
  const summaries = summarizeFortzFiles(input);
  const textFiles = extractFortzTextFiles(input);
  const pathList = summaries.filter((file) => file.kind !== 'dir').map((file) => file.path);
  const availableSet = new Set<string>(pathList);

  for (const extra of extraAvailablePaths) {
    const clean = normalizePath(extra);
    if (clean) {
      availableSet.add(clean);
    }
  }

  if (!pathList.length && extraAvailablePaths.length) {
    for (const extra of extraAvailablePaths) {
      const clean = normalizePath(extra);
      if (clean) {
        pathList.push(clean);
      }
    }
  }

  const allPaths = [...availableSet];
  const lowerPathMap = new Map<string, string>();
  for (const path of pathList) {
    lowerPathMap.set(path.toLowerCase(), path);
  }

  const resolveRef = (rawRef: string, fromPath?: string, via?: string): ResolvedRef => {
    const trimmed = String(rawRef || '').trim();
    if (!trimmed) {
      return { ref: rawRef, from: fromPath, via, status: 'empty' };
    }

    if (isExternalRef(trimmed)) {
      return { ref: trimmed, from: fromPath, via, status: 'external' };
    }

    const refPath = trimmed.split(/[?#]/, 1)[0];
    let decoded = refPath;
    try {
      decoded = decodeURIComponent(refPath);
    } catch {
      // keep raw
    }

    const exactClean = normalizePath(decoded).replace(/^\.\//, '');
    const exactLower = lowerPathMap.get(exactClean.toLowerCase());
    if (exactClean && exactLower) {
      return { ref: trimmed, from: fromPath, via, status: 'found', path: exactLower, how: 'exact' };
    }

    if (fromPath && fromPath.includes('/')) {
      const dir = fromPath.slice(0, fromPath.lastIndexOf('/') + 1);
      const joined = resolveDotPath(dir + exactClean);
      const joinedLower = joined && lowerPathMap.get(joined.toLowerCase());
      if (joinedLower) {
        return { ref: trimmed, from: fromPath, via, status: 'found', path: joinedLower, how: 'relative-to-file' };
      }
    }

    for (const prefix of ['src/', 'public/', 'dist/']) {
      const prefixed = lowerPathMap.get(`${prefix}${exactClean}`.toLowerCase());
      if (prefixed) {
        return { ref: trimmed, from: fromPath, via, status: 'found', path: prefixed, how: `server-${prefix}` };
      }
    }

    const suffixMatches = allPaths.filter((path) => path.toLowerCase().endsWith(`/${exactClean.toLowerCase()}`));
    if (suffixMatches.length === 1) {
      return { ref: trimmed, from: fromPath, via, status: 'found', path: suffixMatches[0], how: 'suffix' };
    }

    if (suffixMatches.length > 1) {
      return { ref: trimmed, from: fromPath, via, status: 'ambiguous', candidates: suffixMatches.slice(0, 5) };
    }

    return { ref: trimmed, from: fromPath, via, status: 'missing' };
  };

  const entry =
    pathList.find((path) => path.toLowerCase() === 'index.html') ||
    pathList.find((path) => /\.html?$/i.test(path)) ||
    null;

  const scripts: ResolvedRef[] = [];
  const styles: ResolvedRef[] = [];
  const assetRefs: ResolvedRef[] = [];
  const jsRefs: ResolvedRef[] = [];
  const bareImports: Array<{ from: string; specifier: string }> = [];

  const addAssetRef = (rawRef: string, from: string, via: string) => {
    if (!rawRef || assetRefs.length >= MAX_REFS) {
      return;
    }

    const trimmed = rawRef.trim().split(/\s+/)[0] || '';
    if (!trimmed) {
      return;
    }

    assetRefs.push(resolveRef(trimmed, from, via));
  };

  for (const [path, content] of Object.entries(textFiles)) {
    if (/\.html?$/i.test(path)) {
      for (const match of content.matchAll(/<script\b([^>]*)>/gi)) {
        const attributes = match[1] || '';
        const src = attributes.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
        if (src && !isExternalRef(src)) {
          const resolved = resolveRef(src, path, 'script-tag');
          const isModule = /\btype\s*=\s*["']?module/i.test(attributes);
          scripts.push({ ...resolved, via: isModule ? 'script-tag(module)' : 'script-tag' });
        }
      }

      for (const match of content.matchAll(/<link\b[^>]*>/gi)) {
        const tag = match[0];
        const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
        if (!href || isExternalRef(href)) {
          continue;
        }

        if (/rel\s*=\s*["'][^"']*stylesheet/i.test(tag) || /\.css(?:$|[?#])/i.test(href)) {
          styles.push(resolveRef(href, path, 'link-tag'));
        } else {
          addAssetRef(href, path, 'link-tag');
        }
      }

      for (const match of content.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
        addAssetRef(match[1], path, 'img-src');
      }

      for (const match of content.matchAll(/<(?:audio|video|source)\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
        addAssetRef(match[1], path, 'media-src');
      }

      for (const match of content.matchAll(/\bsrcset\s*=\s*["']([^"']+)["']/gi)) {
        for (const candidate of match[1].split(',')) {
          addAssetRef(candidate, path, 'srcset');
        }
      }

      for (const match of content.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
        addAssetRef(match[1], path, 'css-url');
      }
    } else if (/\.css$/i.test(path)) {
      for (const match of content.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
        addAssetRef(match[1], path, 'css-url');
      }
    }

    if (/\.(?:m?js|jsx)$/i.test(path) || /\.html?$/i.test(path)) {
      const source = content;

      const addJsRef = (rawRef: string, via: string) => {
        const ref = rawRef.trim();
        if (!ref || ref.includes('${') || ref.startsWith('#')) {
          return;
        }
        if (isExternalRef(ref)) {
          return;
        }

        const resolved = resolveRef(ref, path, via);

        /*
         * Bare module specifiers ("three", "gsap") are not local file paths:
         * only record them separately so they are not reported as missing.
         */
        if (!ref.startsWith('.') && !ref.startsWith('/') && !/^[a-z0-9_-]+\/./i.test(ref) && /^[a-z0-9@_-]+$/i.test(ref)) {
          if (bareImports.length < MAX_REFS && /import|from/i.test(via)) {
            bareImports.push({ from: path, specifier: ref });
          }
          return;
        }

        if (jsRefs.length < MAX_REFS) {
          jsRefs.push(resolved);
        }
      };

      for (const match of source.matchAll(/\bfrom\s*["']([^"']+)["']/g)) {
        addJsRef(match[1], 'static-import');
      }

      for (const match of source.matchAll(/\bimport\s*["']([^"']+)["']/g)) {
        addJsRef(match[1], 'side-effect-import');
      }

      for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
        addJsRef(match[1], 'dynamic-import');
      }

      for (const match of source.matchAll(/\b(?:fetch|XMLHttpRequest\.open|new\s+Worker|new\s+Audio|new\s+Image|loadFile|loadJSON|load)\s*\(\s*(?:["'][A-Z]+["']\s*,\s*)?["']([^"']+)["']/g)) {
        addJsRef(match[1], 'runtime-load');
      }

      for (const match of source.matchAll(/\.src\s*=\s*["']([^"']+)["']/g)) {
        addJsRef(match[1], 'src-assignment');
      }

      for (const match of source.matchAll(/["'`]([^"'`\s]+\.(?:png|jpe?g|webp|gif|svg|mp3|wav|ogg|m4a|json|glb|gltf|fbx|obj|mtl|bin|txt|csv|wasm|woff2?|ttf|otf|css|js|mjs))["'`]/gi)) {
        addJsRef(match[1], 'asset-literal');
      }
    }
  }

  const dedupeRefs = (refs: ResolvedRef[]) => {
    const seen = new Set<string>();
    const output: ResolvedRef[] = [];
    for (const ref of refs) {
      const key = `${ref.from || ''}|${ref.via || ''}|${ref.ref}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      output.push(ref);
    }
    return output.slice(0, MAX_REFS);
  };

  const dedupedAssets = dedupeRefs(assetRefs);
  const dedupedJs = dedupeRefs(jsRefs);
  const dedupedScripts = dedupeRefs(scripts);
  const dedupedStyles = dedupeRefs(styles);
  const allChecked = [...dedupedScripts, ...dedupedStyles, ...dedupedAssets, ...dedupedJs];
  const missing = allChecked.filter((ref) => ref.status === 'missing');
  const ambiguous = allChecked.filter((ref) => ref.status === 'ambiguous');

  return {
    fileCount: summaries.length,
    totalBytes: summaries.reduce((sum, file) => sum + file.bytes, 0),
    files: summaries.map(
      (file) => `${file.path} [${file.kind}, ${file.bytes}B${file.hasContent ? '' : ', NO-BYTES'}]`,
    ),
    entry,
    entryPreview: entry && textFiles[entry] ? textFiles[entry].slice(0, 1200) : null,
    scripts: dedupedScripts,
    styles: dedupedStyles,
    assetRefs: dedupedAssets,
    jsRefs: dedupedJs,
    bareImports,
    missing,
    ambiguous,
    binaryFiles: summaries.filter((file) => file.kind.startsWith('binary') && file.path !== entry).map((file) => file.path),
    emptyBinaryFiles: summaries
      .filter((file) => file.kind.startsWith('binary') && !file.hasContent)
      .map((file) => file.path),
  };
}
