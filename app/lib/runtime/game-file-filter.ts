import type { Html5GameFile } from './html5-game-import';
import { probeModuleSyntax } from './js-syntax';

/*
 * Uploaded game ZIPs often carry project extras next to the game: tests,
 * tooling, README/package files, and occasionally a non-JavaScript file with
 * a .js/.mjs name (for example a Python capture script). Such files must not
 * reach the single-file preview or the published HTML: the bundler would
 * inject them as scripts and the page dies with a SyntaxError.
 */

const NON_GAME_DIR_SEGMENTS = new Set([
  'tools',
  'tool',
  'test',
  'tests',
  '__tests__',
  '__mocks__',
  'docs',
  'doc',
  'node_modules',
  '.git',
  '.github',
  '.vscode',
]);

const NON_GAME_EXTENSION = /\.(?:md|markdown|py|pyc|sh|bat|cmd|ps1|toml|blend)$/i;

const BINARY_OR_DATA_EXTENSION =
  /\.(?:png|jpe?g|webp|gif|ico|avif|bmp|tga|mp3|wav|ogg|m4a|mp4|webm|glb|gltf|fbx|obj|mtl|bin|wasm|woff2?|ttf|otf|ktx2|hdr|exr|basis|svg|txt|csv)$/i;

const CODE_LIKE_EXTENSION = /\.(?:html?|css|m?js|cjs|jsx|json)$/i;

const PUBLISH_ENTRY_CANDIDATES = new Set([
  'main.js',
  'game.js',
  'main.mjs',
  'game.mjs',
  'index.js',
  'app.js',
  'engine.js',
  'start.js',
  'src/main.js',
  'src/game.js',
  'src/main.mjs',
  'src/game.mjs',
]);

const NON_GAME_BASENAME: RegExp[] = [
  /^readme(?:\..*)?$/i,
  /^changelog(?:\..*)?$/i,
  /^licen[cs]e(?:\..*)?$/i,
  /^notice(?:\..*)?$/i,
  /^contributing(?:\..*)?$/i,
  /^security(?:\..*)?$/i,
  /^package(?:-lock)?\.json$/i,
  /^pnpm-lock\.ya?ml$/i,
  /^yarn\.lock$/i,
  /^bun\.lockb?$/i,
  /^tsconfig(?:\..*)?\.json$/i,
  /^(?:vite|webpack|rollup|esbuild|next|nuxt)\.config\.[cm]?[jt]s$/i,
  /^\.(?:gitignore|gitattributes|gitmodules|editorconfig|prettierrc.*|eslintrc.*|npmrc|nvmrc)$/i,
  /^\.DS_Store$/i,
  /^eslint\.config\.[cm]?[jt]s$/i,
  /^.*\.config\.[cm]?[jt]s$/i,
];

const SCRIPT_FILE = /\.(?:m?js|cjs|jsx)$/i;

export function normalizeGameFilePath(rawPath: string): string {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^(?:\/home\/project\/|\/project\/|home\/project\/|project\/|\/|\.\/)+/, '')
    .replace(/^\.\//, '');
}

export function isNonGamePath(rawPath: string): boolean {
  const clean = normalizeGameFilePath(rawPath);
  if (!clean) {
    return true;
  }

  const segments = clean.split('/');
  const base = segments[segments.length - 1] || '';

  if (segments.some((segment) => NON_GAME_DIR_SEGMENTS.has(segment.toLowerCase()))) {
    return true;
  }

  /* Hidden files and folders are tooling (.static_server*.cjs, .gitignore, etc.). */
  if (segments.some((segment) => segment.startsWith('.'))) {
    return true;
  }

  if (NON_GAME_EXTENSION.test(base)) {
    return true;
  }

  if (NON_GAME_BASENAME.some((pattern) => pattern.test(base))) {
    return true;
  }

  return false;
}

/** True when a .js/.mjs file is really JavaScript (not Python or another language). */
export function isValidGameScript(path: string, content: string): boolean {
  if (!SCRIPT_FILE.test(path) || !content.trim()) {
    return true;
  }

  return !probeModuleSyntax(content, path);
}

export function isBinaryOrDataAsset(path: string): boolean {
  return BINARY_OR_DATA_EXTENSION.test(normalizeGameFilePath(path));
}

function assetReferenceNames(path: string): string[] {
  const clean = normalizeGameFilePath(path);
  const names = new Set<string>([clean]);

  if (clean.startsWith('public/')) {
    names.add(clean.slice('public/'.length));
  }

  const base = clean.split('/').pop();
  if (base) {
    names.add(base);
  }

  return [...names].filter(Boolean);
}

function isReferencedByOtherFile(path: string, textFiles: Record<string, string>): boolean {
  const base = path.split('/').pop() || path;
  const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedPath = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const referencePattern = new RegExp(`(?:${escapedPath}|${escapedBase})`, 'i');

  for (const [otherPath, content] of Object.entries(textFiles)) {
    if (otherPath === path) {
      continue;
    }

    if (referencePattern.test(content)) {
      return true;
    }
  }

  return false;
}

/** Filter a validated upload into game files only. */
export function filterHtml5GameFiles(files: Html5GameFile[]): { files: Html5GameFile[]; dropped: string[] } {
  const textFiles: Record<string, string> = {};

  for (const file of files) {
    const path = normalizeGameFilePath(file.path);
    if (!path || isNonGamePath(path) || /\.(?:png|jpe?g|webp|gif|ico|avif|mp3|wav|ogg|m4a|mp4|webm|glb|fbx|bin|wasm|woff2?|ttf|otf|ktx2)$/i.test(path)) {
      continue;
    }

    try {
      textFiles[path] = new TextDecoder().decode(file.bytes);
    } catch {
      // ignore undecodable text
    }
  }

  const kept: Html5GameFile[] = [];
  const dropped: string[] = [];

  for (const file of files) {
    const path = normalizeGameFilePath(file.path);

    if (!path || isNonGamePath(path)) {
      dropped.push(path || file.path);
      continue;
    }

    const text = textFiles[path];

    if (text !== undefined && SCRIPT_FILE.test(path) && !isValidGameScript(path, text) && !isReferencedByOtherFile(path, textFiles)) {
      dropped.push(path);
      continue;
    }

    kept.push({ ...file, path });
  }

  return { files: kept, dropped };
}

type RecordEntry = string | { type?: string; isBinary?: boolean; content?: unknown } | undefined;

function recordTextContent(entry: RecordEntry): string | undefined {
  if (typeof entry === 'string') {
    return entry;
  }

  if (entry && typeof entry === 'object' && typeof entry.content === 'string') {
    return entry.content;
  }

  return undefined;
}

/** Filter workbench/publish file maps into game files only. */
export function filterGameFileRecord<T extends Record<string, RecordEntry>>(
  files: T,
): { files: Partial<T>; dropped: string[] } {
  const textFiles: Record<string, string> = {};

  for (const [rawPath, entry] of Object.entries(files)) {
    const path = normalizeGameFilePath(rawPath);
    if (!path || isNonGamePath(path)) {
      continue;
    }

    const text = recordTextContent(entry);
    if (text !== undefined && !/\.(?:png|jpe?g|webp|gif|ico|avif|mp3|wav|ogg|m4a|mp4|webm|glb|fbx|bin|wasm|woff2?|ttf|otf|ktx2)$/i.test(path)) {
      textFiles[path] = text;
    }
  }

  const kept: Record<string, RecordEntry> = {};
  const dropped: string[] = [];

  for (const [rawPath, entry] of Object.entries(files)) {
    const path = normalizeGameFilePath(rawPath);

    if (entry && typeof entry === 'object' && entry.type === 'directory') {
      continue;
    }

    if (!path || isNonGamePath(path)) {
      dropped.push(path || rawPath);
      continue;
    }

    const text = recordTextContent(entry);

    if (text !== undefined && SCRIPT_FILE.test(path) && !isValidGameScript(path, text) && !isReferencedByOtherFile(path, textFiles)) {
      dropped.push(path);
      continue;
    }

    kept[path] = entry;
  }

  return { files: kept as Partial<T>, dropped };
}

function pathIsReferenced(path: string, lowerCodeText: string): boolean {
  return assetReferenceNames(path).some((name) => lowerCodeText.includes(name.toLowerCase()));
}

/**
 * Publish-only filter: keep game code plus only the data assets that game
 * code actually uses. Uploaded ZIPs often contain preview videos, art source
 * files, prompt notes, and build scripts; inlining those made the published
 * HTML tens of megabytes and Appwrite rejected the upload.
 */
export function filterPublishFileRecord<T extends Record<string, RecordEntry>>(
  files: T,
  options: { keepPaths?: Iterable<string> } = {},
): { files: Partial<T>; dropped: string[] } {
  const baseFiltered = filterGameFileRecord(files);
  const kept = { ...(baseFiltered.files as Record<string, RecordEntry>) };
  const dropped = [...baseFiltered.dropped];
  const keepPaths = new Set(
    Array.from(options.keepPaths || []).map((path) => normalizeGameFilePath(path)).filter(Boolean),
  );

  const codeEntries = Object.entries(kept).filter(([rawPath, entry]) => {
    const path = normalizeGameFilePath(rawPath);
    if (!path || !CODE_LIKE_EXTENSION.test(path)) {
      return false;
    }

    const text = recordTextContent(entry);
    return text !== undefined;
  });

  /* Remove unreferenced JS tooling (for example scripts/standalone.js) while
   * preserving entry files and every script named by another game file. */
  const jsPaths = Object.keys(kept)
    .map((rawPath) => normalizeGameFilePath(rawPath))
    .filter((path) => SCRIPT_FILE.test(path));

  for (const [rawPath, entry] of Object.entries(kept)) {
    const path = normalizeGameFilePath(rawPath);
    if (!SCRIPT_FILE.test(path) || PUBLISH_ENTRY_CANDIDATES.has(path)) {
      continue;
    }

    const ownContent = codeEntries
      .filter(([otherRaw]) => normalizeGameFilePath(otherRaw) !== path)
      .map(([, other]) => (recordTextContent(other) || '').toLowerCase())
      .join('\n');
    const looksLikeBuildTooling = /(?:^|\/)(?:scripts?\/)?[^/]*(?:standalone|bundle|build|deploy|pack)[^/]*\.(?:m?js|cjs|jsx)$/i.test(
      path,
    );

    if (jsPaths.length > 1 && looksLikeBuildTooling && !pathIsReferenced(path, ownContent)) {
      delete kept[rawPath];
      dropped.push(path);
    }
  }

  const lowerCodeText = Object.entries(kept)
    .filter(([rawPath]) => CODE_LIKE_EXTENSION.test(normalizeGameFilePath(rawPath)))
    .map(([, entry]) => (recordTextContent(entry) || '').toLowerCase())
    .join('\n');

  /* Keep non-code files only when game code names them or they are explicit
   * keep-paths (for example Studio-generated assets loaded dynamically). */
  for (const [rawPath, entry] of Object.entries(kept)) {
    const path = normalizeGameFilePath(rawPath);
    if (!path || CODE_LIKE_EXTENSION.test(path) || keepPaths.has(path)) {
      continue;
    }

    if (entry && typeof entry === 'object' && entry.type === 'directory') {
      continue;
    }

    if (!isBinaryOrDataAsset(path)) {
      continue;
    }

    if (!pathIsReferenced(path, lowerCodeText)) {
      delete kept[rawPath];
      dropped.push(path);
    }
  }

  return { files: kept as Partial<T>, dropped };
}
