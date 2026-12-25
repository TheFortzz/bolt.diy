import { normalizeGameFilePath } from './game-file-filter';

/**
 * Games run inside the browser sandbox. Only HTML, CSS, and JavaScript files
 * are allowed in a published project; shell scripts, binaries, images, and
 * every other file type must be removed before publishing.
 */

export const ALLOWED_PUBLISH_EXTENSIONS = ['.html', '.htm', '.css', '.js', '.mjs', '.cjs'] as const;

const ALLOWED_PUBLISH_EXTENSION = /\.(?:html?|css|m?js|cjs)$/i;

const REJECTED_PUBLISH_HEADER = 'Game rejected: only HTML, CSS, and JavaScript files are allowed.';

const REJECTED_PUBLISH_WHY =
  'Why: games run inside the browser sandbox. Shell scripts, executables, and other file types are not allowed.';

export type PublishFileCheckResult = {
  ok: boolean;
  rejected: string[];
  error: string;
};

export function isAllowedPublishFile(path: string): boolean {
  const clean = normalizeGameFilePath(path);

  if (!clean) {
    return false;
  }

  const name = clean.split('/').pop() || '';

  return ALLOWED_PUBLISH_EXTENSION.test(name);
}

/** Return the base file names (with extension) that are not allowed. */
export function findRejectedPublishFiles(paths: Iterable<string>): string[] {
  const rejected = new Set<string>();

  for (const rawPath of paths) {
    const clean = normalizeGameFilePath(rawPath);

    if (!clean || isAllowedPublishFile(clean)) {
      continue;
    }

    rejected.add(clean.split('/').pop() || clean);
  }

  return [...rejected].sort((left, right) => {
    const lowerLeft = left.toLowerCase();
    const lowerRight = right.toLowerCase();

    if (lowerLeft !== lowerRight) {
      return lowerLeft < lowerRight ? -1 : 1;
    }

    return left < right ? -1 : left > right ? 1 : 0;
  });
}

export function checkPublishFiles(paths: Iterable<string>): PublishFileCheckResult {
  const rejected = findRejectedPublishFiles(paths);

  if (rejected.length === 0) {
    return { ok: true, rejected: [], error: '' };
  }

  const error = [
    REJECTED_PUBLISH_HEADER,
    `Remove these files and publish again: ${rejected.join(', ')}.`,
    REJECTED_PUBLISH_WHY,
  ].join('\n');

  return { ok: false, rejected, error };
}

/** Collect file paths from a workbench/store file map, skipping directories. */
export function collectProjectFilePaths(
  files: Record<string, unknown>,
  extraPaths: Iterable<string> = [],
): string[] {
  const paths: string[] = [];

  for (const [rawPath, entry] of Object.entries(files || {})) {
    if (entry && typeof entry === 'object' && (entry as { type?: string }).type === 'directory') {
      continue;
    }

    const clean = normalizeGameFilePath(rawPath);

    if (clean) {
      paths.push(clean);
    }
  }

  for (const rawPath of extraPaths) {
    const clean = normalizeGameFilePath(rawPath);

    if (clean) {
      paths.push(clean);
    }
  }

  return paths;
}
