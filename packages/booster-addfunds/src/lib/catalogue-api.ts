import type { SbApi } from '@steambalance/booster-framework/api-types';
import { CATALOGUE_API, FRONT_ORIGIN } from '../urls';

export interface Item { link: string; cover: string; }
export type FetchResult = { status: 'ok'; items: Item[] } | { status: 'empty' } | { status: 'error' };
export interface CacheRecord { items: Item[]; fetchedAt: number; attemptedAt: number; }
export interface CatalogueKeyParams { country?: string | null; currency?: string | null; }

export const TTL_MS = 10 * 60 * 1000;
export const CACHE_KEY = 'sb.addfunds.catalogue.v1';   // key prefix (scoped via catalogueCacheKey)
export const MAX_CATALOGUE_ITEMS = 200;
export const MAX_CATALOGUE_URL_LEN = 2048;
const MAX_CACHE_BYTES = 512 * 1024;

const SAFE_FQDN_RE =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))+$/;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const LINK_ALLOWED_HOSTS: readonly string[] = ['steambalance.cc', 'store.steampowered.com'];
const COVER_ALLOWED_HOSTS: readonly string[] = ['steambalance.cc', 'steamstatic.com', 'store.steampowered.com'];

function matchesHostOrSubdomain(hostname: string, root: string): boolean {
  const h = hostname.toLowerCase();
  const r = root.toLowerCase();
  return h === r || h.endsWith(`.${r}`);
}

function isAllowedHttpsHostUrl(raw: unknown, baseRoots: readonly string[]): raw is string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_CATALOGUE_URL_LEN) {
    return false;
  }
  if (/[\x00-\x1f\x7f\s]/.test(raw)) return false;
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return false; }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  if (parsed.port !== '' && parsed.port !== '443') return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || IPV4_LITERAL_RE.test(host) || host.includes(':')) return false;
  if (!SAFE_FQDN_RE.test(host)) return false;

  const roots = new Set<string>(baseRoots);
  try {
    const frontHost = new URL(FRONT_ORIGIN).hostname.toLowerCase();
    if (frontHost && SAFE_FQDN_RE.test(frontHost)) roots.add(frontHost);
  } catch { /* ignore invalid FRONT_ORIGIN */ }
  for (const r of roots) {
    if (matchesHostOrSubdomain(host, r)) return true;
  }
  return false;
}

export function isAllowedCatalogueLink(raw: unknown): raw is string {
  return isAllowedHttpsHostUrl(raw, LINK_ALLOWED_HOSTS);
}

export function isAllowedCatalogueCover(raw: unknown): raw is string {
  return isAllowedHttpsHostUrl(raw, COVER_ALLOWED_HOSTS);
}

export function sanitizeCatalogueItem(raw: unknown): Item | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as { link?: unknown; cover?: unknown };
  if (!isAllowedCatalogueLink(e.link) || !isAllowedCatalogueCover(e.cover)) return null;
  return { link: e.link, cover: e.cover };
}

export function sanitizeCatalogueItems(raw: unknown): Item[] {
  if (!Array.isArray(raw)) return [];
  const items: Item[] = [];
  for (const e of raw) {
    if (items.length >= MAX_CATALOGUE_ITEMS) break;
    const clean = sanitizeCatalogueItem(e);
    if (clean) items.push(clean);
  }
  return items;
}

function normalizeScopeCode(raw: string | null | undefined, fallback: string): string {
  const clean = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return /^[A-Z0-9]{2,8}$/.test(clean) ? clean : fallback;
}

export function catalogueCacheKey(params?: CatalogueKeyParams): string {
  const country = normalizeScopeCode(params?.country, 'NONE');
  const currency = normalizeScopeCode(params?.currency, 'NONE');
  return `${CACHE_KEY}:${country}_${currency}`;
}

export interface CatalogueParams {
  /** Store country, ISO 3166-1 alpha-2 upper (e.g. 'KZ'). */
  country?: string | null;
  /** Wallet currency, ISO 4217 (e.g. 'KZT'). */
  currency?: string | null;
  signal?: AbortSignal;
}

// Region + currency ride along as query params so the backend can tailor the
// carousel to the account. Empty/unknown values are omitted, not sent blank.
function buildCatalogueUrl(params?: CatalogueParams): string {
  const q = new URLSearchParams();
  if (params?.country) q.set('country', params.country);
  if (params?.currency) q.set('currency', params.currency);
  const qs = q.toString();
  return qs ? `${CATALOGUE_API}?${qs}` : CATALOGUE_API;
}

export async function fetchCatalogue(sb: SbApi, params?: CatalogueParams): Promise<FetchResult> {
  try {
    if (!sb || !sb.net) return { status: 'error' };
    const signal = params?.signal;
    const r = await sb.net.fetch(buildCatalogueUrl(params), signal ? { signal } : undefined);
    if (!r.ok) return { status: 'error' };
    const body = await r.json() as { success?: boolean; data?: unknown };
    if (body.success !== true || !Array.isArray(body.data)) return { status: 'error' };
    const items = sanitizeCatalogueItems(body.data);
    return items.length ? { status: 'ok', items } : { status: 'empty' };
  } catch { return { status: 'error' }; }
}

export function readCache(params?: CatalogueKeyParams): CacheRecord | null {
  try {
    const raw = window.localStorage.getItem(catalogueCacheKey(params));
    if (!raw || raw.length > MAX_CACHE_BYTES) return null;
    const o = JSON.parse(raw) as Partial<CacheRecord>;
    if (
      !o || typeof o !== 'object'
      || !Array.isArray(o.items)
      || typeof o.fetchedAt !== 'number' || !Number.isFinite(o.fetchedAt)
      || typeof o.attemptedAt !== 'number' || !Number.isFinite(o.attemptedAt)
    ) {
      return null;
    }
    const items = sanitizeCatalogueItems(o.items);
    if (o.items.length > 0 && items.length === 0) return null;
    return { items, fetchedAt: o.fetchedAt, attemptedAt: o.attemptedAt };
  } catch { return null; }
}
export function writeCache(rec: CacheRecord, params?: CatalogueKeyParams): void {
  try {
    const clean: CacheRecord = {
      items: sanitizeCatalogueItems(rec.items),
      fetchedAt: Number.isFinite(rec.fetchedAt) ? rec.fetchedAt : 0,
      attemptedAt: Number.isFinite(rec.attemptedAt) ? rec.attemptedAt : 0,
    };
    const serialized = JSON.stringify(clean);
    if (serialized.length > MAX_CACHE_BYTES) return;
    window.localStorage.setItem(catalogueCacheKey(params), serialized);
  } catch { /* quota / unavailable */ }
}

/** Pure decision: what to render synchronously, and whether to (re)fetch. */
export function decide(now: number, cache: CacheRecord | null): { render: Item[] | null; shouldFetch: boolean } {
  if (!cache) return { render: null, shouldFetch: true };
  const hasItems = cache.items.length > 0;
  const fresh = now - cache.fetchedAt < TTL_MS;
  const backoff = now - cache.attemptedAt < TTL_MS;
  if (hasItems && fresh) return { render: cache.items, shouldFetch: false };
  if (hasItems && !fresh) return { render: cache.items, shouldFetch: !backoff };
  // no items (empty-marker or empty): render nothing; fetch only if backoff expired
  return { render: null, shouldFetch: !backoff };
}
