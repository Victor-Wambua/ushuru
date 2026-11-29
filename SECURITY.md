# Security

Ushuru is a demo with invented data; it holds no real money and no real personal data. Even so, please report
anything that looks like a way to forge a receipt, record a fee twice, reach another market, or read a phone number.

## Reporting

Use GitHub's private vulnerability reporting on this repository (Security, then Report a vulnerability). Please do
not open a public issue for a vulnerability. There is no bounty. You will get an acknowledgement; a fix depends on
the maintainer's time.

## Scope

In scope: the server code in `server/` and `shared/`, the demo page, the build and the CI. Out of scope: the
owner's M-Pesa gateway (report that in its own repository), GitHub itself, and social engineering.

## What is already known

See `docs/THREATS.md`, including the residual risks: in the demo the receipt signing key lives in the visitor's own
browser, and the per-client rate limit can be dodged by rotating the client id.
