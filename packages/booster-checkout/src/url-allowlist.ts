import { FRONT_ORIGIN } from './urls';

export const MAX_URL_LEN = 2048;
export const MAX_PAYMENT_METHODS = 50;
export const MAX_METHOD_TYPE_LEN = 64;
export const MAX_METHOD_NAME_LEN = 128;
export const MAX_METHOD_BADGE_LEN = 64;

const SAFE_FQDN_RE =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))+$/;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export const DEFAULT_PAYMENT_IMAGE_HOSTS: readonly string[] = [
  'steambalance.cc',
];

export function matchesHostOrSubdomain(hostname: string, root: string): boolean {
  const h = hostname.toLowerCase();
  const r = root.toLowerCase();
  return h === r || h.endsWith(`.${r}`);
}

/**
 * Validates that a URL is strictly HTTPS without userinfo or custom ports,
 * is not an IP literal or localhost, is bounded in length, and matches an
 * explicitly allowlisted DNS root domain (exact host or subdomain boundary).
 */
export function isAllowedHttpsHostUrl(
  rawUrl: unknown,
  allowedRoots: Iterable<string>,
  maxLen: number = MAX_URL_LEN,
): rawUrl is string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > maxLen) {
    return false;
  }
  if (/[\x00-\x1f\x7f\s]/.test(rawUrl)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  if (parsed.port !== '' && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || IPV4_LITERAL_RE.test(host) || host.includes(':')) {
    return false;
  }
  if (!SAFE_FQDN_RE.test(host)) {
    return false;
  }

  for (const root of allowedRoots) {
    const clean = root.trim().toLowerCase();
    if (clean && SAFE_FQDN_RE.test(clean) && matchesHostOrSubdomain(host, clean)) {
      return true;
    }
  }
  return false;
}

export function resolveAllowedImageRoots(extraOrigins?: readonly string[]): Set<string> {
  const roots = new Set<string>(DEFAULT_PAYMENT_IMAGE_HOSTS);
  for (const candidate of [FRONT_ORIGIN, ...(extraOrigins ?? [])]) {
    if (!candidate) continue;
    try {
      const u = new URL(candidate);
      const host = u.hostname.toLowerCase();
      if (u.protocol === 'https:' && SAFE_FQDN_RE.test(host)) {
        roots.add(host);
      }
    } catch {
      const host = candidate.trim().toLowerCase();
      if (SAFE_FQDN_RE.test(host)) roots.add(host);
    }
  }
  return roots;
}

export function isAllowedPaymentImageUrl(
  rawUrl: unknown,
  extraOrigins?: readonly string[],
): rawUrl is string {
  return isAllowedHttpsHostUrl(rawUrl, resolveAllowedImageRoots(extraOrigins), MAX_URL_LEN);
}

export function isSafeMethodText(val: unknown, maxLen: number): val is string {
  return (
    typeof val === 'string' &&
    val.length > 0 &&
    val.length <= maxLen &&
    !/[\x00-\x1f\x7f]/.test(val)
  );
}

export interface ValidatedPaymentMethod {
  type: string;
  name: string;
  imageUrl: string;
  badge?: string;
}

export function sanitizePaymentMethodEntry(
  raw: unknown,
  extraOrigins?: readonly string[],
): ValidatedPaymentMethod | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as { type?: unknown; name?: unknown; imageUrl?: unknown; badge?: unknown };
  if (!isSafeMethodText(r.type, MAX_METHOD_TYPE_LEN)) return null;
  if (!isSafeMethodText(r.name, MAX_METHOD_NAME_LEN)) return null;
  if (!isAllowedPaymentImageUrl(r.imageUrl, extraOrigins)) return null;
  if (r.badge !== undefined && r.badge !== '' && !isSafeMethodText(r.badge, MAX_METHOD_BADGE_LEN)) {
    return null;
  }
  const m: ValidatedPaymentMethod = {
    type: r.type,
    name: r.name,
    imageUrl: r.imageUrl,
  };
  if (typeof r.badge === 'string' && r.badge.length > 0) m.badge = r.badge;
  return m;
}
