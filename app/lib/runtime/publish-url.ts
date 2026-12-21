import { authStore } from '~/lib/auth/appwrite';

/**
 * Build the public share link for a published game in the same format the
 * site uses: https://thefortz.me/@creator/game-slug (this opens the Play tab).
 *
 * The slug rules mirror thefortz.me: the creator name and game title are
 * slugified, and duplicate titles from the same creator get -2, -3, ... in
 * publish order. Slugs that match a site route get a -2 suffix too.
 */

export const FORTZ_SITE_ORIGIN = 'https://thefortz.me';

const APPWRITE_GAMES_URL = 'https://fra.cloud.appwrite.io/v1/databases/fortz_db/collections/games/documents';
const APPWRITE_PROJECT_ID = '6a83071d00217ab38269';

const RESERVED_GAME_SLUGS = new Set([
  'games',
  'play',
  'lobby',
  'shop',
  'studio',
  'admin',
  'profile',
  'about',
  'contact',
  'privacy',
  'privacy-policy',
  'updates',
  'event',
  'community',
  'creator-guidelines',
  'cli-auth',
  'api',
  'assets',
  'images',
  'fonts',
  'sounds',
]);

const HIDDEN_TITLES = new Set(['my game', 'untitled', 'untitled game', 'clor blast', 'test', 'test game', 'blank game']);

export type FortzGameLinkSource = {
  $id?: string;
  id?: string;
  title?: string;
  creator?: string;
  slug?: string;
  publishedAt?: number;
  createdAt?: number;
  htmlFileId?: string;
  htmlUrl?: string;
  storageFileId?: string;
  fileId?: string;
  gameFileId?: string;
  codeFiles?: unknown;
  projectData?: unknown;
  tags?: unknown;
};

export function fortzSlug(value: string): string {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48);
}

function gameId(game: FortzGameLinkSource): string {
  return String(game.$id || game.id || '');
}

function gameTime(game: FortzGameLinkSource): number {
  return Number(game.createdAt || game.publishedAt) || 0;
}

/**
 * Compute the /@creator/slug link for one game from the site's game list.
 */
export function buildFortzGameUrl(game: FortzGameLinkSource, allGames: FortzGameLinkSource[] = []): string {
  const targetId = gameId(game);
  const list =
    targetId && allGames.some((item) => gameId(item) === targetId) ? allGames : [...allGames, game];

  // Same order as thefortz.me: oldest game first, id as the tie-breaker.
  const sorted = [...list].sort((a, b) => {
    const timeDiff = gameTime(a) - gameTime(b);
    return timeDiff !== 0 ? timeDiff : gameId(a).localeCompare(gameId(b));
  });

  const usedByCreator = new Map<string, Set<string>>();
  let ownSlug = '';
  let ownCreator = fortzSlug(game.creator || '') || 'creator';

  for (const item of sorted) {
    const owner = fortzSlug(item.creator || '') || 'creator';
    let used = usedByCreator.get(owner);

    if (!used) {
      used = new Set<string>();
      usedByCreator.set(owner, used);
    }

    const base = fortzSlug(item.slug || '') || fortzSlug(item.title || '') || 'game';
    let candidate = RESERVED_GAME_SLUGS.has(base) ? `${base}-2` : base;
    let suffix = 2;

    while (used.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }

    used.add(candidate);

    if (targetId && gameId(item) === targetId) {
      ownSlug = candidate;
      ownCreator = owner;
    }
  }

  const slug = ownSlug || fortzSlug(game.slug || '') || fortzSlug(game.title || '') || 'game';

  return `${FORTZ_SITE_ORIGIN}/@${encodeURIComponent(ownCreator)}/${encodeURIComponent(slug)}`;
}

/* Most published games store their HTML file id in the tags list as
 * `html:<fileId>` instead of a top-level field. */
function hasHtmlTag(tags: unknown): boolean {
  const items = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',') : [];

  return items.some((item) => /^html:[A-Za-z0-9._-]+$/.test(String(item || '').trim()));
}

function isPublicGame(game: FortzGameLinkSource): boolean {
  if (!game || typeof game !== 'object' || !gameId(game)) {
    return false;
  }

  const title = String(game.title || '').trim();

  if (!title || HIDDEN_TITLES.has(title.toLowerCase())) {
    return false;
  }

  return Boolean(
    game.htmlFileId ||
      game.htmlUrl ||
      game.storageFileId ||
      game.fileId ||
      game.gameFileId ||
      game.codeFiles ||
      game.projectData ||
      hasHtmlTag(game.tags),
  );
}

async function fetchJson(url: string, timeoutMs = 9000): Promise<any> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      headers: { 'X-Appwrite-Project': APPWRITE_PROJECT_ID },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Request failed (${response.status})`);
    }

    return await response.json();
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Read the published game and the public game list from Appwrite so the link
 * matches the exact creator name and slug suffix the site uses. If the read
 * fails, use a plain title/creator link instead.
 */
export async function resolvePublishedGameUrl(
  publishedGameId: string | undefined,
  fallback: { title: string; creator?: string },
): Promise<string> {
  const user = authStore.get().user;
  const fallbackGame: FortzGameLinkSource = {
    $id: publishedGameId || 'pending-game',
    title: fallback.title,
    creator: fallback.creator || user?.name || 'creator',
  };

  try {
    const queries = [
      JSON.stringify({ method: 'orderDesc', values: ['publishedAt'] }),
      JSON.stringify({ method: 'limit', values: [100] }),
    ];
    const listUrl = `${APPWRITE_GAMES_URL}?${queries
      .map((query) => `queries[]=${encodeURIComponent(query)}`)
      .join('&')}`;

    const [doc, list] = await Promise.all([
      publishedGameId ? fetchJson(`${APPWRITE_GAMES_URL}/${encodeURIComponent(publishedGameId)}`) : Promise.resolve(null),
      fetchJson(listUrl),
    ]);

    const docs: FortzGameLinkSource[] = Array.isArray(list?.documents)
      ? list.documents.filter(isPublicGame)
      : [];

    if (doc && typeof doc === 'object' && gameId(doc)) {
      const merged = docs.some((item) => gameId(item) === gameId(doc)) ? docs : [...docs, doc];
      return buildFortzGameUrl(doc, merged);
    }

    if (publishedGameId) {
      const match = docs.find((item) => gameId(item) === publishedGameId);

      if (match) {
        return buildFortzGameUrl(match, docs);
      }
    }
  } catch {
    // Offline or Appwrite unavailable: use the plain title/creator link.
  }

  return buildFortzGameUrl(fallbackGame, []);
}
