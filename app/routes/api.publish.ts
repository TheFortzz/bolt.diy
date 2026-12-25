import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { Client, Databases, ID, Permission, Role, Storage } from 'appwrite';
import { z } from 'zod';
import { cleanWorkDirRelativePath } from '~/utils/diff';
import { inlineGeneratedAssetUrls, type GeneratedAsset } from '~/lib/stores/generated-assets';
import { mathUtilsScript } from '~/lib/runtime/static-preview';
import { filterGameFileRecord } from '~/lib/runtime/game-file-filter';
import { checkPublishFiles } from '~/lib/runtime/publish-file-check';
import { attachVideoToGame, resolveVideoConfig } from '~/lib/server/appwrite-video';

const DEFAULT_ENDPOINT = 'https://fra.cloud.appwrite.io/v1';
const DEFAULT_PROJECT_ID = '6a83071d00217ab38269';
const DEFAULT_DATABASE_ID = 'fortz_db';
const DEFAULT_COLLECTION_ID = 'games';

/** Ceiling on binary payload inlined into one published document. */
const MAX_INLINE_ASSET_BYTES = 24 * 1024 * 1024;

const DEFAULT_BUCKET_ID = 'games';

const publishInputSchema = z.object({
  title: z.string().trim().min(1).max(100),
  genre: z.string().trim().max(40).optional(),
  description: z.string().trim().max(2000).optional(),
  thumbDataUrl: z.string().max(7_000_000).optional(),

  /**
   * Binary assets as data URLs, keyed by project path. A published game is a
   * single HTML document, so images/audio/3D are inlined rather than 404ing.
   */
  assets: z
    .record(z.string().max(34_000_000))
    .optional()
    .refine((assets) => !assets || Object.keys(assets).length <= 24, 'At most 24 assets may be published at once.')
    .refine(
      (assets) => !assets || Object.values(assets).reduce((sum, value) => sum + value.length, 0) <= 34_000_000,
      'Published binary assets exceed the 24 MB total transfer budget.',
    ),
  files: z.record(z.unknown()).default({}),
  /** Final self-contained HTML built by Studio; stored as-is when present. */
  prebuiltHtml: z.string().max(60_000_000).optional(),
  creatorName: z.string().trim().max(100).optional(),
  creatorId: z.string().trim().max(100).optional(),
  /** Optional preview video already uploaded to the games storage bucket. */
  videoFileId: z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
});

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };

    return entities[character];
  });
}

function inlineProjectFiles(files: Record<string, string>, title: string): string {
  let html =
    files['index.html'] ||
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body></body></html>`;
  const inlinedStyles = new Set<string>();
  const inlinedScripts = new Set<string>();
  const cleanPath = (path: string) => decodeURIComponent(path).replace(/^\.\//, '').replace(/^\//, '');

  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    const path = href && cleanPath(href);
    const css = path && files[path];

    if (!path || !css || !/\.css(?:$|[?#])/i.test(href || '')) {
      return tag;
    }

    inlinedStyles.add(path);

    return `<style>\n${css}\n</style>`;
  });

  html = html.replace(/<script\b([^>]*)>(?:[\s\S]*?<\/script>)?/gi, (tag, attributes: string) => {
    const src = attributes.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];

    if (!src) {
      return tag;
    }

    // Preserve external CDN scripts (e.g. Three.js CDN)
    if (/^(?:https?:)?\/\//i.test(src) || /^(?:data:|blob:)/i.test(src)) {
      return tag;
    }

    const path = cleanPath(src);
    const script = path && files[path];

    if (!path || script === undefined) {
      return `<!-- fortz-stripped-unresolved: ${src} -->`;
    }

    inlinedScripts.add(path);

    const moduleAttribute = /\btype\s*=\s*(?:"module"|'module'|module(?=\s|\/?\s*>|$))/i.test(attributes)
      ? ' type="module"'
      : '';

    return `<script${moduleAttribute}>\n${script.replace(/<\/script/gi, '<\\/script')}\n</script>`;
  });

  const remainingStyles = Object.entries(files)
    .filter(([path]) => /\.css$/i.test(path) && !inlinedStyles.has(path) && !html.includes(files[path]))
    .map(([, css]) => `<style>\n${css}\n</style>`)
    .join('\n');
  const remainingScripts = Object.entries(files)
    .filter(([path]) => /\.(?:m?js)$/i.test(path) && !inlinedScripts.has(path) && !html.includes(files[path]))
    .map(([path, script]) => {
      const moduleAttribute = /\.mjs$/i.test(path) ? ' type="module"' : '';
      return `<script${moduleAttribute}>\n${script.replace(/<\/script/gi, '<\\/script')}\n</script>`;
    })
    .join('\n');

  if (remainingStyles) {
    html = html.includes('</head>')
      ? html.replace('</head>', `${remainingStyles}</head>`)
      : `${remainingStyles}${html}`;
  }

  if (remainingScripts) {
    html = html.includes('</body>')
      ? html.replace('</body>', `${remainingScripts}</body>`)
      : `${html}${remainingScripts}`;
  }

  // Inject resilient engine preambles and fallbacks (ParticleSystem, InputHandler, AudioController)
  if (html.includes('<head>')) {
    html = html.replace('<head>', `<head>\n  <meta charset="utf-8">\n${mathUtilsScript}`);
  } else if (html.includes('<head ')) {
    html = html.replace(/(<head[^>]*>)/i, `$1\n  <meta charset="utf-8">\n${mathUtilsScript}`);
  } else if (html.includes('<html')) {
    html = html.replace(/(<html[^>]*>)/i, `$1\n<head>\n  <meta charset="utf-8">\n${mathUtilsScript}\n</head>`);
  } else {
    html = `${mathUtilsScript}\n${html}`;
  }

  return html;
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed' }, { status: 405 });
  }

  const origin = request.headers.get('Origin');

  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: 'Publish requests must come from this Studio.' }, { status: 403 });
  }

  const env = context.cloudflare?.env;
  const apiKey = env?.APPWRITE_API_KEY || process.env.APPWRITE_API_KEY;

  if (!apiKey) {
    return json(
      { error: 'Publishing is not configured. Add APPWRITE_API_KEY as a Cloudflare Pages secret and redeploy.' },
      { status: 503 },
    );
  }

  try {
    const input = publishInputSchema.parse(await request.json());

    const requestedPaths: string[] = [];

    for (const [path, value] of Object.entries(input.files)) {
      if (value && typeof value === 'object' && 'type' in value && (value as { type?: string }).type === 'directory') {
        continue;
      }

      const cleanPath = cleanWorkDirRelativePath(path);

      if (cleanPath) {
        requestedPaths.push(cleanPath);
      }
    }

    for (const rawPath of Object.keys(input.assets || {})) {
      const cleanPath = cleanWorkDirRelativePath(rawPath);

      if (cleanPath) {
        requestedPaths.push(cleanPath);
      }
    }

    const publishFileCheck = checkPublishFiles(requestedPaths);

    if (!publishFileCheck.ok) {
      return json({ error: publishFileCheck.error, rejectedFiles: publishFileCheck.rejected }, { status: 400 });
    }

    const { title, genre, description, thumbDataUrl, creatorName, creatorId, videoFileId } = input;
    const client = new Client()
      .setEndpoint(env?.APPWRITE_ENDPOINT || process.env.APPWRITE_ENDPOINT || DEFAULT_ENDPOINT)
      .setProject(env?.APPWRITE_PROJECT_ID || process.env.APPWRITE_PROJECT_ID || DEFAULT_PROJECT_ID);
    (client as any).headers['X-Appwrite-Key'] = apiKey;

    const storage = new Storage(client);
    const databases = new Databases(client);
    const databaseId = env?.APPWRITE_DATABASE_ID || process.env.APPWRITE_DATABASE_ID || DEFAULT_DATABASE_ID;
    const collectionId =
      env?.APPWRITE_GAMES_COLLECTION_ID || process.env.APPWRITE_GAMES_COLLECTION_ID || DEFAULT_COLLECTION_ID;
    const bucketId = env?.APPWRITE_BUCKET_ID || process.env.APPWRITE_BUCKET_ID || DEFAULT_BUCKET_ID;

    let cleanFiles: Record<string, string> = {};

    for (const [path, value] of Object.entries(input.files)) {
      const cleanPath = cleanWorkDirRelativePath(path);

      if (!cleanPath) {
        continue;
      }

      if (typeof value === 'string') {
        cleanFiles[cleanPath] = value;
      } else if (
        value &&
        typeof value === 'object' &&
        'type' in value &&
        value.type === 'file' &&
        'content' in value &&
        typeof value.content === 'string'
      ) {
        cleanFiles[cleanPath] = value.content;
      }
    }

    const filteredPublish = filterGameFileRecord(cleanFiles);
    cleanFiles = filteredPublish.files as Record<string, string>;

    if (Object.keys(cleanFiles).length === 0) {
      return json(
        { error: 'There are no game files to publish. Build the game first, then try again.' },
        { status: 400 },
      );
    }

    const serializedFiles = JSON.stringify(cleanFiles);

    if (serializedFiles.length > 950_000) {
      return json(
        { error: 'This project is too large to publish. Reduce the code/assets and try again.' },
        { status: 413 },
      );
    }

    let thumbnail: File | undefined;

    if (thumbDataUrl?.startsWith('data:')) {
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(thumbDataUrl);

      if (!match) {
        return json({ error: 'Thumbnail must be a PNG, JPEG, or WebP image.' }, { status: 400 });
      }

      const bytes = Uint8Array.from(atob(match[2]), (character) => character.charCodeAt(0));
      thumbnail = new File([bytes], `thumbnail.${match[1].split('/')[1]}`, { type: match[1] });
    }

    console.log(
      '[FortzDiagServer] publish:files',
      JSON.stringify(
        Object.entries(cleanFiles).map(([path, value]) => ({ path, chars: value.length })),
      ),
    );

    let htmlContent = input.prebuiltHtml?.trim() ? input.prebuiltHtml : inlineProjectFiles(cleanFiles, title);

    /*
     * Inline binary assets. Binary files are not project source and never
     * reach `cleanFiles`, so without this a published game keeps its
     * `assets/hero.png` reference with nothing behind it. A budget keeps one
     * huge model from producing an unusable document, and anything skipped is
     * reported back rather than silently broken.
     */
    const skippedAssets: string[] = [];

    if (input.assets && Object.keys(input.assets).length > 0) {
      const inlineable: Record<string, GeneratedAsset> = {};
      let budget = MAX_INLINE_ASSET_BYTES;

      for (const [rawPath, dataUrl] of Object.entries(input.assets)) {
        const assetPath = cleanWorkDirRelativePath(rawPath);

        if (!assetPath || !assetPath.startsWith('assets/')) {
          continue;
        }

        if (!/^data:[a-z0-9.+/-]+;base64,[a-z0-9+/=]+$/i.test(dataUrl)) {
          skippedAssets.push(assetPath);
          continue;
        }

        const approximateBytes = Math.floor((dataUrl.length * 3) / 4);

        if (approximateBytes > budget) {
          skippedAssets.push(assetPath);
          continue;
        }

        budget -= approximateBytes;
        inlineable[assetPath] = { id: assetPath, path: assetPath, dataUrl, byteLength: approximateBytes };
      }

      if (Object.keys(inlineable).length > 0) {
        htmlContent = inlineGeneratedAssetUrls(htmlContent, inlineable);
      }

      if (skippedAssets.length > 0) {
        return json(
          {
            error: `These assets could not be inlined, so publishing was stopped rather than shipping a broken game: ${skippedAssets
              .slice(0, 8)
              .join(', ')}.`,
            skippedAssets,
          },
          { status: 413 },
        );
      }
    }

    console.log(
      '[FortzDiagServer] publish:built-html',
      JSON.stringify({
        htmlChars: htmlContent.length,
        unresolvedRefs: (htmlContent.match(/fortz-stripped-unresolved/g) || []).length,
        inlinedAssets: input.assets ? Object.keys(input.assets).length : 0,
        hasMathUtils: htmlContent.includes('MathUtils') || htmlContent.includes('mathUtils'),
      }),
    );

    const cleanId = `pub_${Date.now()}`;
    const endpoint = env?.APPWRITE_ENDPOINT || process.env.APPWRITE_ENDPOINT || DEFAULT_ENDPOINT;
    const projectId = env?.APPWRITE_PROJECT_ID || process.env.APPWRITE_PROJECT_ID || DEFAULT_PROJECT_ID;
    const uploadedFileIds: string[] = [];

    try {
      const htmlFile = new File([htmlContent], `${cleanId}.html`, { type: 'text/html' });
      // Appwrite parses permissions as action("scope") strings; build them
      // with the SDK helpers so the format always matches the server's parser.
      const publicPermissions = [Permission.read(Role.any()), Permission.write(Role.any())];

      const createdHtml = await storage.createFile(bucketId, ID.unique(), htmlFile, publicPermissions);
      uploadedFileIds.push(createdHtml.$id);

      const htmlUrl = `${endpoint}/storage/buckets/${bucketId}/files/${createdHtml.$id}/view?project=${projectId}`;

      let thumbUrl = '';
      let thumbFileId = '';

      if (thumbnail) {
        const createdThumb = await storage.createFile(bucketId, ID.unique(), thumbnail, publicPermissions);
        uploadedFileIds.push(createdThumb.$id);
        thumbFileId = createdThumb.$id;
        thumbUrl = `${endpoint}/storage/buckets/${bucketId}/files/${createdThumb.$id}/view?project=${projectId}`;
      }

      const doc = await databases.createDocument(
        databaseId,
        collectionId,
        ID.unique(),
        {
          title,
          genre: (genre || 'ACTION').toUpperCase(),
          description: description || '',
          creator: creatorName || 'Studio Creator',
          ...(creatorId ? { creatorId } : {}),
          status: 'pending',
          plays: 0,
          likes: 0,
          publishedAt: Date.now(),
          // The site's game player reads the game HTML file id from `tags`
          // (`html:<bucketFileId>`); there is no htmlFileId attribute.
          tags: `html:${createdHtml.$id}`,
          thumbnailFileId: thumbFileId,
          codeFiles: serializedFiles,
        },
        [
          Permission.read(Role.any()),
          Permission.update(Role.any()),
          creatorId ? Permission.delete(Role.user(creatorId)) : Permission.delete(Role.any()),
        ],
      );

      let videoWarning = '';

      if (videoFileId) {
        const videoConfig = resolveVideoConfig(env as unknown as Record<string, string | undefined> | undefined);

        if (videoConfig) {
          const attached = await attachVideoToGame(videoConfig, {
            gameId: doc.$id,
            videoFileId,
          });

          if (!attached.ok) {
            videoWarning = attached.error;
          } else if (attached.warning) {
            videoWarning = attached.warning;
          }
        }
      }

      return json({
        success: true,
        id: doc.$id,
        title,
        status: 'pending',
        htmlUrl,
        thumbUrl,
        videoFileId: videoFileId || '',
        videoWarning,
      });
    } catch (error) {
      await Promise.all(uploadedFileIds.map((fileId) => storage.deleteFile(bucketId, fileId).catch(() => undefined)));
      throw error;
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      return json(
        { error: 'The publish details are invalid. Check the title, description, and game files.' },
        { status: 400 },
      );
    }

    const appwriteError = error as { code?: number; type?: string; message?: string };
    console.error(
      '[api.publish] Appwrite publish failed:',
      appwriteError.code,
      appwriteError.type,
      appwriteError.message,
    );
    const status = typeof appwriteError.code === 'number' ? appwriteError.code : 0;
    const detail = [status ? `code ${status}` : '', appwriteError.type || '', appwriteError.message || '']
      .filter(Boolean)
      .join(' · ');

    const message = detail
      ? `Appwrite refused the publish (${detail}).`
      : 'Appwrite could not save this game. Check the server-side database, collection, bucket, and required attributes.';

    return json({ error: message, detail }, { status: 502 });
  }
}
