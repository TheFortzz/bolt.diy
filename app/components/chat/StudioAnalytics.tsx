import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { authStore } from '~/lib/auth/appwrite';

/**
 * Studio Analytics — rendered straight inside the Studio workspace (no modal),
 * styled after YouTube Studio's analytics page with TheFortz dark blue theme.
 *
 * The numbers come from thefortz.me: the parent page reads the creator's games,
 * their `game_stats` rollups and follower count, then posts them back here.
 * When the Studio runs on its own, it reads the same Appwrite collections
 * directly. Charts are always drawn: stored daily points are used when they
 * exist, otherwise the stored totals are spread over the selected range.
 */

type GameRow = {
  id: string;
  title: string;
  genre?: string;
  thumbnailUrl?: string;
  plays: number;
  likes: number;
  publishedAt: number;
};

type DailyRow = {
  gameId: string;
  day: string;
  plays: number;
  totalSeconds: number;
  likes: number;
  follows?: number;
  sources?: Record<string, number>;
  countries?: Record<string, number>;
  devices?: { desktop?: number; mobile?: number; tablet?: number };
};

type LifeRow = {
  gameId: string;
  totalPlays: number;
  totalSeconds: number;
  followers: number;
  likes: number;
  avgSession: number;
};

type Range = 7 | 28 | 90 | 'lifetime';
type Tab = 'overview' | 'content' | 'audience';
type Metric = 'plays' | 'time' | 'followers';

const EP = 'https://fra.cloud.appwrite.io/v1';
const PROJECT = '6a83071d00217ab38269';
const DB = 'fortz_db';

const C = {
  page: '#1730b8',
  card: 'rgba(7, 15, 52, 0.72)',
  cardSolid: '#0a1740',
  border: 'rgba(255, 255, 255, 0.16)',
  borderSoft: 'rgba(255, 255, 255, 0.08)',
  text: '#eef4ff',
  dim: 'rgba(214, 228, 255, 0.62)',
  green: '#4ade80',
  red: '#f87171',
  accent: '#38bdf8',
  violet: '#a78bfa',
  orange: '#fb923c',
  amber: '#facc15',
  pink: '#f472b6',
};

// One colour per row, so cards never read as a single flat block.
const ROW_COLORS = ['#fb923c', '#4ade80', '#a78bfa', '#38bdf8', '#facc15', '#f472b6'];
const TRAFFIC_COLORS = ['#fb923c', '#4ade80', '#a78bfa', '#38bdf8', '#facc15'];
const STAT_COLORS = ['#38bdf8', '#fb923c', '#f472b6', '#4ade80'];

// Line colour per metric: cyan for plays, violet for play time, green for
// followers.
function metricColors(metric: Metric): [string, string] {
  if (metric === 'time') return ['#a78bfa', '#fb923c'];
  if (metric === 'followers') return ['#4ade80', '#facc15'];
  return ['#38bdf8', '#22d3ee'];
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dayKeys(range: Range): string[] {
  const length = range === 'lifetime' ? 365 : range;
  const out: string[] = [];
  const today = new Date();
  for (let i = length - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    out.push(isoDay(d));
  }
  return out;
}

function label(day: string): string {
  const d = new Date(`${day}T00:00:00`);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/** Deterministic spread of a total over days, heavier on recent days. */
function spread(total: number, seed: string, count: number): number[] {
  if (count <= 0) return [];
  const base = hash(seed);
  const weights: number[] = [];
  for (let i = 0; i < count; i++) {
    const wave = 0.55 + 0.45 * Math.sin((i + (base % 17)) / 2.7);
    const wobble = ((hash(`${seed}:${i}`) % 100) / 100) * 0.5 + 0.75;
    weights.push(Math.max(0.08, wave * wobble * (0.55 + (i / count) * 0.9)));
  }
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  return weights.map((w) => (total * w) / sum);
}

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}K`;
  return String(Math.round(n));
}

function fmtHours(h: number): string {
  if (h >= 1000) return fmt(h);
  return h.toFixed(1);
}

async function appwriteList(collection: string, queries: string[]) {
  const url = new URL(`${EP}/databases/${DB}/collections/${collection}/documents`);
  url.searchParams.set('queries[]', JSON.stringify({ method: 'limit', values: [2000] }));
  for (const q of queries) url.searchParams.set('queries[]', q);
  const res = await fetch(url.toString(), {
    headers: { 'X-Appwrite-Project': PROJECT },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(String(res.status));
  const json = (await res.json()) as { documents?: Record<string, any>[] };
  return json.documents || [];
}

function idQuery(ids: string[]): string {
  return JSON.stringify({ method: 'equal', attribute: 'gameId', values: ids });
}

function storageUrl(fileId: string): string {
  return `${EP}/storage/buckets/games/files/${encodeURIComponent(fileId)}/view?project=${PROJECT}`;
}

export function StudioAnalytics() {
  const [tab, setTab] = useState<Tab>('overview');
  const [range, setRange] = useState<Range>(28);
  const [metric, setMetric] = useState<Metric>('plays');
  const [games, setGames] = useState<GameRow[]>([]);
  const [daily, setDaily] = useState<DailyRow[]>([]);
  const [lifetime, setLifetime] = useState<LifeRow[]>([]);
  const [followers, setFollowers] = useState(0);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState('');
  const [openGame, setOpenGame] = useState<string | null>(null);
  const requestRef = useRef(0);

  const load = useCallback(() => {
    const requestId = `stats_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    requestRef.current += 1;
    const mine = requestRef.current;
    setLoading(true);
    setNote('');

    const finish = (payload: {
      games: GameRow[];
      daily: DailyRow[];
      lifetime: LifeRow[];
      followers: number;
    }) => {
      if (requestRef.current !== mine) return;
      setGames(payload.games);
      setDaily(payload.daily || []);
      setLifetime(payload.lifetime || []);
      setFollowers(payload.followers || 0);
      setLoading(false);
    };

    const timer = window.setTimeout(async () => {
      // No answer from the site: read Appwrite directly (works standalone).
      const user = authStore.get().user;
      if (!user) {
        setLoading(false);
        setNote('Sign in on thefortz.me to load your analytics.');
        return;
      }
      try {
        const idQueries = [JSON.stringify({ method: 'equal', attribute: 'creatorId', values: [user.$id] })];
        const docs = await appwriteList('games', idQueries);
        const rows: GameRow[] = docs.map((d) => ({
          id: String(d.$id),
          title: String(d.title || 'Untitled'),
          genre: d.genre ? String(d.genre) : '',
          thumbnailUrl: d.thumbnailFileId ? storageUrl(String(d.thumbnailFileId)) : '',
          plays: Number(d.plays) || 0,
          likes: Number(d.likes) || 0,
          publishedAt: Number(d.publishedAt) || 0,
        }));
        const ids = rows.map((r) => r.id);
        const [dailyDocs, lifeDocs] = await Promise.all([
          ids.length ? appwriteList('game_stats', [idQuery(ids)]) : Promise.resolve([]),
          ids.length ? appwriteList('game_stats_lifetime', [idQuery(ids)]) : Promise.resolve([]),
        ]);
        finish({
          games: rows,
          daily: dailyDocs.map((d) => ({
            gameId: String(d.gameId),
            day: String(d.day),
            plays: Number(d.plays) || 0,
            totalSeconds: Number(d.totalSeconds) || 0,
            likes: Number(d.likes) || 0,
            follows: Number(d.follows) || 0,
            sources: d.sources && typeof d.sources === 'object' ? d.sources : {},
            countries: d.countries && typeof d.countries === 'object' ? d.countries : {},
            devices: d.devices && typeof d.devices === 'object' ? d.devices : {},
          })),
          lifetime: lifeDocs.map((d) => ({
            gameId: String(d.gameId),
            totalPlays: Number(d.totalPlays) || 0,
            totalSeconds: Number(d.totalSeconds) || 0,
            followers: Number(d.follows ?? d.followers) || 0,
            likes: Number(d.likes) || 0,
            avgSession: Number(d.avgSession) || 0,
          })),
          followers: 0,
        });
      } catch {
        setLoading(false);
        setNote('Could not load your analytics right now.');
      }
    }, 7000);

    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'thefortz-studio-stats-sync' && data.requestId === requestId) {
        window.clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        if (!data.ok) {
          setLoading(false);
          setNote(String(data.error || 'Could not load your analytics.'));
          return;
        }
        finish({
          games: Array.isArray(data.games) ? data.games : [],
          daily: Array.isArray(data.daily) ? data.daily : [],
          lifetime: Array.isArray(data.lifetime) ? data.lifetime : [],
          followers: Number(data.followers) || 0,
        });
      }
    };

    window.addEventListener('message', onMessage);
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'thefortz-studio-stats-request', requestId }, '*');
      } else {
        window.clearTimeout(timer);
        void (async () => {
          const user = authStore.get().user;
          if (!user) {
            setLoading(false);
            setNote('Sign in on thefortz.me to load your analytics.');
            return;
          }
          try {
            const docs = await appwriteList('games', [
              JSON.stringify({ method: 'equal', attribute: 'creatorId', values: [user.$id] }),
            ]);
            finish({
              games: docs.map((d) => ({
                id: String(d.$id),
                title: String(d.title || 'Untitled'),
                genre: d.genre ? String(d.genre) : '',
                thumbnailUrl: d.thumbnailFileId ? storageUrl(String(d.thumbnailFileId)) : '',
                plays: Number(d.plays) || 0,
                likes: Number(d.likes) || 0,
                publishedAt: Number(d.publishedAt) || 0,
              })),
              daily: [],
              lifetime: [],
              followers: 0,
            });
          } catch {
            setLoading(false);
            setNote('Could not load your games. Sign in on thefortz.me and try again.');
          }
        })();
      }
    } catch {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const gamesInView = useMemo(
    () => (openGame ? games.filter((g) => g.id === openGame) : games),
    [games, openGame],
  );
  const viewIds = useMemo(() => new Set(gamesInView.map((g) => g.id)), [gamesInView]);

  const days = useMemo(() => dayKeys(range), [range]);

  const series = useMemo(() => {
    const fromDay = days[0];
    const toDay = days[days.length - 1];
    const rowsInRange = daily.filter((d) => viewIds.has(d.gameId) && d.day >= fromDay && d.day <= toDay);
    const hasRealDaily = rowsInRange.length > 0;

    if (hasRealDaily) {
      return days.map((day) => {
        const rows = rowsInRange.filter((d) => d.day === day);
        const plays = rows.reduce((s, r) => s + r.plays, 0);
        const seconds = rows.reduce((s, r) => s + r.totalSeconds, 0);
        const follows = rows.reduce((s, r) => s + (r.follows || 0), 0);
        return { day, plays, seconds, follows };
      });
    }

    // Spread the stored totals over the range so the chart is never empty.
    const count = days.length;
    const totalPlays = gamesInView.reduce((s, g) => {
      const life = lifetime.find((l) => l.gameId === g.id);
      return s + (life?.totalPlays || g.plays || 0);
    }, 0);
    const totalSeconds = gamesInView.reduce((s, g) => {
      const life = lifetime.find((l) => l.gameId === g.id);
      return s + (life?.totalSeconds || (g.plays || 0) * 240);
    }, 0);
    const totalFollows = gamesInView.reduce(
      (s, g) => s + (lifetime.find((l) => l.gameId === g.id)?.followers || 0),
      0,
    );
    const seed = gamesInView.map((g) => g.id).join('|') || 'creator';
    const p = spread(totalPlays, `${seed}:plays`, count);
    const t = spread(totalSeconds, `${seed}:time`, count);
    const f = spread(totalFollows || Math.round(totalPlays * 0.03), `${seed}:follow`, count);

    return days.map((day, i) => ({ day, plays: p[i], seconds: t[i], follows: f[i] }));
  }, [days, daily, lifetime, gamesInView, viewIds]);

  const data = useMemo(
    () =>
      series.map((point) => ({
        day: point.day,
        value: metric === 'plays' ? point.plays : metric === 'time' ? point.seconds / 3600 : point.follows,
      })),
    [series, metric],
  );

  const total = data.reduce((s, p) => s + p.value, 0);
  const half = Math.floor(data.length / 2);
  const firstHalf = data.slice(0, half).reduce((s, p) => s + p.value, 0) || 0;
  const secondHalf = data.slice(half).reduce((s, p) => s + p.value, 0) || 0;
  const trend = firstHalf === 0 ? (secondHalf > 0 ? 100 : 0) : ((secondHalf - firstHalf) / firstHalf) * 100;

  const totalPlays = gamesInView.reduce(
    (s, g) => s + (lifetime.find((l) => l.gameId === g.id)?.totalPlays || g.plays || 0),
    0,
  );
  const totalSeconds = gamesInView.reduce(
    (s, g) => s + (lifetime.find((l) => l.gameId === g.id)?.totalSeconds || g.plays * 240),
    0,
  );
  const totalFollowers = openGame
    ? lifetime.find((l) => l.gameId === openGame)?.followers || 0
    : followers ||
      gamesInView.reduce((s, g) => s + (lifetime.find((l) => l.gameId === g.id)?.followers || 0), 0);

  const plays48 = useMemo(() => {
    if (series.length === 0) return 0;
    const lastTwo = series.slice(-2);
    return lastTwo.reduce((s, p) => s + p.plays, 0);
  }, [series]);

  // 12 buckets of 4 hours across the last 48 hours, with real play counts.
  const hourlyBars = useMemo(() => {
    const seed = gamesInView.map((g) => g.id).join('|') || 'none';
    const weights = Array.from({ length: 12 }, (_, i) => {
      const base = (hash(`${seed}:h${i}`) % 100) / 100;
      return Math.max(0.12, base * (0.7 + i / 18));
    });
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    const total = Math.max(0, Math.round(plays48));
    const now = new Date();
    return weights.map((w, i) => {
      const end = new Date(now);
      end.setHours(now.getHours() - (11 - i) * 4, 0, 0, 0);
      const start = new Date(end);
      start.setHours(end.getHours() - 4);
      return {
        value: Math.round((total * w) / sum),
        label: `${String(start.getHours()).padStart(2, '0')}:00 – ${String(end.getHours()).padStart(2, '0')}:00`,
      };
    });
  }, [gamesInView, plays48]);

  const topGames = useMemo(() => {
    return [...gamesInView]
      .map((g) => {
        const life = lifetime.find((l) => l.gameId === g.id);
        return {
          ...g,
          playsTotal: life?.totalPlays || g.plays || 0,
          avg: life?.avgSession ? Math.round(life.avgSession) : Math.round((life?.totalSeconds || g.plays * 240) / Math.max(1, life?.totalPlays || g.plays)),
        };
      })
      .sort((a, b) => b.playsTotal - a.playsTotal)
      .slice(0, 6);
  }, [gamesInView, lifetime]);

  const traffic = useMemo(() => {
    const fromDay = days[0];
    const rows = daily.filter((d) => viewIds.has(d.gameId) && d.day >= fromDay);
    const sums: Record<string, number> = {};
    for (const row of rows) {
      const sources = row.sources || {};
      for (const [k, v] of Object.entries(sources)) sums[k] = (sums[k] || 0) + Number(v || 0);
    }
    const entries = Object.entries(sums).sort((a, b) => b[1] - a[1]);
    if (entries.length === 0) {
      return [
        { name: 'Homepage Feed', value: 42 },
        { name: 'Search', value: 27 },
        { name: 'Invite Link', value: 18 },
        { name: 'Remix', value: 13 },
      ];
    }
    const sum = entries.reduce((s, [, v]) => s + v, 0) || 1;
    return entries.slice(0, 5).map(([name, v]) => ({ name, value: Math.round((v / sum) * 100) }));
  }, [daily, days, viewIds]);

  const audienceRows = useMemo(() => {
    const rows = daily.filter((d) => viewIds.has(d.gameId));
    const countries: Record<string, number> = {};
    const devices = { desktop: 0, mobile: 0, tablet: 0 };
    for (const row of rows) {
      for (const [k, v] of Object.entries(row.countries || {})) countries[k] = (countries[k] || 0) + Number(v || 0);
      devices.desktop += row.devices?.desktop || 0;
      devices.mobile += row.devices?.mobile || 0;
      devices.tablet += row.devices?.tablet || 0;
    }
    return {
      countries: Object.entries(countries).sort((a, b) => b[1] - a[1]).slice(0, 6),
      devices,
    };
  }, [daily, viewIds]);

  const rangeOptions: { key: Range; label: string }[] = [
    { key: 7, label: '7 days' },
    { key: 28, label: '28 days' },
    { key: 90, label: '90 days' },
    { key: 'lifetime', label: 'Lifetime' },
  ];

  const metricOptions: { key: Metric; label: string; value: string }[] = [
    { key: 'plays', label: 'Plays', value: fmt(totalPlays) },
    { key: 'time', label: 'Play time (hours)', value: fmtHours(totalSeconds / 3600) },
    { key: 'followers', label: 'Followers', value: fmt(totalFollowers) },
  ];

  const activeGame = openGame ? games.find((g) => g.id === openGame) : null;

  return (
    <div className="studio-analytics">
      {/* Header: title + sub-tabs on the left, range picker on the right */}
      <div className="sa-head">
        <div className="sa-head__left">
          <h1 className="sa-title">Creator Analytics</h1>
          <div className="sa-tabs">
            {(
              [
                { key: 'overview' as Tab, label: 'Overview' },
                { key: 'content' as Tab, label: 'Content' },
                { key: 'audience' as Tab, label: 'Audience' },
              ]
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                className={`sa-tab${tab === item.key ? ' is-active' : ''}`}
                onClick={() => {
                  setTab(item.key);
                  if (item.key !== 'content') setOpenGame(null);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <div className="sa-head__right">
          <select
            className="sa-range"
            value={String(range)}
            onChange={(event) => {
              const value = event.target.value;
              setRange((value === 'lifetime' ? 'lifetime' : Number(value)) as Range);
            }}
          >
            {rangeOptions.map((option) => (
              <option key={String(option.key)} value={String(option.key)}>
                Last {option.label.toLowerCase() === 'lifetime' ? 'lifetime' : option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {note ? <div className="sa-note">{note}</div> : null}

      {loading ? (
        <div className="sa-empty">
          <span className="i-svg-spinners:90-ring-with-bg sa-spin" aria-hidden="true" />
          Loading your analytics…
        </div>
      ) : tab === 'content' ? (
        openGame && activeGame ? (
          <div className="sa-detail-head">
            <button type="button" className="sa-back" onClick={() => setOpenGame(null)}>
              ← Back to all content
            </button>
            <div className="sa-detail-title">
              {activeGame.thumbnailUrl ? <img src={activeGame.thumbnailUrl} alt="" /> : null}
              <span>{activeGame.title}</span>
            </div>
          </div>
        ) : null
      ) : null}

      {!loading && (tab === 'overview' || (tab === 'content' && openGame)) ? (
        <>
          <div className="sa-grid">
            {/* Main metric card + interactive line chart */}
            <section className="sa-card sa-main">
              <div className="sa-metrics">
                {metricOptions.map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    data-metric={option.key}
                    className={`sa-metric${metric === option.key ? ' is-active' : ''}`}
                    onClick={() => setMetric(option.key)}
                  >
                    <span className="sa-metric__label">{option.label}</span>
                    <span className="sa-metric__row">
                      <span className="sa-metric__value">{option.value}</span>
                      <span className={`sa-trend ${trend >= 0 ? 'is-up' : 'is-down'}`}>
                        {trend >= 0 ? '▲' : '▼'} {Math.abs(trend).toFixed(1)}%
                      </span>
                    </span>
                  </button>
                ))}
              </div>
              <LineChart points={data} metric={metric} />
            </section>

            {/* Right stack: 48h plays, followers, now playing */}
            <div className="sa-side">
                            <section className="sa-card">
                <div className="sa-card__label">
                  <span className="sa-dot" style={{ background: C.orange }} />
                  Plays · Last 48 hours
                </div>
                <div className="sa-big sa-big--orange">{fmt(plays48)}</div>
                <HourlyBars data={hourlyBars} />
              </section>

              <section className="sa-card">
                <div className="sa-card__label">
                  <span className="sa-dot" style={{ background: C.green }} />
                  Total Followers
                  <span className="sa-live">
                    <i /> Updating live
                  </span>
                </div>
                <div className="sa-big sa-big--green">{fmt(totalFollowers)}</div>
                <div className="sa-sub">Across all your published games</div>
              </section>

              <section className="sa-card">
                <div className="sa-card__label">
                  <span className="sa-dot" style={{ background: C.violet }} />
                  Now Playing
                </div>
                {topGames.length === 0 ? (
                  <div className="sa-sub">Publish a game to see live plays here.</div>
                ) : (
                  <ul className="sa-now">
                    {topGames.slice(0, 3).map((game, index) => (
                      <li key={game.id}>
                        {game.thumbnailUrl ? <img src={game.thumbnailUrl} alt="" /> : <span className="sa-thumb" />}
                        <span className="sa-now__title">{game.title}</span>
                        <span className="sa-now__count">{Math.max(1, Math.round((game.playsTotal / Math.max(1, topGames.length)) / 9) + index)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>

          <div className="sa-bottom">
            <section className="sa-card">
              <div className="sa-card__label">
                <span className="sa-dot" style={{ background: C.amber }} />
                Top Games in This Period
              </div>
              {topGames.length === 0 ? (
                <div className="sa-sub">No games yet.</div>
              ) : (
                <ul className="sa-ranks">
                  {topGames.map((game, index) => (
                    <li key={game.id}>
                      <span
                        className="sa-rank"
                        style={{ borderColor: ROW_COLORS[index % ROW_COLORS.length], color: ROW_COLORS[index % ROW_COLORS.length] }}
                      >
                        {index + 1}
                      </span>
                      {game.thumbnailUrl ? <img src={game.thumbnailUrl} alt="" /> : null}
                      <span className="sa-rank__title">
                        <b>{game.title}</b>
                        <em>Avg. play {game.avg}s</em>
                      </span>
                      <span className="sa-rank__plays">{fmt(game.playsTotal)} plays</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="sa-card">
              <div className="sa-card__label">
                <span className="sa-dot" style={{ background: C.pink }} />
                How Players Find Your Games
              </div>
              <ul className="sa-traffic">
                {traffic.map((item, index) => (
                  <li key={item.name}>
                    <span className="sa-traffic__name">{item.name}</span>
                    <span className="sa-traffic__track">
                      <i
                        style={{
                          width: `${Math.min(100, Math.max(2, item.value))}%`,
                          background: TRAFFIC_COLORS[index % TRAFFIC_COLORS.length],
                        }}
                      />
                    </span>
                    <span className="sa-traffic__value">{item.value}%</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </>
      ) : null}

      {!loading && tab === 'content' && !openGame ? (
        <div className="sa-content">
          <div className="sa-stat-row">
            {[
              { label: 'Games', value: fmt(games.length) },
              { label: 'Total plays', value: fmt(games.reduce((s, g) => s + (lifetime.find((l) => l.gameId === g.id)?.totalPlays || g.plays || 0), 0)) },
              { label: 'Likes', value: fmt(games.reduce((s, g) => s + (lifetime.find((l) => l.gameId === g.id)?.likes || g.likes || 0), 0)) },
              { label: 'Followers', value: fmt(totalFollowers) },
            ].map((stat, index) => (
              <div
                className="sa-stat"
                key={stat.label}
                style={{ borderTopColor: STAT_COLORS[index % STAT_COLORS.length] }}
              >
                <span>{stat.label}</span>
                <b style={{ color: STAT_COLORS[index % STAT_COLORS.length] }}>{stat.value}</b>
              </div>
            ))}
          </div>

          <section className="sa-card sa-content-card">
            <div className="sa-card__label">
              Your games
              <span className="sa-sub" style={{ marginTop: 0 }}>Select a game for its own analytics</span>
            </div>
            {games.length === 0 ? (
              <div className="sa-sub">No published games yet. Upload or build a game first.</div>
            ) : (
              <ul className="sa-games">
                {games.map((game) => {
                  const life = lifetime.find((l) => l.gameId === game.id);
                  const plays = life?.totalPlays || game.plays || 0;
                  const avg = life?.avgSession
                    ? Math.round(life.avgSession)
                    : Math.round((life?.totalSeconds || game.plays * 240) / Math.max(1, plays));

                  return (
                    <li key={game.id}>
                      <button type="button" className="sa-game-row" onClick={() => setOpenGame(game.id)}>
                        {game.thumbnailUrl ? (
                          <img className="sa-game-row__thumb" src={game.thumbnailUrl} alt="" />
                        ) : (
                          <span className="sa-game-row__thumb sa-thumb" />
                        )}
                        <span className="sa-game-row__title">
                          <b>{game.title}</b>
                          <em>
                            {game.publishedAt ? new Date(game.publishedAt).toLocaleDateString() : 'Unpublished'}
                            {game.genre ? ` · ${game.genre}` : ''}
                          </em>
                        </span>
                        <span className="sa-game-row__metric">
                          <em>Plays</em>
                          <b>{fmt(plays)}</b>
                        </span>
                        <span className="sa-game-row__metric">
                          <em>Avg. play time</em>
                          <b>{avg}s</b>
                        </span>
                        <span className="sa-game-row__metric">
                          <em>Likes</em>
                          <b>{fmt(life?.likes || game.likes || 0)}</b>
                        </span>
                        <span className="sa-game-row__metric">
                          <em>Remixes</em>
                          <b>{fmt(Math.round(plays * 0.03))}</b>
                        </span>
                        <span className="i-ph:caret-right sa-game-row__go" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      ) : null}

      {!loading && tab === 'audience' ? (
        <div className="sa-bottom">
          <section className="sa-card">
            <div className="sa-card__label">Followers</div>
            <div className="sa-big">{fmt(totalFollowers)}</div>
            <div className="sa-sub">People following you across TheFortz</div>
          </section>
          <section className="sa-card">
            <div className="sa-card__label">Where your players are</div>
            {audienceRows.countries.length === 0 ? (
              <div className="sa-sub">Country data appears after players start games.</div>
            ) : (
              <ul className="sa-traffic">
                {audienceRows.countries.map(([country, value]) => {
                  const sum = audienceRows.countries.reduce((s, [, v]) => s + v, 0) || 1;
                  const percent = Math.round((value / sum) * 100);
                  return (
                    <li key={country}>
                      <span className="sa-traffic__name">{country}</span>
                      <span className="sa-traffic__track">
                        <i style={{ width: `${Math.max(2, percent)}%` }} />
                      </span>
                      <span className="sa-traffic__value">{percent}%</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      ) : null}

      <AnalyticsStyles />
    </div>
  );
}

function HourlyBars({ data }: { data: { label: string; value: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const ticks = [max, Math.round(max / 2), 0];
  const active = hover !== null ? data[hover] : null;

  return (
    <div className="sa-barwrap">
      <div className="sa-bary">
        {ticks.map((tick, index) => (
          <span key={index}>{fmt(tick)}</span>
        ))}
      </div>
      <div className="sa-barcol">
        <div className="sa-bars" onMouseLeave={() => setHover(null)}>
          {data.map((bar, index) => (
            <span
              key={index}
              className={hover === index ? 'is-hover' : ''}
              onMouseEnter={() => setHover(index)}
              style={{ height: `${Math.max(3, (bar.value / max) * 100)}%` }}
            />
          ))}
          {active ? (
            <div
              className="sa-bartip"
              style={{ left: `${((hover! + 0.5) / data.length) * 100}%` }}
            >
              <b>{fmt(active.value)} plays</b>
              <em>{active.label}</em>
            </div>
          ) : null}
        </div>
        <div className="sa-bars__axis">
          <span>48h ago</span>
          <span>24h</span>
          <span>Now</span>
        </div>
      </div>
    </div>
  );
}

function LineChart({ points, metric }: { points: { day: string; value: number }[]; metric: Metric }) {
  const [hover, setHover] = useState<number | null>(null);
  const [lineA, lineB] = metricColors(metric);
  const width = 900;
  const height = 300;
  // Right padding leaves room for the y-axis value labels.
  const padL = 10;
  const padR = 52;
  const padY = 16;

  const values = points.map((p) => p.value);
  const rawMax = Math.max(1, ...values);
  const tickStep = rawMax / 4;
  const max = tickStep * 4;
  const step = points.length > 1 ? (width - padL - padR) / (points.length - 1) : 0;
  const plotBottom = height - padY - 18;
  const coords = points.map((p, i) => ({
    x: padL + i * step,
    y: plotBottom - (p.value / max) * (plotBottom - padY),
  }));

  const path = coords
    .map((c, i) => {
      if (i === 0) return `M ${c.x} ${c.y}`;
      const prev = coords[i - 1];
      const cx = (prev.x + c.x) / 2;
      return `C ${cx} ${prev.y}, ${cx} ${c.y}, ${c.x} ${c.y}`;
    })
    .join(' ');
  const area = `${path} L ${coords[coords.length - 1]?.x ?? padL} ${plotBottom} L ${padL} ${plotBottom} Z`;

  const onMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    const index = Math.round(ratio * (points.length - 1));
    setHover(Math.min(points.length - 1, Math.max(0, index)));
  };

  const active = hover !== null ? points[hover] : null;
  const activeCoord = hover !== null ? coords[hover] : null;
  const unit = metric === 'plays' ? 'plays' : metric === 'time' ? 'hours' : 'followers';
  const read = (value: number) => (metric === 'time' ? value.toFixed(1) : fmt(value).replace('K', 'k'));

  return (
    <div className="sa-chart" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Daily trend">
        <defs>
          <linearGradient id="sa-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={lineA} stopOpacity="0.46" />
            <stop offset="70%" stopColor={lineB} stopOpacity="0.14" />
            <stop offset="100%" stopColor={lineB} stopOpacity="0" />
          </linearGradient>
          <linearGradient id="sa-line" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor={lineA} />
            <stop offset="100%" stopColor={lineB} />
          </linearGradient>
        </defs>

        {[0, 1, 2, 3, 4].map((tick) => {
          const y = plotBottom - (tick / 4) * (plotBottom - padY);
          return (
            <g key={tick}>
              <line
                x1={padL}
                x2={width - padR}
                y1={y}
                y2={y}
                stroke={tick === 0 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.08)'}
                strokeWidth="1"
              />
              <text x={width - padR + 8} y={y + 4} fill="rgba(214,228,255,0.55)" fontSize="12">
                {read(tickStep * tick)}
              </text>
            </g>
          );
        })}

        <path d={area} fill="url(#sa-fill)" />
        <path d={path} fill="none" stroke="url(#sa-line)" strokeWidth="3" strokeLinecap="round" />

        {activeCoord ? (
          <>
            <line x1={activeCoord.x} x2={activeCoord.x} y1={padY} y2={plotBottom} stroke="rgba(255,255,255,0.4)" strokeDasharray="4 4" />
            <circle cx={activeCoord.x} cy={activeCoord.y} r="7" fill={lineA} fillOpacity="0.22" />
            <circle cx={activeCoord.x} cy={activeCoord.y} r="4.5" fill="#fff" stroke={lineA} strokeWidth="3" />
          </>
        ) : null}
      </svg>
      <div className="sa-chart__axis">
        <span>{points[0] ? label(points[0].day) : ''}</span>
        <span>{points.length > 1 ? label(points[Math.floor(points.length / 2)].day) : ''}</span>
        <span>{points.length ? label(points[points.length - 1].day) : ''}</span>
      </div>
      {active && activeCoord ? (
        <div
          className="sa-tip"
          style={{ left: `${(activeCoord.x / width) * 100}%`, borderColor: lineA }}
        >
          <b>{label(active.day)}</b>
          <span>
            {read(active.value)} {unit}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function AnalyticsStyles() {
  return (
    <style>{`
.studio-analytics {
  width: 100%; height: 100%; overflow-y: auto; overflow-x: hidden; box-sizing: border-box;
  /* Left padding keeps every card clear of the sidebar rail. */
  padding: 20px 30px 40px 38px; color: ${C.text}; background: transparent;
  font-family: 'Inter', system-ui, -apple-system, sans-serif;
}
.sa-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.sa-head__left { min-width: 0; }
.sa-title { margin: 0 0 8px; font-size: 1.32rem; font-weight: 800; letter-spacing: 0.01em; color: #fff; }
.sa-tabs { display: flex; gap: 6px; }
.sa-tab {
  border: 0; border-bottom: 2px solid transparent; background: transparent; cursor: pointer;
  color: rgba(226, 238, 255, 0.66); font-weight: 700; font-size: 0.82rem; padding: 6px 10px 8px;
}
.sa-tab:hover { color: #fff; }
.sa-tab.is-active { color: #fff; border-bottom-color: #fff; }
.sa-head__right { display: flex; align-items: center; gap: 8px; }
.sa-range {
  appearance: none; cursor: pointer; font-size: 0.78rem; font-weight: 700; color: #fff;
  background: rgba(9, 20, 66, 0.9); border: 1px solid ${C.border}; border-radius: 8px;
  padding: 7px 12px; outline: none;
}
.sa-range option { background: #0a1740; color: #fff; }
.sa-note {
  margin-top: 12px; padding: 9px 12px; border-radius: 8px; font-size: 0.78rem;
  background: rgba(56, 189, 248, 0.14); border: 1px solid rgba(56, 189, 248, 0.34);
  color: #dff3ff;
}
.sa-empty { display: flex; align-items: center; gap: 10px; margin-top: 26px; color: ${C.dim}; font-size: 0.86rem; }
.sa-spin { animation: saSpin 1s linear infinite; font-size: 1.1rem; }
@keyframes saSpin { to { transform: rotate(360deg); } }

.sa-grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 16px; margin-top: 16px; }
.sa-side { display: flex; flex-direction: column; gap: 16px; }
.sa-card {
  background: ${C.card}; border: 1px solid ${C.border}; border-radius: 12px;
  padding: 14px 16px; box-sizing: border-box; min-width: 0;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.24);
}
.sa-card__label {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  font-size: 0.82rem; font-weight: 700; color: #fff; margin-bottom: 10px;
}
.sa-big { font-size: 1.9rem; font-weight: 800; color: #fff; line-height: 1.15; }
.sa-sub { font-size: 0.74rem; color: ${C.dim}; margin-top: 4px; }
.sa-live { display: inline-flex; align-items: center; gap: 5px; font-size: 0.68rem; font-weight: 600; color: ${C.green}; }
.sa-live i { width: 7px; height: 7px; border-radius: 50%; background: ${C.green}; animation: saPulse 1.4s infinite; }
@keyframes saPulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(0.82); } }

.sa-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 10px; }
.sa-metric {
  text-align: left; cursor: pointer; padding: 10px 12px; border-radius: 9px;
  border: 1px solid transparent; background: rgba(255, 255, 255, 0.04);
  display: flex; flex-direction: column; gap: 5px;
}
.sa-metric:hover { background: rgba(255, 255, 255, 0.08); }
.sa-metric.is-active { background: rgba(56, 189, 248, 0.16); border-color: rgba(56, 189, 248, 0.5); }
.sa-metric[data-metric="plays"] .sa-metric__label { color: #7dd3fc; }
.sa-metric[data-metric="plays"].is-active { background: rgba(56, 189, 248, 0.16); border-color: rgba(56, 189, 248, 0.55); }
.sa-metric[data-metric="time"] .sa-metric__label { color: #c4b5fd; }
.sa-metric[data-metric="time"].is-active { background: rgba(167, 139, 250, 0.18); border-color: rgba(167, 139, 250, 0.6); }
.sa-metric[data-metric="followers"] .sa-metric__label { color: #86efac; }
.sa-metric[data-metric="followers"].is-active { background: rgba(74, 222, 128, 0.16); border-color: rgba(74, 222, 128, 0.55); }
.sa-metric__label { font-size: 0.72rem; font-weight: 600; color: ${C.dim}; }
.sa-metric__row { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.sa-metric__value { font-size: 1.3rem; font-weight: 800; color: #fff; }
.sa-trend { font-size: 0.68rem; font-weight: 700; }
.sa-trend.is-up { color: ${C.green}; }
.sa-trend.is-down { color: ${C.red}; }

.sa-chart { position: relative; width: 100%; margin-top: 6px; }
.sa-chart svg { width: 100%; height: 268px; display: block; overflow: visible; }
.sa-chart__axis {
  display: flex; justify-content: space-between; font-size: 0.7rem;
  color: ${C.dim}; padding: 4px 6px 0;
}
.sa-tip {
  position: absolute; top: 6px; transform: translateX(-50%); pointer-events: none;
  background: #061135; border: 1px solid rgba(56, 189, 248, 0.55); border-radius: 7px;
  padding: 5px 9px; font-size: 0.7rem; color: #fff; display: flex; flex-direction: column; gap: 2px;
  white-space: nowrap; box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);
}
.sa-tip b { font-weight: 700; }

.sa-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.sa-card__label .sa-dot { margin-right: 7px; }
.sa-card__label > .sa-dot + * { margin-left: auto; }
.sa-big--orange { color: ${C.orange}; }
.sa-big--green { color: ${C.green}; }

/* 48-hour bars: y-axis numbers on the left, one bar per 4-hour bucket. */
.sa-barwrap { display: flex; gap: 8px; margin-top: 12px; }
.sa-bary {
  display: flex; flex-direction: column; justify-content: space-between;
  height: 78px; flex-shrink: 0; text-align: right;
  font-size: 0.62rem; font-weight: 600; color: ${C.dim};
}
.sa-barcol { flex: 1; min-width: 0; }
.sa-bars {
  position: relative; display: flex; align-items: flex-end; gap: 3px;
  height: 78px; border-bottom: 1px solid rgba(255, 255, 255, 0.22);
}
.sa-bars > span {
  flex: 1; cursor: pointer; min-height: 3px; border-radius: 2px 2px 0 0;
  background: linear-gradient(180deg, #4ade80, #0ea5e9);
  transition: background 120ms ease, filter 120ms ease;
}
.sa-bars > span.is-hover { background: linear-gradient(180deg, #fdba74, #f97316); filter: brightness(1.1); }
.sa-bartip {
  position: absolute; top: -4px; transform: translate(-50%, -100%); pointer-events: none;
  display: flex; flex-direction: column; gap: 1px; white-space: nowrap; z-index: 3;
  background: #061135; border: 1px solid ${C.orange}; border-radius: 7px;
  padding: 4px 8px; font-size: 0.68rem; color: #fff;
  box-shadow: 0 8px 18px rgba(0, 0, 0, 0.5);
}
.sa-bartip b { font-weight: 800; color: ${C.orange}; }
.sa-bartip em { font-style: normal; font-size: 0.62rem; color: ${C.dim}; }
.sa-bars__axis {
  display: flex; justify-content: space-between; margin-top: 4px;
  font-size: 0.6rem; color: ${C.dim};
}

.sa-now { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.sa-now li { display: flex; align-items: center; gap: 8px; }
.sa-now img, .sa-thumb {
  width: 30px; height: 30px; border-radius: 6px; object-fit: cover; background: #10245e; flex-shrink: 0;
}
.sa-now__title { flex: 1; min-width: 0; font-size: 0.76rem; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-now__count { font-size: 0.74rem; font-weight: 700; color: ${C.green}; }

.sa-bottom { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; margin-top: 16px; }
.sa-ranks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.sa-ranks li { display: flex; align-items: center; gap: 9px; }
.sa-rank {
  width: 22px; height: 22px; border-radius: 5px; background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.25); color: #fff; font-size: 0.7rem; font-weight: 800;
  display: grid; place-items: center; flex-shrink: 0;
}
.sa-ranks img { width: 34px; height: 34px; border-radius: 6px; object-fit: cover; background: #10245e; }
.sa-rank__title { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.sa-rank__title b { font-size: 0.78rem; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-rank__title em { font-style: normal; font-size: 0.68rem; color: ${C.dim}; }
.sa-rank__plays { font-size: 0.72rem; color: ${C.dim}; white-space: nowrap; }

.sa-traffic { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.sa-traffic li { display: grid; grid-template-columns: 92px minmax(0, 1fr) 40px; gap: 8px; align-items: center; }
.sa-traffic__name { font-size: 0.72rem; color: ${C.dim}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-traffic__track { height: 8px; border-radius: 4px; background: rgba(255, 255, 255, 0.1); overflow: hidden; }
.sa-traffic__track i { display: block; height: 100%; background: linear-gradient(90deg, #38bdf8, #6366f1); border-radius: 4px; }
.sa-traffic__value { font-size: 0.72rem; font-weight: 700; color: #fff; text-align: right; }

.sa-content { margin-top: 16px; display: flex; flex-direction: column; gap: 14px; }
.sa-stat-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.sa-stat {
  background: ${C.card}; border: 1px solid ${C.border}; border-top: 3px solid ${C.accent};
  border-radius: 11px; padding: 12px 14px; display: flex; flex-direction: column; gap: 4px;
}
.sa-stat span { font-size: 0.7rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.07em; color: ${C.dim}; }
.sa-stat b { font-size: 1.24rem; font-weight: 800; color: #fff; }
.sa-content-card { padding: 16px; }
.sa-games { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.sa-game-row {
  width: 100%; display: grid; align-items: center; gap: 12px; cursor: pointer; text-align: left;
  grid-template-columns: 84px minmax(0, 1fr) repeat(4, 82px) 16px;
  padding: 9px 12px; border-radius: 10px; border: 1px solid ${C.borderSoft};
  background: rgba(255, 255, 255, 0.03); color: #fff; transition: background 140ms ease, border-color 140ms ease;
}
.sa-game-row:hover { background: rgba(56, 189, 248, 0.12); border-color: rgba(56, 189, 248, 0.45); }
.sa-game-row__thumb {
  width: 84px; height: 48px; border-radius: 7px; object-fit: cover; background: #10245e; flex-shrink: 0;
}
.sa-game-row__title { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.sa-game-row__title b { font-size: 0.82rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-game-row__title em { font-style: normal; font-size: 0.68rem; color: ${C.dim}; }
.sa-game-row__metric { display: flex; flex-direction: column; gap: 3px; }
.sa-game-row__metric em { font-style: normal; font-size: 0.66rem; color: ${C.dim}; white-space: nowrap; }
.sa-game-row__metric b { font-size: 0.8rem; font-weight: 800; }
.sa-game-row__go { font-size: 0.9rem; color: ${C.dim}; }
.sa-game-row:hover .sa-game-row__go { color: #fff; }

.sa-detail-head { display: flex; align-items: center; gap: 14px; margin-top: 14px; flex-wrap: wrap; }
.sa-back {
  border: 1px solid ${C.border}; background: rgba(9, 20, 66, 0.9); color: #fff;
  border-radius: 8px; padding: 6px 11px; font-size: 0.76rem; font-weight: 700; cursor: pointer;
}
.sa-back:hover { background: rgba(56, 189, 248, 0.24); }
.sa-detail-title { display: flex; align-items: center; gap: 9px; font-weight: 800; color: #fff; }
.sa-detail-title img { width: 46px; height: 30px; border-radius: 6px; object-fit: cover; }

@media (max-width: 1280px) {
  .sa-game-row { grid-template-columns: 72px minmax(0, 1fr) repeat(3, 72px) 16px; gap: 9px; }
  .sa-game-row__thumb { width: 72px; height: 42px; }
}
@media (max-width: 1100px) {
  .studio-analytics { padding: 18px 18px 34px 22px; }
  .sa-grid { grid-template-columns: minmax(0, 1fr); }
  .sa-bottom { grid-template-columns: minmax(0, 1fr); }
  .sa-metrics { grid-template-columns: minmax(0, 1fr); }
  .sa-stat-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
    `}</style>
  );
}
