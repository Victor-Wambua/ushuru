# UX review

Method: the builder walked every core flow at 320, 360, 390, 412, 768, 1024, 1280, 1440 and 1920 px in light and dark
in Chromium (and the flows in Firefox and WebKit), reading each screen against the headings below. Screenshots are in
`docs/screenshots/` (regenerate with `npm run screenshots`). **No real users saw this.** "Time to complete" figures are
hypotheses. A second, independent pass by the lead is recorded in `docs/ACCEPTANCE.md` section 3.

## 1. Nielsen's ten heuristics

| #   | Heuristic                       | Where it is met                                                                                                                                                                                              | Where it falls short                                                                    |
| --- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 1   | Visibility of system status     | "Confirming with M-Pesa" with the reference and masked phone while a prompt verifies; "Not yet submitted" on cash kept on the phone; figures behind the sheet update at once (`round-*`, `state-confirming`) | The in-page sync after "no signal" is a toast, which is easy to miss at the top         |
| 2   | Match with the real world       | Stall numbers as painted (A12), "Paid / Unpaid", "cash waiting to be banked", "bank slip", plain-shilling amounts                                                                                            | "Held for decision" and "variance" are accountant words; they appear only to staff      |
| 3   | User control and freedom        | A prompt can be cancelled; every cash entry needs a confirmation that names the amount; a refund or move is reversible only by a further entry                                                               | There is no undo for a recorded cash entry by design; the fix is a refund by an officer |
| 4   | Consistency and standards       | One button style, one sheet pattern, one table component, amounts always `KES 1,250`                                                                                                                         | The dashboard tabs are buttons and the exceptions tabs are links (different keys)       |
| 5   | Error prevention                | The fee is not editable; a stall already paid is refused before a prompt; "Record cash" is disabled while a prompt is pending                                                                                | A collector can still tap the wrong stall; the confirmation names the stall number      |
| 6   | Recognition rather than recall  | The stall list shows trader first name, type, state and fee; the unpaid filter is the default                                                                                                                | Receipt codes must be read or scanned: 8 characters                                     |
| 7   | Flexibility and efficiency      | One-tap prompt to the number on record; a "Details" demo bar; keyboard use throughout                                                                                                                        | No bulk actions (not needed in the stated scope)                                        |
| 8   | Aesthetic and minimalist design | Receipt-book paper palette, one accent, hairline rules, tabular figures, no decoration                                                                                                                       | The dashboard has many tables; the heat table carries the main signal                   |
| 9   | Help users recover from errors  | Each error says what happened and what to do, next to the field; a refused double charge names the earlier receipt                                                                                           | The `needs_review` path ends with "a person needs to look": correct but not self-serve  |
| 10  | Help and documentation          | "Try this" on the home page; a hint under every field that needs one; the product doc is in the repository                                                                                                   | No in-app glossary                                                                      |

## 2. Task success: steps counted

| Flow                                                   | Steps                                                                                | Hypothesis (not measured)         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ | --------------------------------- |
| Collector charges a stall by prompt (number on record) | tap stall, tap "Send an M-Pesa prompt" (2 taps, then wait for the trader)            | under 15 s plus the trader's time |
| Collector takes cash                                   | tap stall, tap "Record cash", confirm (3 taps)                                       | under 10 s                        |
| Trader pays alone                                      | market, stall number, "See the fee", phone, "Send the prompt" (5 inputs)             | under 40 s plus approval          |
| Anyone checks a receipt                                | open the QR link (1 step) or type a code and press Check (2)                         | under 15 s                        |
| Supervisor records banking                             | open Banking, "Record banking" on a row, amount, slip, reason if short, submit (4-5) | under 60 s                        |
| Supervisor closes the day                              | Dashboard, "Close this day", confirm (3; a reason if a round is unsigned)            | under 20 s                        |

## 3. States

First use (sign-in with the demo accounts listed), empty (every list has a sentence for nothing: "Every stall is paid.",
"Nothing is waiting."), loading (a boot message while the database engine loads), error (field errors and the
"This page could not load" panel), offline (the "no signal" bar and the queued state), success (the receipt),
partial (a pass that covers part of a week; a banking slip short of the cash), long text (names wrap, receipt codes
break anywhere), very many items (the stall list is grouped by section and paid sections fold away), zero results
(filter chips show their counts), session expiry (the sign-in page says it was an idle lock).
Screenshots: `state-*.png`, `round-*.png`, `verify-*.png`.

## 4. Content design

Plain, short sentences; no exclamation marks, no "seamless", no emoji. Amounts are `KES 1,250` with tabular figures and
never break across lines (a test checks every figure at 320 px). Dates are Nairobi dates in `d Mon yyyy`. Errors say what
happened and what to do: "Stall A3 is already paid for 2 Mar 2026 (receipt SKU-000001). A second fee for the same day is
not taken." All copy lives in `web/src/strings.ts` so Kiswahili can be added; layouts tolerate longer words because rows
wrap and nothing has a fixed width.

## 5. Forms

Visible labels, hints under the label, inline validation on blur and on submit, input kept on error, focus moved to the
first invalid field, `inputmode`, `autocomplete` and `enterkeyhint` set (numeric for amounts and slips, `tel` for phones).
The banking form shows the difference as you type ("Short by KES 20") and requires a reason only when there is one.

## 6. Feedback and safety

Cash needs a confirmation that states the amount and the consequence; a prompt shows its progress; a refused charge
explains itself; every decision needs a note; double submit is impossible (idempotency keys, disabled buttons).

## 7. Hierarchy

The round shows the thing to do first: unpaid stalls, large rows, state in words and in the left border (solid, double,
dashed, dotted), not only colour. Money screens put figures first; the dashboard leads with expected, collected, rate.

## 8. Not template-made

Checked against the list: no centred gradient hero (the home page is a ruled list), no row of three identical cards, no
pill badges, no emoji, no stock icon row, no purple-to-blue gradient, no soft shadow. One display face and one text face
from the system stack, tabular figures, hairline rules, one accent (stamp blue), real tables for data, a receipt that
looks like a receipt (ruled header, a stamp, a QR).

## 9. Accessibility and internationalisation

See `docs/ACCEPTANCE.md` (axe: 56 runs, no violation; contrast computed). Screen readers were **not** run; the owner
script is in section 4 there. Copy is in one module; numbers and dates go through `Intl` with `en-KE`.

## Findings fixed during the review

- The collector's stall rows had accessible names that did not match their visible text (axe `label-content-name-mismatch`, serious): the name is now the visible text in the same order.
- The dashboard overflowed sideways at 320 and 360 px (a grid column took its content's width): columns now shrink and tables scroll inside their own region.
- The key figures overflowed at 200 % text size: the strip now reflows to one column.
- Wide figures at tablet width broke the page edge: figure size scales with the viewport.

## Not done

Usability test with collectors outdoors; Kiswahili copy; TalkBack and VoiceOver passes; a high-contrast (forced-colors) visual check beyond the CSS rules.
