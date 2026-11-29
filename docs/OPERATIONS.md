# Operations

## What this project deployed or wrote outside the repository

| What                                     | Where                                     | When       | How to undo                                         |
| ---------------------------------------- | ----------------------------------------- | ---------- | --------------------------------------------------- |
| GitHub Pages site (workflow build)       | `https://victor-wambua.github.io/ushuru/` | 2026-11-29 | `gh api -X DELETE repos/Victor-Wambua/ushuru/pages` |
| Repository description, homepage, topics | `Victor-Wambua/ushuru` settings           | 2026-11-29 | Edit in repository settings                         |
| Release `v0.1.0`                         | GitHub releases                           | 2026-11-29 | `gh release delete v0.1.0 --cleanup-tag`            |

Nothing else was created: no Cloudflare resources, no secrets, no database outside the visitor's browser, and no
write to any other repository. No payment was sent to the Safaricom sandbox gateway; CI and tests block the gateway
hosts. The mock gateway is only called if a visitor chooses it.

## Running a real deployment (not done here)

The server code is the same as the demo's. A deployment needs: a Node or Worker host; the single `secret` (receipt
signing, phone hashing and encryption) in the host's secrets; the gateway's server-side key in a secret; a scheduled
close-of-day reminder; backups of the SQLite file; and a lawful basis, a data-protection impact assessment and
registration with the Data Commissioner (the county's to arrange). A live till or paybill needs Daraja Go Live.

## Owner action

- Upload `docs/social-preview.png` in the repository's Settings, Social preview (GitHub has no API for it).
