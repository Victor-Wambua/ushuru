/**
 * The chart of accounts: seven accounts are all the journal needs. Cash a collector holds and money in the
 * county's M-Pesa account are assets until banked or settled; money that has been received but is not yet a
 * fee (an overpayment, a late success) sits in a liability until an officer decides.
 */
export const ACCOUNT_NAME = {
  '1100': 'Cash held by collectors',
  '1110': 'M-Pesa collections',
  '1200': 'Bank',
  '2100': 'Held for decision (overpayments)',
  '4100': 'Stall fees',
  '5100': 'Refunds',
  '5200': 'Cash variance',
} as const;
export type AccountId = keyof typeof ACCOUNT_NAME;
