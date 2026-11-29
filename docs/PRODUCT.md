# Product definition

Ushuru lets market traders pay a stall fee by M-Pesa prompt and get a receipt anyone can verify, while a county
market supervisor sees expected against collected revenue per market and per collector. It is a portfolio demo: the
county, markets, traders, fee rates and every number are invented.

## Problem

In many markets a collector walks the rows and takes the daily fee in cash against a paper receipt book. Receipts
are duplicated, handed over late or not at all. The collector's daily cash is hard to check against what the market
should have produced. Traders are charged twice, or charged different amounts. Supervisors can only guess how much
revenue leaks. _Assumption, not validated: the paper-book failures above are described from general knowledge of
the problem, not from interviews._

## Users and context

| Person                 | Device and place                                          | Connectivity                | What they need                                                     |
| ---------------------- | --------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------ |
| Revenue collector      | A cheap Android phone, outdoors in sunlight, walking rows | Weak signal, drops          | A list of stalls, paid or not, one-handed; no arithmetic           |
| Trader                 | Own phone, at the stall                                   | Mobile data, sometimes none | A fair, quick, receipted payment, the same amount as the neighbour |
| Market supervisor      | Phone and a shared laptop, covers several markets         | Mixed                       | Expected against collected today, cash to bank, who is short       |
| County revenue officer | Laptop, office                                            | Good                        | Decide refunds, waivers, disputes; keep the stall register current |
| County finance auditor | Laptop                                                    | Good                        | Read everything; change nothing; re-check the books                |

Kenyan context: M-Pesa is the payment rail, stall numbers are painted on the stall, phones are shared, power cuts
end the day early, and Kiswahili and English are both spoken (all copy lives in one module so Kiswahili can be added).

## Jobs to be done and core flows

1. **Set up** markets, sections, the stall register, an effective-dated fee schedule per stall type, market days,
   holidays, waivers and exemptions. _Fail:_ a fee change is attempted for today (refused: it starts tomorrow at the earliest).
2. **Collector round.** Pick the market; see each stall paid, unpaid or exempt; tap a stall; send a prompt (the
   amount comes from the schedule) or record cash. Cash entered without signal is kept on the phone, marked "not yet
   submitted", and sent with its own time and idempotency key. _Fail:_ double tap; two collectors on one stall; cash
   for a stall already paid by prompt; a prompt that never answers.
3. **Trader pays by prompt** without a collector: market, stall number, phone, see the fee, pay, receive a receipt
   with a code and a QR. _Fail:_ wrong stall; stall already paid; wrong PIN; timeout.
4. **Receipt verification**: anyone enters or scans a code and sees whether it is genuine, for which stall, market,
   dates and amount, with no personal data. _Fail:_ mistyped code; forged code (same answer as "no such receipt").
5. **Cash banking and close**: each collector's cash is listed against the day; the supervisor records the bank slip;
   a difference is a variance with a reason; the supervisor closes the day and the report is frozen.
6. **Exceptions**: a duplicate payment, a late success, a waiver after payment, a dispute, a stall that looks
   inactive. A person decides, with a note; money moves only through adjustments, never edits.

## Scope and explicit non-goals

In scope: the flows above, roles enforced on the server, collectors limited to their market, an audit log, masked
phones, a receipt verification page, a printable report.

Not in scope, on purpose: representing any real county, rate or by-law; legal advice on fees; enforcement or
penalties; real SMS; real money; real personal data; facial or biometric identification (a non-goal: nothing here
uses photos or ID numbers); any claim that it stops corruption. What it does is narrower: **makes receipts
verifiable and variances visible.**

## Assumptions and risks (all unvalidated)

| Assumption                                                    | How to validate with real users                                           |
| ------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Traders will accept a prompt on their own phone               | Pilot one section for two weeks; count prompts approved against cash      |
| A collector can use the round one-handed in sunlight          | Observed trial with three collectors; time to charge a stall; mis-taps    |
| A supervisor trusts a variance with a reason more than a note | Interview supervisors; compare time to reconcile with and without         |
| A QR on the receipt gets checked                              | Count verification page hits against receipts issued over a month         |
| Collectors may hold cash back or under-report                 | Compare variance distribution by collector over a quarter (not a verdict) |

## Success measures (hypotheses only)

- Median time to charge a stall: under 20 seconds by prompt, under 10 by cash.
- Duplicate charges per week: zero reach a trader (they are refused before the prompt).
- Unbanked cash older than one day: zero by the following morning.
- Share of receipts verified at least once in the first month.

## Regulatory and ethical notes

Not legal advice; a real county must confirm all of this with a professional.

- **Data Protection Act 2019.** Data minimisation: stall number, first name, phone. No ID number, photo or
  biometrics. The phone is stored encrypted (so a collector need not retype it), shown masked, and hashed with a key
  for rate limiting. A lawful basis for processing, a data-protection impact assessment and registration with the
  Data Commissioner are the county's to arrange. Retention: personal fields should be removed when a trader leaves
  the register; the demo provides a delete path (`Remove data`) that keeps the money record.
- **Public receipt verification shows no personal data**, so it can be shared freely.
- **Fair treatment.** A trader who disputes a charge is not penalised by the system; the dispute joins a queue an
  officer must decide in writing. There is no automatic enforcement.
- **Fees.** Every rate in the demo is invented and labelled so; the schedule is an input, not a by-law.
