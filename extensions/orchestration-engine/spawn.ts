import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, existsSync, statSync, renameSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import * as os from "node:os";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveModel, buildFallbackChain, pinnedToolsFor, hopThinkingLevel, FAMILY_LOCKED_CATEGORIES, familyExhaustedMessage, FALLBACK, type TaskCategory } from "./tier-map.ts";
import { appendBudgetNudges, type ResolvedBudgets } from "../budgets/index.ts";
import { classifySpawnOutcome, isMinidcRefusal, shouldWalkAfterFailure, spawnFailedForFallback, type SpawnOutcome } from "./spawn-outcome.ts";
// Edit 7: re-export the outcome type so consumers keep importing from spawn.ts (the canonical spawn
// surface); the pure classifier + type live in the zero-dep spawn-outcome.ts (unit-testable).
export type { SpawnOutcome } from "./spawn-outcome.ts";

// Global FALLBACK as a "provider/id" flag string — the ordered-retry tail appended by orderedFallbacks().
const GLOBAL_FALLBACK_FLAG = `${FALLBACK.provider}/${FALLBACK.id}`;

// 0b: stable session key per {agent, project}. Sanitized git-root path → zero collision.
function findGitRoot(cwd: string): string | null {
  let dir = resolve(cwd);
  while (true) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break; // filesystem root
    dir = parent;
  }
  return null;
}

export function sessionKey(agent: string | undefined, cwd: string): string {
  const agentName = agent ?? "default";
  const root = findGitRoot(cwd) ?? cwd;
  const sanitized = root.replace(/[^a-zA-Z0-9]/g, "-").replace(/^-+|-+$/g, "");
  return `${agentName}--${sanitized}`;
}

// 0c: rotate (NOT truncate) once a session file exceeds budget. Truncation is unsafe
// for tree-structured sessions (dangling parentId refs); rotation archives the full
// file and starts fresh. renameSync is atomic on POSIX; racing callers are safe (the
// loser's ENOENT is swallowed by the catch). NOTE: repeated rotations overwrite
// .archive.jsonl — only the most recent generation is kept (older sub-agent context
// is stale anyway).
const MAX_SESSION_BYTES = 100_000; // ~25K tokens of JSONL

// Wrapper-hang fix (2026-12-16) part A delays. The completion path in spawnSub resolves the
// spawn on the sub-agent's FINAL message; these bound the two waits around that resolve: a
// short quiescence so trailing stdout lines land before the buffer freezes, and a grace
// before killProc bounds the child's remaining life (a healthy — unref'd — child exits
// naturally inside it; a pinned one is reaped by the existing SIGTERM→SIGKILL escalation).
const COMPLETION_QUIESCENCE_MS = 250;
const POST_COMPLETION_GRACE_MS = 2000;

export function rotateIfNeeded(filePath: string): void {
  try {
    const stat = statSync(filePath);
    if (stat.size < MAX_SESSION_BYTES) return;
    const archivePath = filePath.replace(/\.jsonl$/, ".archive.jsonl");
    renameSync(filePath, archivePath);
  } catch {
    // File doesn't exist yet (first dispatch) — nothing to rotate.
  }
}

// 1a: accumulated token/cost usage for one spawn, summed across assistant turns.
// Oracle Q7 caveat: input/output summed across turns OVER-count (each turn re-sends
// full context). Rely on `cost` (summed) + `contextTokens` (last-wins) for decisions;
// raw input/output sums are advisory only.
export interface UsageStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  contextTokens: number; // last-wins — current context size
  turns: number;
}

/** Merge usage across primary + fallback retry. Sums cost/tokens/turns; contextTokens last-wins. */
function mergeUsage(a: UsageStats | undefined, b: UsageStats | undefined): UsageStats | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: a.cost + b.cost,
    contextTokens: b.contextTokens, // last-wins (fallback ran last)
    turns: a.turns + b.turns,
  };
}

export interface Persona {
  name: string;
  description: string;
  tools: string;
  model?: string;
  /** Operator-only vehicle marker (dispatch-guard.ts, C10 layer 1): frontmatter
   *  `operatorOnly: true` — the auto dispatch path onto this persona bounces without
   *  the operator dispatch marker. Explicit agent= stays legal. */
  operatorOnly?: boolean;
  systemPrompt: string;
}

export interface SpawnResult {
  output: string;
  code: number;
  elapsedMs: number;
  modelFlag: string;
  thinkingLevel?: string;
  rationale: string;
  source: string;
  toolCount: number;
  /** Edit 7: classified spawn outcome. REQUIRED — set on every resolveAndSpawn return path
   *  (spawn.ts isn't machine-tsc'd, so the required type documents intent; setting it on all
   *  paths is what delivers the contract). Consumers (index.ts, chain-runner) read this directly. */
  outcome: SpawnOutcome;
  downshiftedFrom?: string;
  usage?: UsageStats;
}

/**
 * PORT-PLAN-v0.40 ③ live-error fallback gate + outcome classification live in the zero-dep
 * spawn-outcome.ts module (pure, unit-testable — spawn.ts can't be imported by tests).
 */
export function loadPersona(name: string): Persona | undefined {
  const file = join(os.homedir(), ".pi", "agent", "agents", `${name}.md`);
  if (!existsSync(file)) return undefined;
  const raw = readFileSync(file, "utf-8");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return undefined;
  const fm: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx > 0) fm[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return {
    name: fm.name ?? name,
    description: fm.description ?? "",
    tools: fm.tools ?? "read,grep,find,ls",
    model: fm.model || undefined,
    operatorOnly: fm.operatorOnly === "true" || undefined,
    systemPrompt: m[2].trim(),
  };
}

export interface SpawnProgress {
  chunk: string;
  toolCount: number;
  modelFlag?: string;
}

/** Build the full --append-system-prompt arg: persona systemPrompt + optional handoff context.
 * 4 cases: persona+context / persona-only / context-only / neither→undefined. Exported for testing. */
export function buildFullSystemPrompt(personaPrompt: string | undefined, context: string | undefined): string | undefined {
  if (personaPrompt && context) return `${personaPrompt}\n\n## Handoff Context\n${context}`;
  if (personaPrompt) return personaPrompt;
  if (context) return `## Handoff Context\n${context}`;
  return undefined;
}

const HANDOFF_CAP = 2000;

export function spawnSub(
  category: TaskCategory,
  task: string,
  agent: string | undefined,
  ctx: ExtensionContext,
  resolved: { modelFlag: string; thinkingLevel?: string; rationale: string },
  persona: Persona | undefined,
  cwd?: string,
  onProgress?: (p: SpawnProgress) => void,
  signal?: AbortSignal,
  context?: string,
  budgets?: ResolvedBudgets,
  toolsOverride?: string,
  skillOverride?: string,
  /** Edit 7: wall-clock timeout (ms) for this spawn. Opt-in — undefined/<=0 ⇒ no timer (today's
   *  behavior). On expiry the child is SIGTERM→SIGKILL'd (killProc escalation) and the spawn
   *  resolves with `timedOut: true` + whatever partial output was captured. */
  timeoutMs?: number,
): Promise<{ output: string; code: number; elapsedMs: number; toolCount: number; usage: UsageStats | undefined; timedOut: boolean; inbandError?: string }> {
  // Category tool pin (C3/T2): a pinned category strips every persona's + caller's tool list
  // down to the pin — the pin WINS over toolsOverride (F1) and persona frontmatter alike.
  // Today: security-review — a review gate must never hold write tools.
  const tools = pinnedToolsFor(category) ?? toolsOverride ?? persona?.tools ?? "read,grep,find,ls";
  const needsBash = tools.includes("bash");

  const dir = join(os.homedir(), ".pi", "agent", "sessions", "orch-engine");
  mkdirSync(dir, { recursive: true });
  // 0b: stable session file per {agent, project} — resumable across dispatches.
  const sessionFile = join(dir, `sub-${sessionKey(agent, cwd ?? ctx.cwd)}.jsonl`);
  // 0c: rotate the stable file past budget before resuming (NOT truncate).
  rotateIfNeeded(sessionFile);

  const args = ["--mode", "json", "-p", "--session", sessionFile];
  args.push("--no-extensions");
  if (needsBash) {
    args.push("-e", join(os.homedir(), ".pi", "agent", "extensions", "mini-damage-control.ts"));
  }
  args.push("--tools", tools);
  args.push("--thinking", resolved.thinkingLevel ?? "off");
  args.push("--model", resolved.modelFlag);
  // ④ (PORT-PLAN-v0.40): pin a skill to the child via pi's `--skill <path>` flag. Additive — the
  // child keeps its own skill discovery; this just guarantees one is loaded. Bare name resolves
  // under ~/.pi/agent/skills/ (mirrors loadPersona); a value containing "/" is a literal path.
  if (skillOverride) {
    const skillPath = skillOverride.includes("/")
      ? skillOverride
      : join(os.homedir(), ".pi", "agent", "skills", skillOverride);
    if (existsSync(skillPath)) args.push("--skill", skillPath);
    else console.warn(`[spawnSub] skill '${skillOverride}' not found at ${skillPath} — skipping --skill`);
  }
  // Soft cap on handoff context: truncate + warn if exceeded (don't reject — legitimate large handoffs exist).
  let effectiveContext = context;
  if (context && context.length > HANDOFF_CAP) {
    effectiveContext = context.slice(0, HANDOFF_CAP) + `\n…[handoff truncated at ${HANDOFF_CAP} chars]`;
    if (ctx.hasUI) ctx.ui.notify(`⚠ Handoff context truncated to ${HANDOFF_CAP} chars`, "warning");
    console.warn(`[spawnSub] handoff context truncated from ${context.length} to ${HANDOFF_CAP} chars`);
  }
  const baseSystemPrompt = buildFullSystemPrompt(persona?.systemPrompt, effectiveContext);
  // ① budget nudges: turn/tool soft-wrap warnings injected at launch. Process-mode honest — the
  // hard block/kill itself can't be enforced from the parent (no mid-run channel; spawnSub runs with
  // stdin ignored), so this is a heads-up. Applied here so BOTH the primary and fallback spawns receive it.
  const fullSystemPrompt = appendBudgetNudges(baseSystemPrompt, budgets);
  if (fullSystemPrompt) args.push("--append-system-prompt", fullSystemPrompt);
  args.push(task);

  return new Promise((resolve) => {
    const proc = spawn("pi", args, { cwd: cwd ?? ctx.cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env } });

    // Edit 7 (was TODO Edit 7): wall-clock timeout + robust kill, implemented INSIDE spawnSub (it
    // owns the proc handle — racing from resolveAndSpawn would have nothing to kill). On timeout
    // expiry we flip `timedOut` + killProc; the existing single close-handler then resolves naturally
    // with the partial output + timedOut:true (NO Promise.race — that would need a second resolve
    // path and risks double-settle). Unblocks review-loop Mode A's hung-reviewer INCONCLUSIVE escape
    // (Edit 4a) and ships the kill primitive ①'s future turn-termination will reuse.
    // 0a: Esc/abort must terminate the sub-agent process — no orphan subprocesses.
    let killed = false;
    let escalateTimer: ReturnType<typeof setTimeout> | undefined;
    // SIGTERM → SIGKILL escalation: a child that traps/ignores SIGTERM must not defeat the kill.
    // acceptance.ts runVerify carries the same discipline (escalate, then resolve on close) —
    // NEVER finish() synchronously after a kill: that clears the escalate timer and silently
    // disarms the SIGKILL (runVerify's former synchronous finish was removed as exactly that
    // dead-escalation bug). Here the escalateTimer persists until the close handler clears it.
    // Lives in killProc so EVERY kill path (abort, timeout, ①'s future turn-kill) inherits robust termination.
    const killProc = () => {
      if (killed) return;
      killed = true;
      try { proc.kill("SIGTERM"); } catch { /* already exited */ }
      escalateTimer = setTimeout(() => {
        try { proc.kill("SIGKILL"); } catch { /* already gone */ }
      }, 1000);
    };
    // Edit 7: opt-in wall-clock timer. On expiry → killProc + flip timedOut. Cleared on close/error
    // (the close handler resolves with the partial output + the flag; classifySpawnOutcome turns it
    // into the `timeout` outcome in resolveAndSpawn). <=0/undefined ⇒ no timer ⇒ today's behavior.
    let timedOut = false;
    const timeoutTimer = typeof timeoutMs === "number" && timeoutMs > 0
      ? setTimeout(() => { timedOut = true; killProc(); }, timeoutMs)
      : undefined;
    if (signal) {
      if (signal.aborted) killProc();
      else signal.addEventListener("abort", killProc, { once: true });
    }

    let buf = "";
    let stderrBuf = "";
    let inbandError: string | undefined;
    const chunks: string[] = [];
    let toolCount = 0;
    const usage: UsageStats = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 };
    const startTime = Date.now();

    // Wrapper-hang fix (2026-12-16) part A: resolve the spawn on the sub-agent's
    // SETTLEMENT, not on process exit. On broker desks a bash-capable child loads the
    // mini-dc bridge; its owner child + socket pin the child's event loop forever
    // (un-unref'd — separately unref'd in part C), so `close` never fires after clean
    // completion — the 2026-12-15 dispatch sat red 2h52m with the finished report already
    // buffered in `chunks`. The terminal signal is pi's own "no more automatic work"
    // event, `agent_settled` with `aborted === false` (docs json.md): it fires after the
    // final turn AND after any extension-driven continuation (turn_end /
    // agent_before_settle with continue:true, queued follow-ups), so a continuation
    // extension can never make the wrapper cut a run short. An earlier revision keyed on
    // the final assistant message_end with stopReason "stop"; that is safe only while no
    // loaded extension continues after a stop (twin review of PR #61, finding 1), so the
    // documented settle event is the durable contract. An `agent_settled` with
    // `aborted === true` is an interrupted run and is ignored here: the abort/timeout paths
    // still resolve through `close`. Completion waits out a short quiescence so trailing
    // stdout lines land, settles ONCE with the buffered output, then arms killProc so the
    // child's remaining life stays bounded — a healthy child exits naturally inside the
    // grace, a pinned one is reaped by the SIGTERM→SIGKILL escalation. Single-settle
    // discipline holds: every resolve path funnels through settleNow, and timeout/abort
    // keep their precedence — settlement clears the wall clock (completed work must never
    // be mislabeled "timed out"); an abort landing before the settle resolves as aborted
    // either through `close` or through the settle timer, because classifySpawnOutcome
    // reads signal.aborted, not the settle path.
    //
    // Known overlap window (twin review finding 3, accepted): the primary and the fallback
    // hop share one --session file, and the fallback walk can spawn up to ~2.25 s before the
    // primary's process actually exits (the grace below). Benign: the final assistant
    // message is persisted to the session file BEFORE agent_settled is emitted, so the
    // fallback appends after it. Documented rather than awaited: awaiting the primary's
    // exit here would reintroduce the exit-dependency this fix removes.
    //
    // Exit-code note (twin review finding 2, accepted): the settle path reports code 0 -
    // pi's own stop ⇒ exit-0 semantics - so only a teardown exception AFTER the final
    // message could be masked, and it would still surface in stderrBuf.
    let settled = false;
    let completionStarted = false;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const clearCompletionTimers = () => {
      if (settleTimer) clearTimeout(settleTimer);
      if (graceTimer) clearTimeout(graceTimer);
    };
    const settleNow = (result: { output: string; code: number; elapsedMs: number; toolCount: number; usage: UsageStats | undefined; timedOut: boolean; inbandError?: string }) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      clearCompletionTimers();
      resolve(result);
    };
    const startCompletion = () => {
      if (completionStarted) return;
      completionStarted = true;
      // The work is done — the wall-clock no longer applies (a pending timeout would kill
      // the child mid-grace and mislabel the clean run "timed out"; the remaining-life
      // grace below takes over the bounding job).
      if (timeoutTimer) clearTimeout(timeoutTimer);
      settleTimer = setTimeout(() => {
        const elapsed = Date.now() - startTime;
        const parts: string[] = [chunks.join("")];
        if (inbandError) parts.push(`\n[agent error]\n${inbandError}`);
        if (parts[0].length === 0 && stderrBuf.trim()) parts.push(`\n[stderr]\n${stderrBuf.trim()}`);
        settleNow({ output: parts.join("").trim(), code: 0, elapsedMs: elapsed, toolCount, usage: usage.turns > 0 ? usage : undefined, timedOut, inbandError });
        // Bound the child's remaining life with the existing escalation discipline.
        graceTimer = setTimeout(killProc, POST_COMPLETION_GRACE_MS);
      }, COMPLETION_QUIESCENCE_MS);
    };

    proc.stdout!.setEncoding("utf-8");
    proc.stdout!.on("data", (c: string) => {
      buf += c;
      const lines = buf.split("\n"); buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === "message_update" && ev.assistantMessageEvent?.type === "text_delta") {
            const delta = ev.assistantMessageEvent.delta || "";
            chunks.push(delta);
            onProgress?.({ chunk: delta, toolCount });
          } else if (ev.type === "tool_execution_start") {
            toolCount++;
            onProgress?.({ chunk: "", toolCount });
          } else if (ev.type === "agent_settled") {
            // Wrapper-hang fix (part A): pi's no-more-automatic-work event is the terminal
            // signal (see startCompletion). An aborted settle is an interrupted run and
            // leaves completion to the abort/timeout paths.
            if (ev.aborted === false) startCompletion();
          } else if (ev.type === "message_end") {
            const msg = ev.message;
            // Error detection. NOTE: path corrected to ev.message.stopReason — the prior
            // `ev.stopReason` read was at the wrong level (latent; errors fell through to
            // the code/stderr fallback). Discovered while empirically verifying 1a.
            if (msg?.stopReason === "error") {
              inbandError = msg.errorMessage || ev.errorMessage || ev.error || "agent ended with stopReason=error";
            }
            // 1a: capture usage from assistant message_end events.
            if (msg?.role === "assistant" && msg.usage) {
              const u = msg.usage;
              usage.input += u.input || 0;
              usage.output += u.output || 0;
              usage.cacheRead += u.cacheRead || 0;
              usage.cacheWrite += u.cacheWrite || 0;
              usage.cost += u.cost?.total || 0;
              usage.contextTokens = u.totalTokens || 0; // last-wins (current context size)
              usage.turns++;
            }
          }
        } catch { /* partial JSON — wait for more data */ }
      }
    });

    proc.stderr!.setEncoding("utf-8");
    proc.stderr!.on("data", (c: string) => { stderrBuf += c; });

    proc.on("close", (code) => {
      // Edit 7 review-fix (morpheus): drop the `!killed` guard. Pre-Edit-7 it was a safe micro-opt
      // (abort was the only kill cause, and {once:true} already auto-removed on fire). Post-Edit-7
      // TIMEOUT is a 2nd kill cause that sets killed=true WITHOUT the abort listener firing, so the
      // guard would LEAK the listener on the shared signal (widened by chain/reviewer reuse).
      // removeEventListener is idempotent; matches acceptance.ts runVerify's unconditional removal.
      if (signal) signal.removeEventListener("abort", killProc);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (escalateTimer) clearTimeout(escalateTimer);
      clearCompletionTimers();
      const elapsed = Date.now() - startTime;
      const raw = chunks.join("");
      const parts: string[] = [raw];
      if (inbandError) parts.push(`\n[agent error]\n${inbandError}`);
      if ((code !== 0 || parts[0].length === 0) && stderrBuf.trim()) parts.push(`\n[stderr]\n${stderrBuf.trim()}`);
      settleNow({ output: parts.join("").trim(), code: code ?? 1, elapsedMs: elapsed, toolCount, usage: usage.turns > 0 ? usage : undefined, timedOut, inbandError });
    });

    proc.on("error", (err) => {
      // Edit 7 review-fix: unconditional removal (see close handler note) — the !killed guard leaks.
      if (signal) signal.removeEventListener("abort", killProc);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (escalateTimer) clearTimeout(escalateTimer);
      clearCompletionTimers();
      const elapsed = Date.now() - startTime;
      settleNow({ output: `spawn error: ${err.message}\n[stderr]\n${stderrBuf.trim() || "(none)"}`, code: 1, elapsedMs: elapsed, toolCount, usage: usage.turns > 0 ? usage : undefined, timedOut });
    });
  });
}

export interface ResolveAndSpawnOptions {
  modelOverride?: string;
  thinkingOverride?: string;
  context?: string;
  budgets?: ResolvedBudgets;
  /** F1 (②b): force a tools list overriding the persona's — used to guarantee the independent
   *  reviewer is read-only regardless of `review.agent` (integrity: it can't tamper with the work). */
  toolsOverride?: string;
  /** ④ (PORT-PLAN-v0.40): pin a skill to the spawned child via pi's `--skill <path>` flag. A bare
   *  name resolves under ~/.pi/agent/skills/ (mirrors loadPersona); a value containing "/" is a
   *  literal path. Additive — unset = no change to the child's normal skill discovery. */
  skill?: string;
  /** Edit 7: wall-clock timeout (ms) for each spawn. Opt-in — undefined ⇒ no timer (today's
   *  behavior). On expiry the spawn is SIGTERM→SIGKILL'd and the dispatch ABORTs with a distinct
   *  `timeout` outcome (retrying the fallback won't help a hung model). BEST-EFFORT, not a hard
   *  bound: a child stuck in uninterruptible sleep (D state) ignores both signals and can't be
   *  killed — the spawn hangs despite the timer. Bounds the normal hung-model/trapped-signal case. */
  timeoutMs?: number;
}

export async function resolveAndSpawn(
  pi: ExtensionAPI,
  task: string,
  category: TaskCategory,
  agent: string | undefined,
  cwd: string | undefined,
  ctx: ExtensionContext,
  onProgress?: (p: SpawnProgress) => void,
  signal?: AbortSignal,
  agentSource?: string,
  options?: ResolveAndSpawnOptions,
): Promise<SpawnResult> {
  const { modelOverride, thinkingOverride, context, budgets, toolsOverride, skill, timeoutMs } = options ?? {};
  const persona = agent ? loadPersona(agent) : undefined;
  if (agent && !persona) {
    return {
      output: `Error: persona '${agent}' not found in ~/.pi/agent/agents/`,
      code: 1,
      elapsedMs: 0,
      modelFlag: "",
      rationale: "persona-not-found",
      source: "error",
      toolCount: 0,
      outcome: "error",
    };
  }

  const tierDefault = resolveModel(category, ctx.modelRegistry);
  // clarify-override (interactive TUI) takes precedence over persona, then tier-map. Inherits the
  // isAvail + FALLBACK downshift below, so an unavailable override downshifts instead of failing.
  let modelFlag = modelOverride ?? persona?.model ?? tierDefault.modelFlag;
  let thinkingLevel = thinkingOverride ?? tierDefault.thinkingLevel;
  // Attribution precedence: explicit model > persona pin > registry-miss fallback (resolveModel's
  // classification — retained even when agentSource is set, so the dispatch-log record and the
  // returned result name the ACTUAL fallback model) > agentSource/tier-map primary. The
  // unavailable/exhausted downshift legs below overwrite both source and rationale.
  let source: string = modelOverride
    ? "clarify-override"
    : persona?.model
      ? "persona-override"
      : tierDefault.source === "fallback"
        ? "fallback"
        : (agentSource ?? "tier-map");
  let rationale = modelOverride
    ? `clarify override (thinking ${thinkingLevel ?? "off"})`
    : persona?.model
      ? `persona override (thinking ${tierDefault.thinkingLevel ?? "off"} from tier-map)`
      : tierDefault.rationale;

  const available = ctx.modelRegistry.getAvailable();
  const isAvail = (mf: string) => {
    const sep = mf.indexOf("/");
    return available.some((m) => m.provider === mf.slice(0, sep) && m.id === mf.slice(sep + 1));
  };
  let downshiftedFrom: string | undefined;
  if (!isAvail(modelFlag)) {
    // Primary unavailable (no configured key). Walk the per-tier fallback chain then the global
    // FALLBACK tail, picking the FIRST available (PORT-PLAN-v0.40.md ③). Previously this leapt
    // straight to the global FALLBACK, ignoring the per-tier array entirely.
    // buildFallbackChain suppresses the global tail for family-locked categories (C2) — no
    // cross-tier substitution; a fully unavailable family is the DISTINCT loud error below.
    downshiftedFrom = modelFlag;
    const candidates = buildFallbackChain(category, modelFlag, tierDefault.fallbackFlags, GLOBAL_FALLBACK_FLAG);
    const pick = candidates.find(isAvail);
    if (pick) {
      modelFlag = pick;
      // F1: the hop carries the tier's thinking level (override wins; "high" floor) — a retry
      // must not silently drop an apex category to @high.
      thinkingLevel = hopThinkingLevel(thinkingOverride, tierDefault.thinkingLevel);
      source = "downshift-unavailable";
      rationale = `${downshiftedFrom} unavailable (no configured key) → fell back to ${pick}`;
      if (ctx.hasUI) ctx.ui.notify(`⚠ ${downshiftedFrom} unavailable → downshifted to ${pick}`, "info");
    } else if (FAMILY_LOCKED_CATEGORIES.has(category)) {
      // [ORACLE CONDITION 3]: family-locked exhaustion — DISTINCT from the dispatch-guard bounce
      // ("vehicle unavailable", not "not authorized"); never a silent strong-for-flash substitution.
      return {
        output: familyExhaustedMessage(category),
        code: 1,
        elapsedMs: 0,
        modelFlag,
        thinkingLevel,
        rationale: "family-locked: whole model family unavailable — operator-only vehicle unavailable",
        source: "family-exhausted",
        toolCount: 0,
        outcome: "error",
      };
    } else {
      return {
        output: `Dispatch aborted: '${downshiftedFrom}' is unavailable (no configured key) and no fallback in [${candidates.join(", ")}] has a key either. Run /tiers to see which models have keys.`,
        code: 1,
        elapsedMs: 0,
        modelFlag,
        thinkingLevel,
        rationale,
        source: "error",
        toolCount: 0,
        outcome: "error",
      };
    }
  }

  // Inject the resolved modelFlag into every progress emission so the parent widget can show
  // the active model during a run (reads the live `modelFlag` let, so a fallback/downshift is
  // reflected on the retried spawn). spawnSub itself stays unchanged.
  const progressWithModel = onProgress ? (p: SpawnProgress) => onProgress({ ...p, modelFlag }) : undefined;
  const primary = await spawnSub(category, task, agent, ctx, { modelFlag, thinkingLevel, rationale }, persona, cwd, progressWithModel, signal, context, budgets, toolsOverride, skill, timeoutMs);
  let { output, code, elapsedMs, toolCount, usage } = primary;
  // Edit 7: track whether ANY spawn in this dispatch timed out (primary or a fallback). Classified
  // once, below, via classifySpawnOutcome — aborted > timeout > done/error.
  let dispatchTimedOut = primary.timedOut;

  // Cross-provider fallback chain when the primary fails SOFT (empty output — Z-AI quota
  // exhaustion) or LOUD (in-band agent error — e.g. opencode-go monthly-cap 429
  // GoUsageLimitError, which surfaces as an error event, not silence). Walk the per-tier
  // fallbackModels array in order, then the global FALLBACK tail, spawning each available model
  // until one produces output; merge usage/elapsed/tools across all hops. Mirrors upstream
  // "auto-trigger on rate-limit/overload" detection — empty-output is the Z-AI manifestation; the
  // in-band-error half of live 429/529 detection (PORT-PLAN-v0.40.md ③) shipped 2026-08-16.
  // Previously this tried exactly ONE fallback.
  // Edit 7: a timed-out dispatch ABORTs the fallback chain — retrying won't help a hung model.
  // (dispatchTimedOut breaks AFTER the first timeout, so worst-case wall-clock = timeoutMs × the
  // number of fallback candidates that hang before one succeeds or all are tried — not a per-dispatch budget.)
  // R2: mini-dc refusals are POLICY denials, not model failures — never downshift on them
  // (design-v0.2 (v); sis-verdict C1 structural cure + C3 marker as secondary defense).
  // F1 (sis R2-review): tri-state annotation — if the PRIMARY's output/error carries the mini-dc
  // refusal marker, this is a policy denial, not a model failure; name it in the rationale and
  // skip the downshift walk entirely (the same denial recurs on every rung).
  if (isMinidcRefusal(output, primary.inbandError)) {
    rationale = "mini-dc refusal — not a model failure; no downshift";
  }
  if (shouldWalkAfterFailure(output.length, primary.inbandError, dispatchTimedOut, output) && !signal?.aborted) {
    const candidates = buildFallbackChain(category, modelFlag, tierDefault.fallbackFlags, GLOBAL_FALLBACK_FLAG).filter(isAvail);
    if (candidates.length > 0) {
      const exhaustedFrom = modelFlag;
      const retriedWith: string[] = [];
      for (const cand of candidates) {
        retriedWith.push(cand);
        modelFlag = cand;
        // F1: every exhausted-walk rung carries the tier's thinking level (override wins; "high"
        // floor) — union max across the chain, as the tier rationales claim.
        thinkingLevel = hopThinkingLevel(thinkingOverride, tierDefault.thinkingLevel);
        const fbResult = await spawnSub(category, task, agent, ctx, { modelFlag, thinkingLevel, rationale }, persona, cwd, progressWithModel, signal, context, budgets, toolsOverride, skill, timeoutMs);
        elapsedMs += fbResult.elapsedMs;
        toolCount += fbResult.toolCount;
        usage = mergeUsage(usage, fbResult.usage);
        if (fbResult.timedOut) { dispatchTimedOut = true; break; } // ABORT on timeout
        // A hop that ALSO errored in-band (e.g. its own 429) is NOT success — keep walking.
        if (isMinidcRefusal(fbResult.output, fbResult.inbandError)) {
          // R2: a hop refused by mini-dc — surface it as the result; do NOT keep walking
          // (the same denial recurs on every rung) and do NOT count it as a rescue.
          output = fbResult.output;
          code = fbResult.code;
          downshiftedFrom = modelFlag;
          source = "downshift-exhausted";
          rationale = `mini-dc refusal on fallback hop — not a model failure; walk halted, no rescue counted`;
          break;
        }
        if (!shouldWalkAfterFailure(fbResult.output.length, fbResult.inbandError, false, fbResult.output)) {
          output = fbResult.output;
          code = fbResult.code;
          break;
        }
      }
      downshiftedFrom = exhaustedFrom;
      source = "downshift-exhausted";
      if (output.length > 0) {
        rationale = `${exhaustedFrom} failed (empty output or in-band error — likely quota/limit) → retried with ${retriedWith.join(" → ")}`;
        if (ctx.hasUI) ctx.ui.notify(`⚠ ${exhaustedFrom} exhausted → retried with ${retriedWith.join(" → ")}`, "info");
      } else {
        output = `${exhaustedFrom} and fallback${retriedWith.length > 1 ? "s" : ""} ${retriedWith.join(", ")} all failed (empty output or in-band error). Check quota or run /tiers to verify model availability.`;
        code = 1;
        rationale = `all of ${[exhaustedFrom, ...retriedWith].join(" → ")} failed (empty or in-band error)`;
      }
    }
  }

  // [ORACLE CONDITION 3]: family-locked category with NOTHING rescued — the whole model family
  // is drained (quota-empty primaries + no available fallback keys) or every hop failed. This is
  // the DISTINCT loud exhaustion error ("vehicle unavailable"), never a silent cross-tier
  // substitution and never the generic exhausted message. Abort/timeout classifications keep
  // their own outcome — those are not family exhaustion.
  if (FAMILY_LOCKED_CATEGORIES.has(category) && output.trim().length === 0 && !dispatchTimedOut && !signal?.aborted) {
    output = familyExhaustedMessage(category);
    code = 1;
    source = "family-exhausted";
    rationale = "family-locked: whole model family unavailable or exhausted — operator-only vehicle unavailable";
  }

  // Edit 7: classify once from the accumulated kill causes + final exit code. aborted > timeout
  // (operator's intentional Esc wins the race window) > done/error (by code). Replaces the prior
  // `code === 0 ? "done" : "error"` — timeout/aborted now surface distinctly.
  const outcome = classifySpawnOutcome({ timedOut: dispatchTimedOut, aborted: !!signal?.aborted, code });

  pi.appendEntry("dispatch-log", {
    category,
    modelFlag,
    thinkingLevel: thinkingLevel ?? "off",
    rationale,
    source,
    agent: agent ?? null,
    cwd: cwd ?? ctx.cwd,
    cwdOverride: cwd ? true : false,
    outcome,
    elapsedMs,
    task: task.slice(0, 200),
    ...(downshiftedFrom ? { downshiftedFrom } : {}),
    ...(usage ? { usage } : {}),
    ...(budgets ? { budget: budgets.enforcement, ...(budgets.warnings.length ? { budgetWarnings: budgets.warnings } : {}) } : {}),
  });

  return {
    output,
    code,
    elapsedMs,
    modelFlag,
    thinkingLevel,
    rationale,
    source,
    toolCount,
    outcome,
    ...(downshiftedFrom ? { downshiftedFrom } : {}),
    ...(usage ? { usage } : {}),
  };
}
