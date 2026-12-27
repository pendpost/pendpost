# Governance

pendpost is maintained by Nomadik GmbH, the copyright holder. The project is MIT-licensed and local-first. This document explains who does what, how decisions get made, and the lines we do not cross.

It is short on purpose. pendpost is maintained part-time by a small team, so the process is lightweight by design.

## Roles

**Users** run pendpost, file issues, ask questions, and report bugs. You do not need to write code to help: a clear bug report with reproduction steps, a documentation fix, or a well-scoped feature request all move the project forward.

| Role | What they do | How you get there |
|---|---|---|
| Contributor | Opens issues, and pull requests from a fork | Send a change |
| Triager | Labels, assigns and closes issues and pull requests | By invitation, after steady help on issues |
| Committer | Reviews and merges pull requests in the areas `.github/CODEOWNERS` gives them | By invitation, after a run of merged, well-tested pull requests |
| Maintainer | Everything a committer does, plus releases, direction and the non-negotiables below | Appointed by Nomadik GmbH and named here |

Outside changes land through a pull request into `develop` with green checks and a code owner's approval. `CONTRIBUTING.md` explains the checks. Releases move in one direction, `develop` to `staging` to `main`, and are tagged on `main`.

Maintainer today: Nomadik GmbH (`@pendpost-admin`). Nobody holds the triager or committer role yet.

## How decisions are made

Most decisions happen in the open on pull requests and issues, by lazy consensus. A change that has been reviewed, has no unresolved objections from a maintainer, and passes the required checks can be merged. If a maintainer raises a concern, it should be resolved or explicitly overruled before merge, not ignored.

When consensus is unclear or a change is contested, maintainers decide, and their decision is final. We aim to explain the reasoning rather than just rule.

The team is small and part-time, so please allow time. We read every issue and pull request. Small, focused changes with clear reproduction steps get reviewed fastest.

## Non-negotiables

Some properties of pendpost are not up for negotiation in a pull request. A change that weakens any of these will be rejected regardless of how good the rest of it is.

- **The human approval gate.** Publishing is fail-closed. A post with no approval never publishes, and the actor who created a post cannot approve it. There is no self-approval. No change may weaken or bypass the gate.
- **The parity rule.** Every capability ships on both the web API (`/api`) and the MCP face (`/mcp`). `test/parity-check.mjs` enforces this and fails the build on drift. If you add a capability to one face, add it to the other.
- **The house style.** No em dash and no en dash characters anywhere. Use a hyphen, a comma, or restructure. English only. The product name is always lowercase `pendpost`, even at the start of a sentence. pendpost ships a brand-lint that flags violations.

## Scope

pendpost is the local-first, MIT-licensed core. A separate hosted commercial cloud for agencies is out of scope for this repository and would be a separate product if it ever exists. See `ROADMAP.md` for where the project might go. The local-first, zero-telemetry core stays as it is.

## Taking on a role

There is no application form. Maintainers invite people whose work they have come to rely on: good pull requests, helpful reviews, sound judgement on the non-negotiables, and care for other contributors.

## Continuity

If no maintainer responds to issues or pull requests for 90 days, Nomadik GmbH or its legal successor appoints a new maintainer and names them here. Nomadik GmbH will also name a second administrator for the pendpost organisation on GitHub, so that access does not depend on one account.

The MIT licence is the last safeguard. Anyone may fork pendpost and carry it on.

## Code of conduct

Participation in pendpost is governed by `CODE_OF_CONDUCT.md`. Report unacceptable behaviour privately to conduct@pendpost.com. Reports are reviewed promptly and fairly, and the reporter's privacy is respected.
