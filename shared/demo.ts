/** The public demo PIN and the sample accounts. Small and import-free so the landing page can show them without loading the server code. */
export const DEMO_PIN = '246810';

export const DEMO_ACCOUNTS = [
  {
    username: 'neema',
    label: 'Collector: Neema',
    note: 'Soko Kuu, sections A and B: the round, prompts and cash',
  },
  {
    username: 'juma',
    label: 'Collector: Juma',
    note: 'Soko Kuu, section C: a second collector in the same market',
  },
  {
    username: 'zawadi',
    label: 'Supervisor: Zawadi',
    note: 'Three markets: dashboard, banking, closing the day',
  },
  {
    username: 'baraka',
    label: 'Revenue officer: Baraka',
    note: 'Exceptions, refunds, waivers, set-up',
  },
  {
    username: 'imani',
    label: 'Finance auditor: Imani',
    note: 'Read-only: dashboard, audit log, books check',
  },
] as const;
