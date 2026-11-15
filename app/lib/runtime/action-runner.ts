import { WebContainer } from '@webcontainer/api';
import { atom, map, type MapStore } from 'nanostores';
import * as nodePath from 'node:path';
import type { BoltAction } from '~/types/actions';
import { createScopedLogger } from '~/utils/logger';
import { unreachable } from '~/utils/unreachable';
import type { ActionCallbackData } from './message-parser';
import type { BoltShell } from '~/utils/shell';
import { cleanWorkDirRelativePath } from '~/utils/diff';
import { actionStepId, updateActivity } from '~/lib/stores/activity';
import { contentHash } from '~/lib/harness/blueprint';
import { executionPolicy } from '~/lib/harness/execution-policy';
import {
  balanceAndCloseJs,
  normalizeServerPreviewHtml,
  staticPreviewModuleHintsHelperSource,
  staticPreviewThreeCompatModuleSource,
} from '~/lib/runtime/static-preview';
import { isApprovedEngineMigration } from '~/lib/runtime/source-safety';

const logger = createScopedLogger('ActionRunner');

function isMissingFileError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);

  return /(?:ENOENT|no such file|not found)/i.test(message);
}

export type ActionStatus = 'pending' | 'running' | 'complete' | 'aborted' | 'failed';

export type BaseActionState = BoltAction & {
  status: Exclude<ActionStatus, 'failed'>;
  abort: () => void;
  executed: boolean;
  abortSignal: AbortSignal;
};

export type FailedActionState = BoltAction &
  Omit<BaseActionState, 'status'> & {
    status: Extract<ActionStatus, 'failed'>;
    error: string;
  };

export type ActionState = BaseActionState | FailedActionState;

type BaseActionUpdate = Partial<Pick<BaseActionState, 'status' | 'abort' | 'executed'>>;

const STATIC_SERVER_SCRIPT = `const http = require('http');
const fs = require('fs');
const path = require('path');
const mimes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.scss': 'text/css; charset=utf-8',
  '.sass': 'text/css; charset=utf-8',
  '.less': 'text/css; charset=utf-8',
  '.styl': 'text/css; charset=utf-8',
  '.stylus': 'text/css; charset=utf-8',
  '.pcss': 'text/css; charset=utf-8',
  '.postcss': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

const baseDir = path.resolve(fs.existsSync('/home/project') ? '/home/project' : process.cwd());
var suffixListCache = [];
var suffixListAt = 0;
const normalizeServerPreviewHtml = (${normalizeServerPreviewHtml.toString()});
const threeCompatModuleSource = ${JSON.stringify(staticPreviewThreeCompatModuleSource)};
${staticPreviewModuleHintsHelperSource}

const handler = function (req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'X-Fortz-Static-Preview');
  res.setHeader('X-Fortz-Static-Preview', '1');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  let cleanUrl = (req.url || '/').split('?')[0].replace(/^\\/+/, '');
  // Game assets often have spaces in their names; browsers percent-encode
  // them (%20), so the raw URL never matches the real file. Decode first,
  // falling back to the raw path if it contains a malformed escape.
  if (cleanUrl.indexOf('%') !== -1) {
    try { cleanUrl = decodeURIComponent(cleanUrl); } catch (e) {}
  }
  if (!cleanUrl) cleanUrl = 'index.html';

  const requestedPath = path.resolve(baseDir, cleanUrl);
  if (requestedPath !== baseDir && !requestedPath.startsWith(baseDir + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const candidates = [
    requestedPath,
    path.resolve(baseDir, 'src', cleanUrl),
    path.resolve(baseDir, 'public', cleanUrl),
    path.resolve(baseDir, 'dist', cleanUrl),
  ].map((candidate) => path.resolve(candidate));

  let file = candidates.find((candidate) => {
    if (candidate !== baseDir && !candidate.startsWith(baseDir + path.sep)) return false;
    try { return fs.existsSync(candidate) && fs.statSync(candidate).isFile(); } catch (e) { return false; }
  });

  if (!file && (cleanUrl.endsWith('.html') || !path.extname(cleanUrl))) {
    const defaultIndex = path.join(baseDir, 'index.html');
    if (fs.existsSync(defaultIndex)) file = defaultIndex;
  }

  if (!file) {
    // Resilient suffix fallback: uploaded games often reference engine files
    // with absolute paths (/shared/rules/grid.js) while the files actually
    // landed deeper in the project or under different casing (zip root
    // folders, 'Shared' vs 'shared'). Match the request by path suffix
    // instead of a hard 404; ambiguous matches still 404 safely.
    var want = cleanUrl.toLowerCase();
    var now = Date.now();
    if (!suffixListAt || now - suffixListAt > 3000) {
      suffixListCache = [];
      try {
        suffixListCache = fs.readdirSync(baseDir, { recursive: true }).map(function (p) { return String(p).replace(/\\\\/g, '/'); });
      } catch (e) {}
      suffixListAt = now;
    }
    var suffixMatches = [];
    for (var i = 0; i < suffixListCache.length && suffixMatches.length < 4; i++) {
      var rel = suffixListCache[i];
      if (rel && rel.toLowerCase().endsWith(want)) {
        try { if (fs.statSync(path.join(baseDir, rel)).isFile()) suffixMatches.push(rel); } catch (e) {}
      }
    }
    if (suffixMatches.length === 1) file = path.join(baseDir, suffixMatches[0]);
  }

  if (file) {
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': mimes[ext] || 'application/octet-stream' });
    if (ext === '.html' || ext === '.htm') {
      try {
        const servedHtml = fs.readFileSync(file, 'utf8');
        res.end(normalizeServerPreviewHtml(servedHtml, fortzCollectModuleHints(servedHtml, file)));
      } catch (e) {
        fs.createReadStream(file).pipe(res);
      }
    } else if (ext === '.js' || ext === '.mjs') {
      try {
        const servedJs = fs.readFileSync(file, 'utf8');
        res.end(fortzRewriteCssModuleImports(servedJs));
      } catch (e) {
        fs.createReadStream(file).pipe(res);
      }
    } else {
      fs.createReadStream(file).pipe(res);
    }
  } else if (/(?:^|\\/)three(?:\\.module|\\.min)?\\.js$/i.test(cleanUrl)) {
    // Older projects commonly import a local ./three.js file that was never
    // uploaded. Fall back to the pinned import-map package instead of a 404.
    res.writeHead(200, { 'Content-Type': mimes['.js'], 'Cache-Control': 'no-store' });
    res.end(threeCompatModuleSource);
  } else {
    res.writeHead(404);
    res.end('Not Found');
  }
};

const previewPorts = [4280, 4281, 4282, 4283, 4284];
let activeServer = null;
function listenOn(index) {
  if (index >= previewPorts.length) {
    console.error('[fortz-static] no free preview port');
    process.exit(1);
    return;
  }
  if (activeServer) { try { activeServer.close(); } catch (e) {} }
  activeServer = http.createServer(handler);
  activeServer.on('error', function (err) {
    if (err && err.code === 'EADDRINUSE') { listenOn(index + 1); return; }
    console.error('[fortz-static] server error', err);
    process.exit(1);
  });
  activeServer.listen(previewPorts[index], '127.0.0.1', function () {
    console.log('[fortz-static] listening on ' + previewPorts[index]);
  });
}
listenOn(0);
`;

export type ActionStateUpdate =
  | BaseActionUpdate
  | (Omit<BaseActionUpdate, 'status'> & { status: 'failed'; error: string });

type ActionsMap = MapStore<Record<string, ActionState>>;

export class ActionRunner {
  #webcontainer: Promise<WebContainer>;
  #currentExecutionPromise: Promise<void> = Promise.resolve();
  #shellTerminal: () => BoltShell;
  #onStartStaticServer?: () => Promise<void>;
  #staticServerStarted = false;
  #messageId: string;
  runnerId = atom<string>(`${Date.now()}`);
  actions: ActionsMap = map({});

  constructor(
    webcontainerPromise: Promise<WebContainer>,
    getShellTerminal: () => BoltShell,
    onStartStaticServer?: () => Promise<void>,
    messageId = '',
  ) {
    this.#webcontainer = webcontainerPromise;
    this.#shellTerminal = getShellTerminal;
    this.#onStartStaticServer = onStartStaticServer;
    this.#messageId = messageId;
  }

  #isNpmCommand(command: string): boolean {
    const trimmed = command.trim();
    return (
      /^\s*(npm|pnpm|yarn|bun)\b/i.test(trimmed) ||
      /\b(npm|pnpm|yarn|bun)\s+(install|i|ci|run|start|build|dev|serve|test)\b/i.test(trimmed) ||
      /(^|[;&|]\s*)(npm|pnpm|yarn|bun)\b/i.test(trimmed)
    );
  }

  async #hasPackageJson(): Promise<boolean> {
    try {
      const webcontainer = await this.#webcontainer;

      if (!webcontainer) {
        return false;
      }

      for (const p of ['package.json', '/package.json', './package.json', '/home/project/package.json']) {
        try {
          const content = await webcontainer.fs.readFile(p, 'utf8');

          if (content && content.trim().length > 0) {
            return true;
          }
        } catch {}
      }

      try {
        const rootEntries = await webcontainer.fs.readdir('.');

        if (rootEntries.includes('package.json')) {
          return true;
        }
      } catch {}

      try {
        const rootEntries = await webcontainer.fs.readdir('/');

        if (rootEntries.includes('package.json')) {
          return true;
        }
      } catch {}

      return false;
    } catch {
      return false;
    }
  }

  async #startStaticServer(): Promise<void> {
    if (this.#staticServerStarted) {
      return;
    }

    this.#staticServerStarted = true;

    try {
      if (this.#onStartStaticServer) {
        await this.#onStartStaticServer();
        return;
      }

      const wc = await this.#webcontainer;

      if (!wc) {
        return;
      }

      /*
       * WebContainer fs paths resolve relative to the project directory while
       * `node /…` treats the leading slash as the real filesystem root — the
       * mismatch used to fail with MODULE_NOT_FOUND. Write and spawn BOTH
       * relative to the workdir so they always agree.
       */
      const serverPath = '.static_server.cjs';
      await wc.fs.writeFile(serverPath, STATIC_SERVER_SCRIPT);

      const process = await wc.spawn('node', [serverPath]);
      logger.info('Started .static_server.cjs for static project');

      void process.exit.then(
        () => {
          this.#staticServerStarted = false;
        },
        () => {
          this.#staticServerStarted = false;
        },
      );
    } catch (err) {
      logger.warn('Failed to start .static_server.cjs:', err);
      this.#staticServerStarted = false;
    }
  }

  addAction(data: ActionCallbackData) {
    const { actionId } = data;

    const actions = this.actions.get();
    const action = actions[actionId];

    if (action) {
      // action already added
      return;
    }

    const abortController = new AbortController();

    const actionData = { ...data.action };

    if (actionData.type === 'file') {
      actionData.filePath = cleanWorkDirRelativePath(actionData.filePath) || 'index.html';
    }

    this.actions.setKey(actionId, {
      ...actionData,
      status: 'pending',
      executed: false,
      abort: () => {
        abortController.abort();
        this.#updateAction(actionId, { status: 'aborted' });
      },
      abortSignal: abortController.signal,
    });
  }
  addRejectedAction(data: ActionCallbackData, error: string) {
    const { actionId } = data;

    if (this.actions.get()[actionId]) {
      return;
    }

    const abortController = new AbortController();
    const actionData = { ...data.action };

    if (actionData.type === 'file') {
      actionData.filePath = cleanWorkDirRelativePath(actionData.filePath) || 'index.html';
    }

    this.actions.setKey(actionId, {
      ...actionData,
      status: 'failed',
      error,
      executed: true,
      abort: () => abortController.abort(),
      abortSignal: abortController.signal,
    });
  }

  rejectAction(actionId: string, error: string) {
    if (!this.actions.get()[actionId]) {
      return;
    }

    this.#updateAction(actionId, { status: 'failed', error, executed: true });
  }

  async runAction(data: ActionCallbackData, isStreaming: boolean = false) {
    const { actionId } = data;
    const action = this.actions.get()[actionId];

    if (!action) {
      unreachable(`Action ${actionId} not found`);
    }

    if (action.executed) {
      return; // No return value here
    }

    if (isStreaming && action.type !== 'file') {
      return; // No return value here
    }

    const actionData = { ...data.action };

    if (actionData.type === 'file') {
      actionData.filePath = cleanWorkDirRelativePath(actionData.filePath) || 'index.html';
    }

    this.#updateAction(actionId, { ...action, ...actionData, executed: !isStreaming });

    this.#currentExecutionPromise = this.#currentExecutionPromise
      .then(() => {
        return this.#executeAction(actionId, isStreaming);
      })
      .catch((error) => {
        console.error('Action failed:', error);
      });

    await this.#currentExecutionPromise;

    return;
  }

  async #executeAction(actionId: string, isStreaming: boolean = false) {
    const action = this.actions.get()[actionId];

    this.#updateAction(actionId, { status: 'running' });

    try {
      switch (action.type) {
        case 'shell': {
          await this.#runShellAction(action);
          break;
        }
        case 'file': {
          await this.#runFileAction(actionId, action);
          break;
        }
        case 'start': {
          // making the start app non blocking

          this.#runStartAction(action)
            .then(() => this.#updateAction(actionId, { status: 'complete' }))
            .catch((error) => this.#updateAction(actionId, { status: 'failed', error: (error as Error).message }));

          /*
           * adding a delay to avoid any race condition between 2 start actions
           * i am up for a better approach
           */
          await new Promise((resolve) => setTimeout(resolve, 2000));

          return;
        }
      }

      this.#updateAction(actionId, {
        status: isStreaming ? 'running' : action.abortSignal.aborted ? 'aborted' : 'complete',
      });
    } catch (error) {
      this.#updateAction(actionId, {
        status: action.abortSignal.aborted ? 'aborted' : 'failed',
        error: (error as Error)?.message || 'Action failed',
      });
      logger.error(`[${action.type}]:Action failed\n\n`, error);
    }
  }

  async #runShellAction(action: ActionState) {
    if (action.type !== 'shell') {
      unreachable('Expected shell action');
    }

    if (!action.content || !action.content.trim()) {
      logger.info('[ActionRunner] Empty shell action content received, skipping execution.');
      return;
    }

    if (this.#isNpmCommand(action.content)) {
      const hasPkg = await this.#hasPackageJson();

      if (!hasPkg) {
        logger.info(
          `[ActionRunner] No package.json found in project root. Skipping npm shell command: "${action.content}" and ensuring static server is started.`,
        );
        await this.#startStaticServer();

        return;
      }
    }

    const shell = this.#shellTerminal();
    const readyTimeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Shell terminal ready timeout')), 15000);
    });
    await Promise.race([shell.ready(), readyTimeout]);

    if (!shell || !shell.terminal || !shell.process) {
      unreachable('Shell terminal not found');
    }

    if (action.abortSignal.aborted) {
      throw new Error('Action was aborted');
    }

    let timer: any;
    const abortPromise = new Promise<never>((_, reject) => {
      action.abortSignal.addEventListener('abort', () => {
        try {
          shell.terminal?.input('\x03');
        } catch (e) {}
        reject(new Error('Action was aborted'));
      });
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try {
          shell.terminal?.input('\x03');
        } catch (e) {}
        reject(new Error('Shell command execution timed out after 180 seconds'));
      }, 180000);
    });

    try {
      const resp = await Promise.race([
        shell.executeCommand(this.runnerId.get(), action.content),
        abortPromise,
        timeoutPromise,
      ]);

      logger.debug(`${action.type} Shell Response: [exit code:${resp?.exitCode}]`);

      if (resp?.exitCode != 0) {
        const errorDetail = resp?.output ? resp.output.trim().slice(-600) : '';
        throw new Error(
          errorDetail ? `Command failed (code ${resp?.exitCode}):\n${errorDetail}` : 'Failed To Execute Shell Command',
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async #runStartAction(action: ActionState) {
    if (action.type !== 'start') {
      unreachable('Expected shell action');
    }

    if (this.#isNpmCommand(action.content)) {
      const hasPkg = await this.#hasPackageJson();

      if (!hasPkg) {
        logger.info(
          `[ActionRunner] No package.json found in project root. Skipping npm start command: "${action.content}" and starting .static_server.cjs directly.`,
        );
        await this.#startStaticServer();

        return;
      }
    }

    if (!this.#shellTerminal) {
      unreachable('Shell terminal not found');
    }

    const shell = this.#shellTerminal();
    const readyTimeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Shell terminal ready timeout')), 15000);
    });
    await Promise.race([shell.ready(), readyTimeout]);

    if (!shell || !shell.terminal || !shell.process) {
      unreachable('Shell terminal not found');
    }

    const resp = await shell.executeCommand(this.runnerId.get(), action.content);
    logger.debug(`${action.type} Shell Response: [exit code:${resp?.exitCode}]`);

    if (resp?.exitCode != 0) {
      throw new Error('Failed To Start Application');
    }

    return resp;
  }

  async #runFileAction(actionId: string, action: ActionState) {
    if (action.type !== 'file') {
      unreachable('Expected file action');
    }

    const wcTimeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('WebContainer initialization timed out')), 20000);
    });

    const webcontainer = await Promise.race([this.#webcontainer, wcTimeout]);

    if (!webcontainer) {
      throw new Error('WebContainer is unavailable. Reload the studio with cross-origin isolation enabled.');
    }

    const cleanedFilePath = cleanWorkDirRelativePath(action.filePath) || 'index.html';
    action.filePath = cleanedFilePath;

    const approvedOperation = executionPolicy.getApprovedOperation(this.#messageId, actionId, cleanedFilePath);

    if (approvedOperation && !executionPolicy.isRepair && !executionPolicy.hasWritten(cleanedFilePath)) {
      let existingBytes: Uint8Array | undefined;

      try {
        existingBytes = await webcontainer.fs.readFile(cleanedFilePath);
      } catch (error) {
        if (!isMissingFileError(error)) {
          throw error;
        }
      }

      if (approvedOperation.expectedHash === null && existingBytes) {
        throw new Error(`${cleanedFilePath} appeared after approval; the create precondition failed.`);
      }

      if (approvedOperation.expectedHash !== null) {
        if (!existingBytes || (await contentHash(existingBytes)) !== approvedOperation.expectedHash) {
          throw new Error(`${cleanedFilePath} changed after approval; the edit precondition failed.`);
        }
      }
    }

    let folder = nodePath.dirname(action.filePath);

    // remove trailing slashes
    folder = folder.replace(/\/+$/g, '');

    if (folder !== '.') {
      try {
        await webcontainer.fs.mkdir(folder, { recursive: true });
        logger.debug('Created folder', folder);
      } catch (error) {
        logger.error('Failed to create folder\n\n', error);
      }
    }

    try {
      const contentToWrite =
        action.filePath.endsWith('.js') || action.filePath.endsWith('.mjs')
          ? balanceAndCloseJs(action.content)
          : action.content;

      // Safety guard: never let an empty/truncated AI response destroy an existing source file.
      if (/\.(?:js|mjs|html|css)$/i.test(action.filePath)) {
        let previous = '';

        try {
          previous = await webcontainer.fs.readFile(action.filePath, 'utf-8');
        } catch {
          // New file: nothing to protect.
        }

        const isIntentionalEngineMigration = isApprovedEngineMigration(
          executionPolicy.plan?.engine,
          previous,
          contentToWrite,
        );

        /*
         * An approved blueprint write is the Studio's own build writing a file
         * it is allowed to own. Rewriting such a file is legitimate (a later
         * phase or a repair pass replaces an earlier version), so the guards
         * below only reject a catastrophic truncation — never a smaller, valid
         * rewrite. Blocking those used to fail whole builds with
         * "Refused to overwrite src/main.js".
         */
        const isApprovedBlueprintWrite = Boolean(approvedOperation);
        const shrinkFloor = isApprovedBlueprintWrite ? 0.3 : 0.85;

        if (previous.trim().length > 0 && contentToWrite.trim().length === 0) {
          throw new Error(`Refused to overwrite ${action.filePath} with empty content; the original file was kept.`);
        }

        if (
          !isIntentionalEngineMigration &&
          previous.length > 3000 &&
          contentToWrite.length < previous.length * shrinkFloor
        ) {
          /*
           * A huge existing file (an uploaded single-file game can be
           * hundreds of KB) can never be re-emitted in one model response —
           * demanding "the complete file" guarantees a stuck loop. Send the
           * agent to the surgical tool instead.
           */
          const tooLargeToRewrite = previous.length > 120_000;

          throw new Error(
            tooLargeToRewrite
              ? `Refused to overwrite ${action.filePath}: the existing file is ${previous.length} chars — far too large to re-emit in one response, so a full rewrite is impossible here. Do NOT try to rewrite this file again. Apply the requested change with edit_file on ${action.filePath} using small, targeted replacements that keep every existing line around them.`
              : isApprovedBlueprintWrite
                ? `Refused to overwrite ${action.filePath}: the approved build returned only ${contentToWrite.length} chars where the file already has ${previous.length} chars, which looks like a truncated response. Write the complete file for this phase.`
                : `Refused to overwrite ${action.filePath}: the new version (${contentToWrite.length} chars) is much smaller than the existing file (${previous.length} chars), so existing features would be lost. The original file was kept; output the COMPLETE file with ALL existing code kept and the new features added on top. For small changes, call edit_file on the existing file instead of rewriting it.`,
          );
        }

        if (
          !isApprovedBlueprintWrite &&
          !isIntentionalEngineMigration &&
          /\.m?js$/i.test(action.filePath) &&
          previous.length > 3000
        ) {
          const symbols = (source: string) => {
            const found = new Set<string>();
            const pattern =
              /(?:^|[\n;}])[ \t]*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|(?:^|\n)(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/g;
            let match: RegExpExecArray | null;

            while ((match = pattern.exec(source))) {
              found.add(match[1] || match[2]);
            }

            return found;
          };
          const before = symbols(previous);
          const after = symbols(contentToWrite);
          const missing = [...before].filter((name) => !after.has(name));

          if (missing.length >= 3 && missing.length / Math.max(1, before.size) >= 0.1) {
            throw new Error(
              `Refused to overwrite ${action.filePath}: the new version dropped existing code (${missing.slice(0, 8).join(', ')}). The original file was kept; output the COMPLETE file keeping every existing function and constant. For small changes, call edit_file on the existing file instead of rewriting it.`,
            );
          }
        }
      }

      await webcontainer.fs.writeFile(action.filePath, contentToWrite);
      executionPolicy.recordWritten(cleanedFilePath);
      logger.debug(`File written ${action.filePath}`);
    } catch (error) {
      logger.error('Failed to write file\n\n', error);
      throw error;
    }

    // Clean up phantom directories if they accidentally exist in the project root
    for (const phantom of ['home', 'project', 'projects']) {
      try {
        await webcontainer.fs.rm(phantom, { recursive: true });
      } catch {
        // ignore if not present
      }
    }
  }
  #updateAction(id: string, newState: ActionStateUpdate) {
    const actions = this.actions.get();

    this.actions.setKey(id, { ...actions[id], ...newState });

    if (newState.status && this.#messageId) {
      updateActivity(this.#messageId, actionStepId(id), newState.status);
    }
  }
}
