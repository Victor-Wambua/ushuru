# Case study: Ushuru

A market stall fee paid by M-Pesa prompt, a receipt anyone can verify, and a supervisor's view of expected against collected. A portfolio demo; every name, rate and figure is invented.

## The problem

A market collector walks the rows with a receipt book and takes the day's fee in cash. The failures are easy to list and hard to see: a receipt is duplicated or never written, the cash is handed over late or short, a trader is charged twice or charged more than their neighbour, and a supervisor can only guess how much was missed. These are described from general knowledge of the problem, not from interviews; the [product definition](PRODUCT.md) says so.

The job was to build the system a county could run, small enough to demonstrate in a browser, and to hold it to the same standard as the money software: nothing is double-counted, nothing is silently dropped, and every number can be traced.

## Constraints

- **No server.** The demo is a static page. I wanted real server code, not a mock, so the Hono routes and domain code run in the page against SQLite compiled to WebAssembly, saved in IndexedDB per visitor.
- **A weak phone and weak signal.** The collector's device is a cheap Android in sunlight. The landing page has to stay small, and a round has to survive a dropped connection.
- **No real money.** Payments run against a simulator in the page by default, the owner's mock gateway or the M-Pesa sandbox only by choice. CI never calls a live gateway.
- **Invented data, labelled.** The fee rates are not any county's.

## Decisions and trade-offs

The full list is in [DECISIONS.md](DECISIONS.md). Four shaped the rest.

1. **One fee per stall per day is a database constraint.** A `coverage` table with a partial unique index makes a second charge impossible, not only unlikely. Two collectors tapping the same stall at once, a double tap, a late callback and a pass that overlaps a daily fee are all the same question to the database. The cost is that every path to money has to go through one function, `recordFee`.
2. **The collector never types an amount.** The fee is a lookup from an effective-dated schedule, and a change cannot take effect today. This removes a whole class of error and fraud, and means the schedule needs its own care: it is append-only.
3. **Money that cannot be placed is held, not guessed.** An overpayment, a payment after the day closed, a payment for a waived day and a payment the gateway cannot confirm all go to an exceptions queue, as a liability, until an officer decides. The queue is more work for the officer; the alternative is revenue figures that cannot be trusted.
4. **The books are a double-entry journal, and the dashboard reads it.** "Collected" is not a counter that can drift; it is a sum over a journal the database refuses to edit. `verifyBooks` re-checks the whole ledger and the tests run it after property-based sequences of charges, holds and banking.

A fifth is a trade-off I would revisit: the receipt-signing key lives in the visitor's browser, because there is no server to hold it. A visitor could forge a code for their own copy of the demo. That is written down as a residual risk, and the fix (a key held server side) is the first item on the roadmap.

## What went wrong, and how it was found

- **A test for the amount parser found a real bug.** I wrote tests for the input validators to lift branch coverage over 90 %. One of them found that "Ksh. 1,250" was rejected: the pattern tried `ksh` before `ksh.`. Fixed, and the coverage work paid for itself in a second way.
- **A refund tried to edit an append-only table.** Moving a payment to the right stall updated a row in `adjustments`, which the database forbids. Found by the exception tests; the fix was to reorder the inserts so nothing is updated.
- **Closing a day ignored a collector who had cash but no round.** `closeDay` looked only at rounds. A test that took cash and closed straight away showed the gap; the open-rounds query now includes anyone with a payment that day.
- **The exception advice came from the wrong text.** It was derived from the wrong text, not from the payment request's flags, so a late success was advised like an ordinary overpayment. It now joins the flags.
- **A screen-reader label did not match its visible text.** axe reported `label-content-name-mismatch` (serious) on every stall row; the accessible name reordered the number and trader. The fix made the label the visible text, in order. After that axe reported zero violations across 56 runs.
- **Layout bugs only showed at the edges.** The dashboard overflowed at 360 px and below, a figure overflowed on tablet, and the summary strip overflowed at 200 % text. Each now has a test: the responsive spec measures overflow and checks that no number wraps at 320 px.
- **A flaky Firefox test was my test's fault.** "Reset demo" passed on Chromium and WebKit and timed out on Firefox. The page shows the home screen and then reloads; the test signed in during the gap and lost the page under it. The test now waits for the reload. I had first suspected the application's reset and added a guard against writing the database back while resetting. That guard is correct and stays, but it was not the cause.
- **My first social preview had a fake QR code.** It was a checkerboard pattern. It now uses the same encoder as the app.

## Measured results

All figures are lab measurements on one laptop, from the preview build; sources are in [docs/evidence](evidence).

| Measure                                  | Result                                                                                       |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| Tests                                    | 179 on Node SQLite, the same 179 on sql.js; 98.4 % lines, 91.1 % branches                    |
| End-to-end                               | 6 core flows on Chromium, Firefox and WebKit                                                 |
| axe (serious or critical)                | 0 across 56 view, width and theme runs                                                       |
| Contrast                                 | 33 pairs in two themes, 0 below threshold                                                    |
| Landing page transfer (gzip)             | 41 KB (shell JS 35 KB, CSS 5.5 KB); budget 150 KB shell, 300 KB first load                   |
| Database engine, loaded on demand (gzip) | 61 KB JS and 329 KB WebAssembly                                                              |
| Lighthouse mobile, landing page          | 100 / 100 / 100 / 100; LCP 0.8 s, CLS 0, TBT 0 ms                                            |
| 4x CPU, Slow 4G                          | landing painted in 1.0 s; engine ready 2.4 s after asking; a screen change takes 57 to 75 ms |
| Offline reload with a session            | 142 ms                                                                                       |

The lazy engine is why the landing page is cheap, but it is not free: the first screen that needs data waits for the engine. On the throttled profile that was about 2.4 s. I did not try to hide it.

## What I would do next

1. Hold the receipt-signing key server side, with rotation, and deploy the same routes on a real server.
2. Cache the register on the phone so a collector can cold-start a round with no signal.
3. Add Kiswahili copy and an SMS receipt to the trader.
4. Run it with real collectors for a week and replace my assumptions about the paper process with what they say.
5. Test on physical phones and with a screen reader. Neither has been done; the owner's checklist is in [ACCEPTANCE.md](ACCEPTANCE.md).
