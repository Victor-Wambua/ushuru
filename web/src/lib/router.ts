/**
 * Hash routing, so the app works under any sub-path on a static host with no server rules.
 * `#/collect?property=2` -> route "/collect", query {property: "2"}.
 */
export interface Route {
  pattern: string;
  /** Return null to leave the page as it is (for example when the session has just ended and the sign-in page is showing). */
  render: (ctx: RouteContext) => Promise<RenderResult | null> | RenderResult | null;
}
export interface RenderResult {
  title: string;
  node: HTMLElement;
}
export interface RouteContext {
  params: Record<string, string>;
  query: URLSearchParams;
  path: string;
}

const routes: Route[] = [];
let outlet: HTMLElement | null = null;
let beforeEach: ((path: string) => string | null) | null = null;
let afterRender: ((path: string) => void) | null = null;
let token = 0;

export const route = (pattern: string, render: Route['render']): void => {
  routes.push({ pattern, render });
};

export function parseHash(hash = location.hash): { path: string; query: URLSearchParams } {
  const raw = hash.replace(/^#/, '') || '/';
  const [path = '/', qs = ''] = raw.split('?');
  return { path: path.startsWith('/') ? path : `/${path}`, query: new URLSearchParams(qs) };
}

function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i += 1) {
    const seg = a[i] as string;
    const val = b[i] as string;
    if (seg.startsWith(':')) params[seg.slice(1)] = decodeURIComponent(val);
    else if (seg !== val) return null;
  }
  return params;
}

export const go = (path: string): void => {
  location.hash = path;
};

export function start(
  el: HTMLElement,
  opts: {
    guard?: (path: string) => string | null;
    after?: (path: string) => void;
    notFound: () => RenderResult;
  },
): void {
  outlet = el;
  beforeEach = opts.guard ?? null;
  afterRender = opts.after ?? null;
  const run = () => void render(opts.notFound);
  window.addEventListener('hashchange', run);
  run();
}

export const refresh = (): void => {
  window.dispatchEvent(new HashChangeEvent('hashchange'));
};

async function render(notFound: () => RenderResult): Promise<void> {
  if (!outlet) return;
  const mine = ++token;
  const parsed = parseHash();
  const query = parsed.query;
  let path = parsed.path;
  const redirect = beforeEach?.(path);
  if (redirect && redirect !== path) {
    location.replace(`#${redirect}`);
    return;
  }
  let result: RenderResult | null = null;
  let matched = false;
  for (const r of routes) {
    const params = match(r.pattern, path);
    if (params) {
      matched = true;
      result = await r.render({ params, query, path });
      break;
    }
  }
  if (mine !== token) return;
  if (matched && result === null) return;
  result ??= notFound();
  path = parseHash().path;
  outlet.replaceChildren(result.node);
  document.title = `${result.title} · Ushuru`;
  afterRender?.(path);
}
