import type { GatewayConfig, GatewayPayment, GatewayStatus } from '../../shared/gateway.ts';
import { normalisePhone, maskPhone } from '../../shared/phone.ts';
import type { Clock } from '../../shared/time.ts';
import { GatewayError, type CreatePaymentInput, type Gateway } from './client.ts';

/**
 * A deterministic stand-in for the gateway that runs entirely in the page or in a test: no request
 * leaves the machine. Like the gateway's own mock, the outcome depends only on the scenario and the
 * time elapsed since the payment was created. It exists so the whole payment flow, including its
 * failure paths, can be exercised offline and in CI without ever calling a live gateway.
 */
export const SCENARIOS = [
  'success',
  'insufficient_funds',
  'wrong_pin',
  'cancelled_by_user',
  'timeout_no_callback',
  'duplicate_callback',
  'late_success',
  'callback_then_query_disagree',
] as const;
export type Scenario = (typeof SCENARIOS)[number];

export const SCENARIO_LABEL: Record<Scenario, string> = {
  success: 'The customer approves',
  insufficient_funds: 'Not enough M-Pesa balance',
  wrong_pin: 'Wrong PIN',
  cancelled_by_user: 'The customer cancels',
  timeout_no_callback: 'No answer before the deadline',
  duplicate_callback: 'Approved, with the success message delivered twice',
  late_success: 'Approved too late (after the deadline)',
  callback_then_query_disagree: 'Success message that M-Pesa does not confirm',
};

const DEADLINE_MS = 90_000;
const RESULT_AFTER_MS = 4_000;
const LATE_AFTER_MS = 105_000;

interface Stored {
  id: string;
  reference: string;
  amount: number;
  phoneMasked: string;
  scenario: Scenario;
  createdAt: number;
  bodyHash: string;
}

export interface SimulatorState {
  payments: Stored[];
  keys: Record<string, string>;
}

export interface SimulatorOptions {
  now: Clock;
  /** The per-payment cap, to mimic a key with a limit. Default: none below the gateway maximum. */
  cap?: number;
  state?: SimulatorState;
  onChange?: (state: SimulatorState) => void;
}

const hash = (s: string): string => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
};

export function createSimulator(opts: SimulatorOptions): Gateway & { state(): SimulatorState } {
  const payments = new Map<string, Stored>((opts.state?.payments ?? []).map((p) => [p.id, p]));
  const keys = new Map<string, string>(Object.entries(opts.state?.keys ?? {}));
  let counter = payments.size;

  const state = (): SimulatorState => ({
    payments: [...payments.values()],
    keys: Object.fromEntries(keys),
  });
  const changed = () => opts.onChange?.(state());

  const view = (p: Stored): GatewayPayment => {
    const t = opts.now() - p.createdAt;
    let status: GatewayStatus = 'pending';
    let flags: string[] = [];
    let code: number | undefined;
    let desc: string | undefined;
    let receipt: string | undefined;
    switch (p.scenario) {
      case 'success':
      case 'duplicate_callback':
        if (t >= RESULT_AFTER_MS) {
          status = 'succeeded';
          code = 0;
          desc = 'The service request is processed successfully.';
          receipt = `SIM${hash(p.id).slice(0, 7).toUpperCase()}`;
        }
        break;
      case 'insufficient_funds':
        if (t >= RESULT_AFTER_MS)
          [status, code, desc] = ['failed', 1, 'The balance is insufficient.'];
        break;
      case 'wrong_pin':
        if (t >= RESULT_AFTER_MS)
          [status, code, desc] = ['failed', 2001, 'The PIN was not accepted.'];
        break;
      case 'cancelled_by_user':
        if (t >= RESULT_AFTER_MS)
          [status, code, desc] = ['cancelled', 1032, 'Request cancelled by user.'];
        break;
      case 'timeout_no_callback':
        if (t >= DEADLINE_MS)
          [status, code, desc] = ['timed_out', 1037, 'No response from the user.'];
        break;
      case 'late_success':
        if (t >= LATE_AFTER_MS) [status, flags] = ['needs_review', ['late_success']];
        else if (t >= DEADLINE_MS)
          [status, code, desc] = ['timed_out', 1037, 'No response from the user.'];
        break;
      case 'callback_then_query_disagree':
        if (t >= RESULT_AFTER_MS) [status, flags] = ['needs_review', ['callback_query_mismatch']];
        break;
    }
    const iso = (ms: number) => new Date(ms).toISOString();
    return {
      id: p.id,
      reference: p.reference,
      amount: p.amount,
      currency: 'KES',
      phone_masked: p.phoneMasked,
      status,
      ...(code === undefined ? {} : { result_code: code }),
      ...(desc ? { result_desc: desc } : {}),
      ...(receipt ? { mpesa_receipt: receipt } : {}),
      created_at: iso(p.createdAt),
      updated_at: iso(opts.now()),
      expires_at: iso(p.createdAt + DEADLINE_MS),
      flags,
    };
  };

  return {
    state,
    async config(): Promise<GatewayConfig> {
      return {
        mode: 'simulator',
        currency: 'KES',
        limits: {
          amount_min: 1,
          amount_max: 150_000,
          publishable_key_max_amount: opts.cap ?? 150_000,
        },
        scenarios: [...SCENARIOS],
        moves_real_money: false,
      };
    },
    async createPayment(input: CreatePaymentInput, idempotencyKey: string) {
      if (!/^[\x21-\x7e]{8,128}$/.test(idempotencyKey))
        throw new GatewayError(400, 'validation_error', 'The idempotency key is not valid.');
      const phone = normalisePhone(input.phone);
      if (!phone)
        throw new GatewayError(
          422,
          'validation_error',
          'The phone number is not a Kenyan mobile number.',
          'phone',
        );
      if (!Number.isInteger(input.amount) || input.amount < 1)
        throw new GatewayError(
          422,
          'validation_error',
          'The amount must be whole shillings.',
          'amount',
        );
      if (opts.cap !== undefined && input.amount > opts.cap)
        throw new GatewayError(
          422,
          'amount_exceeds_key_cap',
          `The most one payment can be is KES ${opts.cap}.`,
          'amount',
        );
      if (!/^[A-Za-z0-9._:-]{1,64}$/.test(input.reference))
        throw new GatewayError(422, 'validation_error', 'The reference is not valid.', 'reference');
      const scenario = (input.scenario ?? 'success') as Scenario;
      if (!SCENARIOS.includes(scenario))
        throw new GatewayError(422, 'validation_error', 'Unknown scenario.', 'scenario');
      const bodyHash = hash(
        JSON.stringify([input.amount, phone, input.reference, input.description ?? '', scenario]),
      );
      const seen = keys.get(idempotencyKey);
      if (seen) {
        const prior = [...payments.values()].find((p) => p.id === seen.split(':')[0]);
        if (prior && seen.split(':')[1] === bodyHash)
          return { payment: view(prior), replayed: true };
        throw new GatewayError(
          409,
          'idempotency_conflict',
          'That idempotency key was used with a different request.',
        );
      }
      for (const p of payments.values()) {
        if (p.reference === input.reference && view(p).status === 'pending') {
          throw new GatewayError(
            409,
            'reference_pending',
            'A payment for this reference is still in flight.',
          );
        }
      }
      counter += 1;
      const id = `pay_sim${String(counter).padStart(4, '0')}${hash(`${idempotencyKey}${counter}`)}`;
      const stored: Stored = {
        id,
        reference: input.reference,
        amount: input.amount,
        phoneMasked: maskPhone(phone),
        scenario,
        createdAt: opts.now(),
        bodyHash,
      };
      payments.set(id, stored);
      keys.set(idempotencyKey, `${id}:${bodyHash}`);
      changed();
      return { payment: view(stored), replayed: false };
    },
    async getPayment(id: string) {
      const p = payments.get(id);
      if (!p) throw new GatewayError(404, 'not_found', 'No such payment.');
      return view(p);
    },
  };
}
