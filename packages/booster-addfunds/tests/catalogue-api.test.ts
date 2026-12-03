import { test, expect, beforeEach } from 'bun:test';
import { Window } from 'happy-dom';
import {
  fetchCatalogue, decide, TTL_MS, MAX_CATALOGUE_ITEMS,
  catalogueCacheKey, readCache, writeCache, type CacheRecord,
} from '../src/lib/catalogue-api';

beforeEach(() => {
  const w = new Window({ url: 'https://store.steampowered.com/app/1/' });
  (globalThis as unknown as { window: Window }).window = w;
});

function sbWith(reply: any): any {
  return { net: { fetch: async () => reply } };
}
const okBody = JSON.stringify({ success: true, data: [{ link: 'https://steambalance.cc/g', cover: 'https://shared.fastly.steamstatic.com/x.jpg' }] });

test('fetch: ok maps items', async () => {
  const r = await fetchCatalogue(sbWith({ ok: true, status: 200, headers: {}, text: async () => okBody, json: async () => JSON.parse(okBody) }));
  expect(r).toEqual({ status: 'ok', items: [{ link: 'https://steambalance.cc/g', cover: 'https://shared.fastly.steamstatic.com/x.jpg' }] });
});
test('fetch: empty data → empty', async () => {
  const body = JSON.stringify({ success: true, data: [] });
  const r = await fetchCatalogue(sbWith({ ok: true, status: 200, headers: {}, json: async () => JSON.parse(body) }));
  expect(r).toEqual({ status: 'empty' });
});
test('fetch: all-invalid entries → empty', async () => {
  const body = JSON.stringify({ success: true, data: [{ link: 1 }, { cover: 2 }] });
  const r = await fetchCatalogue(sbWith({ ok: true, status: 200, headers: {}, json: async () => JSON.parse(body) }));
  expect(r).toEqual({ status: 'empty' });
});
test('fetch: non-https or untrusted-host link/cover entries are dropped (defense-in-depth)', async () => {
  const body = JSON.stringify({ success: true, data: [
    { link: 'javascript:alert(1)', cover: 'https://cdn.steambalance.cc/a.jpg' },
    { link: 'http://steambalance.cc/g', cover: 'https://cdn.steambalance.cc/a.jpg' },
    { link: '//steambalance.cc/g', cover: 'https://cdn.steambalance.cc/a.jpg' },
    { link: 'https://evil.example/g', cover: 'https://cdn.steambalance.cc/a.jpg' },
    { link: 'https://steambalance.cc/g', cover: 'data:text/html,x' },
    { link: 'https://steambalance.cc/g', cover: 'https://evil.example/a.jpg' },
    { link: 'https://steambalance.cc/ok', cover: 'https://cdn.steambalance.cc/ok.jpg' },
    { link: 'https://store.steampowered.com/app/570', cover: 'https://shared.fastly.steamstatic.com/ok2.jpg' },
  ] });
  const r = await fetchCatalogue(sbWith({ ok: true, status: 200, headers: {}, json: async () => JSON.parse(body) }));
  expect(r).toEqual({
    status: 'ok',
    items: [
      { link: 'https://steambalance.cc/ok', cover: 'https://cdn.steambalance.cc/ok.jpg' },
      { link: 'https://store.steampowered.com/app/570', cover: 'https://shared.fastly.steamstatic.com/ok2.jpg' },
    ],
  });
});
test('fetch: only a javascript: link → empty', async () => {
  const body = JSON.stringify({ success: true, data: [{ link: 'javascript:evil()', cover: 'https://cdn.steambalance.cc/a.jpg' }] });
  const r = await fetchCatalogue(sbWith({ ok: true, status: 200, headers: {}, json: async () => JSON.parse(body) }));
  expect(r).toEqual({ status: 'empty' });
});
test('fetch: non-200 → error', async () => {
  const r = await fetchCatalogue(sbWith({ ok: false, status: 500, headers: {}, json: async () => ({}) }));
  expect(r).toEqual({ status: 'error' });
});
test('fetch: sb.net undefined → error (no throw)', async () => {
  const r = await fetchCatalogue({} as any);
  expect(r).toEqual({ status: 'error' });
});
test('fetch: thrown → error (no throw)', async () => {
  const r = await fetchCatalogue({ net: { fetch: async () => { throw new Error('x'); } } } as any);
  expect(r).toEqual({ status: 'error' });
});

const rec = (items: number, fetchedAgo: number, attemptedAgo: number): CacheRecord =>
  ({ items: Array(items).fill({ link: 'a', cover: 'b' }), fetchedAt: 1_000_000 - fetchedAgo, attemptedAt: 1_000_000 - attemptedAgo });

test('decide: fresh non-empty → render, no fetch', () => {
  expect(decide(1_000_000, rec(3, TTL_MS - 1, TTL_MS - 1))).toEqual({ render: expect.any(Array), shouldFetch: false });
});
test('decide: stale non-empty → render + fetch', () => {
  const d = decide(1_000_000, rec(3, TTL_MS + 1, TTL_MS + 1));
  expect(d.render).toHaveLength(3); expect(d.shouldFetch).toBe(true);
});
test('decide: stale but attempted recently → render, no fetch (backoff)', () => {
  const d = decide(1_000_000, rec(3, TTL_MS + 1, TTL_MS - 1));
  expect(d.render).toHaveLength(3); expect(d.shouldFetch).toBe(false);
});
test('decide: no cache → no render, fetch', () => {
  expect(decide(1_000_000, null)).toEqual({ render: null, shouldFetch: true });
});
test('decide: empty-marker fresh → no render, no fetch', () => {
  expect(decide(1_000_000, rec(0, TTL_MS - 1, TTL_MS - 1))).toEqual({ render: null, shouldFetch: false });
});

// The carousel API must receive the account's region + currency so the backend
// can tailor the game list. Values are ISO: country alpha-2 upper (KZ), currency
// ISO-4217 (KZT). Contract with the backend — see the region-games doc.
function sbCapture(reply: any): { sb: any; urls: string[] } {
  const urls: string[] = [];
  return { sb: { net: { fetch: async (u: string) => { urls.push(u); return reply; } } }, urls };
}
const OK = { ok: true, status: 200, headers: {}, json: async () => ({ success: true, data: [{ link: 'https://steambalance.cc/g', cover: 'https://cdn.steambalance.cc/x.jpg' }] }) };

test('fetch: appends country + currency as query params', async () => {
  const { sb, urls } = sbCapture(OK);
  await fetchCatalogue(sb, { country: 'KZ', currency: 'KZT' });
  expect(urls[0]).toContain('?');
  const q = new URL(urls[0]!).searchParams;
  expect(q.get('country')).toBe('KZ');
  expect(q.get('currency')).toBe('KZT');
});

test('fetch: omits a missing param rather than sending empty', async () => {
  const { sb, urls } = sbCapture(OK);
  await fetchCatalogue(sb, { country: 'KZ', currency: null });
  const q = new URL(urls[0]!).searchParams;
  expect(q.get('country')).toBe('KZ');
  expect(q.has('currency')).toBe(false);
});

test('fetch: no params → bare url, no query string', async () => {
  const { sb, urls } = sbCapture(OK);
  await fetchCatalogue(sb);
  expect(urls[0]).not.toContain('?');
});

test('fetch: forwards the abort signal in the fetch init alongside params', async () => {
  const inits: any[] = [];
  const sb = { net: { fetch: async (_u: string, init?: any) => { inits.push(init); return OK; } } } as any;
  const ac = new AbortController();
  const r = await fetchCatalogue(sb, { country: 'KZ', currency: 'KZT', signal: ac.signal });
  expect(r.status).toBe('ok');
  expect(inits[0]?.signal).toBe(ac.signal);
});

test('fetch: caps items at MAX_CATALOGUE_ITEMS (200)', async () => {
  const many = Array.from({ length: 240 }, (_, i) => ({
    link: `https://steambalance.cc/g/${i}`,
    cover: `https://cdn.steambalance.cc/${i}.jpg`,
  }));
  const r = await fetchCatalogue(sbWith({ ok: true, status: 200, headers: {}, json: async () => ({ success: true, data: many }) }));
  expect(r.status).toBe('ok');
  if (r.status === 'ok') expect(r.items).toHaveLength(MAX_CATALOGUE_ITEMS);
});

test('cache is keyed by country + currency and validates URLs + caps items on read', () => {
  writeCache({
    items: [{ link: 'https://steambalance.cc/rub', cover: 'https://cdn.steambalance.cc/r.jpg' }],
    fetchedAt: 1000,
    attemptedAt: 1000,
  }, { country: 'RU', currency: 'RUB' });
  expect(readCache({ country: 'RU', currency: 'RUB' })?.items).toHaveLength(1);
  expect(readCache({ country: 'RU', currency: 'KZT' })).toBeNull();
  expect(readCache({ country: 'KZ', currency: 'RUB' })).toBeNull();

  // Poisoned localStorage entry: insecure/untrusted entries are dropped; all-bad cache → null
  window.localStorage.setItem(catalogueCacheKey({ country: 'RU', currency: 'RUB' }), JSON.stringify({
    items: [
      { link: 'http://steambalance.cc/bad', cover: 'https://cdn.steambalance.cc/a.jpg' },
      { link: 'https://evil.example/bad', cover: 'https://cdn.steambalance.cc/a.jpg' },
    ],
    fetchedAt: 1000,
    attemptedAt: 1000,
  }));
  expect(readCache({ country: 'RU', currency: 'RUB' })).toBeNull();
});
