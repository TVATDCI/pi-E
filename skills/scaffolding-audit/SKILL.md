---
name: scaffolding-audit
description: |
  Audit pi prompt/skill scaffolding for stale model claims and routing drift after
  model/plan changes — deterministic, read-only/propose-only, composing model-audit
  for live endpoints. Triggers: "scaffolding audit", "stale scaffolding", "audit
  routing text", "model changed what's stale", "drift check", "routing state drifted",
  or scaffolding-audit exact-output-path verification. Do NOT use for standalone
  endpoint/plan verification, skill-set gap maps, applying proposed edits, or
  opencode/sis-side surfaces.
---

# Scaffolding Audit (pi landing)

Steering surface for model/plan churn: routing text executes constantly, but nothing
audited it on change. This skill is that audit. Posture first, always:

## Hard rules

- **Propose-only (INV-1).** Every flag is a suggestion with evidence. This skill never
  deletes, edits, or applies anything — the only permitted writes are its own state-dir
  manifest (desk-suffixed, hostname-resolved — `state/manifest.<ddd|tnt>.json`; only via
  the explicit non-dry `manifest.ts` run) and stdout.
- **Read-only by default.** `scan.ts` and `drift-check.ts` never write. Run the
  pure-read legs with `deno run --allow-read` — the permission grant itself proves
  the read-only posture (the scan's git-anchor and record legs add non-write spawn
  grants; see steps 3/6).
- **Scope mode is invocation-selected, never auto-detected (AC-8).** `--scope=full` or
  `--scope=diff` must be supplied explicitly; without it the scan exits with a usage
  error. No code path guesses model-change days from ambient state.
- **Never read, print, or write anything from `~/.pi/agent/auth.json`.** The
  live-endpoint leg belongs to `model-audit`; this skill only invokes that skill.
- **Desk-suffixed manifests.** The state manifest is per-desk —
  `state/manifest.ddd.json` on dropdeaddev, `state/manifest.tnt.json` on tnt —
  resolved through the same hostname mechanism as the oc-sisyphus twin
  (`SCAFFOLD_DESK_HOST` env override; unknown host = fail-closed throw, never a
  shared-file fallback). This kills the two-desk ping-pong where each desk's
  re-anchor of the single shared `state/manifest.json` invalidated the other's
  drift check on pull. Both suffixed files are git-tracked per-desk audit
  records: each desk commits ONLY its own file, pulls never conflict. The legacy
  shared `state/manifest.json` is a ONE-TIME migration seed (read-only for
  drift; a written seed-copy only in the recording path) and is never read once
  the desk owns its suffixed file — a stale shared file can neither alarm nor
  silence anyone. Its removal is a follow-up per-desk captain commit, never part
  of a code change.
- **Vocabulary authority is the vendored spec** at `spec/spec-shared.md` (shared with
  the sis twin, hash-pinned per OPEN-1). Never re-define or re-word the five classes
  locally. Every audit starts with the audit-time hash-identity check (§ Vendoring).

## Audited surfaces (self-enumerated)

1. `extensions/orchestration-engine/tier-map.ts`
2. `AGENTS.md` (model-selection + judging-node sections)
3. `skills/*/SKILL.md` — enumerated at run time (never a hardcoded count), excluding
   this skill's own dir (self-exclusion: its docs legitimately quote specimens).

## Workflow

1. **Hash-identity check** (OPEN-1): `spec.ts` hashes the vendored spec; when the twin
   copy is reachable, hashes must match — mismatch = hard stop (divergence, AC-13).
2. **Drift check** (cheap leg, manifest-diff only — INV-2):
   `deno run --allow-read scripts/drift-check.ts` — opens ONLY the desk-suffixed
   state manifest (or, while it is absent, the legacy shared `state/manifest.json`
   as a one-time migration seed) + tier-map assignments; prints the single reminder flag
   `routing state drifted since last audit — run scaffolding-audit` when stale or
   never-audited; silent when fresh; never writes.
3. **Scan** (invoked leg):
   `deno run --allow-read --allow-run=git --allow-env scripts/scan.ts --scope=full`
   (diff-scope needs a manifest anchor: `--scope=diff`). Emits the flag report +
   doctrine-diff section to stdout. Deterministic: no network, no model calls, no
   wall-clock fields in the report.
4. **model-audit leg (composed, D4).** Invoke the existing `model-audit` skill for the
   live-endpoint triangle and embed its output VERBATIM in the report. If unavailable,
   record a noted-missing leg — the text audit still completes (no hard failure).
5. **Report.** Every flag: `file:line` + class (1–5) + verbatim quote + suggested
   action (always begins `PROPOSE ONLY — operator arbitrates:`) + finding hash.
   First live reports go to the operator — arbitration is the standing steering
   mechanism.
6. **Record (explicit non-dry only).**
   `deno run --allow-read --allow-run=git --allow-env --allow-write=<state-dir>
   scripts/manifest.ts --scope=full` — runs the scan and writes
   `state/manifest.<ddd|tnt>.json` (recorded-at, surface-scope, last-audit-commit,
   model-state, finding-hashes per the vendored spec §3; one-time legacy-seed
   migration on the first post-suffix recording). Never at session start;
   superseded by each new audit; no cleanup job.

7. **Exact output paths.** When the audit or another skill/ritual names an exact output
   path, paste it verbatim into the write call and verify with one `ls` before proceeding
   or claiming the artifact landed.

> **Flag provenance.** `--allow-env` must be **unscoped** on both spawn legs — deno's
> node-compat `child_process` copies the whole env table while normalizing the spawn
> call (scoped `PATH,HOME` is insufficient; twice-evidenced 2026-09-18). The record
> line's full flag set is restored from the build14 record, which the original pi
> landing dropped at touchdown:
> `exports/lane-build14-omo-align-20260914/patches/SKILL.md:90`.

## Session-start drift wiring (OPEN-2 ruling)

pi's existing `session_start` extension point may invoke the read-only check:

```
deno run --allow-read ~/.pi/agent/skills/scaffolding-audit/scripts/drift-check.ts
```

Zero writes, O(manifest), at most one stdout reminder line. The extension-point edit
itself is operator-owned (this skill never edits `extensions/`).

## Vendoring (OPEN-1)

`spec/spec-shared.md` is byte-identical across both landings; the twin's staged copy
rides the plan evidence dir until the twin lands. Divergence = hard audit failure.
Class/extensions are made in the spec and re-vendored to both landings in one change.

## Detailed trigger guidance (extracted verbatim from the description)

Audit prompt/skill scaffolding for stale model claims when models or plans change —
the 9-step-harness Step-9 pruning gap, closed. Runs a deterministic 5-class scan
(historical model identifiers, workaround prose, era-pinned quota constants,
doctrine residue, dated knowledge) over pi's routing surfaces, a doctrine diff
anchored to the last audited commit, a manifest-diff drift check, and composes the
existing model-audit skill for the live-endpoint leg. Read-only and propose-only:
flags carry file:line + class + verbatim quote + suggested action; the operator
arbitrates every change. Triggers: "scaffolding audit", "stale scaffolding",
"audit routing text", "model changed what's stale", "drift check", "routing state
drifted". Do NOT use for: live endpoint/plan verification
(model-audit's domain — this skill invokes it, never reimplements it), skill-set
gap/overlap maps (skill-auditor), applying any edit it proposes (propose-only), or
opencode/sis-side surfaces (the config-repo twin's domain).

## Classification source

The deterministic rule table lives IN the vendored spec (`<!-- sca-rule-table-v1 -->`
JSON block) — both landings parse the same table, so classification cannot diverge.
Deterministic scan entry point: `scripts/scan.ts` (required by the cross-landing
divergence test; never LLM-judged).
