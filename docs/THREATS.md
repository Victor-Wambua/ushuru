# Threat model (STRIDE-lite)

Scope: the app as a real deployment would run it (server code, SQLite, gateway) and as the demo runs it (the same code
in the page). The demo holds no secrets and no real money; where it differs it says so.

## Assets

1. The money record: payments, receipts, coverage, journal, banking and variances.
2. The receipt signing key (receipts are only as trustworthy as this).
3. Trader data: first name, encrypted and masked phone.
4. Staff credentials and sessions.
5. Gateway access (a secret key in a real deployment; the public demo key in the demo).

## Actors

Trader; collector; supervisor; revenue officer; auditor; an outsider with a link; a curious trader with DevTools; a
dishonest insider (a collector under-reporting, a supervisor editing a slip); the gateway or network misbehaving.

## Abuse cases and mitigations

| #   | Abuse                                                                     | Mitigation                                                                                                                                                                                                                                                                     | Proof                                               |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| T1  | **Replayed callback / duplicate success** credits twice                   | Recording is keyed by gateway payment id (`UNIQUE source_ref`) and by M-Pesa receipt; polling is idempotent                                                                                                                                                                    | `tests/payRequests.test.ts`, `tests/charge.test.ts` |
| T2  | **Double submit** (double tap, retry after timeout)                       | `Idempotency-Key` on every create; the request row is committed before the gateway call; one request in flight per stall                                                                                                                                                       | `tests/http.test.ts`, `tests/payRequests.test.ts`   |
| T3  | **Race on one stall** (two collectors, or cash while a prompt is pending) | `BEGIN IMMEDIATE`; partial unique index on `coverage(stall_id, date)`; the loser is refused and names the receipt                                                                                                                                                              | `tests/http.test.ts` (race tests)                   |
| T4  | **Tampered amount**                                                       | The client sends ids only; the server looks the fee up; unknown fields are refused; the gateway amount and reference must match the request                                                                                                                                    | `tests/http.test.ts`, `tests/payRequests.test.ts`   |
| T5  | **Forged or guessed receipt codes**                                       | 40-bit HMAC over every field of the receipt; constant-time compare; identical answer for "unknown" and "wrong signature"; per-client limit on misses                                                                                                                           | `tests/receipts.test.ts`, `tests/http.test.ts`      |
| T6  | **Enumeration** of stalls, receipts, payments                             | Public quote shows a first initial only; public poll needs a random token (same 404 for a wrong id or token); verify answers carry no personal data                                                                                                                            | `tests/http.test.ts`                                |
| T7  | **Rate-limit evasion**                                                    | Sign-in lockout with back-off; per-client limits on public routes; per-phone cap on prompts (so the page cannot pester a number). In the demo the client key is a self-made id, so a determined visitor can rotate it: the real limit is the 40-bit signature, not the counter | `tests/http.test.ts`, `tests/payRequests.test.ts`   |
| T8  | **Insider: collector under-reports cash**                                 | Cash is listed against the collector and day until banked; a shortfall must be recorded as a variance with a reason; nothing is edited                                                                                                                                         | `tests/ledger.test.ts`                              |
| T9  | **Insider: supervisor or officer edits a receipt or the journal**         | Append-only tables by trigger; refunds and moves are adjustments with a note; every decision is in the audit log with actor and role                                                                                                                                           | `tests/charge.test.ts`, `tests/exceptions.test.ts`  |
| T10 | **Collector reaches another market**                                      | `assertMarket` on every market-scoped call, server side                                                                                                                                                                                                                        | `tests/http.test.ts`                                |
| T11 | **Paid on a callback alone**                                              | Only the gateway's own `succeeded` payment records a fee; late or unconfirmed success goes to the exceptions queue                                                                                                                                                             | `tests/payRequests.test.ts`                         |
| T12 | **Late money after the day is closed**                                    | A closed day takes no new fee; the money is held (Dr cash or M-Pesa, Cr held for decision) for an officer                                                                                                                                                                      | `tests/closing.test.ts`                             |
| T13 | **Stored XSS** via a name or note                                         | No `innerHTML` (lint rule); text nodes only; CSP with no inline script                                                                                                                                                                                                         | `eslint.config.js`, `e2e/security.spec.ts`          |
| T14 | **CSRF** on state change                                                  | Same-origin check, per-session token header, `SameSite=Strict` cookie                                                                                                                                                                                                          | `tests/http.test.ts`                                |
| T15 | **Shared phone left signed in**                                           | Idle lock after 15 minutes, 12-hour maximum, sign-out deletes the server session                                                                                                                                                                                               | `tests/http.test.ts`                                |
| T16 | **Wrong or back-dated clock on a phone**                                  | The server dates by its own clock; an offline entry carries its time but is refused if over 48 hours old and clamped if in the future                                                                                                                                          | `tests/http.test.ts`                                |
| T17 | **A real prompt sent to a stranger** (sandbox)                            | Opt-in behind an acknowledgement that is never stored, flat KES 1, no phone prefill; the hosts are blocked in CI                                                                                                                                                               | `tests/payRequests.test.ts`, `e2e/fixtures.ts`      |
| T18 | **Personal data kept too long or exposed**                                | Phone encrypted (AES-GCM) and masked everywhere it is returned; an officer can remove a trader's data while keeping the money record                                                                                                                                           | `tests/http.test.ts`, `tests/seed.test.ts`          |

## Residual risk

- **The demo's keys live in the browser.** The receipt signing key and the phone encryption key are derived from a
  random secret stored in the visitor's own IndexedDB. "Unforgeable" therefore means unforgeable without that key; in
  the demo the visitor holds it. A deployment keeps the secret in the host's secrets.
- **Cash cannot be proven by software.** The app makes a shortfall visible and attributable; it cannot show that the
  cash entered is the cash taken.
- **A collector can take cash and not record it.** The paid/unpaid list is the control: an unrecorded stall stays
  unpaid and shows in the supervisor's unpaid list.
- **Receipt codes are bearer proof.** Anyone with a code can show it. That is intended; it carries no personal data.
- **Not verified:** a penetration test; screen-reader behaviour; physical devices.

## ASVS Level 1 items relevant here

| Area                  | Item                                                           | Where it is proved                                |
| --------------------- | -------------------------------------------------------------- | ------------------------------------------------- |
| V2 Authentication     | Slow salted hash (PBKDF2-SHA-256, 600,000 iterations)          | `server/lib/crypto.ts`, `tests/http.test.ts`      |
| V2                    | Lockout and back-off on repeated failure                       | `tests/http.test.ts`                              |
| V3 Session            | Random token, hashed at rest, idle and absolute expiry, logout | `server/auth.ts`, `tests/http.test.ts`            |
| V3                    | Cookie flags HttpOnly, Secure, SameSite=Strict                 | `tests/http.test.ts`                              |
| V4 Access control     | Role and market checks on the server for every action          | `tests/http.test.ts` (role matrix)                |
| V5 Validation         | Allow-listed fields, typed validators, size limit              | `tests/http.test.ts`                              |
| V5                    | Output encoding: text nodes only                               | `eslint.config.js`                                |
| V7 Errors and logging | No stack traces to users; audit log of every state change      | `tests/http.test.ts`, `tests/exceptions.test.ts`  |
| V8 Data protection    | Minimal personal data, masked and encrypted phone              | `tests/payRequests.test.ts`, `tests/http.test.ts` |
| V9 Communications     | Security headers, HSTS, strict CSP                             | `docs/evidence/headers.txt`                       |
| V13 API               | Idempotency keys, CSRF token, same-origin check                | `tests/http.test.ts`                              |
| V14 Configuration     | Secret scan in CI, no secrets in the repository, audit         | `scripts/secret-scan.mjs`, CI                     |
