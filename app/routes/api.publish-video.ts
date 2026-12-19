import { json, type ActionFunctionArgs } from '@remix-run/cloudflare';
import { ID, Permission, Role, Storage } from 'appwrite';
import {
  MAX_PUBLISH_VIDEO_BYTES,
  attachVideoToGame,
  buildVideoFileUrl,
  createAdminAppwriteClient,
  describeAppwriteError,
  resolveVideoConfig,
} from '~/lib/server/appwrite-video';

const ALLOWED_VIDEO_TYPES: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogg',
  'video/quicktime': 'mov',
};

function extensionForVideo(file: File): string | null {
  const byType = ALLOWED_VIDEO_TYPES[file.type.toLowerCase()];

  if (byType) {
    return byType;
  }

  const extension = (file.name.split('.').pop() || '').toLowerCase();
  return ['mp4', 'webm', 'ogg', 'mov'].includes(extension) ? extension : null;
}

function cleanVideoFileId(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value.trim()) ? value.trim() : '';
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed' }, { status: 405 });
  }

  const origin = request.headers.get('Origin');

  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: 'Video uploads must come from this Studio.' }, { status: 403 });
  }

  const env = context.cloudflare?.env as unknown as Record<string, string | undefined> | undefined;
  const config = resolveVideoConfig(env);

  if (!config) {
    return json(
      {
        error:
          'Video upload is not configured. Add APPWRITE_API_KEY to the Cloudflare Pages project (bolt-di) as an encrypted secret, then redeploy.',
      },
      { status: 503 },
    );
  }

  const contentType = request.headers.get('Content-Type') || '';

  try {
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const videoEntry = form.get('video');
      const video = videoEntry instanceof File ? videoEntry : null;

      if (!video || video.size === 0) {
        return json({ error: 'Choose an MP4 or WebM video first.' }, { status: 400 });
      }

      const extension = extensionForVideo(video);

      if (!extension) {
        return json({ error: 'Preview videos must be MP4, WebM, or OGG.' }, { status: 400 });
      }

      if (video.size > MAX_PUBLISH_VIDEO_BYTES) {
        return json(
          { error: `The video is ${(video.size / 1_000_000).toFixed(1)} MB. Appwrite accepts up to 9 MB per file here.` },
          { status: 413 },
        );
      }

      const mimeType =
        Object.keys(ALLOWED_VIDEO_TYPES).find((type) => ALLOWED_VIDEO_TYPES[type] === extension) ||
        'application/octet-stream';
      const file = new File([await video.arrayBuffer()], `preview_${Date.now()}.${extension}`, { type: mimeType });
      const storage = new Storage(createAdminAppwriteClient(config));
      const created = await storage.createFile(config.bucketId, ID.unique(), file, [
        Permission.read(Role.any()),
        Permission.write(Role.any()),
      ]);
      const url = buildVideoFileUrl(config, created.$id);

      return json({ success: true, fileId: created.$id, url, size: video.size });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

    if (!body || body.intent !== 'attach') {
      return json({ error: 'Invalid video request.' }, { status: 400 });
    }

    const videoFileId = cleanVideoFileId(body.videoFileId);

    if (!videoFileId) {
      return json({ error: 'The uploaded video file id is missing.' }, { status: 400 });
    }

    const result = await attachVideoToGame(config, {
      videoFileId,
      gameId: typeof body.gameId === 'string' ? body.gameId : undefined,
      title: typeof body.title === 'string' ? body.title.slice(0, 100) : undefined,
      creatorId: typeof body.creatorId === 'string' ? body.creatorId.slice(0, 100) : undefined,
      since: typeof body.since === 'number' ? body.since : undefined,
    });

    if (!result.ok) {
      return json({ error: result.error }, { status: result.notFound ? 404 : 502 });
    }

    return json({ success: true, linked: result.linked, gameId: result.gameId, warning: result.warning || '' });
  } catch (error) {
    const detail = describeAppwriteError(error);
    console.error('[api.publish-video] failed:', detail || error);
    return json(
      {
        error: /above the limit|maximum file size|file size/i.test(detail)
          ? 'Appwrite rejected the video because it is too large for the storage bucket. Use a shorter clip.'
          : `Appwrite could not save the video${detail ? ` (${detail})` : ''}.`,
        detail,
      },
      { status: 502 },
    );
  }
}
