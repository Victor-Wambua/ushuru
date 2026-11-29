/** The page's one way of talking to the server: `fetch('/api/...')`, which the runtime answers in the page. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

let csrf = '';

/**
 * A random id for this browser, sent with public requests so the pay and verify pages can limit one device. A
 * deployment would limit by the connecting address instead; this is only the demo's stand-in.
 */
const clientId = (): string => {
  try {
    const have = localStorage.getItem('ushuru:client');
    if (have) return have;
    const fresh = crypto.randomUUID();
    localStorage.setItem('ushuru:client', fresh);
    return fresh;
  } catch {
    return 'anonymous';
  }
};
let onSessionEnded: (reason: 'locked' | 'signed_out') => void = () => undefined;

export const setCsrf = (token: string): void => {
  csrf = token;
};
export const onSessionEnd = (fn: (reason: 'locked' | 'signed_out') => void): void => {
  onSessionEnded = fn;
};

export const newKey = (): string => `ush-${crypto.randomUUID()}`;

interface Envelope<T> {
  data?: T;
  error?: { code: string; message: string; field?: string };
}

async function request<T>(method: string, path: string, body?: unknown, key?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        Accept: 'application/json',
        'X-Client-Id': clientId(),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(method !== 'GET' && csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ApiError(
      0,
      'network',
      'The page could not reach its data. Check that you are still online and try again.',
    );
  }
  let json: Envelope<T> | null = null;
  try {
    json = (await res.json()) as Envelope<T>;
  } catch {
    /* no body */
  }
  if (!res.ok || !json || json.data === undefined) {
    const e = json?.error;
    const retry = Number(res.headers.get('Retry-After'));
    if (res.status === 401 && path !== '/api/auth/login') {
      onSessionEnded(e?.code === 'session_locked' ? 'locked' : 'signed_out');
    }
    throw new ApiError(
      res.status,
      e?.code ?? 'error',
      e?.message ?? 'Something went wrong. Nothing was changed.',
      e?.field,
      Number.isFinite(retry) && retry > 0 ? retry : undefined,
    );
  }
  return json.data;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown, key?: string) =>
    request<T>('POST', path, body, key ?? newKey()),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
};

/**
 * One idempotency key per distinct submission. The same body reuses its key (so a retry after a lost
 * answer cannot create twice); an edited body gets a new one.
 */
export function keyFor(slot: Map<string, string>, name: string, body: unknown): string {
  const marker = `${name}:${JSON.stringify(body)}`;
  const existing = slot.get(marker);
  if (existing) return existing;
  const key = newKey();
  slot.clear();
  slot.set(marker, key);
  return key;
}
