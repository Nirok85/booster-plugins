// booster-plugins/packages/booster-checkout/src/main/payment-methods.ts
//
// Fetch + localStorage cache for the dynamic payments endpoint.
// Stale-while-revalidate: cache has no TTL, the IIFE re-fetches on
// every popup show + at bootstrap. All wire-format validation happens
// here so the popup (which subscribes via the payment-methods BC kind)
// never receives malformed data.
//
// URLs come from the plugin's URLS constant (hardcoded per-plugin;
// URL changes require a new plugin release and sha256 bump in manifest).
// `paymentMethodsApi` (full endpoint URL) and `paymentImagesBase`
// are guaranteed present + non-empty by construction — so this module
// reads them without per-call guards.

import type { SbApi } from '@steambalance/booster-framework/api-types';
import { getBoosterHeaders } from './headers';
import { URLS } from '../urls';
import {
  MAX_PAYMENT_METHODS,
  MAX_URL_LEN,
  isAllowedPaymentImageUrl,
  sanitizePaymentMethodEntry,
} from '../url-allowlist';

// Mirror of PaymentMethod in popup-svelte/lib/state.svelte.ts. The
// two files can't share a type via import (separate IIFE bundles —
// see headers.ts), so the shape is duplicated. Bridge.ts BC handler
// validates against the same field set, so a drift here is caught
// at the popup boundary.
export interface PaymentMethod {
  type: string;
  name: string;
  imageUrl: string;
  badge?: string;
}

const CACHE_KEY = 'sb:paymentMethods';
const MAX_CACHE_BYTES = 256 * 1024;
const SAFE_REL_IMAGE_PATH_RE = /^[a-z0-9._-]+(?:\/[a-z0-9._-]+)*$/i;

// Resolve image URL strictly — only HTTPS URLs on allowlisted hosts
// (FRONT_ORIGIN / steambalance.cc subdomains) or safe relative filenames
// resolved against URLS.paymentImagesBase are accepted; http://, //,
// javascript:, data:, traversal segments, and untrusted hosts yield null.
export function buildImageUrl(image: string): string | null {
  if (typeof image !== 'string' || image.length === 0 || image.length > MAX_URL_LEN) {
    return null;
  }
  if (/[\x00-\x1f\x7f\s]/.test(image)) {
    return null;
  }
  if (image.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(image)) {
    return isAllowedPaymentImageUrl(image) ? image : null;
  }
  if (!SAFE_REL_IMAGE_PATH_RE.test(image)) {
    return null;
  }
  if (image.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null;
  }
  const resolved = `${URLS.paymentImagesBase}/${image}`;
  return isAllowedPaymentImageUrl(resolved) ? resolved : null;
}

export function readCache(): PaymentMethod[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw || raw.length > MAX_CACHE_BYTES) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: PaymentMethod[] = [];
    for (const item of parsed) {
      if (out.length >= MAX_PAYMENT_METHODS) break;
      const clean = sanitizePaymentMethodEntry(item);
      if (clean) out.push(clean);
    }
    return out;
  } catch {
    return [];
  }
}

function writeCache(methods: PaymentMethod[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const trimmed = methods.slice(0, MAX_PAYMENT_METHODS);
    const serialized = JSON.stringify(trimmed);
    if (serialized.length > MAX_CACHE_BYTES) return;
    localStorage.setItem(CACHE_KEY, serialized);
  } catch {
    // localStorage quota / disabled — silent failure. Methods remain in
    // memory for this session; next boot will re-fetch.
  }
}

export async function fetchPaymentMethods(sb: SbApi): Promise<PaymentMethod[] | null> {
  // URLS.paymentMethodsApi is guaranteed non-empty by construction
  // (hardcoded in urls.ts; URL changes require a new plugin release).
  try {
    const r = await fetch(URLS.paymentMethodsApi, {
      method: 'GET',
      headers: getBoosterHeaders(sb),   // no Content-Type for GET
    });
    if (!r.ok) {
      return null;
    }
    // Narrow defensively via `unknown` — a `as {...}` cast on r.json() lets
    // a malformed body (e.g. backend returns `null` or an array) slip past
    // the type system silently. Guard each field before reading.
    const body = await r.json() as unknown;
    if (body === null || typeof body !== 'object') return null;
    const obj = body as { success?: unknown; data?: unknown };
    if (obj.success !== true || !Array.isArray(obj.data)) return null;
    const dataArr = obj.data as unknown[];
    const methods: PaymentMethod[] = [];
    for (const raw of dataArr) {
      if (methods.length >= MAX_PAYMENT_METHODS) break;
      if (raw === null || typeof raw !== 'object') continue;
      const r2 = raw as { type?: unknown; name?: unknown; image?: unknown; badge?: unknown };
      if (typeof r2.image !== 'string' || !r2.image) continue;
      const imageUrl = buildImageUrl(r2.image);
      if (!imageUrl) continue;
      const clean = sanitizePaymentMethodEntry({
        type: r2.type,
        name: r2.name,
        imageUrl,
        badge: r2.badge,
      });
      if (clean) methods.push(clean);
    }
    writeCache(methods);
    return methods;
  } catch {
    return null;
  }
}
