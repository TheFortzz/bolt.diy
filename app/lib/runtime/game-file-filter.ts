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

const NON_GAME_EXTENSION = /\.(?:md|markdown|py|pyc|sh|bat|cmd|ps1|toml)$/i;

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
