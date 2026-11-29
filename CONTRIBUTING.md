# Contributing

Ushuru is a portfolio project with invented data. Issues and pull requests are welcome; keep them small.

## Set up

```bash
npm ci
npm run check      # lint, types and the tests
npm run dev        # http://localhost:5413
```

Node 22.13 or newer. The tests use Node's built-in `node:sqlite`; `npm run test:sqljs` runs the same tests on the
browser's SQLite build.

## Rules that matter here

- **Money is whole shillings.** No floats near an amount. The collector never sends an amount; the server looks the fee up.
- **Money tables are append-only.** A refund, a move or a variance is a new row, never an edit. A migration must keep the triggers.
- **A rule is a test first.** A change to fees, receipts, banking or closing needs a test that fails without it.
- **No third-party requests at runtime**, no analytics, no external fonts. System fonts only.
- **All copy in `web/src/strings.ts`**; amounts and dates through `Intl` (`en-KE`, `Africa/Nairobi`).
- **No `innerHTML`.** Build DOM with `h()` from `web/src/lib/dom.ts`.
- **No secrets, no real people.** Sample names are invented; phone numbers are in the 0700 000 xxx block.
- Short, imperative commit messages. Do not add tool or assistant attribution to commits or code.

## Before you open a pull request

`npm run check`, `npm run build`, and for UI changes `npm run test:e2e` (set `CHROME_PATH` if the bundled browser does not match).
