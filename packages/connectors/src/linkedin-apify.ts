import {
  emptyOutput,
  type ConnectorAdapter,
  type ConnectorContext,
  type Cursor,
  type SignalFact,
} from './types.js';

/**
 * LinkedIn engagement on Pharmagreen's posts (company page + team profiles) through Apify (ADR 0022).
 * Verified 2026-12-15 on apify.com (Actor input schemas read through the Apify MCP, test run on the real page):
 * - POST https://api.apify.com/v2/acts/{actor}/run-sync-get-dataset-items?timeout=…  (Bearer token, JSON input)
 * - harvestapi/linkedin-profile-posts   input { targetUrls, maxPosts, postedLimit, scrapeReactions:false, … } → posts
 *   (accepts profile AND company URLs; post.engagement = { likes, comments, … })
 * - harvestapi/linkedin-post-reactions  input { posts: [url], maxItems }  → { actor: { id, name, position, linkedinUrl } }
 * - harvestapi/linkedin-post-comments   input { posts: [url], maxItems }  → { createdAt, actor: { type, … } }
 * Pay per result ($0.002 / post, reaction or comment, free tier). No LinkedIn account or cookie: public pages only.
 *
 * The POST starts a scraping job on Apify: nothing is ever written to a Pharmagreen tool or to LinkedIn.
 * Cost control: the reactions / comments of a post are bought again only when its counters grew (cursor), only for
 * posts of the last `maxPostAgeDays`, within `maxItemsPerRun`.
 */

const API = 'https://api.apify.com/v2/acts';
const DAY = 86_400_000;
export const DEFAULT_LINKEDIN_TARGETS = ['https://www.linkedin.com/company/pharmagreen-france'];

export interface ApifyActor {
  id?: string;
  type?: string;
  name?: string;
  position?: string;
  linkedinUrl?: string;
}
export interface ApifyPost {
  type?: string;
  id: string;
  linkedinUrl: string;
  content?: string;
  author?: { name?: string };
  postedAt?: { date?: string };
  engagement?: { likes?: number; comments?: number };
}
export interface ApifyEngagement {
  type?: string;
  id?: string;
  postId?: string;
  reactionType?: string;
  createdAt?: string;
  commentary?: string;
  actor?: ApifyActor;
}

type SeenPosts = Record<string, { r: number; c: number; at: string }>;

/** Works in a pharmacy (officine), as opposed to the industry around it (sales reps, suppliers, groupements, agencies). */
const OFFICINE_RE = /pharmacien|docteur en pharmacie|titulaire|officine|pr[ée]parat(eur|rice)/i;
const INDUSTRY_RE =
  /d[ée]l[ée]gu[ée]|commercial|business|marketing|directeur|directrice|pr[ée]sident|fondat|consult|account|manager|vente|sales|r[ée]gional|groupement|laboratoire|grossiste|r[ée]partit|auditeur|auditrice/i;
export const looksLikeOfficine = (position: string) =>
  OFFICINE_RE.test(position) && !INDUSTRY_RE.test(position);

/** Who reacted is a person outside Pharmagreen (not a company page, not a team member). */
export const isProspectActor = (a: ApifyActor | undefined): a is ApifyActor =>
  !!a?.name &&
  a.type !== 'company' &&
  !(a.linkedinUrl ?? '').includes('/company/') &&
  !/pharmagreen/i.test(a.position ?? '');

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const cleanName = (s: string) =>
  s
    .replace(/[^\p{L}\p{M}' .-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Pure mapper: one reaction or comment on a post → « Engagement sur un post Pharmagreen » signal. */
export function mapEngagement(
  item: ApifyEngagement,
  post: ApifyPost,
  kind: 'reaction' | 'comment',
  now = new Date(),
): SignalFact | null {
  const a = item.actor;
  if (!isProspectActor(a)) return null;
  const name = cleanName(a.name!);
  if (!name.includes(' ')) return null;
  const position = (a.position ?? '').trim();
  const author = post.author?.name ?? 'Pharmagreen';
  const what = kind === 'comment' ? 'A commenté' : 'A réagi à';
  const topic = clip((post.content ?? '').replace(/\s+/g, ' ').trim(), 70);
  const when = kind === 'comment' && item.createdAt ? item.createdAt : now.toISOString();
  return {
    typeKey: 'linkedin_engagement',
    occurredAt: when,
    personName: name,
    label: position ? `${name} — ${clip(position, 80)}` : name,
    evidence: {
      excerpt: `${what} un post LinkedIn de ${author}${topic ? ` : « ${topic} »` : ''}`,
      url: post.linkedinUrl,
      value: a.linkedinUrl ?? undefined,
    },
    dedupKey: `linkedin:${post.id}:${a.id ?? name}:${kind}`,
    confidence: 0.7,
    // Someone who looks like a pharmacist but is not in the base deserves a human look; anybody else is dropped.
    reviewIfUnmatched: looksLikeOfficine(position),
  };
}

/** Posts whose reactions / comments must be (re)bought: new, or counters grown since the last run. */
export function postsToRefresh(
  posts: ApifyPost[],
  seen: SeenPosts,
  opts: { now: number; maxPostAgeDays: number; maxItems: number },
) {
  const out: Array<{ post: ApifyPost; reactions: boolean; comments: boolean }> = [];
  let budget = opts.maxItems;
  const recent = posts
    .filter((p) => p.id && p.linkedinUrl)
    .filter((p) => !p.postedAt?.date || opts.now - Date.parse(p.postedAt.date) <= opts.maxPostAgeDays * DAY)
    .sort((a, b) => Date.parse(b.postedAt?.date ?? '0') - Date.parse(a.postedAt?.date ?? '0'));
  for (const p of recent) {
    const r = p.engagement?.likes ?? 0;
    const c = p.engagement?.comments ?? 0;
    const prev = seen[p.id];
    const reactions = r > 0 && (!prev || r - prev.r >= Math.max(2, Math.ceil(prev.r * 0.1)));
    const comments = c > 0 && (!prev || c > prev.c);
    if (!reactions && !comments) continue;
    const cost = (reactions ? r : 0) + (comments ? c : 0);
    if (cost > budget) continue;
    budget -= cost;
    out.push({ post: p, reactions, comments });
  }
  return out;
}

export const parseTargets = (v: unknown): string[] => {
  const raw = Array.isArray(v) ? v.join('\n') : String(v ?? '');
  const urls = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^https:\/\/([a-z]+\.)?linkedin\.com\/(in|company)\/[^/?#\s]+/i.test(s));
  return urls.length ? [...new Set(urls)] : DEFAULT_LINKEDIN_TARGETS;
};

async function runActor<T>(
  ctx: ConnectorContext,
  actor: string,
  input: Record<string, unknown>,
): Promise<T[]> {
  if (!ctx.secrets.token) throw new Error('Jeton API Apify manquant.');
  const f = ctx.fetch ?? fetch;
  const res = await f(`${API}/${actor.replace('/', '~')}/run-sync-get-dataset-items?timeout=280`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ctx.secrets.token}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(input),
    signal: ctx.signal ?? AbortSignal.timeout(300_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 401)
      throw new Error('Jeton Apify refusé (401) : vérifiez-le dans Apify → Settings → API & Integrations.');
    if (res.status === 402)
      throw new Error('Crédit Apify épuisé (402) : la synchro reprendra le mois prochain ou après recharge.');
    throw new Error(`Apify ${actor} : HTTP ${res.status}${body ? ` — ${body.slice(0, 200)}` : ''}`);
  }
  const data = (await res.json()) as unknown;
  return Array.isArray(data) ? (data as T[]) : [];
}

const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

export const linkedinApifyAdapter: ConnectorAdapter = {
  key: 'linkedin_apify',
  async health(ctx) {
    if (!ctx.secrets.token) return { ok: false, message: 'Jeton API Apify manquant.' };
    const res = await (ctx.fetch ?? fetch)('https://api.apify.com/v2/users/me', {
      headers: { authorization: `Bearer ${ctx.secrets.token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { ok: false, message: `Apify a refusé le jeton (HTTP ${res.status}).` };
    const targets = parseTargets(ctx.config.targets);
    return {
      ok: true,
      message: `Connecté à Apify. ${targets.length} page(s) / profil(s) suivis.`,
      discovered: { targets },
    };
  },
  async run(ctx) {
    const out = emptyOutput();
    const now = new Date();
    const targets = parseTargets(ctx.config.targets);
    const maxPostAgeDays = num(ctx.config.maxPostAgeDays, 21);
    const maxItems = num(ctx.config.maxItemsPerRun, 400);
    const seen: SeenPosts = { ...(((ctx.cursor ?? {}) as { posts?: SeenPosts }).posts ?? {}) };

    const posts = (
      await runActor<ApifyPost>(ctx, 'harvestapi/linkedin-profile-posts', {
        targetUrls: targets,
        maxPosts: num(ctx.config.maxPostsPerTarget, 10),
        postedLimit: maxPostAgeDays <= 7 ? 'week' : 'month',
        includeReposts: false,
        includeQuotePosts: true,
        scrapeReactions: false,
        scrapeComments: false,
      })
    ).filter((p) => (p.type ?? 'post') === 'post');
    out.read += posts.length;

    const todo = postsToRefresh(posts, seen, { now: now.getTime(), maxPostAgeDays, maxItems });
    const byId = new Map(posts.map((p) => [p.id, p]));
    const byUrl = new Map(posts.map((p) => [p.linkedinUrl, p]));
    const postOf = (e: ApifyEngagement & { query?: { post?: string } }) =>
      (e.postId && byId.get(e.postId)) || (e.query?.post && byUrl.get(e.query.post)) || null;

    const rx = todo.filter((t) => t.reactions);
    const cx = todo.filter((t) => t.comments);
    if (rx.length) {
      const items = await runActor<ApifyEngagement>(ctx, 'harvestapi/linkedin-post-reactions', {
        posts: rx.map((t) => t.post.linkedinUrl),
        maxItems: 500,
        profileScraperMode: 'short',
      });
      out.read += items.length;
      for (const it of items) {
        const p = postOf(it);
        const s = p && mapEngagement(it, p, 'reaction', now);
        if (s) out.signals.push(s);
      }
    }
    if (cx.length) {
      const items = await runActor<ApifyEngagement>(ctx, 'harvestapi/linkedin-post-comments', {
        posts: cx.map((t) => t.post.linkedinUrl),
        maxItems: 200,
        postedLimit: 'month',
        profileScraperMode: 'short',
      });
      out.read += items.length;
      for (const it of items) {
        const p = postOf(it);
        const s = p && mapEngagement(it, p, 'comment', now);
        if (s) out.signals.push(s);
      }
    }

    // One review entry per person and run, not one per post they reacted to.
    const queued = new Set<string>();
    for (const s of out.signals) {
      if (!s.reviewIfUnmatched) continue;
      if (queued.has(s.personName!)) s.reviewIfUnmatched = false;
      else queued.add(s.personName!);
    }

    // Remember the counters of every post bought this time; forget posts too old to be refreshed.
    for (const t of todo) {
      const prev = seen[t.post.id];
      seen[t.post.id] = {
        r: t.reactions ? (t.post.engagement?.likes ?? 0) : (prev?.r ?? 0),
        c: t.comments ? (t.post.engagement?.comments ?? 0) : (prev?.c ?? 0),
        at: t.post.postedAt?.date ?? now.toISOString(),
      };
    }
    for (const [id, s] of Object.entries(seen))
      if (now.getTime() - Date.parse(s.at) > (maxPostAgeDays + 14) * DAY) delete seen[id];

    const people = new Set(out.signals.map((s) => s.personName)).size;
    out.notes.push(
      `${posts.length} post(s) lus sur ${targets.length} page(s)/profil(s), ${todo.length} rafraîchi(s), ${people} personne(s) hors Pharmagreen.`,
    );
    const nextCursor: Cursor = { posts: seen };
    return { ...out, nextCursor };
  },
};
