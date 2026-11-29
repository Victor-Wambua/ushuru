/** Types for the M-Pesa gateway (https://github.com/Victor-Wambua/mpesa-gateway, docs/API.md). Its objects keep its snake_case. */
export const GATEWAY_STATUSES = [
  'pending',
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
  'needs_review',
] as const;
export type GatewayStatus = (typeof GATEWAY_STATUSES)[number];

export interface GatewayPayment {
  id: string;
  reference: string;
  amount: number;
  currency: string;
  phone_masked: string;
  status: GatewayStatus;
  result_code?: number;
  result_desc?: string;
  mpesa_receipt?: string;
  checkout_request_id?: string;
  created_at: string;
  updated_at: string;
  expires_at: string;
  flags: string[];
}

export interface GatewayConfig {
  mode: string;
  currency: string;
  limits: { amount_min: number; amount_max: number; publishable_key_max_amount: number };
  scenarios: string[];
  moves_real_money: boolean | null;
}

export type ProviderId = 'simulator' | 'gateway' | 'sandbox';

export const PROVIDER_LABEL: Record<ProviderId, string> = {
  simulator: 'In-browser simulator',
  gateway: 'Mock M-Pesa gateway',
  sandbox: 'Safaricom sandbox',
};

/** The sandbox key caps a payment at KES 100 and its prompt is real, so every sandbox payment is this flat test amount. */
export const SANDBOX_CHARGE_KES = 1;
/** The mock gateway's public demo key caps one payment at KES 1,000. */
export const MOCK_GATEWAY_CAP_KES = 1_000;

/** Statuses after which nothing more will happen without a person. */
export const SETTLED: readonly GatewayStatus[] = ['succeeded', 'failed', 'cancelled', 'timed_out'];

/** What to tell a person for each gateway flag. */
export const FLAG_COPY: Record<string, string> = {
  late_success: 'A success message arrived after the gateway had already given up waiting.',
  callback_query_mismatch: 'The success message and the follow-up check with M-Pesa disagreed.',
  callback_field_mismatch: 'The success message did not match what was asked for.',
  unverified_success: 'A success message could not be verified.',
  push_outcome_unknown: 'The gateway could not tell whether the prompt reached the phone.',
  no_result_before_deadline: 'No result arrived before the deadline.',
  amount_mismatch: 'The amount or reference on the success did not match this request.',
};

export const describeFlags = (flags: string[]): string[] =>
  flags.map((f) => FLAG_COPY[f]).filter((s): s is string => !!s);

/** Plain next steps for a payment that needs a person. Never "paid": the money is not confirmed. */
export function reviewAdvice(flags: string[]): { why: string; steps: string[] } {
  const check = 'Look for the amount from that phone number in the M-Pesa statement.';
  if (flags.includes('late_success'))
    return {
      why: 'M-Pesa reported success after the gateway had stopped waiting, so nothing was recorded.',
      steps: [
        check,
        'If the money is there, apply it to the right plan from the exceptions queue.',
        'If it is not, dismiss the item and say why.',
      ],
    };
  if (flags.includes('callback_query_mismatch') || flags.includes('unverified_success'))
    return {
      why: 'The first message said the payment succeeded, but the follow-up check with M-Pesa did not agree.',
      steps: [
        check,
        'Apply it only if you can see the money. Do not treat the first message alone as proof.',
      ],
    };
  if (flags.includes('amount_mismatch') || flags.includes('callback_field_mismatch'))
    return {
      why: 'The success did not match the amount or reference that was requested.',
      steps: [
        check,
        'Apply it only if the amount is right for this customer; otherwise dismiss it with a note.',
      ],
    };
  return {
    why: 'The gateway flagged this payment for a person to look at.',
    steps: [check, 'Apply it if the money is there; otherwise dismiss it with a note.'],
  };
}
