import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { PluginContext, SbApi } from '@steambalance/booster-framework/api-types';
import { installMain } from '../src/main/install';

let origWindow: unknown;
let origDocument: unknown;
let origPopupHtml: unknown;
let origHeaderIcon: unknown;

beforeEach(() => {
  origWindow = globalThis.window;
  origDocument = globalThis.document;
  origPopupHtml = (globalThis as Record<string, unknown>)['__SB_POPUP_HTML__'];
  origHeaderIcon = (globalThis as Record<string, unknown>)['__SB_HEADER_ICON_SVG__'];

  const win = new Window({ url: 'https://steamloopback.host/index.html' });
  (globalThis as unknown as { window: unknown }).window = win;
  globalThis.document = win.document as unknown as Document;
  (globalThis as Record<string, unknown>)['__SB_POPUP_HTML__'] = '<html><body>popup</body></html>';
  (globalThis as Record<string, unknown>)['__SB_HEADER_ICON_SVG__'] = '<svg></svg>';
  (globalThis as Record<string, unknown>).fetch = async () =>
    new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
});

afterEach(() => {
  (globalThis as unknown as { window: unknown }).window = origWindow;
  globalThis.document = origDocument as Document;
  (globalThis as Record<string, unknown>)['__SB_POPUP_HTML__'] = origPopupHtml;
  (globalThis as Record<string, unknown>)['__SB_HEADER_ICON_SVG__'] = origHeaderIcon;
});

function createInstallHarness(opts: {
  nextRedirectUrl?: () => string;
  userEmail?: string;
} = {}) {
  const popupOutbox: Array<Record<string, unknown>> = [];
  const externalWindows: Array<{ id: string; url: string; setUrls: string[] }> = [];
  const fetchCalls: Array<{ url: string; body: string }> = [];
  const configStore = new Map<string, unknown>();
  const popupListeners = new Map<string, Set<(d?: unknown) => void>>();

  const firePopup = (event: string, data?: unknown) => {
    for (const cb of popupListeners.get(event) ?? []) cb(data);
  };

  const sb = {
    version: '1.0.0',
    lifecycle: { ready: async () => {} },
    bus: {
      subscribe: () => () => {},
      publish: () => {},
    },
    configs: {
      read: async (k: string) => configStore.get(k),
      write: async (k: string, v: unknown) => { configStore.set(k, v); },
    },
    net: {
      fetch: async (url: string, init?: { body?: string }) => {
        fetchCalls.push({ url, body: String(init?.body ?? '') });
        const redirectUrl = opts.nextRedirectUrl ? opts.nextRedirectUrl() : 'https://yookassa.ru/checkout/123';
        return {
          ok: true,
          status: 200,
          headers: {},
          text: async () => '',
          json: async () => ({
            success: true,
            data: {
              redirectUrl,
              uid: 'a5273b1e-87b4-435f-95ed-e85995b8951d',
            },
          }),
        };
      },
    },
    steam: {
      getCurrentUser: () => ({
        accountName: 'testbuyer',
        currency: 'RUB',
        balance: 100,
        email: async () => opts.userEmail ?? 'buyer@example.com',
      }),
      onUserChange: () => () => {},
      getStoreCountry: async () => 'RU',
    },
    keys: {
      activate: async () => ({ ok: true }),
    },
    ui: {
      addMenuItem: async () => ({ remove: () => {} }),
      addHeaderButton: () => ({ remove: () => {}, setLabel: () => {} }),
      attachPopup: async () => ({
        width: 378,
        height: 322,
        isVisible: () => true,
        show: () => {},
        hide: () => {},
        toggle: () => {},
        postMessage: (msg: unknown) => { popupOutbox.push(msg as Record<string, unknown>); },
        on: (ev: string, cb: (d?: unknown) => void) => {
          const s = popupListeners.get(ev) ?? new Set();
          s.add(cb);
          popupListeners.set(ev, s);
          return () => s.delete(cb);
        },
      }),
      openWindow: async () => ({
        close: () => {},
        bringToFront: () => {},
        on: () => () => {},
        postMessage: () => {},
      }),
      openExternalWindow: async (wopts: { id: string; url: string }) => {
        const entry = { id: wopts.id, url: wopts.url, setUrls: [] as string[] };
        externalWindows.push(entry);
        return {
          close: () => {},
          bringToFront: () => {},
          setUrl: (u: string) => { entry.setUrls.push(u); },
          on: () => () => {},
        };
      },
    },
  } as unknown as SbApi;

  const ctx = {
    pluginId: 'booster-checkout',
    sb,
    configs: sb.configs,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  } as unknown as PluginContext;

  return { ctx, popupOutbox, externalWindows, fetchCalls, configStore, firePopup };
}

describe('booster-checkout payment submission & token security (R-02)', () => {
  test('ignores raw popup navigate, requires sessionToken + single-use opToken, validates redirectUrl host', async () => {
    let nextUrl = 'https://yookassa.ru/checkout/order-1';
    const h = createInstallHarness({ nextRedirectUrl: () => nextUrl });
    const cleanup = await installMain(h.ctx);

    try {
      const initMsg = h.popupOutbox.find((m) => m['kind'] === 'init');
      expect(initMsg?.['supportsMainPay']).toBe(true);
      const sessionToken = String(initMsg?.['sessionToken'] ?? '');
      expect(sessionToken.length).toBeGreaterThanOrEqual(16);

      // 1. Raw popup 'navigate' message must NEVER open external window
      h.firePopup('message', {
        kind: 'navigate',
        url: 'https://yookassa.ru/checkout/spoofed',
        uid: 'a5273b1e-87b4-435f-95ed-e85995b8951d',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(h.externalWindows).toHaveLength(0);
      expect(h.fetchCalls).toHaveLength(0);

      // 2. Show popup -> issues fresh opToken
      h.firePopup('show');
      const shownMsg = [...h.popupOutbox].reverse().find((m) => m['kind'] === 'shown');
      const opToken = String(shownMsg?.['opToken'] ?? '');
      expect(opToken.length).toBeGreaterThanOrEqual(16);

      // 3. Wrong sessionToken rejected without calling backend
      h.firePopup('message', {
        kind: 'pay-submit',
        sessionToken: 'wrong-session',
        opToken,
        amount: 500,
        payment: 'paypalych-sbp',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(h.fetchCalls).toHaveLength(0);

      // 4. Valid pay-submit triggers trusted Main fetch + opens allowed payment URL + acks ok:true
      h.firePopup('message', {
        kind: 'pay-submit',
        sessionToken,
        opToken,
        amount: 500,
        payment: 'paypalych-sbp',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(h.fetchCalls).toHaveLength(1);
      expect(h.externalWindows).toHaveLength(1);
      expect(h.externalWindows[0]?.url).toBe('https://yookassa.ru/checkout/order-1');
      expect(h.popupOutbox.some((m) => m['kind'] === 'pay-result' && m['opToken'] === opToken && m['ok'] === true)).toBe(true);

      // 5. Replaying same single-use opToken is rejected
      h.firePopup('message', {
        kind: 'pay-submit',
        sessionToken,
        opToken,
        amount: 500,
        payment: 'paypalych-sbp',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(h.fetchCalls).toHaveLength(1);

      // 6. Fresh opToken where backend returns untrusted redirectUrl must fail without navigating
      nextUrl = 'https://evil.example/phish';
      h.firePopup('show');
      const opToken2 = String([...h.popupOutbox].reverse().find((m) => m['kind'] === 'shown')?.['opToken'] ?? '');
      h.firePopup('message', {
        kind: 'pay-submit',
        sessionToken,
        opToken: opToken2,
        amount: 500,
        payment: 'paypalych-sbp',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(h.fetchCalls).toHaveLength(2);
      expect(h.externalWindows).toHaveLength(1);
      expect(h.externalWindows[0]?.setUrls).toHaveLength(0);
      expect(h.popupOutbox.some((m) => m['kind'] === 'pay-result' && m['opToken'] === opToken2 && m['ok'] === false)).toBe(true);
    } finally {
      cleanup();
    }
  });
});
