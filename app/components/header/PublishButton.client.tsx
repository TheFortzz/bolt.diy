import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '@nanostores/react';
import { workbenchStore } from '~/lib/stores/workbench';
import { generatedAssets } from '~/lib/stores/generated-assets';
import { bytesToDataUrl } from '~/lib/runtime/html5-game-import';
import { getWebContainer } from '~/lib/webcontainer';
import { toast } from 'react-toastify';
import { analyzeFortzProjectFiles, extractFortzTextFiles, fortzDiag, summarizeFortzFiles } from '~/lib/runtime/studio-diagnostics';
import { filterGameFileRecord, normalizeGameFilePath } from '~/lib/runtime/game-file-filter';
import { inlineModuleRelativeUrls } from '~/lib/runtime/publish-inline';

/**
 * Only genres that have artwork in https://thefortz.me/newcatagories — the
 * other icons (adventure, Board, music, simulation, sports) 404, which left
 * broken images in the publish box.
 */
const STUDIO_GENRES = [
  { id: 'ACTION', label: 'Action', file: 'action.png', color: '#f11c19', code: 'AC' },
  { id: 'HORROR', label: 'Horror', file: 'horror.png', color: '#991b1b', code: 'HO' },
  { id: 'MULTIPLAYER', label: 'Multiplayer', file: 'multiplayer.png', color: '#105aca', code: 'MP' },
  { id: 'PUZZLE', label: 'Puzzle', file: 'puzzle.png', color: '#06b6d4', code: 'PU' },
  { id: 'RACING', label: 'Racing', file: 'racing.png', color: '#c2c1c3', code: 'RA' },
  { id: 'STRATEGY', label: 'Strategy', file: 'stratagy.png', color: '#7e838b', code: 'ST' },
] as const;

const STUDIO_GENRE_ALIASES: Record<string, string> = {
  AC: 'ACTION', HO: 'HORROR', MP: 'MULTIPLAYER', PU: 'PUZZLE', RA: 'RACING', ST: 'STRATEGY',
  // Genres that no longer have artwork map to the closest one we still show,
  // so older games keep a valid genre instead of an empty selection.
  AD: 'ACTION', ADVENTURE: 'ACTION', FIGHTING: 'ACTION', ARCADE: 'ACTION', SP: 'ACTION', SPORTS: 'ACTION', MU: 'ACTION', MUSIC: 'ACTION',
  BO: 'PUZZLE', BOARD: 'PUZZLE', KNOWLEDGE: 'PUZZLE', CARDS: 'PUZZLE',
  SI: 'STRATEGY', SIMULATION: 'STRATEGY', SANDBOX: 'STRATEGY', RPG: 'ACTION',
};

function parseStudioGenres(raw: string): string[] {
  const ids = raw.toUpperCase().split(/[,|;•·/&]+/).map((part) => part.trim().replace(/\s+/g, ''));
  return [...new Set(ids.map((id) => STUDIO_GENRE_ALIASES[id] || id)
    .filter((id) => STUDIO_GENRES.some((genre) => genre.id === id)))].slice(0, 5);
}

function serializeStudioGenres(ids: string[]): string {
  const selected = ids.slice(0, 5);
  const safe = selected.length ? selected : ['ACTION'];
  return safe.map((id) => STUDIO_GENRES.find((genre) => genre.id === id)?.code || 'AC').join(',');
}

function studioGenreIcon(file: string): string {
  return `https://thefortz.me/newcatagories/${encodeURIComponent(file)}`;
}

function prepareUploadedCover(file: File): Promise<string> {
  if (!/^image\/(?:png|jpe?g|webp)$/i.test(file.type)) {
    return Promise.reject(new Error('Choose a PNG, JPG, or WebP cover image.'));
  }

  if (file.size > 15 * 1024 * 1024) {
    return Promise.reject(new Error('Cover images must be smaller than 15 MB.'));
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      URL.revokeObjectURL(objectUrl);

      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;

      const ctx = canvas.getContext('2d');

      if (!ctx) {
        reject(new Error('This browser could not prepare the uploaded cover.'));
        return;
      }

      const scale = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
      const drawWidth = image.naturalWidth * scale;
      const drawHeight = image.naturalHeight * scale;
      ctx.drawImage(image, (canvas.width - drawWidth) / 2, (canvas.height - drawHeight) / 2, drawWidth, drawHeight);
      resolve(canvas.toDataURL('image/jpeg', 0.9));
    };

    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not read that cover image.'));
    };
    image.src = objectUrl;
  });
}

async function waitForFortzParent(origin: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const requestId = `publish-bridge-${Date.now()}-${attempt}`;
    const acknowledged = await new Promise<boolean>((resolve) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener('message', onMessage);
        resolve(false);
      }, 1800);
      const onMessage = (event: MessageEvent) => {
        if (
          event.source !== window.parent ||
          event.origin !== origin ||
          event.data?.type !== 'thefortz-studio-pong' ||
          event.data?.requestId !== requestId
        ) {
          return;
        }
        window.clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        resolve(true);
      };

      window.addEventListener('message', onMessage);
      try {
        window.parent.postMessage({ type: 'thefortz-studio-ping', requestId }, origin);
      } catch {
        window.clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        resolve(false);
      }
    });

    if (acknowledged) return;
  }

  throw new Error(
    'The connection to thefortz.me was interrupted. Your project is still in Studio; return to the site and retry without closing this tab.',
  );
}

const PUBLISH_RETRY_DELAYS_MS = [2_500, 7_500];

function isTransientPublishFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  // The embedded parent reports asset-bundle failures before creating a game
  // document. Retry only that explicitly safe-to-repeat case; a timeout after
  // document creation must never risk publishing a duplicate listing.
  return /no game listing was created/i.test(message) && /could not be included/i.test(message);
}

async function retryTransientPublish<T>(operation: () => Promise<T>, onRetry: (message: string) => void): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientPublishFailure(error) || attempt >= PUBLISH_RETRY_DELAYS_MS.length) {
        throw error;
      }

      const delay = PUBLISH_RETRY_DELAYS_MS[attempt];
      onRetry(
        `A required game asset was not saved; retrying automatically in case of a temporary storage timeout (${attempt + 1}/${PUBLISH_RETRY_DELAYS_MS.length})…`,
      );
      await new Promise((resolve) => window.setTimeout(resolve, delay));
    }
  }
}

type StudioEditingGame = {
  id: string;
  title: string;
  genre: string;
  description: string;
  thumbnailUrl?: string;
};

function readStudioEditingGame(): StudioEditingGame | null {
  try {
    const value = JSON.parse(localStorage.getItem('thefortz:studio-editing-game') || 'null');
    return value && typeof value.id === 'string' ? value as StudioEditingGame : null;
  } catch {
    return null;
  }
}

export function PublishButton() {
  const [isOpen, setIsOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [publishStep, setPublishStep] = useState<'details' | 'cover'>('details');
  const [coverStatus, setCoverStatus] = useState<'idle' | 'ready'>('idle');
  const [coverError, setCoverError] = useState('');
  const [publishProgress, setPublishProgress] = useState('');
  const [title, setTitle] = useState('');
  const [genres, setGenres] = useState<string[]>(['ACTION']);
  const [description, setDescription] = useState('');
  const [previewThumb, setPreviewThumb] = useState<string>('');
  const [editingGame, setEditingGame] = useState<StudioEditingGame | null>(null);
  const coverUploadRef = useRef<HTMLInputElement>(null);
  const files = useStore(workbenchStore.files);

  const hasFiles = Object.keys(files || {}).length > 0;

  useEffect(() => {
    const refreshEditingGame = () => setEditingGame(readStudioEditingGame());
    refreshEditingGame();
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'thefortz:studio-editing-game') refreshEditingGame();
    };
    window.addEventListener('thefortz-studio-editing-changed', refreshEditingGame);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('thefortz-studio-editing-changed', refreshEditingGame);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // Open the publish form automatically when arriving via the CLI Publish button.
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('publish') === '1') {
        setIsOpen(true);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }

    setPublishStep('details');
    setCoverStatus(editingGame?.thumbnailUrl ? 'ready' : 'idle');
    setCoverError('');
    setPreviewThumb(editingGame?.thumbnailUrl || '');
    setPublishProgress('');
    if (editingGame) {
      setTitle(editingGame.title || '');
      const parsedGenres = parseStudioGenres(editingGame.genre || 'ACTION');
      setGenres(parsedGenres.length ? parsedGenres : ['ACTION']);
      setDescription(editingGame.description || '');
    } else {
      setGenres(['ACTION']);
    }

    return undefined;
  }, [isOpen, editingGame]);

  // Auto-detect project title when modal opens or files change
  useEffect(() => {
    try {
      const artifacts = workbenchStore.artifacts.get();
      const latestId = workbenchStore.artifactIdList[workbenchStore.artifactIdList.length - 1];
      const latestArtifact = latestId ? artifacts[latestId] : undefined;

      if (latestArtifact?.title && !title) {
        setTitle(latestArtifact.title);
      }
    } catch {}
  }, [isOpen, files]);

  const uploadCover = async (file?: File) => {
    if (!file) {
      return;
    }

    setCoverError('');

    try {
      const dataUrl = await prepareUploadedCover(file);
      setPreviewThumb(dataUrl);
      setCoverStatus('ready');
    } catch (error) {
      setCoverError(error instanceof Error ? error.message : 'Could not use that cover image.');
    }
  };

  const handleExportZip = async () => {
    try {
      setIsExporting(true);
      await workbenchStore.downloadZip();
      toast.success('Game package downloaded! Ready to publish.', { autoClose: 6000 });
    } catch (error) {
      toast.error(`Failed to package game files: ${(error as Error)?.message || 'Unknown error'}`);
    } finally {
      setIsExporting(false);
    }
  };

  const executePublish = async () => {
    const finalTitle = title.trim();
    const finalGenre = serializeStudioGenres(genres);

    if (!hasFiles) {
      toast.error('Build a game before publishing it.');
      return;
    }

    if (!finalTitle) {
      setPublishStep('details');
      toast.info('Enter a game name before continuing.');

      return;
    }

    if (!editingGame && (coverStatus !== 'ready' || !previewThumb)) {
      setPublishStep('cover');
      toast.info('Upload a cover image before publishing.');

      return;
    }

    try {
      setIsExporting(true);
      setPublishProgress('Sending your game to thefortz.me…');

      const thumbDataUrl = previewThumb.startsWith('data:') ? previewThumb : undefined;

      // Collect project files from the workbench store
      const projectFiles = (workbenchStore as any).files?.get?.() ?? files ?? {};

      /*
       * Binary assets (sprites, audio, 3D models) are not project source, so
       * they travel separately as data URLs. Without this a published game
       * keeps its assets/hero.png reference with nothing behind it.
       */
      const activeAssetPaths = new Set(
        Object.keys(projectFiles).map((path) =>
          path.replace(/^(?:\/home\/project\/|\/project\/|home\/project\/|project\/|\/|\.\/)+/, ''),
        ),
      );
      const assetPayloads = Object.fromEntries(
        Object.values(generatedAssets.get())
          .filter((asset) => activeAssetPaths.has(asset.path))
          .map((asset) => [asset.path, asset.dataUrl]),
      );

      /*
       * Collect the ACTUAL bytes for every binary file — regardless of how the
       * game arrived. Restored checkpoints keep binary Dirent entries with an
       * empty string content, so only the WebContainer filesystem (or an
       * in-memory Uint8Array payload) can supply the real data. Without this a
       * published game keeps its assets/hero.png reference with nothing behind
       * it and the Play tab renders a black screen.
       */
      {
        /*
         * Publishing source-only games must not depend on WebContainer boot
         * succeeding. Initialize it lazily only when a binary asset really
         * needs bytes from the virtual filesystem.
         */
        let webcontainer: Awaited<ReturnType<typeof getWebContainer>> | undefined;
        const mimeByExtension: Record<string, string> = {
          avif: 'image/avif',
          bin: 'application/octet-stream',
          fbx: 'application/octet-stream',
          gif: 'image/gif',
          glb: 'model/gltf-binary',
          gltf: 'model/gltf+json',
          ico: 'image/x-icon',
          jpeg: 'image/jpeg',
          jpg: 'image/jpeg',
          m4a: 'audio/mp4',
          mp3: 'audio/mpeg',
          mtl: 'text/plain',
          obj: 'model/obj',
          ogg: 'audio/ogg',
          otf: 'font/otf',
          png: 'image/png',
          svg: 'image/svg+xml',
          ttf: 'font/ttf',
          wav: 'audio/wav',
          wasm: 'application/wasm',
          webm: 'video/webm',
          webp: 'image/webp',
          woff: 'font/woff',
          woff2: 'font/woff2',
        };

        for (const [rawPath, rawEntry] of Object.entries(projectFiles as Record<string, unknown>)) {
          const entry = rawEntry as { type?: string; isBinary?: boolean; content?: unknown } | undefined;

          if (entry?.type !== 'file' || !entry.isBinary) {
            continue;
          }

          const assetPath = rawPath.replace(
            /^(?:\/home\/project\/|\/project\/|home\/project\/|project\/|\/|\.\/)+/,
            '',
          );

          if (!assetPath) {
            continue;
          }

          // The Studio's own static-server scripts are engine plumbing, not game assets.
          if (assetPath.split('/').some((part) => part.startsWith('.static_server'))) {
            continue;
          }

          if (assetPayloads[assetPath]) {
            continue;
          }

          if (entry.content instanceof Uint8Array) {
            const bytes = entry.content as Uint8Array;

            if (bytes.length > 0) {
              const extension = assetPath.split('.').pop()?.toLowerCase() || '';
              assetPayloads[assetPath] = bytesToDataUrl(
                bytes,
                mimeByExtension[extension] || 'application/octet-stream',
              );
            }

            continue;
          }

          try {
            webcontainer ||= await getWebContainer();

            const bytes = await webcontainer.fs.readFile(assetPath);

            if (!bytes || bytes.length === 0) {
              continue;
            }

            const extension = assetPath.split('.').pop()?.toLowerCase() || '';
            assetPayloads[assetPath] = bytesToDataUrl(bytes, mimeByExtension[extension] || 'application/octet-stream');
          } catch (error) {
            const detail = error instanceof Error ? ` ${error.message.slice(0, 180)}` : '';
            throw new Error(`Could not collect binary game asset "${assetPath}".${detail}`);
          }
        }
      }

      const filteredForPublish = filterGameFileRecord(projectFiles as Record<string, any>);
      const publishFiles: Record<string, any> = { ...filteredForPublish.files };
      const textFilesForInline = extractFortzTextFiles(projectFiles);
      const moduleUrlRewrites: string[] = [];
      const readPublishContent = (entry: any): string | undefined =>
        typeof entry === 'string'
          ? entry
          : entry && typeof entry === 'object' && typeof entry.content === 'string'
            ? entry.content
            : undefined;
      const inlineLookup = (targetPath: string) => {
        const normalized = normalizeGameFilePath(targetPath);
        const text = textFilesForInline[normalized];
        if (text !== undefined) {
          return { text };
        }
        if (assetPayloads[normalized]) {
          return { dataUrl: assetPayloads[normalized] };
        }
        return undefined;
      };
      for (const [rawPath, entry] of Object.entries(publishFiles)) {
        const path = normalizeGameFilePath(rawPath);
        if (!/\.(?:m?js|cjs|jsx)$/i.test(path)) {
          continue;
        }
        const content = readPublishContent(entry);
        if (content === undefined) {
          continue;
        }
        try {
          const rewritten = inlineModuleRelativeUrls(content, path, inlineLookup);
          if (rewritten.rewrites.length) {
            publishFiles[rawPath] =
              typeof entry === 'string' ? rewritten.code : { ...(entry as Record<string, unknown>), content: rewritten.code };
            for (const item of rewritten.rewrites) {
              moduleUrlRewrites.push(`${item.from}: ${item.spec} -> ${item.target}`);
            }
          }
        } catch {
          // keep original source
        }
      }

      fortzDiag('publish:payload-ready', {
        mode: window.parent !== window ? 'site-bridge' : 'direct-api',
        editingGameId: editingGame?.id || null,
        title: finalTitle,
        genre: finalGenre,
        droppedFiles: filteredForPublish.dropped,
        moduleUrlRewrites,
        files: summarizeFortzFiles(publishFiles),
        assets: Object.entries(assetPayloads).map(([path, dataUrl]) => ({
          path,
          dataUrlChars: dataUrl.length,
          bytes: Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4),
        })),
        analysis: analyzeFortzProjectFiles(publishFiles, Object.keys(assetPayloads)),
      });

      if (window.parent !== window) {
        let parentOrigin = '';

        try {
          parentOrigin = new URL(document.referrer).origin;
        } catch {
          throw new Error('Could not securely connect to thefortz.me. Open the Studio from the site and try again.');
        }

        if (!parentOrigin || parentOrigin === 'null') {
          throw new Error('Could not securely connect to thefortz.me. Open the Studio from the site and try again.');
        }

        setPublishProgress('Checking the connection to thefortz.me…');
        await waitForFortzParent(parentOrigin);

        const parentResult = await retryTransientPublish(
          () =>
            new Promise<string>((resolve, reject) => {
              const requestId = crypto.randomUUID();
              const timeout = window.setTimeout(() => {
                window.removeEventListener('message', onResult);
                reject(
                  new Error(
                    'Publishing is taking longer than expected. Check the Games tab before retrying to avoid a duplicate.',
                  ),
                );
              }, 600_000);
              const onResult = (event: MessageEvent) => {
                if (
                  event.source !== window.parent ||
                  event.origin !== parentOrigin ||
                  event.data?.requestId !== requestId
                ) {
                  return;
                }

                if (event.data?.type === 'thefortz-publish-progress') {
                  if (typeof event.data.status === 'string') {
                    setPublishProgress(event.data.status.slice(0, 180));
                  }

                  return;
                }

                if (event.data?.type !== 'thefortz-publish-result') {
                  return;
                }

                window.clearTimeout(timeout);
                window.removeEventListener('message', onResult);

                if (event.data.success) {
                  resolve(typeof event.data.status === 'string' ? event.data.status : 'live');
                } else {
                  reject(new Error(event.data.error || 'The site could not publish this game.'));
                }
              };

              window.addEventListener('message', onResult);
              window.parent.postMessage(
                {
                  type: 'thefortz-publish-game',
                  requestId,
                  payload: {
                    title: finalTitle,
                    genre: finalGenre,
                    description: description.trim(),
                    thumbDataUrl,
                    updateGameId: editingGame?.id,
                    files: publishFiles,
                    assets: assetPayloads,
                  },
                },
                parentOrigin,
              );
            }),
          setPublishProgress,
        );
        fortzDiag('publish:site-bridge-result', { result: parentResult });
      } else {
        setPublishProgress('Uploading the cover and game files…');

        const res = await fetch('/api/publish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: finalTitle,
            genre: finalGenre,
            description: description.trim(),
            thumbDataUrl,
            updateGameId: editingGame?.id,
            files: publishFiles,
            assets: assetPayloads,
          }),
        });
        const data = (await res.json()) as { success?: boolean; status?: string; error?: string; htmlUrl?: string };
        fortzDiag('publish:direct-api-response', { status: res.status, data });

        if (!res.ok || !data.success) {
          throw new Error(data.error || 'The publish service did not confirm the game was saved.');
        }
      }

      if (editingGame) {
        try {
          localStorage.removeItem('thefortz:studio-editing-game');
        } catch {}
        setEditingGame(null);
        window.dispatchEvent(new Event('thefortz-studio-editing-changed'));
      }
      toast.success(editingGame
        ? `"${finalTitle}" was updated.`
        : `"${finalTitle}" was submitted for approval. It will appear in Games after review.`);
      setIsOpen(false);
    } catch (err: any) {
      fortzDiag('publish:failed', { message: err?.message || String(err) });
      toast.error('Publish failed: ' + (err?.message || 'Unknown error'));
    } finally {
      setIsExporting(false);
      setPublishProgress('');
    }
  };

  return (
    <>
      <div className="flex items-center gap-1.5 publish-glow-container">
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="publish-glow-button"
          title={editingGame ? 'Update your published game' : 'Submit this game for approval'}
        >
          <div
            className={
              editingGame ? 'i-ph:arrow-clockwise text-amber-300 text-xs' : 'i-ph:rocket-launch text-sky-300 text-xs'
            }
          />
          <span>{editingGame ? 'UPDATE' : 'PUBLISH'}</span>
        </button>
      </div>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[1000000] flex items-start justify-center overflow-y-auto bg-[#04081a]/85 p-3 backdrop-blur-md sm:items-center sm:p-5"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !isExporting) {
                setIsOpen(false);
              }
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="publish-game-title"
              className="my-auto w-full max-w-[34rem] overflow-hidden border border-white/15 bg-[#0e1830] text-white shadow-[0_40px_120px_rgba(0,0,0,.7)] font-['Outfit',sans-serif]"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <div className="flex items-start gap-4 border-b border-white/10 bg-[#0a1329] px-5 py-5 sm:px-6">
                <div className="grid h-14 w-14 shrink-0 place-items-center bg-[linear-gradient(150deg,#ff9d45,#ee550f)]">
                  <span aria-hidden="true" className="i-ph:rocket-launch-bold text-2xl text-white" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="mb-1 text-[11px] font-black uppercase tracking-[.24em] text-[#ffb37a]">
                    TheFortz Studio · Publish
                  </div>
                  <h2 id="publish-game-title" className="text-2xl font-black leading-tight tracking-tight text-white">
                    {editingGame ? 'Update your game' : 'Publish your game'}
                  </h2>
                  <p className="mt-1.5 text-sm leading-6 text-[#b9c8e8]">
                    {editingGame
                      ? 'Your changes replace the live listing. The review status stays the same.'
                      : 'Add a name, genre, and cover. Your game goes live after review.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  disabled={isExporting}
                  aria-label="Close publish dialog"
                  className="grid h-9 w-9 shrink-0 place-items-center border border-white/15 bg-white/5 text-[#b9c8e8] transition hover:border-white/30 hover:bg-white/10 hover:text-white disabled:opacity-40"
                >
                  <span aria-hidden="true" className="i-ph:x-bold text-lg" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-[#0c1528] px-5 py-3 sm:px-6">
                {publishStep === 'details' ? (
                  <>
                    <span className="flex items-center gap-2 bg-[#ff7a1a]/15 px-2.5 py-1.5 text-[11px] font-black uppercase tracking-[.14em] text-[#ffb37a]">
                      <span className="grid h-5 w-5 place-items-center bg-[#ff7a1a] text-[11px] text-white">1</span>
                      Game details
                    </span>
                    <span className="h-px w-5 bg-white/15" aria-hidden="true" />
                    <span className="flex items-center gap-2 px-1 py-1.5 text-[11px] font-bold uppercase tracking-[.14em] text-[#7f93b8]">
                      <span className="grid h-5 w-5 place-items-center border border-white/20 text-[11px]">2</span>
                      Cover art
                    </span>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setPublishStep('details')}
                      disabled={isExporting}
                      className="flex items-center gap-2 px-1 py-1.5 text-[11px] font-bold uppercase tracking-[.14em] text-[#9fb3d8] transition-colors hover:text-white disabled:opacity-50"
                    >
                      <span className="i-ph:arrow-left-bold" aria-hidden="true" />
                      1 · Game details
                    </button>
                    <span className="h-px w-5 bg-white/15" aria-hidden="true" />
                    <span className="flex items-center gap-2 bg-[#ff7a1a]/15 px-2.5 py-1.5 text-[11px] font-black uppercase tracking-[.14em] text-[#ffb37a]">
                      <span className="grid h-5 w-5 place-items-center bg-[#ff7a1a] text-[11px] text-white">2</span>
                      Cover art
                    </span>
                  </>
                )}
              </div>

              <div className="max-h-[calc(100dvh-14rem)] overflow-y-auto px-5 py-5 sm:px-6">

            {publishStep === 'details' ? (
              <div className="flex flex-col gap-4">
                <div>
                  <label
                    htmlFor="publish-game-name"
                    className="mb-1.5 block text-[11px] font-bold uppercase tracking-[.14em] text-[#9fb3d8]"
                  >
                    Game name <span className="text-[#ff9a3c]">*</span>
                  </label>
                  <input
                    id="publish-game-name"
                    type="text"
                    placeholder="e.g. Cyber Runner"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={100}
                    className="w-full border border-white/12 bg-[#0a1329] px-3.5 py-2.5 text-sm text-white placeholder-[#6f82a8] transition-colors focus:border-[#ff9a3c] focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-[.14em] text-[#9fb3d8]">
                      Genres · choose up to 5
                    </span>
                    <span className="text-[10px] font-extrabold text-[#ffb37a]">{genres.length}/5</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {STUDIO_GENRES.map((item) => {
                      const active = genres.includes(item.id);
                      const atLimit = genres.length >= 5 && !active;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          title={item.label}
                          aria-label={`${item.label}${active ? ', selected' : ''}`}
                          aria-pressed={active}
                          disabled={atLimit}
                          onClick={() => {
                            setGenres((previous) => {
                              if (previous.includes(item.id)) {
                                return previous.length > 1 ? previous.filter((id) => id !== item.id) : previous;
                              }
                              return previous.length < 5 ? [...previous, item.id] : previous;
                            });
                          }}
                          className="relative flex h-[66px] flex-col items-center justify-center gap-1 border p-1 transition-colors hover:bg-[#111d3a]"
                          style={{
                            borderColor: active ? item.color : 'rgba(255,255,255,0.12)',
                            background: active ? `${item.color}30` : '#0a1329',
                            opacity: atLimit ? 0.4 : 1,
                            cursor: atLimit ? 'not-allowed' : 'pointer',
                          }}
                        >
                          <img
                            src={studioGenreIcon(item.file)}
                            alt=""
                            className="h-8 w-8 object-contain"
                            loading="lazy"
                          />
                          <span className="max-w-full truncate text-[9px] font-extrabold uppercase tracking-wide text-[#dbe6ff]">
                            {item.label}
                          </span>
                          {active && (
                            <span
                              className="absolute right-1.5 top-1.5 grid h-4 w-4 place-items-center bg-[#0a1329] text-[9px] font-black"
                              style={{ color: item.color }}
                            >
                              ✓
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="publish-game-description"
                    className="mb-1.5 block text-[11px] font-bold uppercase tracking-[.14em] text-[#9fb3d8]"
                  >
                    Description (optional)
                  </label>
                  <textarea
                    id="publish-game-description"
                    placeholder="Tell players about your game..."
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    maxLength={1200}
                    className="w-full resize-y border border-white/12 bg-[#0a1329] px-3.5 py-2.5 text-sm text-white placeholder-[#6f82a8] transition-colors focus:border-[#ff9a3c] focus:outline-none"
                    rows={2}
                  />
                </div>

                {!hasFiles && (
                  <div className="border border-[#ff7a1a]/40 bg-[#ff7a1a]/10 px-4 py-3 text-xs font-semibold leading-5 text-[#ffd0a8]">
                    Add a game to this workspace before publishing.
                  </div>
                )}
                <div className="mt-1 flex flex-col gap-2">
                  <span className="text-[11px] font-semibold leading-5 text-[#8ea2c8]">
                    {editingGame
                      ? 'Keep the current cover, or upload a replacement.'
                      : 'Upload a PNG, JPG, or WebP cover image. A cover upload is required to publish.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPublishStep('cover')}
                    disabled={isExporting || !title.trim() || !hasFiles}
                    className="flex w-full items-center justify-center gap-2 border border-blue-200/70 px-4 py-3 text-sm font-black uppercase tracking-wider transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                    style={{
                      background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                      color: '#ffffff',
                    }}
                  >
                    <span>Continue · Upload cover</span>
                    <span aria-hidden="true" className="i-ph:arrow-right-bold" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportZip()}
                    disabled={isExporting || !hasFiles}
                    className="flex w-full items-center justify-center gap-2 border border-white/12 bg-white/5 px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-[#b9c8e8] transition-colors hover:border-white/25 hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span aria-hidden="true" className="i-ph:file-zip" />
                    Export ZIP backup
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div
                  role="button"
                  tabIndex={isExporting ? -1 : 0}
                  aria-label={previewThumb ? 'Replace game cover image' : 'Upload game cover image'}
                  aria-disabled={isExporting}
                  onClick={() => {
                    if (!isExporting) {
                      coverUploadRef.current?.click();
                    }
                  }}
                  onKeyDown={(event) => {
                    if (!isExporting && (event.key === 'Enter' || event.key === ' ')) {
                      event.preventDefault();
                      coverUploadRef.current?.click();
                    }
                  }}
                  className="group relative flex aspect-video w-full cursor-pointer items-center justify-center overflow-hidden border border-dashed border-[#ff7a1a]/45 bg-[#0a1329] transition-colors hover:border-[#ff9a3c] hover:bg-[#111d3a] focus:outline-none focus:ring-2 focus:ring-[#ff9a3c] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {previewThumb ? (
                    <img
                      src={previewThumb}
                      alt={`${title} game cover`}
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-3 px-6 text-center">
                      <span
                        aria-hidden="true"
                        className="i-ph:upload-simple-bold text-5xl text-[#ffb37a] transition-transform group-hover:-translate-y-1"
                      />
                      <span className="text-sm font-black text-white">Choose a cover image</span>
                      <span className="text-[11px] font-semibold text-[#93a7cc]">PNG, JPG, or WebP · required</span>
                    </div>
                  )}

                  {previewThumb && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#04081a]/70 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                      <span aria-hidden="true" className="i-ph:upload-simple-bold text-4xl text-[#ffb37a]" />
                      <span className="text-xs font-bold">Replace cover image</span>
                    </div>
                  )}
                </div>

                <input
                  ref={coverUploadRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(event) => {
                    void uploadCover(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                />
                {coverError && (
                  <div className="border border-amber-300/25 bg-amber-300/10 px-4 py-3 text-xs font-semibold leading-relaxed text-amber-100">
                    {coverError}
                  </div>
                )}

                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={() => setPublishStep('details')}
                    disabled={isExporting}
                    className="flex items-center justify-center gap-2 border border-white/15 bg-white/5 px-4 py-3 text-sm font-bold text-white transition-colors hover:border-white/30 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span aria-hidden="true" className="i-ph:arrow-left-bold" />
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={() => void executePublish()}
                    disabled={isExporting || (!editingGame && (coverStatus !== 'ready' || !previewThumb)) || !hasFiles}
                    className="flex flex-1 items-center justify-center gap-2 border border-blue-200/70 px-4 py-3 text-sm font-black uppercase tracking-wider transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                    style={{
                      background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                      color: '#ffffff',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className={isExporting ? 'i-svg-spinners:90-ring-with-bg' : 'i-ph:upload-simple-bold'}
                    />
                    <span>
                      {isExporting
                        ? editingGame
                          ? 'Updating game…'
                          : 'Publishing game and cover…'
                        : editingGame
                          ? 'Update game'
                          : 'Publish game'}
                    </span>
                  </button>
                </div>

                {isExporting && (
                  <div className="space-y-2 text-[11px] font-semibold text-[#dbe6ff]" role="status" aria-live="polite">
                    <div className="flex items-center justify-center gap-2">
                      <span className="i-svg-spinners:90-ring-with-bg text-[#ffb37a]" />
                      {publishProgress || 'Publishing your game…'}
                    </div>
                    <div className="fortz-publish-progress-track" aria-hidden="true">
                      <div className="fortz-publish-progress-sweep" />
                    </div>
                  </div>
                )}
              </div>
            )}

              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/10 bg-[#0a1329] px-5 py-3 text-[11px] font-semibold text-[#8ea2c8] sm:px-6">
                <span className="flex items-center gap-1.5">
                  <span className="i-ph:check-bold text-[#4ade80]" aria-hidden="true" /> Cover and files go together
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="i-ph:check-bold text-[#4ade80]" aria-hidden="true" />
                  {editingGame ? 'Listing stays live' : 'New games go to review'}
                </span>
              </div>
            </section>
          </div>,
          document.body,
        )}
    </>
  );
}
