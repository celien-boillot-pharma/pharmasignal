import { describe, expect, it } from 'vitest';
import {
  adapterFor,
  DEFAULT_LINKEDIN_TARGETS,
  isProspectActor,
  looksLikeOfficine,
  mapEngagement,
  parseTargets,
  postsToRefresh,
} from '../src/index.js';
import type { ApifyPost } from '../src/linkedin-apify.js';

/** Shaped on a real harvestapi run (2026-12-15), names and ids fictitious. */
const post: ApifyPost = {
  type: 'post',
  id: '7000000000000000001',
  linkedinUrl: 'https://www.linkedin.com/posts/pharmagreen-france_dons-activity-7000000000000000001-abcd',
  content: '15 000 euros de produits parfaitement utilisables donnés à 8 associations.\nMerci !',
  author: { name: 'pharmagreen' },
  postedAt: { date: '2026-12-11T08:32:48.082Z' },
  engagement: { likes: 19, comments: 1 },
};
const now = new Date('2026-12-15T07:00:00Z');

describe('linkedin apify — who reacted', () => {
  it('keeps people outside Pharmagreen only', () => {
    expect(isProspectActor({ name: 'Claire Martin', position: 'Pharmacien titulaire' })).toBe(true);
    expect(isProspectActor({ name: 'Paul Durand', position: 'Co-fondateur de Pharmagreen' })).toBe(false);
    expect(isProspectActor({ name: 'Giphar', type: 'company', position: '31,508 followers' })).toBe(false);
    expect(isProspectActor({ name: 'X', linkedinUrl: 'https://www.linkedin.com/company/x/posts' })).toBe(
      false,
    );
    expect(isProspectActor(undefined)).toBe(false);
  });

  it('maps a reaction to an engagement signal matched by name', () => {
    const s = mapEngagement(
      {
        postId: post.id,
        reactionType: 'LIKE',
        actor: {
          id: 'ACoA1',
          name: 'Claire Martin 💊',
          position: 'Pharmacienne titulaire',
          linkedinUrl: 'https://www.linkedin.com/in/ACoA1',
        },
      },
      post,
      'reaction',
      now,
    )!;
    expect(s.typeKey).toBe('linkedin_engagement');
    expect(s.personName).toBe('Claire Martin');
    expect(s.occurredAt).toBe(now.toISOString());
    expect(s.dedupKey).toBe(`linkedin:${post.id}:ACoA1:reaction`);
    expect(s.evidence.url).toBe(post.linkedinUrl);
    expect(s.evidence.excerpt).toMatch(/^A réagi à un post LinkedIn de pharmagreen : « 15 000 euros/);
    expect(s.reviewIfUnmatched).toBe(true);
  });

  it('dates a comment at its creation and drops unknown non-pharmacists from review', () => {
    const s = mapEngagement(
      {
        createdAt: '2026-12-12T10:00:00Z',
        actor: { id: 'ACoA2', type: 'profile', name: 'Marc Petit', position: 'Directeur commercial' },
      },
      post,
      'comment',
      now,
    )!;
    expect(s.occurredAt).toBe('2026-12-12T10:00:00Z');
    expect(s.evidence.excerpt).toMatch(/^A commenté/);
    expect(s.reviewIfUnmatched).toBe(false);
  });

  it('sends only pharmacy staff to review, not the industry around it', () => {
    expect(looksLikeOfficine('Pharmacienne titulaire')).toBe(true);
    expect(looksLikeOfficine('Préparatrice spécialisée en naturopathie')).toBe(true);
    expect(looksLikeOfficine('Docteur en Pharmacie / Shifteuse')).toBe(true);
    expect(looksLikeOfficine('Délégué pharmaceutique chez SOFIP')).toBe(false);
    expect(looksLikeOfficine('Responsable du marketing et de la communication chez Pharma10')).toBe(false);
    expect(looksLikeOfficine('Business developer pharmacies')).toBe(false);
  });

  it('ignores a single-word name (cannot be matched)', () => {
    expect(
      mapEngagement(
        { actor: { id: 'x', name: 'Christelle', position: 'Pharmacien' } },
        post,
        'reaction',
        now,
      ),
    ).toBeNull();
  });
});

describe('linkedin apify — cost control', () => {
  const base = { now: now.getTime(), maxPostAgeDays: 21, maxItems: 400 };
  it('buys a new post, skips it when unchanged, rebuys when it grew', () => {
    expect(postsToRefresh([post], {}, base)).toEqual([{ post, reactions: true, comments: true }]);
    expect(postsToRefresh([post], { [post.id]: { r: 19, c: 1, at: post.postedAt!.date! } }, base)).toEqual(
      [],
    );
    expect(postsToRefresh([post], { [post.id]: { r: 18, c: 1, at: post.postedAt!.date! } }, base)).toEqual(
      [],
    );
    expect(postsToRefresh([post], { [post.id]: { r: 15, c: 1, at: post.postedAt!.date! } }, base)).toEqual([
      { post, reactions: true, comments: false },
    ]);
    expect(postsToRefresh([post], { [post.id]: { r: 19, c: 0, at: post.postedAt!.date! } }, base)).toEqual([
      { post, reactions: false, comments: true },
    ]);
  });
  it('skips old posts and respects the per-run budget', () => {
    const old = { ...post, id: 'old', postedAt: { date: '2026-11-01T00:00:00Z' } };
    expect(postsToRefresh([old], {}, base)).toEqual([]);
    const big = { ...post, id: 'big', engagement: { likes: 500, comments: 0 } };
    expect(postsToRefresh([big, post], {}, base).map((t) => t.post.id)).toEqual([post.id]);
  });
});

describe('linkedin apify — config', () => {
  it('parses targets, defaulting to the Pharmagreen page', () => {
    expect(parseTargets('')).toEqual(DEFAULT_LINKEDIN_TARGETS);
    expect(
      parseTargets(
        'https://www.linkedin.com/company/a, https://www.linkedin.com/in/b\nnot-a-url https://www.linkedin.com/in/b',
      ),
    ).toEqual(['https://www.linkedin.com/company/a', 'https://www.linkedin.com/in/b']);
  });
  it('is registered', () => {
    expect(adapterFor('linkedin_apify')?.key).toBe('linkedin_apify');
  });
  it('runs: posts first, then only the reactions / comments it needs, and stores the counters', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const f = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push({ url, body });
      const json = url.includes('profile-posts')
        ? [post]
        : url.includes('post-reactions')
          ? [
              { postId: post.id, actor: { id: 'A', name: 'Claire Martin', position: 'Pharmacien' } },
              { postId: post.id, actor: { id: 'B', name: 'Paul Durand', position: 'Ops chez Pharmagreen' } },
            ]
          : [
              {
                postId: post.id,
                createdAt: '2026-12-12T10:00:00Z',
                actor: { id: 'C', type: 'company', name: 'Giphar' },
              },
            ];
      return new Response(JSON.stringify(json), { status: 201 });
    }) as unknown as typeof fetch;
    const out = await adapterFor('linkedin_apify')!.run({
      secrets: { token: 't' },
      config: {},
      cursor: null,
      fetch: f,
    });
    expect(calls.map((c) => c.url.split('/acts/')[1]!.split('/')[0])).toEqual([
      'harvestapi~linkedin-profile-posts',
      'harvestapi~linkedin-post-reactions',
      'harvestapi~linkedin-post-comments',
    ]);
    expect(calls[0]!.body.targetUrls).toEqual(DEFAULT_LINKEDIN_TARGETS);
    expect(out.signals.map((s) => s.personName)).toEqual(['Claire Martin']);
    expect(out.nextCursor).toEqual({ posts: { [post.id]: { r: 19, c: 1, at: post.postedAt!.date } } });
  });
});
