import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '@nanostores/react';
import { workbenchStore } from '~/lib/stores/workbench';
import { generatedAssets, type GeneratedAsset } from '~/lib/stores/generated-assets';
import { bytesToDataUrl } from '~/lib/runtime/html5-game-import';
import { getWebContainer } from '~/lib/webcontainer';
import { toast } from 'react-toastify';
import { analyzeFortzProjectFiles, fortzDiag, summarizeFortzFiles } from '~/lib/runtime/studio-diagnostics';
import { filterPublishFileRecord, normalizeGameFilePath } from '~/lib/runtime/game-file-filter';
import { checkPublishFiles, collectProjectFilePaths } from '~/lib/runtime/publish-file-check';
import { buildPublishHtml } from '~/lib/runtime/static-preview';
import { optimizePublishAssets } from '~/lib/runtime/publish-assets';
import { resolvePublishedGameUrl } from '~/lib/runtime/publish-url';
import { authStore } from '~/lib/auth/appwrite';
import {
  attachPublishVideo,
  prepareUploadedVideo,
  uploadPublishVideo,
  type UploadedPublishVideo,
} from '~/lib/runtime/publish-video';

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

type PublishStep = 'details' | 'cover' | 'video';

type PublishedGame = {
  title: string;
  url: string;
  id?: string;
  status: string;
  warning?: string;
  editing: boolean;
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

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(1)} MB`;
  }

  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '';
  }

  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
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

function progressForParentStatus(status: string): number {
  const stages: Array<[RegExp, number]> = [
    [/preparing your game files/i, 28],
    [/preparing generated game art/i, 38],
    [/using the playable html built/i, 46],
    [/bundling the playable game/i, 46],
    [/uploading the cover and game/i, 64],
    [/verifying the published game/i, 80],
    [/saving the game listing/i, 91],
  ];

  for (const [pattern, percent] of stages) {
    if (pattern.test(status)) {
      return percent;
    }
  }

  return 0;
}

/**
 * After the parent finishes a publish it has a new game id in its local
 * library. Ask it for the creator's games and pick the fresh listing with the
 * same title, so Studio can attach the uploaded preview video to it.
 */
function waitForPublishedGameId(title: string, since: number, attempts = 4): Promise<string | undefined> {
  const wanted = title.trim().toLowerCase();

  return new Promise((resolve) => {
    let finished = false;
    let tries = 0;
    let interval: number | undefined;
    let finishTimer: number | undefined;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);

      if (interval !== undefined) window.clearInterval(interval);
      if (finishTimer !== undefined) window.clearTimeout(finishTimer);
    };

    const finish = (gameId?: string) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(gameId);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== 'thefortz-studio-games-sync') {
        return;
      }

      const games = Array.isArray(event.data.games) ? event.data.games : [];
      const matches = games
        .filter((game: any) =>
          game &&
          typeof game.id === 'string' &&
          String(game.title || '').trim().toLowerCase() === wanted &&
          (typeof game.publishedAt !== 'number' || game.publishedAt >= since - 120_000),
        )
        .sort((a: any, b: any) => (Number(b.publishedAt) || 0) - (Number(a.publishedAt) || 0));

      if (matches.length > 0) {
        finish(String(matches[0].id));
      }
    };

    window.addEventListener('message', onMessage);

    const ask = () => {
      if (finished) return;
      tries += 1;

      try {
        window.parent.postMessage({ type: 'thefortz-studio-games-request' }, '*');
      } catch {}

      if (tries >= attempts) {
        finishTimer = window.setTimeout(() => finish(undefined), 800);
      }
    };

    ask();
    interval = window.setInterval(() => {
      if (tries < attempts) ask();
    }, 850);
  });
}

const STEP_META: Array<{ id: PublishStep; label: string; hint: string }> = [
  { id: 'details', label: 'Details', hint: 'Name & genre' },
  { id: 'cover', label: 'Cover', hint: 'Card image' },
  { id: 'video', label: 'Video', hint: 'Gameplay preview' },
];

/*
 * Inline styles beat the Tailwind reset, whose button rules set
 * `background-image: none` after the UnoCSS utilities and turn gradient
 * buttons into invisible white-on-white native buttons.
 */
const PRIMARY_BUTTON_STYLE: React.CSSProperties = {
  background: 'linear-gradient(90deg, #0ea5e9 0%, #8b5cf6 52%, #f97316 100%)',
  color: '#ffffff',
};

export function PublishButton() {
  const [isOpen, setIsOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [publishStep, setPublishStep] = useState<PublishStep>('details');
  const [coverStatus, setCoverStatus] = useState<'idle' | 'ready'>('idle');
  const [coverError, setCoverError] = useState('');
  const [coverDragging, setCoverDragging] = useState(false);
  const [publishProgress, setPublishProgress] = useState('');
  const [publishPercent, setPublishPercent] = useState(0);
  const [publishError, setPublishError] = useState('');
  const [title, setTitle] = useState('');
  const [genres, setGenres] = useState<string[]>(['ACTION']);
  const [description, setDescription] = useState('');
  const [previewThumb, setPreviewThumb] = useState<string>('');
  const [editingGame, setEditingGame] = useState<StudioEditingGame | null>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoInfo, setVideoInfo] = useState<{
    duration: number;
    width: number;
    height: number;
    bytes: number;
    compressed: boolean;
  } | null>(null);
  const [videoBusy, setVideoBusy] = useState(false);
  const [videoProgress, setVideoProgress] = useState('');
  const [videoError, setVideoError] = useState('');
  const [videoDragging, setVideoDragging] = useState(false);
  const [publishedGame, setPublishedGame] = useState<PublishedGame | null>(null);
  const coverUploadRef = useRef<HTMLInputElement>(null);
  const videoUploadRef = useRef<HTMLInputElement>(null);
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
    setPublishError('');
    setPublishProgress('');
    setPublishPercent(0);

    if (editingGame) {
      setTitle(editingGame.title || '');
      const parsedGenres = parseStudioGenres(editingGame.genre || 'ACTION');
      setGenres(parsedGenres.length ? parsedGenres : ['ACTION']);
      setDescription(editingGame.description || '');
    } else {
      setGenres(['ACTION']);
      setDescription('');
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

  // Release the local preview URL when the selected video changes or closes.
  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  const setStage = (message: string, percent: number) => {
    setPublishProgress(message);
    setPublishPercent((previous) => Math.max(previous, percent));
  };

  const openPublishBox = () => {
    const currentEditing = readStudioEditingGame();
    setEditingGame(currentEditing);
    setPublishedGame(null);
    setPublishError('');
    setCoverError('');
    setVideoError('');
    setVideoProgress('');
    setVideoFile(null);
    setVideoUrl('');
    setVideoInfo(null);
    setPublishPercent(0);
    setPublishProgress('');

    if (!currentEditing) {
      setTitle('');
    }

    setIsOpen(true);
  };

  const closePublishBox = () => {
    if (isExporting) return;
    setIsOpen(false);
    setPublishedGame(null);
    setPublishError('');
    setVideoFile(null);
    setVideoUrl('');
    setVideoInfo(null);
    setVideoError('');
  };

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

  const uploadVideo = async (file?: File) => {
    if (!file || videoBusy) {
      return;
    }

    setVideoError('');
    setVideoBusy(true);
    setVideoProgress('Checking your video…');

    try {
      const prepared = await prepareUploadedVideo(file, (message) => setVideoProgress(message));
      setVideoFile(prepared.file);
      setVideoUrl(URL.createObjectURL(prepared.file));
      setVideoInfo({
        duration: prepared.duration,
        width: prepared.width,
        height: prepared.height,
        bytes: prepared.bytes,
        compressed: prepared.compressed,
      });
      fortzDiag('publish:video-ready', {
        name: prepared.file.name,
        type: prepared.file.type,
        bytes: prepared.bytes,
        compressed: prepared.compressed,
        duration: Math.round(prepared.duration * 10) / 10,
      });
    } catch (error) {
      setVideoError(error instanceof Error ? error.message : 'Could not use that video.');
    } finally {
      setVideoBusy(false);
      setVideoProgress('');
    }
  };

  const removeVideo = () => {
    setVideoFile(null);
    setVideoUrl('');
    setVideoInfo(null);
    setVideoError('');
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

    const projectFiles = ((workbenchStore as any).files?.get?.() ?? files ?? {}) as Record<string, any>;
    const publishFileCheck = checkPublishFiles(
      collectProjectFilePaths(projectFiles, Object.keys(generatedAssets.get())),
    );

    if (!publishFileCheck.ok) {
      setPublishError(publishFileCheck.error);
      toast.error(publishFileCheck.error);
      fortzDiag('publish:files-rejected', { rejected: publishFileCheck.rejected });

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

    const publishStartedAt = Date.now();
    const wasEditing = Boolean(editingGame);
    let uploadedVideo: UploadedPublishVideo | undefined;
    let resolvedGameId = editingGame?.id;
    let resultStatus = wasEditing ? 'live' : 'pending';
    let videoWarning = '';

    try {
      setIsExporting(true);
      setPublishError('');
      setPublishedGame(null);
      setPublishPercent(4);
      setStage('Preparing your game…', 5);

      const thumbDataUrl = previewThumb.startsWith('data:') ? previewThumb : undefined;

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
      const activeGeneratedAssets = Object.values(generatedAssets.get()).filter((asset) =>
        activeAssetPaths.has(asset.path),
      );
      const assetPayloads = Object.fromEntries(
        activeGeneratedAssets.map((asset) => [asset.path, asset.dataUrl]),
      );
      const generatedAssetKeepPaths = activeGeneratedAssets.map((asset) => asset.path);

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

      const filteredForPublish = filterPublishFileRecord(projectFiles as Record<string, any>, {
        keepPaths: generatedAssetKeepPaths,
      });
      const publishFiles: Record<string, any> = { ...filteredForPublish.files };

      let assetsForPublish: Record<string, GeneratedAsset> = {};
      for (const [rawPath, dataUrl] of Object.entries(assetPayloads)) {
        const path = normalizeGameFilePath(rawPath);
        if (!path || !dataUrl || !publishFiles[path]) {
          continue;
        }
        assetsForPublish[path] = {
          id: path,
          path,
          dataUrl,
          byteLength: Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4),
        };
      }

      /* Shrink raster assets so the single-file HTML stays small enough to
       * upload and download fast. Original source files stay untouched. */
      setStage('Shrinking game images…', 10);
      await new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => resolve());
        } else {
          setTimeout(resolve, 0);
        }
      });
      const optimizedAssets = await optimizePublishAssets(assetsForPublish, {
        onProgress: ({ processed, total }) => {
          const percent = 10 + Math.round((Math.min(processed, total) / Math.max(1, total)) * 10);
          setStage(
            total > 1
              ? `Shrinking game images (${Math.min(processed + 1, total)}/${total})…`
              : 'Shrinking game images…',
            percent,
          );
        },
      });
      assetsForPublish = optimizedAssets.assets;
      if (optimizedAssets.savedChars > 0) {
        fortzDiag('publish:assets-optimized', {
          savedChars: optimizedAssets.savedChars,
          totalDataUrlChars: Object.values(assetsForPublish).reduce((sum, asset) => sum + asset.dataUrl.length, 0),
          assets: Object.values(assetsForPublish).map((asset) => ({
            path: asset.path,
            type: asset.dataUrl.slice(0, asset.dataUrl.indexOf(';') + 1),
            dataUrlChars: asset.dataUrl.length,
          })),
        });
      }
      const publishAssetPayloads = Object.fromEntries(
        Object.values(assetsForPublish).map((asset) => [asset.path, asset.dataUrl]),
      );

      setStage('Packing the playable game…', 20);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      let prebuiltHtml = '';
      let prebuiltHtmlError = '';
      try {
        prebuiltHtml = buildPublishHtml(publishFiles as any, assetsForPublish, {
          keepPaths: generatedAssetKeepPaths,
        });
      } catch (error) {
        prebuiltHtmlError = error instanceof Error ? error.message : String(error);
        fortzDiag('publish:html-build-failed', { message: prebuiltHtmlError });
      }

      fortzDiag('publish:payload-ready', {
        mode: window.parent !== window ? 'site-bridge' : 'direct-api',
        editingGameId: editingGame?.id || null,
        title: finalTitle,
        genre: finalGenre,
        droppedFiles: filteredForPublish.dropped,
        prebuiltHtmlChars: prebuiltHtml.length,
        prebuiltHtmlError,
        files: summarizeFortzFiles(publishFiles),
        assets: Object.entries(publishAssetPayloads).map(([path, dataUrl]) => ({
          path,
          dataUrlChars: dataUrl.length,
          bytes: Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4),
        })),
        analysis: analyzeFortzProjectFiles(publishFiles, Object.keys(publishAssetPayloads)),
      });

      // Upload the selected preview video first so a video failure stops the
      // publish before a game listing is created.
      if (videoFile) {
        setStage('Uploading your preview video to Appwrite…', 22);
        uploadedVideo = await uploadPublishVideo(videoFile);
        fortzDiag('publish:video-uploaded', {
          fileId: uploadedVideo.fileId,
          bytes: uploadedVideo.size,
          url: uploadedVideo.url,
        });
        setStage('Preview video saved. Sending your game…', 24);
      }

      const publishPayload = {
        title: finalTitle,
        genre: finalGenre,
        description: description.trim(),
        thumbDataUrl,
        updateGameId: editingGame?.id,
        files: publishFiles,
        assets: publishAssetPayloads,
        prebuiltHtml: prebuiltHtml || undefined,
        ...(uploadedVideo ? { videoFileId: uploadedVideo.fileId, videoUrl: uploadedVideo.url } : {}),
      };

      setStage('Sending your game to thefortz.me…', 26);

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

        setStage('Checking the connection to thefortz.me…', 27);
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
                    const status = event.data.status.slice(0, 180);
                    setPublishProgress(status);
                    const mapped = progressForParentStatus(status);

                    if (mapped > 0) {
                      setPublishPercent((previous) => Math.max(previous, mapped));
                    } else {
                      setPublishPercent((previous) => Math.min(94, Math.max(previous + 1, previous)));
                    }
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
                  payload: publishPayload,
                },
                parentOrigin,
              );
            }),
          (message) => setStage(message, 26),
        );

        resultStatus = parentResult || resultStatus;
        fortzDiag('publish:site-bridge-result', { result: parentResult });

        if (!resolvedGameId) {
          setStage('Finding your published game…', 88);
          resolvedGameId = await waitForPublishedGameId(finalTitle, publishStartedAt);
        }

        if (uploadedVideo) {
          setStage('Linking your preview video to the published game…', 95);
          const creatorId = authStore.get().user?.$id;
          const publishedId = resolvedGameId;

          try {
            const attached = await attachPublishVideo({
              videoFileId: uploadedVideo.fileId,
              gameId: publishedId,
              title: finalTitle,
              creatorId,
              since: publishStartedAt,
            });

            if (attached.gameId) {
              resolvedGameId = attached.gameId;
            }

            if (attached.warning) {
              videoWarning = attached.warning;
            }

            fortzDiag('publish:video-attached', attached);
          } catch (error) {
            videoWarning = error instanceof Error ? error.message : String(error);
            fortzDiag('publish:video-attach-failed', { message: videoWarning });
          }
        }
      } else {
        setStage('Uploading the cover and game files…', 40);

        const res = await fetch('/api/publish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(publishPayload),
        });
        const data = (await res.json()) as {
          success?: boolean;
          status?: string;
          error?: string;
          htmlUrl?: string;
          id?: string;
          videoWarning?: string;
        };
        fortzDiag('publish:direct-api-response', { status: res.status, data });

        if (!res.ok || !data.success) {
          throw new Error(data.error || 'The publish service did not confirm the game was saved.');
        }

        resolvedGameId = data.id || resolvedGameId;
        resultStatus = data.status || resultStatus;
        videoWarning = data.videoWarning || '';
      }

      if (editingGame) {
        try {
          localStorage.removeItem('thefortz:studio-editing-game');
        } catch {}
        setEditingGame(null);
        window.dispatchEvent(new Event('thefortz-studio-editing-changed'));
      }

      setStage('Building your game link…', 98);
      const gameUrl = await resolvePublishedGameUrl(resolvedGameId, {
        title: finalTitle,
        creator: authStore.get().user?.name,
      });

      setPublishPercent(100);
      setPublishProgress('Published!');
      setPublishedGame({
        title: finalTitle,
        url: gameUrl,
        id: resolvedGameId,
        status: resultStatus,
        warning: videoWarning || undefined,
        editing: wasEditing,
      });
      fortzDiag('publish:completed', {
        gameId: resolvedGameId || null,
        url: gameUrl,
        status: resultStatus,
        hasVideo: Boolean(uploadedVideo),
        videoWarning: videoWarning || '',
      });

      toast.success(
        wasEditing
          ? `"${finalTitle}" was updated.`
          : resultStatus === 'live'
            ? `"${finalTitle}" is live.`
            : `"${finalTitle}" was submitted for approval. It will appear in Games after review.`,
      );
    } catch (err: any) {
      const message = err?.message || 'Unknown error';
      fortzDiag('publish:failed', { message });
      setPublishError(message);
      toast.error('Publish failed: ' + message);
    } finally {
      setIsExporting(false);
      setPublishProgress('');
    }
  };

  const copyPublishedLink = async () => {
    if (!publishedGame) return;

    try {
      await navigator.clipboard.writeText(publishedGame.url);
      toast.success('Published link copied!');
    } catch {
      toast.info('Could not copy automatically. Select the link and copy it.');
    }
  };

  const sharePublishedGame = async () => {
    if (!publishedGame) return;

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: publishedGame.title,
          text: `Play "${publishedGame.title}" on TheFortz`,
          url: publishedGame.url,
        });
        return;
      } catch (error) {
        if ((error as any)?.name === 'AbortError') return;
      }
    }

    await copyPublishedLink();
  };

  const openGameAnalytics = () => {
    setIsOpen(false);

    try {
      if (window.parent !== window) {
        window.parent.postMessage({ type: 'thefortz-switch-tab', tab: 'profile' }, '*');
      } else {
        window.dispatchEvent(new CustomEvent('thefortz-studio-start', { detail: 'analytics' }));
      }
    } catch {}
  };

  const progressSteps = [
    { label: 'Packing your game files', doneAt: 22 },
    ...(videoFile ? [{ label: 'Uploading preview video to Appwrite', doneAt: 24 }] : []),
    { label: 'Saving the game and cover', doneAt: 78 },
    { label: 'Verifying the playable build', doneAt: 91 },
    { label: 'Finishing the publish', doneAt: 100 },
  ];
  const activeProgressIndex = progressSteps.findIndex((step) => publishPercent < step.doneAt);

  const videoDetails = videoInfo
    ? [
        formatDuration(videoInfo.duration),
        videoInfo.width && videoInfo.height ? `${videoInfo.width}×${videoInfo.height}` : '',
        formatBytes(videoInfo.bytes),
        videoInfo.compressed ? 'compressed' : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <div className="flex items-center gap-1.5 publish-glow-container">
      <button
        type="button"
        onClick={openPublishBox}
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

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
        <div
          className="fixed inset-0 z-[1000000] flex items-center justify-center p-2.5 sm:p-5 bg-[#04051a]/85 backdrop-blur-md"
          onClick={closePublishBox}
        >
          <div
            className="relative w-full max-w-4xl overflow-hidden rounded-3xl border border-white/15 bg-[#0a0a2b] text-white shadow-[0_35px_120px_rgba(37,99,235,0.38)] font-['Outfit',sans-serif]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pointer-events-none absolute inset-0 overflow-hidden">
              <div className="absolute -left-24 -top-24 h-80 w-80 rounded-full bg-blue-500/35 blur-3xl" />
              <div className="absolute -right-24 top-8 h-80 w-80 rounded-full bg-orange-500/25 blur-3xl" />
              <div className="absolute -bottom-32 left-1/3 h-96 w-96 rounded-full bg-purple-600/35 blur-3xl" />
              <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-sky-400 via-violet-500 to-orange-400" />
            </div>

            <div className="relative z-10 flex max-h-[94vh] flex-col">
              <div className="flex items-start justify-between gap-4 px-5 pb-4 pt-5 sm:px-8 sm:pt-6">
                <div className="flex items-start gap-3.5">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500 via-violet-500 to-orange-500 shadow-[0_10px_30px_rgba(139,92,246,0.45)]">
                    <span aria-hidden="true" className="i-ph:rocket-launch text-2xl text-white" />
                  </div>
                  <div>
                    <h3 className="font-['Syne',sans-serif] text-xl font-black uppercase tracking-wide sm:text-2xl">
                      <span className="bg-gradient-to-r from-sky-300 via-violet-300 to-orange-300 bg-clip-text text-transparent">
                        {publishedGame ? 'Published' : editingGame ? 'Update your game' : 'Publish your game'}
                      </span>
                    </h3>
                    <p className="mt-1 text-xs text-white/60">
                      {publishedGame
                        ? 'Your game is saved on thefortz.me.'
                        : editingGame
                          ? 'Change the details, cover, or gameplay preview and update it live.'
                          : 'Add a cover, an optional gameplay video, and send your game to the Games tab.'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={closePublishBox}
                  disabled={isExporting}
                  aria-label="Close publish box"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/5 text-white/70 transition-colors hover:border-orange-300/60 hover:bg-orange-500/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span aria-hidden="true" className="i-ph:x text-lg" />
                </button>
              </div>

              {!publishedGame && !isExporting && (
                <div className="flex items-center gap-2 overflow-x-auto px-5 pb-4 sm:gap-3 sm:px-8">
                  {STEP_META.map((step, index) => {
                    const active = publishStep === step.id;
                    const done = STEP_META.findIndex((item) => item.id === publishStep) > index;

                    return (
                      <button
                        key={step.id}
                        type="button"
                        onClick={() => setPublishStep(step.id)}
                        className={`group flex min-w-[150px] flex-1 items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 text-left transition-all ${
                          active
                            ? 'border-violet-300/70 bg-gradient-to-r from-blue-500/30 via-violet-500/25 to-orange-500/20 shadow-[0_8px_26px_rgba(99,102,241,0.25)]'
                            : done
                              ? 'border-sky-400/30 bg-sky-500/10 hover:border-sky-300/60'
                              : 'border-white/10 bg-white/[0.03] hover:border-white/25'
                        }`}
                        style={
                          active
                            ? {
                                background:
                                  'linear-gradient(90deg, rgba(59,130,246,0.30), rgba(139,92,246,0.25), rgba(249,115,22,0.20))',
                              }
                            : undefined
                        }
                      >
                        <span
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-black ${
                            active
                              ? 'bg-gradient-to-br from-sky-400 to-orange-400 text-[#0a0a2b]'
                              : done
                                ? 'bg-sky-400/20 text-sky-300'
                                : 'bg-white/10 text-white/55'
                          }`}
                        >
                          {done ? '✓' : index + 1}
                        </span>
                        <span className="min-w-0">
                          <span className={`block text-xs font-extrabold uppercase tracking-wider ${active ? 'text-white' : 'text-white/75'}`}>
                            {step.label}
                          </span>
                          <span className="block truncate text-[10px] text-white/45">{step.hint}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="border-t border-white/10 bg-[#07071f]/70 px-5 py-5 sm:px-8 sm:py-7 overflow-y-auto">
                {publishedGame ? (
                  <div className="mx-auto flex max-w-2xl flex-col items-center gap-5 py-2 text-center">
                    <div className="relative flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-sky-500 via-violet-500 to-orange-500 shadow-[0_0_45px_rgba(139,92,246,0.55)]">
                      <span aria-hidden="true" className="i-ph:check-circle-fill text-5xl text-white" />
                    </div>
                    <div>
                      <h4 className="font-['Syne',sans-serif] text-2xl font-black text-white">
                        {publishedGame.editing
                          ? 'Game updated!'
                          : publishedGame.status === 'live'
                            ? 'Your game is live!'
                            : 'Your game was submitted!'}
                      </h4>
                      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-white/65">
                        {publishedGame.editing
                          ? `"${publishedGame.title}" now has the latest details, cover, and preview video.`
                          : publishedGame.status === 'live'
                            ? `"${publishedGame.title}" is now on thefortz.me. Share it with your players!`
                            : `"${publishedGame.title}" is waiting for review. It will appear in the Games tab after approval.`}
                      </p>
                    </div>

                    <div className="w-full rounded-2xl border border-sky-400/25 bg-gradient-to-r from-blue-500/10 via-violet-500/10 to-orange-500/10 p-3.5 text-left">
                      <div className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-sky-200/70">
                        Published link
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <span aria-hidden="true" className="i-ph:link shrink-0 text-sky-300" />
                        <a
                          href={publishedGame.url}
                          target="_blank"
                          rel="noreferrer"
                          className="min-w-0 flex-1 truncate text-sm font-semibold text-sky-200 hover:text-white"
                        >
                          {publishedGame.url}
                        </a>
                        <button
                          type="button"
                          onClick={() => void copyPublishedLink()}
                          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-sky-300/30 bg-sky-400/10 px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wide text-sky-200 transition-colors hover:border-sky-200 hover:bg-sky-400/20"
                        >
                          <span aria-hidden="true" className="i-ph:copy text-xs" />
                          Copy
                        </button>
                      </div>
                    </div>

                    {publishedGame.warning && (
                      <div className="w-full rounded-xl border border-amber-300/30 bg-amber-400/10 px-3.5 py-2.5 text-left text-xs leading-relaxed text-amber-100">
                        {publishedGame.warning}
                      </div>
                    )}

                    <div className="flex w-full flex-col gap-2.5 sm:flex-row">
                      <button
                        type="button"
                        onClick={() => void sharePublishedGame()}
                        className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-white/20 bg-gradient-to-r from-sky-500 via-violet-500 to-orange-500 px-4 py-3.5 text-sm font-black uppercase tracking-wider text-white shadow-[0_10px_28px_rgba(139,92,246,0.35)] transition-all hover:brightness-110"
                        style={PRIMARY_BUTTON_STYLE}
                      >
                        <span aria-hidden="true" className="i-ph:share-network text-lg" />
                        Share game
                      </button>
                      <button
                        type="button"
                        onClick={openGameAnalytics}
                        className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-violet-300/40 bg-violet-500/15 px-4 py-3.5 text-sm font-black uppercase tracking-wider text-violet-100 transition-colors hover:border-violet-200 hover:bg-violet-500/25"
                      >
                        <span aria-hidden="true" className="i-ph:chart-line-up text-lg" />
                        Analyze
                      </button>
                      <button
                        type="button"
                        onClick={closePublishBox}
                        className="rounded-xl border border-white/15 bg-white/5 px-4 py-3.5 text-sm font-bold uppercase tracking-wider text-white/70 transition-colors hover:border-white/30 hover:text-white sm:px-5"
                      >
                        Done
                      </button>
                    </div>
                  </div>
                ) : isExporting ? (
                  <div className="mx-auto flex max-w-2xl flex-col items-center gap-6 py-3">
                    <div className="relative flex h-32 w-32 items-center justify-center">
                      <div className="absolute inset-0 rounded-full border-4 border-white/10" />
                      <div className="absolute inset-0 animate-spin rounded-full border-4 border-transparent border-t-sky-400 border-r-violet-400 border-b-orange-400" />
                      <div className="absolute inset-3 rounded-full bg-[#0a0a2b]/80" />
                      <div className="relative text-center">
                        <div className="bg-gradient-to-r from-sky-300 via-violet-300 to-orange-300 bg-clip-text text-4xl font-black text-transparent">
                          {Math.round(publishPercent)}%
                        </div>
                        <div className="mt-0.5 text-[9px] font-extrabold uppercase tracking-[0.22em] text-white/45">
                          Publishing
                        </div>
                      </div>
                    </div>

                    <div className="w-full space-y-3">
                      <div className="text-center text-sm font-semibold text-white/85" role="status" aria-live="polite">
                        {publishProgress || (editingGame ? 'Updating your game…' : 'Publishing your game…')}
                      </div>
                      <div className="fortz-publish-progress-track fortz-publish-progress-track--large" aria-hidden="true">
                        <div
                          className="fortz-publish-progress-fill"
                          style={{ width: `${Math.max(4, Math.min(100, publishPercent))}%` }}
                        />
                      </div>
                    </div>

                    <div className="grid w-full gap-2 sm:grid-cols-2">
                      {progressSteps.map((step, index) => {
                        const complete = publishPercent >= step.doneAt;
                        const current = index === activeProgressIndex && !complete;

                        return (
                          <div
                            key={step.label}
                            className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-xs transition-colors ${
                              complete
                                ? 'border-sky-400/25 bg-sky-400/10 text-sky-100'
                                : current
                                  ? 'border-violet-300/45 bg-violet-500/15 text-white'
                                  : 'border-white/8 bg-white/[0.02] text-white/40'
                            }`}
                          >
                            {complete ? (
                              <span aria-hidden="true" className="i-ph:check-circle-fill text-sm text-sky-300" />
                            ) : current ? (
                              <span aria-hidden="true" className="i-svg-spinners:90-ring-with-bg text-sm text-violet-300" />
                            ) : (
                              <span className="h-3.5 w-3.5 rounded-full border border-white/20" />
                            )}
                            <span className="font-semibold">{step.label}</span>
                          </div>
                        );
                      })}
                    </div>

                    <p className="text-center text-[11px] text-white/40">
                      Keep this tab open. Large games can take a little time to verify and save.
                    </p>
                  </div>
                ) : publishStep === 'details' ? (
                  <div className="grid gap-5 md:grid-cols-[1.4fr_0.8fr]">
                    <div className="space-y-4">
                      <div>
                        <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wide text-sky-100/80">
                          Game name <span className="text-orange-300">*</span>
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. Cyber Runner"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                          maxLength={100}
                          className="w-full rounded-xl border border-sky-300/25 bg-[#0b1440] px-3.5 py-3 text-sm text-white outline-none transition-colors placeholder:text-white/30 focus:border-violet-300 focus:ring-2 focus:ring-violet-400/20"
                        />
                      </div>

                      <div>
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <label className="text-[11px] font-bold uppercase tracking-wide text-sky-100/80">
                            Genres · choose up to 5
                          </label>
                          <span className="text-[10px] font-extrabold text-orange-200/80">{genres.length}/5</span>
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
                                className="relative flex h-[64px] flex-col items-center justify-center gap-0.5 rounded-xl border p-1 transition-all"
                                style={{
                                  borderColor: active ? item.color : 'rgba(125,211,252,0.18)',
                                  background: active ? `${item.color}33` : 'rgba(11,20,64,0.85)',
                                  boxShadow: active ? `0 0 14px ${item.color}55` : 'none',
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
                                <span className="max-w-full truncate text-[8px] font-extrabold uppercase tracking-wide text-sky-50/80">
                                  {item.label}
                                </span>
                                {active && (
                                  <span className="absolute right-1.5 top-1 text-[10px] font-black" style={{ color: item.color }}>
                                    ✓
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wide text-sky-100/80">
                          Description <span className="font-normal normal-case text-white/40">(optional)</span>
                        </label>
                        <textarea
                          placeholder="Tell players about your game..."
                          value={description}
                          onChange={(e) => setDescription(e.target.value)}
                          maxLength={1200}
                          rows={3}
                          className="w-full resize-none rounded-xl border border-sky-300/25 bg-[#0b1440] px-3.5 py-3 text-sm text-white outline-none transition-colors placeholder:text-white/30 focus:border-violet-300 focus:ring-2 focus:ring-violet-400/20"
                        />
                      </div>

                      <div className="flex flex-col gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setPublishStep('cover')}
                          disabled={isExporting || !title.trim() || !hasFiles}
                          className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-gradient-to-r from-sky-500 via-violet-500 to-orange-500 px-4 py-3.5 text-xs font-black uppercase tracking-wider text-white shadow-[0_10px_28px_rgba(99,102,241,0.3)] transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
                          style={PRIMARY_BUTTON_STYLE}
                        >
                          <span>Continue · Cover image</span>
                          <span aria-hidden="true">→</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExportZip()}
                          disabled={isExporting || !hasFiles}
                          className="self-end rounded-lg border border-sky-300/20 bg-white/[0.03] px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-sky-100/65 transition-colors hover:border-sky-300/45 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Export ZIP backup
                        </button>
                      </div>

                      {!hasFiles && (
                        <div className="rounded-xl border border-amber-300/25 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-100">
                          Add a game to this workspace before publishing.
                        </div>
                      )}
                    </div>

                    <aside className="flex flex-col justify-between gap-4 rounded-2xl border border-white/10 bg-gradient-to-br from-blue-500/15 via-violet-500/10 to-orange-500/15 p-4">
                      <div>
                        <div className="inline-flex items-center gap-1.5 rounded-full border border-sky-300/25 bg-sky-400/10 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-sky-200">
                          <span aria-hidden="true" className="i-ph:sparkle text-xs" />
                          Step 1 of 3
                        </div>
                        <h4 className="mt-3 font-['Syne',sans-serif] text-lg font-black text-white">
                          Build a great listing
                        </h4>
                        <p className="mt-1.5 text-xs leading-relaxed text-white/60">
                          Your title, genres, and description help players find your game in the Games tab.
                        </p>

                        <div className="mt-4 space-y-2.5">
                          {[
                            'A clear game name',
                            'Up to 5 matching genres',
                            'A short description of the fun',
                          ].map((item) => (
                            <div key={item} className="flex items-center gap-2 text-xs text-white/70">
                              <span className="flex h-4.5 w-4.5 items-center justify-center rounded-full bg-gradient-to-br from-sky-400 to-violet-400 text-[9px] font-black text-[#0a0a2b]">
                                ✓
                              </span>
                              {item}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="rounded-xl border border-orange-300/20 bg-orange-400/10 px-3 py-2.5 text-[11px] leading-relaxed text-orange-100/85">
                        Next: add a 16:9 cover image, then an optional gameplay preview video.
                      </div>
                    </aside>
                  </div>
                ) : publishStep === 'cover' ? (
                  <div className="grid gap-5 md:grid-cols-[1.4fr_0.8fr]">
                    <div className="space-y-3.5">
                      <div
                        role="button"
                        tabIndex={isExporting ? -1 : 0}
                        aria-label={previewThumb ? 'Replace game cover image' : 'Upload game cover image'}
                        aria-disabled={isExporting}
                        onClick={() => {
                          if (!isExporting) coverUploadRef.current?.click();
                        }}
                        onKeyDown={(event) => {
                          if (!isExporting && (event.key === 'Enter' || event.key === ' ')) {
                            event.preventDefault();
                            coverUploadRef.current?.click();
                          }
                        }}
                        onDragOver={(event) => {
                          if (isExporting) return;
                          event.preventDefault();
                          setCoverDragging(true);
                        }}
                        onDragLeave={() => setCoverDragging(false)}
                        onDrop={(event) => {
                          if (isExporting) return;
                          event.preventDefault();
                          setCoverDragging(false);
                          void uploadCover(event.dataTransfer.files?.[0]);
                        }}
                        className={`group relative flex aspect-video w-full cursor-pointer items-center justify-center overflow-hidden rounded-2xl border-2 border-dashed transition-all focus:outline-none focus:ring-2 focus:ring-violet-300 ${
                          coverDragging
                            ? 'scale-[1.01] border-orange-300 bg-orange-500/15 shadow-[0_0_35px_rgba(251,146,60,0.35)]'
                            : previewThumb
                              ? 'border-sky-300/40 bg-blue-950/60 hover:border-violet-300'
                              : 'border-sky-300/35 bg-gradient-to-br from-blue-950/70 via-[#0b1440] to-purple-950/40 hover:border-violet-300/70'
                        } ${isExporting ? 'cursor-not-allowed opacity-50' : ''}`}
                      >
                        {previewThumb ? (
                          <img
                            src={previewThumb}
                            alt={`${title} game cover`}
                            className="absolute inset-0 h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex flex-col items-center gap-3 px-6 text-center">
                            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500/25 to-orange-500/25">
                              <span aria-hidden="true" className="i-ph:image text-3xl text-sky-200/90" />
                            </div>
                            <span className="text-sm font-bold text-white/90">Drop your cover image here</span>
                            <span className="text-[11px] text-white/55">or click to browse · PNG, JPG, or WebP</span>
                          </div>
                        )}

                        {previewThumb && !coverDragging && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#05051e]/65 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                            <span aria-hidden="true" className="i-ph:upload-simple text-4xl text-sky-200" />
                            <span className="text-xs font-bold">Drop a new cover or click to replace</span>
                          </div>
                        )}

                        {coverDragging && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-orange-500/20 text-white backdrop-blur-sm">
                            <span aria-hidden="true" className="i-ph:image text-4xl text-orange-200" />
                            <span className="text-sm font-black uppercase tracking-wider">Drop your cover here</span>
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
                        <div className="rounded-xl border border-amber-300/25 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-100">
                          {coverError}
                        </div>
                      )}

                      <div className="flex gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={() => setPublishStep('details')}
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-4 py-3.5 text-xs font-bold uppercase tracking-wider text-white/70 transition-colors hover:border-white/30 hover:text-white"
                        >
                          <span aria-hidden="true">←</span>
                          Back
                        </button>
                        <button
                          type="button"
                          onClick={() => setPublishStep('video')}
                          disabled={isExporting || (!editingGame && (coverStatus !== 'ready' || !previewThumb)) || !hasFiles}
                          className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-white/15 bg-gradient-to-r from-sky-500 via-violet-500 to-orange-500 px-4 py-3.5 text-xs font-black uppercase tracking-wider text-white shadow-[0_10px_28px_rgba(99,102,241,0.3)] transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
                          style={PRIMARY_BUTTON_STYLE}
                        >
                          <span>Continue · Video preview</span>
                          <span aria-hidden="true">→</span>
                        </button>
                      </div>
                    </div>

                    <aside className="flex flex-col justify-between gap-4 rounded-2xl border border-white/10 bg-gradient-to-br from-blue-500/15 via-violet-500/10 to-orange-500/15 p-4">
                      <div>
                        <div className="inline-flex items-center gap-1.5 rounded-full border border-violet-300/25 bg-violet-400/10 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-violet-200">
                          <span aria-hidden="true" className="i-ph:image text-xs" />
                          Step 2 of 3
                        </div>
                        <h4 className="mt-3 font-['Syne',sans-serif] text-lg font-black text-white">Cover art</h4>
                        <p className="mt-1.5 text-xs leading-relaxed text-white/60">
                          This image is the card and thumbnail in the Games tab, so use a clear 16:9 picture of your game.
                        </p>
                        <div className="mt-4 space-y-2.5 text-xs text-white/70">
                          <div className="flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full bg-sky-400" /> 16:9 works best (1280×720)
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full bg-violet-400" /> PNG, JPG, or WebP
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full bg-orange-400" /> Drag and drop is supported
                          </div>
                        </div>
                      </div>
                      <div className="rounded-xl border border-sky-300/20 bg-sky-400/10 px-3 py-2.5 text-[11px] leading-relaxed text-sky-100/80">
                        {editingGame
                          ? 'Keep the current cover, or drop a new image to replace it.'
                          : 'A cover image is required before you can publish.'}
                      </div>
                    </aside>
                  </div>
                ) : (
                  <div className="grid gap-5 md:grid-cols-[1.4fr_0.8fr]">
                    <div className="space-y-3.5">
                      {videoFile && videoUrl ? (
                        <div className="relative overflow-hidden rounded-2xl border border-violet-300/35 bg-black shadow-[0_20px_55px_rgba(0,0,0,0.45)]">
                          <video
                            key={videoUrl}
                            src={videoUrl}
                            controls
                            playsInline
                            preload="metadata"
                            className="aspect-video w-full bg-black object-contain"
                          />
                          <div className="flex items-center justify-between gap-2 border-t border-white/10 bg-[#080826]/90 px-3 py-2 text-[11px] text-white/65">
                            <span className="min-w-0 truncate">
                              <span className="font-semibold text-white/85">{videoFile.name}</span>
                              {videoDetails ? ` · ${videoDetails}` : ''}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => videoUploadRef.current?.click()}
                                disabled={videoBusy || isExporting}
                                className="rounded-lg border border-sky-300/25 bg-sky-400/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-sky-200 transition-colors hover:border-sky-200 disabled:opacity-40"
                              >
                                Replace
                              </button>
                              <button
                                type="button"
                                onClick={removeVideo}
                                disabled={videoBusy || isExporting}
                                className="flex items-center gap-1 rounded-lg border border-orange-300/25 bg-orange-400/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-orange-200 transition-colors hover:border-orange-200 disabled:opacity-40"
                              >
                                <span aria-hidden="true" className="i-ph:trash text-xs" />
                                Remove
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : videoBusy ? (
                        <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-2xl border border-violet-300/35 bg-gradient-to-br from-blue-950/60 via-[#0b1440] to-purple-950/40 px-5 text-center">
                          <span aria-hidden="true" className="i-svg-spinners:90-ring-with-bg text-4xl text-violet-300" />
                          <span className="text-sm font-bold text-white">{videoProgress || 'Preparing your video…'}</span>
                          <span className="max-w-sm text-[11px] leading-relaxed text-white/50">
                            Videos larger than 7.5 MB are compressed in your browser so they fit the Appwrite upload limit.
                          </span>
                        </div>
                      ) : (
                        <div
                          role="button"
                          tabIndex={isExporting ? -1 : 0}
                          aria-label="Upload gameplay preview video"
                          aria-disabled={isExporting || videoBusy}
                          onClick={() => {
                            if (!isExporting && !videoBusy) videoUploadRef.current?.click();
                          }}
                          onKeyDown={(event) => {
                            if (!isExporting && !videoBusy && (event.key === 'Enter' || event.key === ' ')) {
                              event.preventDefault();
                              videoUploadRef.current?.click();
                            }
                          }}
                          onDragOver={(event) => {
                            if (isExporting || videoBusy) return;
                            event.preventDefault();
                            setVideoDragging(true);
                          }}
                          onDragLeave={() => setVideoDragging(false)}
                          onDrop={(event) => {
                            if (isExporting || videoBusy) return;
                            event.preventDefault();
                            setVideoDragging(false);
                            void uploadVideo(event.dataTransfer.files?.[0]);
                          }}
                          className={`group relative flex aspect-video w-full cursor-pointer flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl border-2 border-dashed px-5 text-center transition-all focus:outline-none focus:ring-2 focus:ring-orange-300 ${
                            videoDragging
                              ? 'scale-[1.01] border-orange-300 bg-orange-500/15 shadow-[0_0_35px_rgba(251,146,60,0.35)]'
                              : 'border-purple-300/35 bg-gradient-to-br from-blue-950/70 via-[#0b1440] to-orange-950/25 hover:border-orange-300/70'
                          }`}
                        >
                          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/30 via-blue-500/25 to-orange-500/30 shadow-[0_10px_30px_rgba(139,92,246,0.25)]">
                            <span aria-hidden="true" className="i-ph:play-circle-fill text-4xl text-white/90" />
                          </div>
                          <div>
                            <div className="text-sm font-bold text-white">
                              {videoDragging ? 'Drop your gameplay video here' : 'Drop a gameplay preview video here'}
                            </div>
                            <div className="mt-1 text-[11px] text-white/55">
                              or click to browse · MP4 or WebM · optional
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center justify-center gap-1.5 text-[10px] font-semibold text-white/50">
                            <span className="rounded-full border border-sky-300/20 bg-sky-400/10 px-2 py-0.5">Up to 60 seconds</span>
                            <span className="rounded-full border border-violet-300/20 bg-violet-400/10 px-2 py-0.5">Auto-compressed</span>
                            <span className="rounded-full border border-orange-300/20 bg-orange-400/10 px-2 py-0.5">Shows on hover</span>
                          </div>
                        </div>
                      )}

                      <input
                        ref={videoUploadRef}
                        type="file"
                        accept="video/mp4,video/webm,video/ogg,video/quicktime"
                        className="hidden"
                        onChange={(event) => {
                          void uploadVideo(event.target.files?.[0]);
                          event.target.value = '';
                        }}
                      />

                      {videoError && (
                        <div className="rounded-xl border border-amber-300/25 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-100">
                          {videoError}
                        </div>
                      )}

                      {publishError && (
                        <div className="rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2.5 text-xs leading-relaxed text-red-100">
                          <div className="font-bold">
                            {publishError.startsWith('Game rejected:') ? 'Publish blocked' : 'Publish failed'}
                          </div>
                          <div className="mt-0.5 whitespace-pre-line">{publishError}</div>
                        </div>
                      )}

                      <div className="flex gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={() => setPublishStep('cover')}
                          disabled={isExporting || videoBusy}
                          className="flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-4 py-4 text-xs font-bold uppercase tracking-wider text-white/70 transition-colors hover:border-white/30 hover:text-white disabled:opacity-40"
                        >
                          <span aria-hidden="true">←</span>
                          Cover
                        </button>
                        <button
                          type="button"
                          onClick={() => void executePublish()}
                          disabled={
                            isExporting ||
                            videoBusy ||
                            (!editingGame && (coverStatus !== 'ready' || !previewThumb)) ||
                            !hasFiles
                          }
                          className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-white/20 bg-gradient-to-r from-sky-500 via-violet-500 to-orange-500 px-4 py-4 text-sm font-black uppercase tracking-wider text-white shadow-[0_12px_34px_rgba(99,102,241,0.35)] transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
                          style={PRIMARY_BUTTON_STYLE}
                        >
                          <span aria-hidden="true" className={isExporting ? 'i-svg-spinners:90-ring-with-bg' : 'i-ph:rocket-launch'} />
                          <span>
                            {isExporting
                              ? editingGame
                                ? 'Updating game…'
                                : 'Publishing game…'
                              : editingGame
                                ? 'Update game'
                                : 'Publish game'}
                          </span>
                        </button>
                      </div>

                      <p className="text-[11px] leading-relaxed text-white/45">
                        The video is optional. If you add one, Studio uploads it to Appwrite and links it to this game. You can publish without it.
                      </p>
                    </div>

                    <aside className="flex flex-col justify-between gap-4 rounded-2xl border border-white/10 bg-gradient-to-br from-blue-500/15 via-violet-500/10 to-orange-500/15 p-4">
                      <div>
                        <div className="inline-flex items-center gap-1.5 rounded-full border border-orange-300/25 bg-orange-400/10 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-orange-200">
                          <span aria-hidden="true" className="i-ph:play-circle-fill text-xs" />
                          Step 3 of 3
                        </div>
                        <h4 className="mt-3 font-['Syne',sans-serif] text-lg font-black text-white">Almost ready</h4>

                        <div className="mt-4 space-y-2.5">
                          <div className="flex items-center justify-between gap-2 rounded-lg border border-white/8 bg-white/[0.03] px-2.5 py-2 text-[11px]">
                            <span className="text-white/50">Game</span>
                            <span className="min-w-0 truncate font-semibold text-white/85">{title.trim() || 'Untitled'}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 rounded-lg border border-white/8 bg-white/[0.03] px-2.5 py-2 text-[11px]">
                            <span className="text-white/50">Cover</span>
                            <span className={`font-semibold ${previewThumb ? 'text-sky-300' : 'text-orange-300'}`}>
                              {previewThumb ? 'Ready' : 'Missing'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 rounded-lg border border-white/8 bg-white/[0.03] px-2.5 py-2 text-[11px]">
                            <span className="text-white/50">Video preview</span>
                            <span className={`font-semibold ${videoFile ? 'text-violet-300' : 'text-white/45'}`}>
                              {videoFile ? 'Ready' : 'Optional'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 rounded-lg border border-white/8 bg-white/[0.03] px-2.5 py-2 text-[11px]">
                            <span className="text-white/50">Genres</span>
                            <span className="font-semibold text-white/85">{genres.length} selected</span>
                          </div>
                        </div>
                      </div>

                      <div className="rounded-xl border border-violet-300/20 bg-violet-400/10 px-3 py-2.5 text-[11px] leading-relaxed text-violet-100/80">
                        After publishing you get the game link, a share button, and an analyze button.
                      </div>
                    </aside>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
