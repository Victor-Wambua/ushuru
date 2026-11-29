# Decisions

Short records: context, options, decision, consequences.

## ADR 1. Real server code running in the browser (Pattern A)

**Context.** The demo must work with no hosting and no shared state, and a reviewer should read the code a deployment
would run. **Options.** A mock API in the front end; a Worker with D1; the real Hono app and SQL schema with SQLite as
WebAssembly in the page. **Decision.** The third. Domain, routes and schema are plain TypeScript with no Node import;
`fetch('/api/*')` is answered by the app inside the page; the database file is kept in IndexedDB.
**Consequences.** Every rule is enforced by code a Node server would also run, and the tests run against real SQLite
twice (Node's `node:sqlite` and `sql.js`). State is per visitor, so a Reset control is mandatory. The database engine
is a lazily loaded chunk (see ADR 11).

## ADR 2. Money is whole shillings; the fee is a lookup

**Decision.** Every amount is an integer shilling (cap KES 10,000,000). The collector never sends an amount: the
server looks the fee up from the effective-dated schedule for the stall type and the day. **Consequences.** "The
collector cannot change the amount" is true by construction, and a test sends an `amountKes` and expects a 400.

## ADR 3. One fee per stall per day is a database constraint

**Context.** The brief's central rule. **Options.** Check in code only; a unique key on (stall, day); a coverage
table with a partial unique index. **Decision.** A `coverage` row per stall per covered market day, with a partial
unique index `WHERE released_at IS NULL`. A daily fee covers one day; a pass covers a row per market day.
**Consequences.** A pass, a daily fee and a credit all compete for the same rows, so overlaps are impossible, not
merely checked. A refund releases rows (the only allowed update), so the day can be paid again.

## ADR 4. Passes start on the day bought and are not pro-rated

A weekly pass covers market days from today to Sunday; a monthly pass to month end; the price is the schedule price
whatever day it is bought, and a pass that would cover one market day is refused in favour of the daily fee. The
quote shows how many market days each option covers so the trader can see the trade-off. _Invented rule; a county
would set its own._

## ADR 5. Receipt codes are signed, and the signature is synchronous

**Decision.** `SKU-000123-7QH4K9XD`: series, gapless number, and 40 bits of HMAC-SHA-256 over every field of the
receipt. Verification recomputes it, compares in constant time and answers identically for "unknown" and "wrong".
A receipt is issued inside the payment's database transaction, which cannot await, so the HMAC is a small synchronous
SHA-256 (checked against Web Crypto and the published vectors in tests). **Consequences.** A copy or a guess fails;
forty bits is not guessable within the per-client limit. **In the demo the key is in the visitor's browser** (THREATS).

## ADR 6. Offline: a queue on the phone, not a cached server

**Context.** In the demo the database is local, so the page is always reachable, but the real problem is weak signal.
**Decision.** Cash entered while "no signal" is on (or the browser is offline) goes to an outbox in `localStorage`
with its own idempotency key and the time the cash was taken. It is sent in order when signal returns; a conflict
(the stall was paid meanwhile, the day closed) is held for an officer, not refused, because the cash exists.
No receipt number is shown until the entry is submitted: numbers are gapless and server-issued. Prompts need signal.
**Consequences.** Demonstrable and tested (`tests/outbox.test.ts`, e2e). **Not built:** caching the stall list for a
cold start without signal, because in Pattern A the list is already local.

## ADR 7. Held money is a liability, not revenue

When money is taken that cannot become a fee (a second payment, a late success, cash after a signed-off round), it is
posted Dr cash or M-Pesa, Cr "held for decision", with an exception. An officer refunds it (Dr held, Cr bank or
M-Pesa) or keeps it as credit the stall can spend on its next fee without a prompt. Revenue is never overstated and
the money is never lost. `verifyBooks` re-checks that the held balance equals open items plus credit.

## ADR 8. Cash banking records slips with variances

A banking record belongs to a collector and a day; its expected amount is what the journal says that collector took
that day and has not yet accounted for. `variance = expected - banked`; a non-zero variance needs a reason and creates
a variance row; the journal posts bank, cash and a variance account so the books balance either way. Several slips
may cover one day. Refunds of cash-origin money are paid from the bank, so a collector's cash balance never goes
negative.

## ADR 9. Expected revenue is defined once, and counted once

For a stall and day: nothing if the market is closed, the stall inactive, exempt, or waived and unpaid; what it paid
if it paid that day (so a pass counts once, the day it is bought); nothing if covered by an earlier payment;
otherwise the daily fee. The rate uses collected net of that day's refunds. A closed day reads from its frozen
snapshot, so a printed report does not change when something is refunded later (the refund belongs to the day it is made).

## ADR 10. QR code: a small encoder, rendered locally, decoded in a test

`uqr` (MIT, no dependencies, about 6 KB gzip) encodes the verification link; the page draws it as one SVG path, black on
white, with a quiet zone, whatever the colour scheme. `jsqr` (Apache-2.0, dev only) decodes it in a test over several
sizes and over random codes. No QR service is contacted. In-page camera scanning is a non-goal: the phone's own camera
app opens the link.

## ADR 11. The database engine is loaded on demand

The landing page paints from a small shell chunk. SQLite WebAssembly, the server code and the seed are a second chunk,
fetched when a screen first needs data (or when someone starts typing in the sign-in form). The service worker then
caches everything for offline use. **Consequences.** The first screen is light; opening Pay or Sign in waits for the
engine, with a boot message. Measured sizes are in `docs/ACCEPTANCE.md`.

## ADR 12. No demo clock

An earlier sibling project has a "move the date" control. Here it would complicate closing and the round, so tests
inject a clock and the demo runs on today's date. **Consequence:** closing "today" in the demo ends the day; use Reset demo.

## What I would change with more time

- Pattern B: a Worker and D1, so two phones really share one round, with the receipt key in a secret.
- Public-key receipt signatures (Ed25519) so a receipt can be verified offline by a reader that carries only the public key.
- Cache the stall list and the unpaid list on the phone for a cold start with no signal.
- Partial credit and part-payment of a pass; pro-rating as a county setting.
- A Kiswahili strings file and a larger-text collector mode tested with real collectors in sunlight.
- Real SMS receipts to the trader, with consent recorded.
