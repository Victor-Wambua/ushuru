/**
 * Answers the page's own `fetch('/api/...')` calls by handing them straight to the server's Hono app,
 * in the page. No request leaves the browser. Requests to any other origin (the M-Pesa gateways) go
 * to the real `fetch`.
 */
import type { CookieJar } from './cookies.ts';

interface Fetchable {
  fetch: (request: Request) => Response | Promise<Response>;
}

const SET_COOKIE = Symbol('set-cookie');

/**
 * Browsers strip Set-Cookie from `new Response(...)` headers (a forbidden response header), and the
 * server builds its responses that way. This subclass keeps a copy so the page can read it.
 */
export function installResponseCookieCapture(): void {
  const Native = globalThis.Response;
  if ((Native as unknown as Record<symbol, unknown>)[SET_COOKIE]) return;
  class CapturingResponse extends Native {
    static [SET_COOKIE] = true;
    captured: string[] = [];
    constructor(body?: BodyInit | null, init?: ResponseInit) {
      super(body, init);
      const h = init?.headers;
      if (init instanceof CapturingResponse) this.captured = [...init.captured];
      else if (h instanceof Headers) this.captured = h.getSetCookie();
      else if (Array.isArray(h)) {
        this.captured = h
          .filter(([k]) => k?.toLowerCase() === 'set-cookie')
          .map(([, v]) => v ?? '');
      } else if (h) {
        const rec = h as Record<string, string>;
        const key = Object.keys(rec).find((k) => k.toLowerCase() === 'set-cookie');
        if (key) this.captured = [rec[key] as string];
      }
    }
  }
  globalThis.Response = CapturingResponse as typeof Response;
}

export interface ApiFetchOptions {
  app: Fetchable;
  jar: CookieJar;
  realFetch: typeof fetch;
  /** Called after a request that may have changed data. A returned promise is awaited before the response is handed back, so a write is durable before it is acknowledged. */
  onWrite?: (path: string, method: string) => void | Promise<void>;
  origin?: string;
}

export function makeApiFetch({
  app,
  jar,
  realFetch,
  onWrite,
  origin = globalThis.location?.origin ?? 'http://ushuru.local',
}: ApiFetchOptions): typeof fetch {
  return async (input, init) => {
    const url = new URL(
      typeof input === 'string' || input instanceof URL ? input : input.url,
      origin,
    );
    if (url.origin !== origin || !url.pathname.startsWith('/api/')) return realFetch(input, init);

    const incoming = new Request(url, init);
    const headers = new Headers(incoming.headers);
    const cookie = jar.header();
    if (cookie) headers.set('Cookie', cookie);
    const hasBody = !['GET', 'HEAD'].includes(incoming.method);
    const request = new Request(`http://ushuru.local${url.pathname}${url.search}`, {
      method: incoming.method,
      body: hasBody ? await incoming.text() : undefined,
    });
    // `new Request` drops Cookie in browsers (a forbidden request header); the app reads it from here.
    Object.defineProperty(request, 'headers', { value: headers });

    const response = await app.fetch(request);
    const captured = (response as Response & { captured?: string[] }).captured ?? [];
    const fromHeaders = response.headers.getSetCookie?.() ?? [];
    jar.store(captured.length ? captured : fromHeaders);
    if (
      request.method !== 'GET' ||
      url.pathname.startsWith('/api/pay/requests/') ||
      url.pathname.startsWith('/api/public/pay/')
    )
      await onWrite?.(url.pathname, request.method);
    return response;
  };
}
