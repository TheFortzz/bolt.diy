/*
 * Single-file publishing helpers.
 *
 * A game served from its folder can use `new URL('./worker.js',
 * import.meta.url)`, `new Worker('./x.js')`, or nested workers like
 * `new URL('./grid.js?field', import.meta.url)` inside worker code. After
 * publishing, only one HTML file exists, so relative worker files are gone.
 *
 * - Main-thread ES module graphs are collected into import-map data URLs with
 *   virtual specifiers (`fortz-module/<path>`); this is linear in size and
 *   supports circular imports.
 * - Worker module graphs become self-contained runtime expressions that create
 *   Blob URLs for every module in dependency order (using the real source, not
 *   nested base64) and preserve `?field` worker markers.
 */

const EXTERNAL_SPEC = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

export const FORTZ_MODULE_PREFIX = 'fortz-module/';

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

export function resolveRelativeModulePath(fromPath: string, spec: string): string | null {
  return resolveRelativePath(fromPath, spec);
}

function jsString(value: string): string {
  return JSON.stringify(value).replace(/<\//g, '<\\/');
}

function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';

  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }

  return btoa(binary);
}

function moduleDataUrl(source: string): string {
  return `data:text/javascript;base64,${utf8Base64(source)}`;
}

export type ModuleUrlFile = { text?: string; dataUrl?: string };

export type ModuleUrlRewrite = { from: string; spec: string; target: string };

type BundleState = {
  moduleExprCache: Map<string, string | null>;
  stack: string[];
};

function isScriptPath(path: string): boolean {
  return /\.(?:m?js|cjs|jsx)$/i.test(path);
}

function isStylesheetPath(path: string): boolean {
  return /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)$/i.test(path);
}

function targetFor(
  fromPath: string,
  spec: string,
  lookup: (resolvedPath: string) => ModuleUrlFile | undefined,
): { target: string; query: string; field: boolean; file: ModuleUrlFile } | null {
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

  const queryIndex = trimmed.indexOf('?');
  const query = queryIndex >= 0 ? trimmed.slice(queryIndex).split('#', 1)[0] : '';

  return { target, query, field: /(?:^|[?&])field(?:$|[&#])/.test(query), file };
}

type ModuleSegment = { literal: string } | { expression: string };

/**
 * Build a runtime JavaScript expression that returns a Blob URL string for a
 * self-contained module worker graph rooted at `path`. Every dependency is
 * converted to its own Blob URL in post-order and embedded as a literal static
 * import specifier, so no relative URL survives in the worker.
 */
function buildWorkerModuleExpression(
  path: string,
  fieldWorker: boolean,
  lookup: (resolvedPath: string) => ModuleUrlFile | undefined,
  state: BundleState,
  rewrites?: ModuleUrlRewrite[],
): string | null {
  const key = `${path}${fieldWorker ? '?field' : ''}`;

  if (state.moduleExprCache.has(key)) {
    return state.moduleExprCache.get(key) ?? null;
  }

  if (state.stack.includes(path) || state.stack.length > 24) {
    return null;
  }

  const file = lookup(path);
  if (!file || file.text === undefined) {
    state.moduleExprCache.set(key, null);
    return null;
  }

  state.stack.push(path);

  let code = file.text;
  const expressions = new Map<string, string>();
  let tokenIndex = 0;

  const addToken = (expression: string): string => {
    const token = `\u0001FZ${tokenIndex++}\u0001`;
    expressions.set(token, expression);
    return token;
  };

  const dependencyExpression = (
    fromPath: string,
    spec: string,
    scriptMode: 'blob' | 'quoted',
  ): string | null => {
    const resolved = targetFor(fromPath, spec, lookup);
    if (!resolved) {
      return null;
    }

    rewrites?.push({ from: fromPath, spec, target: resolved.target });

    if (isScriptPath(resolved.target)) {
      const expression = buildWorkerModuleExpression(
        resolved.target,
        resolved.field,
        lookup,
        state,
        rewrites,
      );
      if (expression === null) {
        return null;
      }

      if (scriptMode === 'blob') {
        /* Generator expression that evaluates to inner module source code
         * `new URL("blob:...")`. */
        return `(function(u){return 'new URL(' + JSON.stringify(u) + ')';})(${expression})`;
      }

      /* Generator expression that evaluates to inner module source code
       * `"blob:..."`. */
      return `('"' + (${expression}) + '"')`;
    }

    const dataUrl =
      resolved.file.dataUrl ??
      `data:${mimeFor(resolved.target)};charset=utf-8,${encodeURIComponent(resolved.file.text ?? '')}`;

    if (scriptMode === 'blob') {
      return jsString(`new URL(${jsString(dataUrl)})`);
    }

    return jsString(`"${dataUrl}"`);
  };

  /*
   * Replace every relative sequence that must become a runtime value with a
   * unique token, then split the source into literal/expression segments.
   * Worker patterns run first so nested workers inside this module are already
   * self-contained expressions.
   */
  code = code.replace(
    /\bnew\s+URL\s*\(\s*(["'])([^"']+)\1\s*,\s*import\.meta\.url\s*\)/g,
    (match, _quote: string, spec: string) => {
      const expression = dependencyExpression(path, spec, 'blob');
      return expression === null ? match : addToken(expression);
    },
  );

  code = code.replace(
    /(\bnew\s+Worker\s*\(\s*)(["'])([^"']+)\2/g,
    (match, prefix: string, _quote: string, spec: string) => {
      const expression = dependencyExpression(path, spec, 'quoted');
      return expression === null ? match : `${prefix}${addToken(expression)}`;
    },
  );

  code = code.replace(
    /(\baddModule\s*\(\s*)(["'])([^"']+)\2/g,
    (match, prefix: string, _quote: string, spec: string) => {
      const expression = dependencyExpression(path, spec, 'quoted');
      return expression === null ? match : `${prefix}${addToken(expression)}`;
    },
  );

  code = code.replace(
    /(\bfrom\s*)(["'])(\.[^"']+)\2/g,
    (match, prefix: string, _quote: string, spec: string) => {
      const expression = dependencyExpression(path, spec, 'quoted');
      return expression === null ? match : `${prefix}${addToken(expression)}`;
    },
  );

  code = code.replace(
    /(\bimport\s*)(["'])(\.[^"']+)\2/g,
    (match, prefix: string, _quote: string, spec: string) => {
      const expression = dependencyExpression(path, spec, 'quoted');
      return expression === null ? match : `${prefix}${addToken(expression)}`;
    },
  );

  code = code.replace(
    /(\bimport\s*\(\s*)(["'])(\.[^"']+)\2(\s*\))/g,
    (match, prefix: string, _quote: string, spec: string, suffix: string) => {
      const expression = dependencyExpression(path, spec, 'quoted');
      return expression === null ? match : `${prefix}${addToken(expression)}${suffix}`;
    },
  );

  if (fieldWorker) {
    code = code.replace(/import\.meta\.url\.endsWith\(\s*(["'])\?field\1\s*\)/g, 'true');
  }

  const segments: ModuleSegment[] = [];
  const tokenRe = /\u0001FZ\d+\u0001/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(code)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ literal: code.slice(lastIndex, match.index) });
    }

    const expression = expressions.get(match[0]);
    if (expression !== undefined) {
      segments.push({ expression });
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < code.length) {
    segments.push({ literal: code.slice(lastIndex) });
  }

  const parts = segments.map((segment) =>
    'literal' in segment ? jsString(segment.literal) : segment.expression,
  );
  const expression = `(function(){return URL.createObjectURL(new Blob([${parts.join(', ')}], { type: "text/javascript" }));})()`;

  state.stack.pop();
  state.moduleExprCache.set(key, expression);

  return expression;
}

function rewriteWorkerAndUrlPatterns(
  source: string,
  fromPath: string,
  lookup: (resolvedPath: string) => ModuleUrlFile | undefined,
  state: BundleState,
  rewrites?: ModuleUrlRewrite[],
): string {
  let code = source;

  code = code.replace(
    /\bnew\s+URL\s*\(\s*(["'])([^"']+)\1\s*,\s*import\.meta\.url\s*\)/g,
    (match, _quote: string, spec: string) => {
      const resolved = targetFor(fromPath, spec, lookup);
      if (!resolved) {
        return match;
      }

      if (isScriptPath(resolved.target)) {
        const expression = buildWorkerModuleExpression(resolved.target, resolved.field, lookup, state, rewrites);
        if (expression === null) {
          return match;
        }
        rewrites?.push({ from: fromPath, spec, target: resolved.target });
        return `new URL(${expression})`;
      }

      rewrites?.push({ from: fromPath, spec, target: resolved.target });
      const dataUrl =
        resolved.file.dataUrl ??
        `data:${mimeFor(resolved.target)};charset=utf-8,${encodeURIComponent(resolved.file.text ?? '')}`;
      return `new URL(${jsString(dataUrl)})`;
    },
  );

  code = code.replace(
    /\bnew\s+Worker\s*\(\s*(["'])([^"']+)\1/g,
    (match, _quote: string, spec: string) => {
      const resolved = targetFor(fromPath, spec, lookup);
      if (!resolved) {
        return match;
      }

      if (isScriptPath(resolved.target)) {
        const expression = buildWorkerModuleExpression(resolved.target, resolved.field, lookup, state, rewrites);
        if (expression === null) {
          return match;
        }
        rewrites?.push({ from: fromPath, spec, target: resolved.target });
        return `new Worker(${expression}`;
      }

      rewrites?.push({ from: fromPath, spec, target: resolved.target });
      const dataUrl =
        resolved.file.dataUrl ??
        `data:${mimeFor(resolved.target)};charset=utf-8,${encodeURIComponent(resolved.file.text ?? '')}`;
      return `new Worker(${jsString(dataUrl)}`;
    },
  );

  code = code.replace(
    /\baddModule\s*\(\s*(["'])([^"']+)\1/g,
    (match, _quote: string, spec: string) => {
      const resolved = targetFor(fromPath, spec, lookup);
      if (!resolved) {
        return match;
      }

      if (isScriptPath(resolved.target)) {
        const expression = buildWorkerModuleExpression(resolved.target, resolved.field, lookup, state, rewrites);
        if (expression === null) {
          return match;
        }
        rewrites?.push({ from: fromPath, spec, target: resolved.target });
        return `addModule(${expression}`;
      }

      rewrites?.push({ from: fromPath, spec, target: resolved.target });
      const dataUrl =
        resolved.file.dataUrl ??
        `data:${mimeFor(resolved.target)};charset=utf-8,${encodeURIComponent(resolved.file.text ?? '')}`;
      return `addModule(${jsString(dataUrl)}`;
    },
  );

  return code;
}

export type PublishModuleCollector = {
  collect: (entryPath: string) => void;
  transformInlineModule: (source: string, fromPath: string) => string;
  importMap: Record<string, string>;
  stylesheets: Record<string, string>;
  rewrites: ModuleUrlRewrite[];
};

/**
 * Collect a game's main ES module graph into import-map data URLs. Virtual
 * bare specifiers (`fortz-module/<path>`) keep the published HTML linear in
 * size and, unlike nested data URLs, also support circular imports.
 */
export function createPublishModuleCollector(
  lookup: (resolvedPath: string) => ModuleUrlFile | undefined,
): PublishModuleCollector {
  const state: BundleState = {
    moduleExprCache: new Map(),
    stack: [],
  };
  const collected = new Set<string>();
  const importMap: Record<string, string> = {};
  const stylesheets: Record<string, string> = {};
  const rewrites: ModuleUrlRewrite[] = [];

  const stylesheetModuleCode = (path: string, source: string): string => {
    const css = source.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (match, _quote: string, ref: string) => {
      if (/^(?:data:|blob:|https?:|\/\/|#)/i.test(ref.trim())) {
        return match;
      }
      const target = resolveRelativePath(path, ref.trim());
      const file = target ? lookup(target) : undefined;
      return file?.dataUrl ? `url(${JSON.stringify(file.dataUrl)})` : match;
    });
    return [
      `const __fortzCss = ${JSON.stringify(css)};`,
      'try {',
      `  const __fortzStyle = document.createElement('style');`,
      `  __fortzStyle.setAttribute('data-fortz-css', ${JSON.stringify(path)});`,
      '  __fortzStyle.textContent = __fortzCss;',
      '  document.head.appendChild(__fortzStyle);',
      '} catch (e) {}',
      'export default {};',
    ].join('\n');
  };

  const rewriteToVirtual = (code: string, fromPath: string): string => {
    const replaceSpec = (match: string, prefix: string, _quote: string, spec: string): string => {
      if (!spec.startsWith('.')) {
        return match;
      }

      const target = resolveRelativePath(fromPath, spec);
      if (!target) {
        return match;
      }

      const file = lookup(target);
      if (!file || file.text === undefined) {
        return match;
      }

      if (isStylesheetPath(target)) {
        /* Side-effect CSS imports become real <style> tags in the HTML head.
         * Keeping CSS out of the JS import map avoids parsing CSS as JS and
         * lets the HTML builder inline CSS asset URLs normally. */
        if (/^import\s+$/.test(prefix)) {
          stylesheets[target] = file.text;
          return '';
        }
        importMap[`${FORTZ_MODULE_PREFIX}${target}`] = moduleDataUrl(stylesheetModuleCode(target, file.text));
        return `${prefix}"${FORTZ_MODULE_PREFIX}${target}"`;
      }

      collect(target);
      return `${prefix}"${FORTZ_MODULE_PREFIX}${target}"`;
    };

    let output = code;
    output = output.replace(/(\bfrom\s*)(["'])(\.[^"']+)\2/g, replaceSpec);
    output = output.replace(/(\bimport\s*)(["'])(\.[^"']+)\2/g, replaceSpec);
    output = output.replace(/(\bimport\s*\(\s*)(["'])(\.[^"']+)\2/g, replaceSpec);
    return output;
  };

  const collect = (path: string): void => {
    if (collected.has(path)) {
      return;
    }

    const file = lookup(path);
    if (!file || file.text === undefined) {
      return;
    }

    if (isStylesheetPath(path)) {
      stylesheets[path] = file.text;
      collected.add(path);
      return;
    }

    collected.add(path);
    let code = rewriteWorkerAndUrlPatterns(file.text, path, lookup, state, rewrites);
    code = rewriteToVirtual(code, path);
    importMap[`${FORTZ_MODULE_PREFIX}${path}`] = moduleDataUrl(code);
  };

  return {
    collect,
    transformInlineModule: (source: string, fromPath: string) => {
      let code = rewriteWorkerAndUrlPatterns(source, fromPath, lookup, state, rewrites);
      code = rewriteToVirtual(code, fromPath);
      return code;
    },
    importMap,
    stylesheets,
    rewrites,
  };
}

export function inlineModuleRelativeUrls(
  source: string,
  fromPath: string,
  lookup: (resolvedPath: string) => ModuleUrlFile | undefined,
  depth = 0,
  options: { bundleImports?: boolean } = {},
): { code: string; rewrites: ModuleUrlRewrite[] } {
  if (!source || depth > 2) {
    return { code: source, rewrites: [] };
  }

  const state: BundleState = {
    moduleExprCache: new Map(),
    stack: [],
  };
  const rewrites: ModuleUrlRewrite[] = [];

  const code = rewriteWorkerAndUrlPatterns(source, fromPath, lookup, state, rewrites);
  void options;

  return { code, rewrites };
}
