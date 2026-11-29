/**
 * The one place this app talks to the M-Pesa gateway. Everything else depends on the `Gateway`
 * interface, so tests and the offline demo swap in the simulator. It uses only `fetch`.
 *
 * A static browser app cannot keep a secret. The key in the demo is the gateway's publishable demo
 * key, public by design: it can only create capped sandbox payments and read them. A deployment with
 * a real server would hold a secret key on that server and nowhere else.
 */
import type { GatewayConfig, GatewayPayment } from '../../shared/gateway.ts';

export interface CreatePaymentInput {
  amount: number;
  /** Any form the gateway accepts; Ushuru sends 2547XXXXXXXX. */
  phone: string;
  /** Ushuru's short request id (letters and digits, 12 at most). */
  reference: string;
  description?: string;
  /** Mock modes only. */
  scenario?: string;
}

export interface Gateway {
  config(): Promise<GatewayConfig>;
  /** A repeat of the same key and body returns the same payment with `replayed: true`. */
  createPayment(
    input: CreatePaymentInput,
    idempotencyKey: string,
  ): Promise<{ payment: GatewayPayment; replayed: boolean }>;
  getPayment(id: string): Promise<GatewayPayment>;
}

/** Something went wrong talking to the gateway. `status` is 0 when no answer arrived at all. */
export class GatewayError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly field?: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
  /** No answer: the payment may or may not exist. Retry with the same idempotency key. */
  get unknownOutcome(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

export interface GatewaySettings {
  baseUrl: string;
  key: string;
}

export const DEFAULT_TIMEOUT_MS = 12_000;

export function createHttpGateway(
  settings: GatewaySettings,
  fetchImpl: () => typeof fetch = () => globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Gateway {
  const base = settings.baseUrl.replace(/\/+$/, '');

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    opts: { body?: unknown; headers?: Record<string, string>; auth?: boolean } = {},
  ): Promise<{ data: T; status: number }> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl()(`${base}${path}`, {
        method,
        signal: ctl.signal,
        headers: {
          Accept: 'application/json',
          ...(opts.auth === false ? {} : { Authorization: `Bearer ${settings.key}` }),
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch (e) {
      const aborted = e instanceof Error && e.name === 'AbortError';
      throw new GatewayError(
        0,
        aborted ? 'gateway_timeout' : 'gateway_unreachable',
        aborted
          ? 'The payment gateway took too long to answer.'
          : 'The payment gateway could not be reached.',
      );
    } finally {
      clearTimeout(timer);
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string; field?: string } } | null)
        ?.error;
      const retry = Number(res.headers.get('Retry-After'));
      throw new GatewayError(
        res.status,
        err?.code ?? 'gateway_error',
        err?.message ?? `The payment gateway answered ${res.status}.`,
        err?.field,
        Number.isFinite(retry) && retry > 0 ? retry : undefined,
      );
    }
    const data = (json as { data?: T } | null)?.data;
    if (data === undefined || data === null)
      throw new GatewayError(
        res.status,
        'gateway_bad_response',
        'The gateway sent an empty answer.',
      );
    return { data, status: res.status };
  }

  return {
    config: async () => (await call<GatewayConfig>('GET', '/v1/config', { auth: false })).data,
    createPayment: async (input, idempotencyKey) => {
      const { data, status } = await call<GatewayPayment>('POST', '/v1/payments', {
        body: input,
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      return { payment: data, replayed: status === 200 };
    },
    getPayment: async (id) =>
      (await call<GatewayPayment>('GET', `/v1/payments/${encodeURIComponent(id)}`)).data,
  };
}
