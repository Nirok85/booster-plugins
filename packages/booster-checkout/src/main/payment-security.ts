import { FRONT_ORIGIN } from '../urls';
import { MAX_URL_LEN, isAllowedHttpsHostUrl } from '../url-allowlist';

export const MAX_PAYMENT_URL_LEN = MAX_URL_LEN;

/**
 * Trusted SteamBalance + Russian/CIS/global payment provider root domains
 * allowed for payment checkout redirects. Subdomains are matched strictly
 * by DNS label boundary (`host === domain || host.endsWith('.' + domain)`).
 */
export const DEFAULT_PAYMENT_PROVIDER_HOSTS: readonly string[] = [
  'steambalance.cc',
  'nspk.ru',
  'sbp.nspk.ru',
  'tbank.ru',
  'tinkoff.ru',
  'sberbank.ru',
  'sberbank.com',
  'sberpay.ru',
  'yookassa.ru',
  'yoomoney.ru',
  'yoomoney.com',
  'alfabank.ru',
  'vtb.ru',
  'gazprombank.ru',
  'psbank.ru',
  'raiffeisen.ru',
  'sovcombank.ru',
  'ozon.ru',
  'paypalych.com',
  'paypalych.net',
  'palych.io',
  'paly.ch',
  'platega.io',
  'wata.pro',
  'foreignpay.io',
  'cloudpayments.ru',
  'robokassa.ru',
  'paymaster.ru',
  'unitpay.ru',
  'freekassa.ru',
  'fk.money',
  'lava.ru',
  'lava.top',
  'crystalpay.io',
  'cryptocloud.plus',
  'aaio.so',
  'heleket.com',
  'payselection.com',
  'life-pay.ru',
  'mandarinpay.com',
  'b2pay.io',
  'best2pay.net',
  'stripe.com',
];

/**
 * Validates that a payment redirect URL uses HTTPS without userinfo or custom
 * ports, is not an IP literal/localhost, and targets either FRONT_ORIGIN's
 * hostname (or subdomain) or an explicitly allowlisted payment provider domain.
 */
export function isAllowedPaymentUrl(
  rawUrl: unknown,
  opts?: { frontOrigin?: string; extraAllowedHosts?: readonly string[] },
): rawUrl is string {
  const allowedRoots = new Set<string>(DEFAULT_PAYMENT_PROVIDER_HOSTS);
  try {
    const frontHost = new URL(opts?.frontOrigin ?? FRONT_ORIGIN).hostname.toLowerCase();
    if (frontHost) allowedRoots.add(frontHost);
  } catch { /* ignore invalid frontOrigin */ }
  for (const extra of opts?.extraAllowedHosts ?? []) {
    const clean = extra.trim().toLowerCase();
    if (clean) allowedRoots.add(clean);
  }
  return isAllowedHttpsHostUrl(rawUrl, allowedRoots, MAX_PAYMENT_URL_LEN);
}

/** Generate a cryptographically random URL-safe hex nonce for operation binding. */
export function randomPaymentNonce(bytes: number = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let hex = '';
  for (const b of buf) hex += b.toString(16).padStart(2, '0');
  return hex;
}
