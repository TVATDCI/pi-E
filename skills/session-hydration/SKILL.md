---
name: session-hydration
description: Session-resume hydration on `continue` / `where was I` / `pick up` — read memory.md's Active block + recent context, then fold the peer desk's memory.md via ONE read-only ssh fetch (C2-lite).
user-invocable: false
metadata:
  internal: true
---

On `continue` / `where was I` / `pick up`: read the active section of `memory.md` and check recent context (`/session`, `pi -c`). The structured store (`memory/store.jsonl`) is auto-injected each turn — no manual read needed. State recovered status plainly; if nothing is recoverable, say so explicitly — never invent prior progress.

- **Peer-desk handoff fold (C2-lite):** as part of that hydration, also fold the peer desk's narrative — ONE read-only fetch: `ssh -o BatchMode=yes -o ConnectTimeout=10 <peer> cat ~/.pi/agent/memory.md` (ddd's peer alias: `omarchy`; TNT's: `ddd`). Inject it under a literal heading `## Peer desk handoff [FROM PEER]` — peer facts NEVER overwrite local; on conflict state both, operator arbitrates. Peer unreachable → ONE attempt, then proceed with a loud one-line marker (`peer unreachable at <ts>; handoff NOT folded — peer state unknown`). Never write to the peer, never pull anything else. (Sis-side equivalent — folding into `~/.sisyphus/hotcache.md` — is sis's own surface, relayed not imposed.)

## Compactor contract (extracted verbatim from AGENTS.md)

**pi's compactor already emits a structured near-superset** (goal/constraints/progress/decisions/next-steps + read/modified file lists; tool results truncate ~2000 chars) — cooperate with it: persist what it drops, in the right place, below.

## Write-side mechanics for memory.md (extracted verbatim from AGENTS.md)

- `~/.pi/agent/memory.md` — **session-narrative log** (the arc: what happened, what's next). Freeform markdown, read on `continue` / `where was I`. Bounded by `scripts/rotate-memory-md.ts` (active-KB budget + month-granular archives). Auto-fed by the `compaction-capture` extension. Its top **Active block** follows the hotcache contract (header · decisions · open questions · archive pointer) — format owned by the `session-hydration` skill. **Refresh, don't append**, when state changes materially — the narrative detail lives below it.


## Substrate rules (moved verbatim from AGENTS.md, 2026-11-13 backpass rework)

Not the session JSONL, not `/note`, not compaction summaries — those are ephemeral or lossy. (Trust files over generated summaries.)

**Resolve → Forget Hygiene:** when a fix or decision resolves a tracked `[constraint]`/`[fact]`, immediately `memory_forget` it from `store.jsonl` — resolved problems must not remain in the active self-model.

**Security scan boundary:** both the structured store AND the compaction-capture hook run `scanSecrets` at the write boundary and refuse on a hit — but that's a backstop, not license to try. Before reading a credential-bearing config (e.g. `mcp.json`), extract only the needed structure via `jq`/targeted grep, so embedded tokens never enter the transcript.

**Active-block format:** the Active block carries the current session state; refresh it (never append stale copies) on material change — the exact format is the top of memory.md itself.

## Session continuity

On `continue` / `where was I` / `pick up`: run the `session-hydration` skill — memory.md Active block, recent context, peer-desk fold (C2-lite).
