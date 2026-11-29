import type { Db } from './core.ts';

/**
 * Schema, in numbered migrations. The money and register-history tables are append-only: triggers refuse UPDATE
 * and DELETE. Other triggers keep receipt numbers gapless per series, stop a journal line from exceeding its
 * entry, stop a test payment from touching revenue, and allow only one change to a coverage row (releasing it).
 * One fee per stall per day is a partial unique index on `coverage`. Equality of debits and credits is checked when
 * an entry is posted (`journal.ts`) and re-checked by `verifyBooks`.
 */
const APPEND_ONLY = [
  'payments',
  'receipts',
  'journal_entries',
  'journal_lines',
  'audit_log',
  'cash_banking',
  'variances',
  'adjustments',
  'fee_schedules',
  'market_calendar',
  'waivers',
  'exemptions',
  'stall_status_log',
  'credits',
  'periods',
];

const MIGRATION_1 = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE counties (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE markets (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (length(code) = 3 AND code = upper(code)),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  trading_days INTEGER NOT NULL CHECK (trading_days BETWEEN 1 AND 127)
);

CREATE TABLE sections (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  code TEXT NOT NULL CHECK (length(code) = 1 AND code = upper(code)),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  UNIQUE (market_id, code)
);

CREATE TABLE traders (
  id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL CHECK (length(first_name) BETWEEN 1 AND 40),
  phone_masked TEXT NOT NULL DEFAULT '',
  phone_hash TEXT NOT NULL DEFAULT '',
  phone_enc TEXT NOT NULL DEFAULT '',
  erased_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE stalls (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  section_id INTEGER NOT NULL REFERENCES sections(id),
  no TEXT NOT NULL CHECK (no GLOB '[A-Z][0-9]*' AND length(no) BETWEEN 2 AND 4),
  stall_type TEXT NOT NULL CHECK (stall_type IN ('mat','table','stall','kiosk')),
  created_at INTEGER NOT NULL,
  UNIQUE (market_id, no)
);
CREATE INDEX stalls_market ON stalls(market_id);

CREATE TABLE stall_assignments (
  id INTEGER PRIMARY KEY,
  stall_id INTEGER NOT NULL REFERENCES stalls(id),
  trader_id INTEGER NOT NULL REFERENCES traders(id),
  from_date TEXT NOT NULL,
  to_date TEXT
);
CREATE UNIQUE INDEX stall_assignments_current ON stall_assignments(stall_id) WHERE to_date IS NULL;

CREATE TABLE stall_status_log (
  id INTEGER PRIMARY KEY,
  stall_id INTEGER NOT NULL REFERENCES stalls(id),
  from_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','inactive')),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  changed_by INTEGER,
  at INTEGER NOT NULL
);
CREATE INDEX stall_status_stall ON stall_status_log(stall_id, from_date);

CREATE TABLE exemptions (
  id INTEGER PRIMARY KEY,
  stall_id INTEGER NOT NULL REFERENCES stalls(id),
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (to_date >= from_date)
);

CREATE TABLE fee_schedules (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  stall_type TEXT NOT NULL CHECK (stall_type IN ('mat','table','stall','kiosk')),
  effective_from TEXT NOT NULL,
  daily_kes INTEGER NOT NULL CHECK (daily_kes BETWEEN 1 AND 100000),
  weekly_kes INTEGER NOT NULL CHECK (weekly_kes BETWEEN 1 AND 1000000),
  monthly_kes INTEGER NOT NULL CHECK (monthly_kes BETWEEN 1 AND 10000000),
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (market_id, stall_type, effective_from)
);

CREATE TABLE market_calendar (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('holiday','extra')),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 120),
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (market_id, date)
);

CREATE TABLE waivers (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  section_id INTEGER REFERENCES sections(id),
  date TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX waivers_market_date ON waivers(market_id, date);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE CHECK (length(username) BETWEEN 2 AND 40),
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('collector','supervisor','officer','auditor')),
  pin_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL
);
CREATE TABLE user_markets (
  user_id INTEGER NOT NULL REFERENCES users(id),
  market_id INTEGER NOT NULL REFERENCES markets(id),
  PRIMARY KEY (user_id, market_id)
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE login_attempts (
  username TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE idempotency_keys (
  key TEXT NOT NULL,
  scope TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (key, scope)
);
CREATE TABLE rate_limits (
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);

CREATE TABLE rounds (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  collector_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged')),
  acknowledged_at INTEGER,
  summary TEXT NOT NULL DEFAULT '{}',
  UNIQUE (market_id, collector_id, date)
);
CREATE TRIGGER rounds_signed_off_is_final BEFORE UPDATE ON rounds
WHEN OLD.status = 'acknowledged'
BEGIN SELECT RAISE(ABORT, 'a signed-off round is final'); END;
CREATE TRIGGER rounds_no_delete BEFORE DELETE ON rounds BEGIN SELECT RAISE(ABORT, 'rounds are never deleted'); END;

CREATE TABLE payment_requests (
  id TEXT PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  stall_id INTEGER NOT NULL REFERENCES stalls(id),
  kind TEXT NOT NULL CHECK (kind IN ('day','week','month')),
  biz_date TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  provider TEXT NOT NULL CHECK (provider IN ('simulator','gateway','sandbox')),
  idem_key TEXT NOT NULL UNIQUE,
  public_token TEXT,
  collector_id INTEGER REFERENCES users(id),
  gateway_payment_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('creating','pending','succeeded','failed','cancelled','timed_out','needs_review','abandoned')),
  flags TEXT NOT NULL DEFAULT '[]',
  result_desc TEXT NOT NULL DEFAULT '',
  receipt TEXT,
  payment_id INTEGER,
  exception_id INTEGER,
  phone_masked TEXT,
  phone_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_polled_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX payment_requests_stall ON payment_requests(stall_id, status);
CREATE INDEX payment_requests_phone ON payment_requests(phone_hash, created_at);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  stall_id INTEGER NOT NULL REFERENCES stalls(id),
  kind TEXT NOT NULL CHECK (kind IN ('day','week','month')),
  start_date TEXT NOT NULL,
  biz_date TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 1 AND 10000000),
  channel TEXT NOT NULL CHECK (channel IN ('prompt','cash','credit','prompt_test')),
  is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0,1)),
  collector_id INTEGER REFERENCES users(id),
  source_ref TEXT NOT NULL UNIQUE,
  mpesa_receipt TEXT,
  payer_masked TEXT,
  received_at INTEGER NOT NULL,
  recorded_by INTEGER,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  CHECK ((channel = 'prompt_test') = (is_test = 1))
);
CREATE UNIQUE INDEX payments_mpesa_receipt ON payments(mpesa_receipt) WHERE mpesa_receipt IS NOT NULL AND is_test = 0;
CREATE INDEX payments_market_day ON payments(market_id, biz_date);

CREATE TABLE receipts (
  id INTEGER PRIMARY KEY,
  series TEXT NOT NULL CHECK (series GLOB '[A-Z][A-Z][A-Z]' OR series GLOB 'T-[A-Z][A-Z][A-Z]'),
  no INTEGER NOT NULL CHECK (no >= 1),
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  market_id INTEGER NOT NULL REFERENCES markets(id),
  stall_id INTEGER NOT NULL REFERENCES stalls(id),
  kind TEXT NOT NULL CHECK (kind IN ('day','week','month')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  mac TEXT NOT NULL CHECK (length(mac) = 8),
  is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0,1)),
  reissue_of INTEGER REFERENCES receipts(id),
  issued_at INTEGER NOT NULL,
  UNIQUE (series, no)
);
CREATE UNIQUE INDEX receipts_one_original ON receipts(payment_id) WHERE reissue_of IS NULL;
CREATE TRIGGER receipts_gapless BEFORE INSERT ON receipts
BEGIN
  SELECT RAISE(ABORT, 'receipt numbers must be gapless')
  WHERE NEW.no <> COALESCE((SELECT MAX(no) FROM receipts WHERE series = NEW.series), 0) + 1;
  SELECT RAISE(ABORT, 'a receipt needs a recorded payment of the same kind')
  WHERE NOT EXISTS (SELECT 1 FROM payments p WHERE p.id = NEW.payment_id AND p.is_test = NEW.is_test AND p.amount_kes = NEW.amount_kes);
END;

CREATE TABLE coverage (
  id INTEGER PRIMARY KEY,
  stall_id INTEGER NOT NULL REFERENCES stalls(id),
  date TEXT NOT NULL,
  receipt_id INTEGER NOT NULL REFERENCES receipts(id),
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  released_at INTEGER,
  released_by INTEGER,
  release_ref TEXT
);
CREATE UNIQUE INDEX coverage_one_fee_per_stall_day ON coverage(stall_id, date) WHERE released_at IS NULL;
CREATE INDEX coverage_receipt ON coverage(receipt_id);
CREATE TRIGGER coverage_only_release BEFORE UPDATE ON coverage
WHEN OLD.released_at IS NOT NULL OR NEW.stall_id <> OLD.stall_id OR NEW.date <> OLD.date
  OR NEW.receipt_id <> OLD.receipt_id OR NEW.payment_id <> OLD.payment_id OR NEW.released_at IS NULL
BEGIN SELECT RAISE(ABORT, 'coverage can only be released, once'); END;
CREATE TRIGGER coverage_no_delete BEFORE DELETE ON coverage BEGIN SELECT RAISE(ABORT, 'coverage is never deleted'); END;

CREATE TABLE credits (
  id INTEGER PRIMARY KEY,
  stall_id INTEGER NOT NULL REFERENCES stalls(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes <> 0),
  kind TEXT NOT NULL CHECK (kind IN ('add','use')),
  ref TEXT NOT NULL,
  at INTEGER NOT NULL,
  CHECK ((kind = 'add') = (amount_kes > 0))
);
CREATE TRIGGER credits_never_negative AFTER INSERT ON credits
WHEN (SELECT COALESCE(SUM(amount_kes),0) FROM credits WHERE stall_id = NEW.stall_id) < 0
BEGIN SELECT RAISE(ABORT, 'a stall credit cannot go below zero'); END;

CREATE TABLE exceptions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('overpayment','late_after_close','gateway_review','waiver_paid','dispute','stall_flag')),
  market_id INTEGER NOT NULL REFERENCES markets(id),
  stall_id INTEGER REFERENCES stalls(id),
  payment_id INTEGER REFERENCES payments(id),
  receipt_id INTEGER REFERENCES receipts(id),
  source_ref TEXT NOT NULL UNIQUE,
  channel TEXT CHECK (channel IN ('prompt','cash','credit')),
  mpesa_receipt TEXT,
  amount_kes INTEGER NOT NULL DEFAULT 0 CHECK (amount_kes >= 0),
  held INTEGER NOT NULL DEFAULT 0 CHECK (held IN (0,1)),
  collector_id INTEGER REFERENCES users(id),
  period_kind TEXT CHECK (period_kind IN ('day','week','month')),
  biz_date TEXT,
  phone_masked TEXT,
  details TEXT NOT NULL DEFAULT '',
  raised_by INTEGER,
  raised_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolution TEXT NOT NULL DEFAULT '',
  resolution_note TEXT NOT NULL DEFAULT '',
  resolved_by INTEGER,
  resolved_at INTEGER,
  CHECK (held = 0 OR amount_kes > 0)
);
CREATE INDEX exceptions_status ON exceptions(status, market_id);
CREATE TRIGGER exceptions_only_forward BEFORE UPDATE ON exceptions
WHEN OLD.status <> 'open' OR NEW.source_ref <> OLD.source_ref OR NEW.kind <> OLD.kind OR NEW.amount_kes <> OLD.amount_kes OR NEW.held <> OLD.held
BEGIN SELECT RAISE(ABORT, 'an exception is decided once, and its facts are not edited'); END;
CREATE TRIGGER exceptions_no_delete BEFORE DELETE ON exceptions BEGIN SELECT RAISE(ABORT, 'exceptions are never deleted'); END;

CREATE TABLE adjustments (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('refund','refund_held','credit_held','move_stall','apply_held')),
  market_id INTEGER NOT NULL REFERENCES markets(id),
  exception_id INTEGER REFERENCES exceptions(id),
  receipt_id INTEGER REFERENCES receipts(id),
  new_receipt_id INTEGER REFERENCES receipts(id),
  amount_kes INTEGER NOT NULL DEFAULT 0 CHECK (amount_kes >= 0),
  note TEXT NOT NULL CHECK (length(note) BETWEEN 3 AND 300),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE cash_banking (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  collector_id INTEGER NOT NULL REFERENCES users(id),
  for_date TEXT NOT NULL,
  expected_kes INTEGER NOT NULL CHECK (expected_kes > 0),
  banked_kes INTEGER NOT NULL CHECK (banked_kes >= 0),
  variance_kes INTEGER NOT NULL,
  slip_ref TEXT NOT NULL CHECK (slip_ref GLOB '[A-Za-z0-9._-]*' AND length(slip_ref) BETWEEN 3 AND 30),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  recorded_by INTEGER,
  recorded_at INTEGER NOT NULL,
  CHECK (variance_kes = expected_kes - banked_kes),
  CHECK (variance_kes = 0 OR length(reason) >= 3)
);
CREATE UNIQUE INDEX cash_banking_slip ON cash_banking(slip_ref);
CREATE INDEX cash_banking_collector ON cash_banking(collector_id, for_date);

CREATE TABLE variances (
  id INTEGER PRIMARY KEY,
  banking_id INTEGER NOT NULL UNIQUE REFERENCES cash_banking(id),
  market_id INTEGER NOT NULL REFERENCES markets(id),
  collector_id INTEGER NOT NULL REFERENCES users(id),
  for_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('shortage','overage')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  reason TEXT NOT NULL CHECK (length(reason) >= 3),
  at INTEGER NOT NULL
);

CREATE TABLE journal_entries (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  biz_date TEXT NOT NULL,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  collector_id INTEGER REFERENCES users(id),
  channel TEXT CHECK (channel IN ('prompt','cash','credit')),
  kind TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  total_kes INTEGER NOT NULL CHECK (total_kes > 0),
  created_by INTEGER
);
CREATE INDEX journal_market_day ON journal_entries(market_id, biz_date);
CREATE TABLE journal_lines (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  account TEXT NOT NULL CHECK (account IN ('1100','1110','1200','2100','4100','5100','5200')),
  side TEXT NOT NULL CHECK (side IN ('D','C')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0)
);
CREATE INDEX journal_lines_entry ON journal_lines(entry_id);
CREATE TRIGGER journal_lines_within_total AFTER INSERT ON journal_lines
WHEN (SELECT SUM(amount_kes) FROM journal_lines WHERE entry_id = NEW.entry_id AND side = NEW.side)
   > (SELECT total_kes FROM journal_entries WHERE id = NEW.entry_id)
BEGIN SELECT RAISE(ABORT, 'a side of a journal entry cannot exceed its total'); END;

CREATE TABLE periods (
  id INTEGER PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  kind TEXT NOT NULL CHECK (kind IN ('day','month')),
  key TEXT NOT NULL,
  closed_at INTEGER NOT NULL,
  closed_by INTEGER,
  override_note TEXT NOT NULL DEFAULT '',
  snapshot TEXT NOT NULL,
  UNIQUE (market_id, kind, key)
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_id INTEGER,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  request_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX audit_entity ON audit_log(entity, entity_id);
`;

const appendOnlyTriggers = (): string =>
  APPEND_ONLY.map(
    (t) => `
CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`,
  ).join('\n');

/** Bump when the schema changes; the browser demo keeps its saved database only for the same version. */
export const SCHEMA_VERSION = 1;

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;
  if (current >= SCHEMA_VERSION) return;
  db.exec('BEGIN');
  try {
    if (current < 1) {
      db.exec(MIGRATION_1);
      db.exec(appendOnlyTriggers());
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
