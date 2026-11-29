# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- The example under the stall box on the pay page now names a stall that exists in the chosen market, and updates when the market changes.

## [0.1.0] - 2026-11-29

### Added

- Collector round: paid, unpaid and exempt stalls, M-Pesa prompt or cash, a fee that comes from the schedule, offline entries kept on the phone.
- Trader payment without a collector, with a signed receipt code and a locally drawn QR code.
- Receipt verification page that shows no personal data.
- One fee per stall per day, enforced by a partial unique index; weekly and monthly passes.
- Held money, refunds, credit, wrong-stall moves, waivers, exemptions and disputes, each decided by a person with a note.
- Cash banking with variances, collector sign-off, day and month close with frozen reports.
- Supervisor dashboard: expected against collected by market, channel, collector and section, for a day, week or month.
- Append-only journal, receipts, banking and audit log; a books check that re-verifies them.

### Known gaps

- Demo keys live in the visitor's browser. No real SMS. No demo clock. Physical devices and screen readers not verified.
