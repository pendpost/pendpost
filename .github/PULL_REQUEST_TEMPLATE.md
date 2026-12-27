## What this changes

A short description of the change and why.

## Checklist

- [ ] `npm run check` passes (syntax, parity, and the test suite).
- [ ] A code change comes with a test that fails without it.
- [ ] Every commit is signed off (`git commit -s`), which certifies the [Developer Certificate of Origin](https://developercertificate.org).
- [ ] If I added or changed a write capability, it ships on BOTH faces (`/api` and `/mcp`) and the parity test still passes.
- [ ] I followed the house style: no em dashes or en dashes, English only, brand name lowercase `pendpost`.
- [ ] I did not weaken or bypass the human approval gate (no self-approval; a post with no approval must not publish).
- [ ] I did not add telemetry, and I did not commit any secrets or a `.env`.
- [ ] Docs updated if behaviour changed (README, `AGENTS.md`, or `.env.example`).

## How I tested it

Describe what you ran. Mock mode is enough for most changes (`PENDPOST_MODE=mock`).
