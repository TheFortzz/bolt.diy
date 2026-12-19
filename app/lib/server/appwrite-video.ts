import { Client } from 'appwrite';

export type AppwriteVideoConfig = {
  endpoint: string;
  projectId: string;
  databaseId: string;
  collectionId: string;
  bucketId: string;
  apiKey: string;
};

type VideoEnv = Record<string, string | undefined>;

export const DEFAULT_APPWRITE_ENDPOINT = 'https://fra.cloud.appwrite.io/v1';
export const DEFAULT_APPWRITE_PROJECT_ID = '6a83071d00217ab38269';
export const DEFAULT_APPWRITE_DATABASE_ID = 'fortz_db';
export const DEFAULT_APPWRITE_COLLECTION_ID = 'games';
export const DEFAULT_APPWRITE_BUCKET_ID = 'games';
export const MAX_PUBLISH_VIDEO_BYTES = 9_000_000;

export function resolveVideoConfig(env: VideoEnv | undefined): AppwriteVideoConfig | null {
  const apiKey = env?.APPWRITE_API_KEY || (typeof process !== 'undefined' ? process.env.APPWRITE_API_KEY : undefined);

  if (!apiKey) {
    return null;
  }

  return {
    endpoint: env?.APPWRITE_ENDPOINT || process.env.APPWRITE_ENDPOINT || DEFAULT_APPWRITE_ENDPOINT,
    projectId: env?.APPWRITE_PROJECT_ID || process.env.APPWRITE_PROJECT_ID || DEFAULT_APPWRITE_PROJECT_ID,
    databaseId: env?.APPWRITE_DATABASE_ID || process.env.APPWRITE_DATABASE_ID || DEFAULT_APPWRITE_DATABASE_ID,
    collectionId:
      env?.APPWRITE_GAMES_COLLECTION_ID || process.env.APPWRITE_GAMES_COLLECTION_ID || DEFAULT_APPWRITE_COLLECTION_ID,
    bucketId: env?.APPWRITE_BUCKET_ID || process.env.APPWRITE_BUCKET_ID || DEFAULT_APPWRITE_BUCKET_ID,
    apiKey,
  };
}

export function createAdminAppwriteClient(config: AppwriteVideoConfig): Client {
  const client = new Client().setEndpoint(config.endpoint).setProject(config.projectId);
  (client as any).headers['X-Appwrite-Key'] = config.apiKey;
  return client;
}

export function buildVideoFileUrl(config: AppwriteVideoConfig, fileId: string): string {
  return `${config.endpoint}/storage/buckets/${encodeURIComponent(config.bucketId)}/files/${encodeURIComponent(fileId)}/view?project=${encodeURIComponent(config.projectId)}`;
}

function adminHeaders(config: AppwriteVideoConfig, json = false): Record<string, string> {
  return {
    'X-Appwrite-Key': config.apiKey,
    'X-Appwrite-Project': config.projectId,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

async function readErrorDetail(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');

  try {
    const parsed = JSON.parse(text) as { message?: string; type?: string; code?: number };
    return [parsed.code ? `code ${parsed.code}` : '', parsed.type || '', parsed.message || '']
      .filter(Boolean)
      .join(' · ');
  } catch {
    return text.slice(0, 240);
  }
}

export function describeAppwriteError(error: unknown): string {
  const appwriteError = error as { code?: number; type?: string; message?: string };
  return [appwriteError?.code ? `code ${appwriteError.code}` : '', appwriteError?.type || '', appwriteError?.message || '']
    .filter(Boolean)
    .join(' · ');
}

function isUnknownVideoAttributeError(status: number, detail: string): boolean {
  return status === 400 && /videoFileId|unknown attribute|invalid document structure/i.test(detail);
}

async function ensureVideoAttribute(config: AppwriteVideoConfig): Promise<{ ok: boolean; detail?: string }> {
  const base = `${config.endpoint}/databases/${config.databaseId}/collections/${config.collectionId}/attributes`;

  try {
    const create = await fetch(`${base}/string`, {
      method: 'POST',
      headers: adminHeaders(config, true),
      body: JSON.stringify({
        key: 'videoFileId',
        size: 64,
        required: false,
        default: null,
        array: false,
      }),
    });

    if (!create.ok && create.status !== 409) {
      return { ok: false, detail: await readErrorDetail(create) };
    }
  } catch (error) {
    return { ok: false, detail: describeAppwriteError(error) };
  }

  const listUrl = `${base}?queries[]=${encodeURIComponent(JSON.stringify({ method: 'limit', values: [100] }))}`;

  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const list = await fetch(listUrl, { headers: adminHeaders(config) });

      if (list.ok) {
        const data = (await list.json()) as { attributes?: Array<{ key?: string; status?: string }> };
        const attribute = data.attributes?.find((item) => item.key === 'videoFileId');

        if (attribute?.status === 'available') {
          return { ok: true };
        }

        if (attribute?.status === 'failed') {
          return { ok: false, detail: 'Appwrite could not create the videoFileId attribute.' };
        }
      }
    } catch {
      // Keep polling a few times; Appwrite attribute creation is asynchronous.
    }

    await new Promise((resolve) => setTimeout(resolve, 750));
  }

  return { ok: false, detail: 'Appwrite is still creating the videoFileId attribute. Try linking the video again in a minute.' };
}

type DocumentRow = { $id?: string; title?: string; creatorId?: string; publishedAt?: number; tags?: string };

async function listGames(config: AppwriteVideoConfig, queries: unknown[]): Promise<DocumentRow[]> {
  const url = new URL(`${config.endpoint}/databases/${config.databaseId}/collections/${config.collectionId}/documents`);

  for (const query of queries) {
    url.searchParams.append('queries[]', JSON.stringify(query));
  }

  const response = await fetch(url.toString(), { headers: adminHeaders(config) });

  if (!response.ok) {
    throw new Error(`Could not read games from Appwrite (${await readErrorDetail(response)}).`);
  }

  const data = (await response.json()) as { documents?: DocumentRow[] };
  return data.documents || [];
}

async function findPublishedGame(
  config: AppwriteVideoConfig,
  input: { title?: string; creatorId?: string; since?: number },
): Promise<DocumentRow | null> {
  const title = (input.title || '').trim();

  if (!title) {
    return null;
  }

  const matches = (row: DocumentRow) => {
    if (!row.$id || (row.title || '').trim().toLowerCase() !== title.toLowerCase()) {
      return false;
    }

    if (input.creatorId && row.creatorId && row.creatorId !== input.creatorId) {
      return false;
    }

    if (typeof input.since === 'number' && typeof row.publishedAt === 'number' && row.publishedAt < input.since - 180_000) {
      return false;
    }

    return true;
  };

  const exact = await listGames(config, [
    { method: 'equal', attribute: 'title', values: [title] },
    { method: 'orderDesc', attribute: 'publishedAt' },
    { method: 'limit', values: [10] },
  ]);
  const exactMatch = exact.filter(matches)[0];

  if (exactMatch) {
    return exactMatch;
  }

  const recent = await listGames(config, [
    { method: 'orderDesc', attribute: 'publishedAt' },
    { method: 'limit', values: [100] },
  ]);

  return recent.filter(matches)[0] || null;
}

async function patchDocument(
  config: AppwriteVideoConfig,
  documentId: string,
  data: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; detail: string; data?: Record<string, unknown> }> {
  const response = await fetch(
    `${config.endpoint}/databases/${config.databaseId}/collections/${config.collectionId}/documents/${encodeURIComponent(documentId)}`,
    {
      method: 'PATCH',
      headers: adminHeaders(config, true),
      body: JSON.stringify({ data }),
    },
  );

  if (!response.ok) {
    return { ok: false, status: response.status, detail: await readErrorDetail(response) };
  }

  return { ok: true, status: response.status, detail: '', data: (await response.json().catch(() => ({}))) as Record<string, unknown> };
}

async function getDocument(config: AppwriteVideoConfig, documentId: string): Promise<DocumentRow | null> {
  const response = await fetch(
    `${config.endpoint}/databases/${config.databaseId}/collections/${config.collectionId}/documents/${encodeURIComponent(documentId)}`,
    { headers: adminHeaders(config) },
  );

  if (!response.ok) {
    return null;
  }

  return (await response.json().catch(() => null)) as DocumentRow | null;
}

export type AttachVideoResult =
  | { ok: true; gameId: string; linked: boolean; warning?: string }
  | { ok: false; notFound?: boolean; error: string };

export async function attachVideoToGame(
  config: AppwriteVideoConfig,
  input: { gameId?: string; title?: string; creatorId?: string; since?: number; videoFileId: string },
): Promise<AttachVideoResult> {
  let gameId = (input.gameId || '').trim();

  if (!gameId) {
    try {
      const found = await findPublishedGame(config, input);

      if (!found?.$id) {
        return { ok: false, notFound: true, error: 'The published game listing was not found yet.' };
      }

      gameId = found.$id;
    } catch (error) {
      return { ok: false, error: describeAppwriteError(error) || 'Could not find the published game listing.' };
    }
  }

  let update = await patchDocument(config, gameId, { videoFileId: input.videoFileId });

  if (!update.ok && isUnknownVideoAttributeError(update.status, update.detail)) {
    const ensured = await ensureVideoAttribute(config);

    if (ensured.ok) {
      update = await patchDocument(config, gameId, { videoFileId: input.videoFileId });
    } else {
      return {
        ok: true,
        gameId,
        linked: false,
        warning: `The video uploaded, but Appwrite needs a text attribute named videoFileId on the games collection before the site can show it. (${ensured.detail || update.detail})`,
      };
    }
  }

  if (update.ok) {
    return { ok: true, gameId, linked: true };
  }

  if (isUnknownVideoAttributeError(update.status, update.detail)) {
    return {
      ok: true,
      gameId,
      linked: false,
      warning: `The video uploaded, but Appwrite needs a text attribute named videoFileId on the games collection before the site can show it. (${update.detail})`,
    };
  }

  // Keep a trace in the existing tags field so the link is not lost when the
  // collection schema cannot be changed with the current server key.
  const document = await getDocument(config, gameId);
  const currentTags = typeof document?.tags === 'string' ? document.tags : '';
  const marker = `video:${input.videoFileId}`;
  const nextTags = currentTags.split(',').map((tag) => tag.trim()).filter(Boolean);

  if (!nextTags.includes(marker)) {
    nextTags.push(marker);
    const fallback = await patchDocument(config, gameId, { tags: nextTags.join(', ') });

    if (fallback.ok) {
      return {
        ok: true,
        gameId,
        linked: false,
        warning: `The video uploaded and was saved in the game tags, but Appwrite could not set videoFileId. (${update.detail})`,
      };
    }
  }

  return { ok: false, error: `Appwrite could not link the video to the game (${update.detail || 'unknown error'}).` };
}
