# Ushuru

A market stall fee paid by M-Pesa prompt, with a receipt anyone can check, and a supervisor view of expected against collected.

[**Live demo**](https://victor-wambua.github.io/ushuru/) · [**Source**](https://github.com/Victor-Wambua/ushuru) · [**Case study**](docs/CASE-STUDY.md) · [Acceptance record](docs/ACCEPTANCE.md)

[![CI](https://github.com/Victor-Wambua/ushuru/actions/workflows/ci.yml/badge.svg)](https://github.com/Victor-Wambua/ushuru/actions/workflows/ci.yml)

| Collector round (390 px)                                       | Supervisor dashboard (390 px)                                           | Receipt, paid by prompt (390 px)                                                     |
| -------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| ![The collector's round](docs/screenshots/round-390-light.png) | ![Expected against collected](docs/screenshots/dashboard-390-light.png) | ![A receipt with its code and QR](docs/screenshots/state-paid-receipt-390-light.png) |

> **This is a demo.** The county, the markets, the traders, the fee rates and every number are invented. No real money moves, and nothing you do leaves your browser. The fee rates are not any county's rates.

## What it is, and who it is for

In many markets a collector walks the rows and takes the day's fee in cash against a paper receipt book. Ushuru replaces that with a stall register, a fee schedule that nobody has to calculate, an M-Pesa prompt (or cash, recorded the same way), and a numbered receipt with a signed code and a QR that anyone can check on a public page.

| Person          | What they do here                                                                         |
| --------------- | ----------------------------------------------------------------------------------------- |
| Collector       | Walks the round on a phone, taps a stall, sends a prompt or records cash. Works offline.  |
| Trader          | Pays without a collector on the public page, and keeps a receipt that can be verified.    |
| Supervisor      | Sees expected against collected per market and per collector; banks cash; closes the day. |
| Revenue officer | Decides refunds, waivers, disputes and overpayments; keeps the stall register and fees.   |
| Finance auditor | Reads everything, changes nothing, re-checks the books.                                   |

The rules it enforces:

- **One fee per stall per day**, a database constraint and not only a check in code. A weekly or monthly pass covers a run of days and blocks the daily fee for those days.
- **The collector never types an amount.** The fee is looked up from an effective-dated schedule. A change takes effect from tomorrow, so one day never has two fees.
- **Money held, not guessed.** A second payment for a paid stall, a payment after the day closed, or a payment the gateway cannot confirm goes to an exceptions queue for an officer. It is never added to revenue and never silently dropped.
- **Cash stays on the collector's account until it is banked**, and a bank slip records its variance and the reason.
- **Receipts are gapless per market, signed, and append-only.** The code is the series, the number and an eight-character HMAC; a wrong code gets the same "no match" answer as an unknown one.
- **A closed day is frozen.** The printable report does not change when a refund is made later; the refund shows on the day it was made.
- **Roles are enforced on the server.** A collector sees only their own market.

## How it works

```
 Browser (static page on GitHub Pages)
 ┌────────────────────────────────────────────────────────────────────────┐
 │  Screens (plain TypeScript, no framework)                              │
 │     │  fetch('/api/…')                                                 │
 │     ▼                                                                  │
 │  In-page transport ──► Hono routes ──► domain code ──► SQLite (sql.js) │
 │                                                  │          │          │
 │                              M-Pesa simulator ◄──┘          ▼          │
 │                              (or an opt-in gateway)     IndexedDB      │
 └────────────────────────────────────────────────────────────────────────┘
```

The same Hono routes and domain code that would run on a server run in the page, against SQLite compiled to WebAssembly and saved to IndexedDB, so each visitor has a private copy of the demo. The code does not know the difference: the tests run it on Node's SQLite and again on the sql.js build the page uses. The landing page loads no database; the engine (about 61 KB of JavaScript and 329 KB of WebAssembly, gzipped) loads when a screen needs data.

Payments run against a **simulator in your browser** by default. You can choose the owner's **mock gateway** (no real money, capped at KES 1,000 a payment) or, behind an explicit acknowledgement, the **M-Pesa sandbox** (a flat KES 1, kept out of revenue as a test receipt). CI and the test suite never call a live gateway.

The guided path, in the demo banner under **Details**: sign in as Neema (collector, PIN shown on the sign-in page), send a prompt, record cash, see the receipt and its QR; verify it on the public page; sign in as Zawadi (supervisor) to bank cash with a variance and close the day; sign in as Baraka (officer) to decide an exception. **Reset demo** restores the seeded state.

## Run it locally

Node 22.13 or later.

```bash
npm ci
```

```bash
npm run dev
```

The dev server is on <http://localhost:5413>. To serve the production build the way GitHub Pages does:

```bash
npm run build
```

```bash
npm run preview
```

That serves <http://localhost:4413>.

## Tests

```bash
npm run check
```

That runs lint, Prettier, the type check and the unit and API tests (179 tests, on Node's SQLite). The rest of the CI commands:

```bash
npm run test:sqljs
```

```bash
npm run test:coverage:enforce
```

```bash
npm run budget
```

End-to-end tests (Playwright; install the browsers once with `npx playwright install`), axe on every view in both themes, layout and keyboard checks:

```bash
npm run test:e2e
```

Measured figures live in [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md); the raw output is in [docs/evidence](docs/evidence).

## What is verified, and how

| Claim                                                             | Evidence                                                                                                                               | Label                 |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Money rules, ledger, receipts, closing, API and roles             | 179 tests on Node SQLite and the same 179 on sql.js; 98.4 % lines, 91.1 % branches (server and shared code)                            | Verified by script    |
| The receipt QR decodes to the verification link                   | A test decodes the rendered QR with an independent decoder (jsQR)                                                                      | Verified by script    |
| Core flows, Reset, security headers, no third-party requests      | Playwright on Chromium, Firefox and WebKit (the 6 core flows and the security spec on each; the keyboard spec on Chromium and Firefox) | Verified by script    |
| No serious or critical accessibility violations                   | axe on 56 view, width and theme runs: 0 violations ([axe-results.json](docs/evidence/axe-results.json))                                | Verified by script    |
| Colour contrast in both themes                                    | 33 pairs computed, 0 below threshold ([contrast.md](docs/evidence/contrast.md))                                                        | Verified by script    |
| Lighthouse mobile on the landing page                             | 100 / 100 / 100 / 100 ([lighthouse-mobile.json](docs/evidence/lighthouse-mobile.json))                                                 | Verified by script    |
| Layouts at 320 to 1920 px, light and dark                         | [docs/screenshots](docs/screenshots)                                                                                                   | Viewed by the builder |
| Physical phones and tablets, screen readers, a real M-Pesa prompt | Not done                                                                                                                               | **Not verified**      |

## When things go wrong

| Situation                                             | What happens                                                                                                                                                              | Test                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| The network drops while the collector walks the round | Cash is kept in a queue on the phone with its own time and idempotency key; sent in order when the signal returns. Prompts need signal.                                   | `outbox.test.ts`, `http.test.ts` (offline-to-banking) |
| The gateway is slow                                   | The stall shows "confirming"; nothing is recorded until the gateway says succeeded; after the deadline it says so in plain words.                                         | `payRequests.test.ts`                                 |
| The gateway cannot be reached                         | One request is kept; a retry with the same key never creates a second payment.                                                                                            | `payRequests.test.ts`                                 |
| The callback never arrives                            | The page polls the payment; the result is the same.                                                                                                                       | `payRequests.test.ts`                                 |
| The callback arrives twice                            | One payment, one receipt.                                                                                                                                                 | `payRequests.test.ts`                                 |
| The callback arrives late                             | The stall can be charged again; a late success goes to the exceptions queue and is never applied automatically.                                                           | `payRequests.test.ts`                                 |
| The page is reloaded mid-payment                      | The pending request is saved and finishes normally.                                                                                                                       | `payRequests.test.ts`, `gatewayClient.test.ts`        |
| Double tap on a stall                                 | The same idempotency key records once and returns the same receipt.                                                                                                       | `charge.test.ts`, `http.test.ts`                      |
| Two collectors on one stall                           | One receipt; the other is refused with the receipt's number.                                                                                                              | `http.test.ts`, `payRequests.test.ts`                 |
| Two staff at once on one stall                        | The partial unique index allows one; the other gets a refusal.                                                                                                            | `http.test.ts`                                        |
| Wrong stall                                           | An officer moves the payment: the money stays, the old receipt says moved, a new one is issued, and both verify.                                                          | `exceptions.test.ts`                                  |
| Callback late after the day closed                    | The closed day is frozen; the money is held, not added to it.                                                                                                             | `closing.test.ts`                                     |
| Cash for a stall already paid by prompt               | Refused before anything is written. If the prompt succeeds after cash was taken, the prompt money is held as an overpayment.                                              | `payRequests.test.ts`                                 |
| The market is closed mid-day (rain)                   | A waiver for the day or a section: unpaid stalls owe nothing; each stall that had paid becomes an item to refund.                                                         | `exceptions.test.ts`                                  |
| The fee schedule changes on a market day              | A schedule cannot take effect today, so a day never has two fees.                                                                                                         | `charge.test.ts`                                      |
| Storage is full or blocked                            | The page keeps working in memory and shows "That was not saved"; the offline queue treats corrupt storage as empty.                                                       | `outbox.test.ts`                                      |
| The phone's clock is wrong                            | A queued entry's time is clamped to now if it is in the future, so a fast clock cannot back-date or forward-date a receipt; entries older than 48 hours are not accepted. | `http.test.ts`                                        |

## Limits and non-goals

- A portfolio demo with invented data. It has no real users, no production database and no real M-Pesa integration beyond the opt-in sandbox.
- The demo's receipt-signing key lives in the visitor's browser, because there is no server to hold it. That is acceptable for a demo and not for production; see [THREATS.md](docs/THREATS.md).
- Sign-in is a PIN per person. A production deployment would add per-user devices and a stronger second step.
- Offline is demonstrated, not deployed: in the demo the database is in the page, so "No signal" is a switch that sends cash through the phone's queue. A real server would also need the register cached on the phone for a cold start without signal; that is not built.
- English only. All copy is in one module so Kiswahili can be added.
- No bulk import of a register, no SMS receipts, no card payments.

## Roadmap

1. A real server deployment behind the same routes (the plan is in [OPERATIONS.md](docs/OPERATIONS.md)).
2. Receipt-signing key held server side, with rotation.
3. Kiswahili copy and an SMS receipt to the trader.
4. Cache the register for a full offline round.
5. Per-collector reconciliation reports as CSV.

More in [docs/DECISIONS.md](docs/DECISIONS.md) under "What I would change with more time".

## More

[Product definition](docs/PRODUCT.md) · [Threat model](docs/THREATS.md) · [Decisions](docs/DECISIONS.md) · [UX review](docs/UX-REVIEW.md) · [Operations](docs/OPERATIONS.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## Licence

[MIT](LICENSE)
