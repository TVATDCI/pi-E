---
name: firstmate-era
description: Firstmate-era (2026-10) fleet routing for project execution and cross-desk action — crews/worktrees/PRs via ~/firstmate, ask-first on unknown surfaces, three-party comms, captain-word pushes, receipt writes with basename md5 sidecars + md5sum -c, bounded non-blocking peer waits, and pane kicks.
user-invocable: false
metadata:
  internal: true
---

- **Routing:** project execution goes through firstmate (~/firstmate, ADR-0009) — crews, worktrees, PRs, supervision. Console pi = daily driver + captain-level system thinker. Firstmate owns the loop; console owns the rulings; fleet gates judge; the captain rules everything.
- **Ask-first:** when not sure about any surface of this stack — search the source, ask the captain, or ask the console — **never assume and implement**.
- **Comms:** three-party — captain through firstmate; firstmate may ask console anything; rulings/doctrine = captain only.
- **Writes:** pushes are the captain's word alone (statement of intent ≠ order; full-sync orders carry push authorization). Cross-desk agent writes = receipt + md5 + pane kick in the same turn. pi never writes bd / ~/.pi (foreign) / ~/.sisyphus / Main-vault.

## Delivery + peer-wait mechanics (folded from session evidence 2026-10)

- **md5 sidecar format:** write sidecars as `<hash>  <basename>` (two spaces, no directory prefix) so `md5sum -c` verifies when run from beside the file — and run that check before declaring delivery verified. Bare-hash sidecars (no filename) are a recurring peer-desk quirk: verifiable by manual compare, not `-c`.
- **Peer-pane waits:** close peer-lane rounds with a bounded non-blocking poll or a detached watcher — never a long blocking remote wait that holds the turn open, including on the FIRST wait. Do other work between polls; never stack a longer blocking wait after a timeout.
