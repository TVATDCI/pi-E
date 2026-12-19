/**
 * Layer 2 — category → {provider, id, thinkingLevel} tier map for the Orchestration Engine.
 * Probe evidence: PROBE-RESULTS.md. Dated reroute/demotion history lives in the root CHANGELOG.md
 * — this file carries live constraints only (tier-map-comment-hygiene test enforces).
 *
 * Category names/semantics are the dispatch vocabulary (prompts, skills, operator muscle memory
 * key on them; oh-my-openagent port lineage in CHANGELOG.md). Do NOT rename.
 *
 * ─── Z AI GLM Coding Plan (zai-coding-cn) — LEGACY PLAN V2 Max-Quarterly ─────────────
 * Models: real models on the plan: GLM-5.3, GLM-5.3-Flash, GLM-5.4 (both endpoints: api.z.ai/api/anthropic
 *   + open.bigmodel.cn/api/coding/paas/v4, pi's endpoint). Other glm-* ids are call-time aliases.
 *   (Alias map and quota multipliers are NOT documented here until the plan docs settle; see
 *   the model-audit skill for the live list.)
 * glm-5.3-flash: native multimodal, thinking CANNOT be disabled — "off"/"minimal" stamps are
 *   tolerated no-ops (model reasons regardless).
 * glm-*-highspeed variants: unused by operator choice (never planned). Vision ids are out of
 *   plan scope — picker clutter only.
 * Quota = V2 PROMPTS (Max-Quarterly: ~1,600/5h · ~8,000/week; 1 prompt ≈ 15–20 model
 *   invocations) with hard 5h/weekly windows. MCP servers (Web Search / Web Reader /
 *   Zread — wired at ~/.config/mcp/mcp.json, pi-only) run on a DEDICATED monthly quota — NOT the
 *   prompt quota.
 * ⚠ NO balance fallback: exhausted quota = hard fail until the 5h window resets.
 * PEAK WINDOW: Mon–Fri 14:00–18:00 SGT = 06:00–10:00 UTC (PEAK_UTC_* below) — GLM-5.3 bills
 *   3× inside it, flash 1.2×; off-peak flash is 0.4× (the floor). Schedule 5.3-class BULK work
 *   (sweeps, batch dispatches) outside the window; evening/night sessions are optimal.
 * FLASH-FIRST DOCTRINE: mechanical/execution categories
 *   (quick, unspecified-low=DEFAULT, writing, visual-engineering, research, git-commit-message)
 *   are flash-primary — the loop's verification machinery converts quality risk into a cheap
 *   retry, so flagship adds ~nothing at execution nodes. Flagships stay LOCKED at judging
 *   nodes (unspecified-high, deep, ultrabrain) per STRONG-MODEL-AT-JUDGING.
 * ⚠ SELECTOR ≠ SUBSCRIPTION: pi's picker lists the full platform catalog; plan scope is
 *   enforced at CALL TIME. Never add unverified models here.
 * ⚠ FOOTGUN: pi's built-in zai provider default is glm-5.1 — an alias now; still avoid
 *   bare-provider fallbacks; scoped-models + this map are safe.
 * ⚠ opencode-go/deepseek-v4-flash & -pro: 403 region-blocked (China-hosted, workspace opt-in
 *   required) — never route there.
 *
 * ─── STRONG-MODEL-AT-JUDGING INVARIANT ──────────────────────────────────────
 * unspecified-high / deep / ultrabrain / security-review: primaries, per-tier fallbacks AND the
 * global FALLBACK tail land ONLY on strong-tier flagships (glm-5.x · kimi · grok-4.7 ·
 * qwen3.8-max · gpt-5.6-luna) — never FREE/cheap (deepseek-v4-flash-free, ling-*-flash-free,
 * minimax-m2.7). security-review's per-tier chain is additionally glm-family-ONLY. One
 * cheap-model review in a fan-out cascades untraceably. AGENTS.md "Model
 * selection" mirrors this — update both files when touching judging chains.
 *
 * ─── ROUTING GUARDRAIL ──────────────────────────────────────────────────────
 * "Deep models loop on vague goals." Reserve deep/ultrabrain/unspecified-high for tasks that
 * arrive scoped, with explicit goals + completion criteria; route vague/intent-shaped work
 * (UX, product, planning) DOWN to writing/unspecified-low, not UP to deep.
 *
 * MODEL CHURN IS HIGH — re-verify the callable sets before trusting this map.
 */

import type { ToolBudgetConfig, TurnBudgetConfig } from "../budgets/types.ts";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Category names — the dispatch vocabulary (oh-my-openagent port lineage: CHANGELOG.md).
 * Do NOT rename without updating the persona prompts/skills that key on these.
 */
export type TaskCategory =
  | "quick" // short fast tasks
  | "unspecified-low" // low-effort fallback (also DEFAULT_CATEGORY)
  | "unspecified-high" // high-effort fallback
  | "deep" // autonomous research/execution
  | "ultrabrain" // hardest logic
  | "writing" // prose/docs
  | "visual-engineering" // UI/frontend/styling code (vision-capable preferred)
  | "artistry" // creative/design (multimodal judgment)
  | "research" // web/docs/package research (keyless composite search; general free-text web = known gap)
  | "git-commit-message" // trivial git ops
  | "security-review" // deep read-only security gate (strong glm-only chain; operator seat)
  | "local-research"; // really-local synthesis + housekeeping — OPERATOR-ONLY flash vehicle

/** Pi thinking levels. null-able per model via thinkingLevelMap. "max" per pi-ai
 *  types.d.ts (accepted by --thinking; z.ai glm-5.3: reasoning_effort max = default +
 *  recommended for coding). */
export type ThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export interface FallbackModel {
  provider: string;
  id: string;
}

export interface TierEntry {
  provider: string;
  id: string;
  /**
   * Recommended thinking level for this category. L3 (the dispatch tool) decides
   * whether to honor it — the verified spawn pattern currently hardcodes `--thinking off`.
   * OPEN L3 DECISION: honor per-category thinking, or stay `off` everywhere? See HANDOFF.
   */
  thinkingLevel?: ThinkingLevel;
  /** Surfaced in logs/receipts — load-bearing for observable tuning. */
  rationale: string;
  /**
   * ORDERED cross-provider fallback chain (PORT-PLAN-v0.40.md ③). Tried in order by spawn.ts when
   * the primary is unavailable (no key) or returns empty (quota exhausted — the Z-AI plan has NO
   * balance fallback, so exhaustion = hard fail = empty output), and by resolveModel at
   * resolution time when the tier model is not in the registry (first rung present in the
   * registry wins; family-locked categories suppress the global tail). Cross-provider entries
   * survive a single provider's outage/quota drain. The global FALLBACK const is always appended
   * as the final tail by orderedFallbacks(), so every category has at least one retry.
   * Strong-model-at-judging invariant: the judging categories
   * (deep/ultrabrain/unspecified-high/security-review) carry arrays that land ONLY on
   * strong-tier flagships (STRONG_FLAGSHIP_RE) — never cheap/FREE tiers (see header comment). */
  fallbackModels?: FallbackModel[];
  /**
   * Per-dispatch turn/tool budget DEFAULTS (PORT-PLAN-v0.40.md ①). Read-only categories carry
   * generous turn budgets to bound runaway recon; writers carry NONE by default (conservative
   * policy — never hard-cap mutation workers). Resolved in budgets/resolver.ts; enforced as a
   * launch-time prompt-nudge in spawn.ts. usageBudget is session-level, NOT per-category. */
  turnBudget?: TurnBudgetConfig;
  toolBudget?: ToolBudgetConfig;
}

export interface ResolvedModel {
  /** The literal `--model` flag value, e.g. "zai-coding-cn/glm-5.3". */
  modelFlag: string;
  provider: string;
  id: string;
  thinkingLevel?: ThinkingLevel;
  category: TaskCategory;
  rationale: string;
  /** "tier-map" | "fallback" (tier model missing, used configured fallback). */
  source: "tier-map" | "fallback";
  /** Ordered retry chain as "provider/id" strings (per-tier fallbackModels; the global FALLBACK tail
   *  is appended by spawn.ts via orderedFallbacks). Possibly empty. Walked on unavailable + empty. */
  fallbackFlags: string[];
}

/** Minimal slice of Pi's ModelRegistry. Framework-agnostic → unit-testable. */
export interface ModelRegistryLike {
  find(
    provider: string,
    id: string,
  ): { provider: string; id: string } | undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Peak window (UTC): GLM-5.3 bills 3×, flash 1.2× inside it; off-peak flash 0.4× (the floor).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Peak window in UTC hours. 14:00–18:00 UTC+8 → 06:00–10:00 UTC.
 * Berlin operator works outside 08:00–12:00 local (= peak), so this is usually moot,
 * but L3 may consult it to downshift to a flash tier if a dispatch lands in peak —
 * prefer flash tiers inside the window for bulk work. Peak multipliers DO apply —
 * keep this helper live.
 */
export const PEAK_UTC_HOUR_START = 6;
export const PEAK_UTC_HOUR_END = 10; // exclusive

export function isPeakHours(now = new Date()): boolean {
  const h = now.getUTCHours();
  return h >= PEAK_UTC_HOUR_START && h < PEAK_UTC_HOUR_END;
}

// ─────────────────────────────────────────────────────────────────────────────
// The map — 10 of 12 categories zai-plan-primary (glm-5.3 / glm-5.3-flash); ultrabrain and
// artistry are opencode-go-primary. Fallback chains are ordered + cross-provider; spawn.ts
// appends the global FALLBACK tail via orderedFallbacks() and walks it on unavailable-primary
// and empty-output (quota exhaustion).
// ─────────────────────────────────────────────────────────────────────────────
export const TIERS: Record<TaskCategory, TierEntry> = {
  quick: {
    provider: "zai-coding-cn",
    id: "glm-5.3-flash",
    fallbackModels: [
      { provider: "opencode-go", id: "gpt-5.6-luna" },
      { provider: "opencode-go", id: "glm-5.3-flash" },
      { provider: "opencode", id: "glm-5.3-flash" },
    ],
    thinkingLevel: "off",
    turnBudget: { maxTurns: 12 },
    rationale:
      "Short fast tasks; zai/glm-5.3-flash (3×-quota flash; thinking-off stamp tolerated). Fallbacks: opencode-go/gpt-5.6-luna  → opencode-go/glm-5.3-flash → opencode/glm-5.3-flash.",
  },
  "unspecified-low": {
    provider: "zai-coding-cn",
    id: "glm-5.3-flash",
    fallbackModels: [
      { provider: "opencode-go", id: "gpt-5.6-luna" },
      { provider: "opencode", id: "glm-5.3-flash" },
    ],
    thinkingLevel: "off",
    rationale:
      "Routine low-effort fallback (also DEFAULT_CATEGORY); zai/glm-5.3-flash (moved 2026-09-08, operator go: V2 Max 20×-Lite volume removed the Pro-era preserve-plan-credits rationale; direct call drops the opencode-go router hop/dependency). Fallbacks: opencode-go/gpt-5.6-luna (external diversity) → opencode/glm-5.3-flash.",
  },
  "unspecified-high": {
    provider: "zai-coding-cn",
    id: "glm-5.3",
    fallbackModels: [
      { provider: "opencode-go", id: "glm-5.3" },
      { provider: "opencode", id: "glm-5.3" },
    ],
    thinkingLevel: "high",
    rationale:
      "High-effort fallback; zai/glm-5.3 @high. Fallbacks: opencode-go/glm-5.3 → opencode/glm-5.3.",
  },
  deep: {
    provider: "zai-coding-cn",
    id: "glm-5.4",
    fallbackModels: [
      { provider: "opencode-go", id: "qwen3.8-max" },
      { provider: "opencode-go", id: "glm-5.3" },
      { provider: "opencode", id: "glm-5.3" },
    ],
    thinkingLevel: "max",
    rationale:
      "Deep codebase investigation/execution; zai/glm-5.4 @max (z.ai-recommended for coding; more token-efficient than 5.3 at max). Fallbacks: opencode-go/qwen3.8-max → opencode-go/glm-5.3 → opencode/glm-5.3.",
  },
  ultrabrain: {
    provider: "opencode-go",
    id: "kimi-k3.1-pro",
    fallbackModels: [
      { provider: "opencode-go", id: "grok-4.7" },
      { provider: "opencode-go", id: "kimi-k3" },
      { provider: "opencode-go", id: "qwen3.8-max" },
      { provider: "zai-coding-cn", id: "glm-5.4" },
    ],
    thinkingLevel: "xhigh",
    rationale:
      "Hardest logic; opencode-go/kimi-k3.1-pro @xhigh (captain-worded trial 2026-11-04: new primary, live-proven by the oracle consults 2026-10-31 + 2026-11-03; union max across the chain; spawn passes the level verbatim). Fallbacks: opencode-go/grok-4.7 (demoted ex-primary) → opencode-go/kimi-k3 → opencode-go/qwen3.8-max → zai-coding-cn/glm-5.4.",
  },
  writing: {
    provider: "zai-coding-cn",
    id: "glm-5.3-flash",
    fallbackModels: [
      { provider: "opencode-go", id: "gpt-5.6-luna" },
      { provider: "opencode-go", id: "glm-5.3-flash" },
      { provider: "opencode", id: "gpt-5.6-luna" },
    ],
    thinkingLevel: "medium",
    rationale:
      "Prose/docs; zai-coding-cn/glm-5.3-flash @medium; free tier is client-gated). Fallbacks: opencode-go/gpt-5.6-luna → opencode-go/glm-5.3-flash → opencode/gpt-5.6-luna.",
  },
  "visual-engineering": {
    provider: "zai-coding-cn",
    id: "glm-5.3-flash",
    fallbackModels: [
      { provider: "opencode-go", id: "minimax-m3" },
      { provider: "opencode-go", id: "qwen3.7-plus" },
      { provider: "opencode", id: "glm-5.3-flash" },
    ],
    thinkingLevel: "high",
    rationale:
      "UI/frontend/styling; zai/glm-5.3-flash @high — native multimodal, observes rendered UI (this category's core failure mode). Fallbacks: opencode-go/minimax-m3 → opencode-go/qwen3.7-plus (both vision-capable) → opencode/glm-5.3-flash.",
  },
  artistry: {
    provider: "opencode-go",
    id: "minimax-m3",
    fallbackModels: [
      { provider: "opencode-go", id: "qwen3.8-flash" },
      { provider: "zai-coding-cn", id: "glm-5.3-flash" },
      { provider: "opencode", id: "glm-5.3-flash" },
    ],
    thinkingLevel: "high",
    rationale:
      "Creative/design; opencode-go/minimax-m3 (multimodal judgment. Fallbacks: opencode-go/qwen3.8-flash → zai-coding-cn/glm-5.3-flash → opencode/glm-5.3-flash (multimodal).",
  },
  research: {
    provider: "zai-coding-cn",
    id: "glm-5.3-flash",
    fallbackModels: [
      { provider: "opencode-go", id: "glm-5.3-flash" },
      { provider: "opencode", id: "gpt-5.6-luna" },
    ],
    thinkingLevel: "medium",
    turnBudget: { maxTurns: 20 },
    rationale:
      "Web/docs/package research; zai-coding-cn/glm-5.3-flash @medium via the keyless composite search (Wikipedia+DDG+npm+GitHub; general free-text web = known gap). Fallbacks: opencode-go/glm-5.3-flash → opencode/gpt-5.6-luna.",
  },
  "git-commit-message": {
    provider: "zai-coding-cn",
    id: "glm-5.3-flash",
    fallbackModels: [
      { provider: "opencode-go", id: "gpt-5.6-luna" },
      { provider: "opencode", id: "gpt-5.6-luna" },
      { provider: "opencode", id: "glm-5.3-flash" },
    ],
    thinkingLevel: "off",
    turnBudget: { maxTurns: 6 },
    rationale:
      "Trivial git ops; zai/glm-5.3-flash @off (cheapest flash stamp; thinking-off tolerated). Fallbacks: opencode-go/gpt-5.6-luna → opencode/gpt-5.6-luna → opencode/glm-5.3-flash.",
  },
  "security-review": {
    provider: "zai-coding-cn",
    id: "glm-5.3",
    fallbackModels: [
      { provider: "opencode-go", id: "glm-5.3" },
      { provider: "opencode", id: "glm-5.3" },
    ],
    thinkingLevel: "high",
    turnBudget: { maxTurns: 20 },
    rationale:
      "Deep read-only security review gate; zai/glm-5.3 @high (audit-class reasoning effort). Fallbacks: deep's chain mirrored at implementation time (2026-09-18) and pruned to glm-family STRONG entries only — opencode-go/glm-5.3 → opencode/glm-5.3. Zero flash, zero non-glm in the per-tier chain. Tools category-pinned to read,grep,find,ls (TOOL_PINNED_CATEGORIES).",
  },
  "local-research": {
    provider: "zai-coding-cn",
    id: "glm-5.3-flash",
    fallbackModels: [
      { provider: "opencode-go", id: "glm-5.3-flash" },
      { provider: "opencode", id: "glm-5.3-flash" },
    ],
    thinkingLevel: "off",
    rationale:
      "Really-local synthesis + housekeeping — retrieval/collation of EXISTING local text (pattern-matching, not judgment; no verdicts rendered); zai-coding-cn/glm-5.3-flash quick-shaped (@off; no turnBudget — mutation category, conservative budget policy would warn). Fallbacks: glm flash-family ONLY — opencode-go/glm-5.3-flash → opencode/glm-5.3-flash; the global FALLBACK tail is SUPPRESSED (FAMILY_LOCKED_CATEGORIES) and total family exhaustion is a DISTINCT loud error (familyExhaustedMessage) — never a silent strong-for-flash substitution. OPERATOR-ONLY vehicle: dispatch-guard.ts bounces the auto path without the operator dispatch marker; explicit agent=home-keeper stays legal.",
  },
};

export const DEFAULT_CATEGORY: TaskCategory = "unspecified-low";

/**
 * Read-only categories — safe to bound with turn/tool budgets per the conservative orchestration
 * policy (PORT-PLAN-v0.40.md ①). A turn/tool budget on any OTHER (mutation) category triggers a
 * WARNING from budgets/resolver.ts. Single source of truth for the read-only taxonomy. */
export const READ_ONLY_CATEGORIES: ReadonlySet<TaskCategory> =
  new Set<TaskCategory>([
    "quick",
    "research",
    "git-commit-message",
    "security-review",
  ]);

/** Category-level TOOL PIN — distinct from READ_ONLY_CATEGORIES (which gates the conservative
 * budget policy): a pinned category strips EVERY seated persona's tool list down to the pin,
 * overriding persona frontmatter AND caller toolsOverride alike. Today: security-review — a
 * review gate that can modify what it reviews is a conflict of interest. */
export const TOOL_PINNED_CATEGORIES: ReadonlyMap<TaskCategory, string> =
  new Map([["security-review", "read,grep,find,ls"]]);

/** The category's tool pin, if any (undefined = no pin; persona/caller tools apply). */
export function pinnedToolsFor(
  category: TaskCategory | string,
): string | undefined {
  return category in TIERS
    ? TOOL_PINNED_CATEGORIES.get(category as TaskCategory)
    : undefined;
}

// Last-resort global tail — luna: a current strong flagship (header list) from a DIFFERENT model
// family than the glm rungs immediately above it in most chains (last-rung diversity), and
// already reachable in live chains.
// Luna is the UNIQUELY correct tail — every other strong flagship already sits in deep's or
// ultrabrain's per-tier chains, so as tail it would self-dedupe (orderedFallbacks: tier position
// wins) and silently cancel the global tail on the apex judging categories. Chains already
// containing opencode-go/gpt-5.6-luna exactly dedupe the tail away (their walk ends at their own
// last rung; invariant intact everywhere).
export const FALLBACK = {
  provider: "opencode-go",
  id: "gpt-5.6-luna",
} as const;

/** The SINGLE source of the strong-flagship doctrine — a model id is strong-tier iff it matches.
 * Exported so tests (fallback-resolver, both invariant sites) and future surfaces consume ONE
 * regex instead of re-stating the header list. Anchored per alternative: `kimi-` requires a
 * suffix; fixed ids are $-anchored — rejects `-free`/`-mini` variants. Keep in sync with the
 * header comment's prose list. */
export const STRONG_FLAGSHIP_RE =
  /^(?:glm-5[\w.-]*|kimi-(?!free)[\w.-]+|grok-4\.[67]|qwen3\.8-max|gpt-5\.6-luna)$/;

/** Tier entry for a category, GUARDED: an unknown/invalid category (e.g. an unvalidated teams.yaml
 *  member.category / default_category, or a typo) falls back to DEFAULT_CATEGORY instead of
 *  returning undefined and crashing the caller. Closes the unguarded `TIERS[category]` path
 *  at BOTH the dispatch site (index.ts) and the chain site (chain-runner.ts).
 *  Mirrors the guard `resolveModel` already applies. */
export function tierEntryFor(category: TaskCategory | string): TierEntry {
  return category in TIERS
    ? TIERS[category as TaskCategory]
    : TIERS[DEFAULT_CATEGORY];
}

// ─────────────────────────────────────────────────────────────────────────────
// Resolver (Layer 2 logic)
// ─────────────────────────────────────────────────────────────────────────────

export interface ResolveOptions {
  /** Override the fallback model (provider/id). */
  fallbackProvider?: string;
  fallbackId?: string;
}

/**
 * Resolve a task category to a spawnable `--model` flag.
 *
 * USAGE (inside the dispatch tool's execute()):
 * ```ts
 * import { resolveModel } from "./tier-map";
 * const r = resolveModel(category, ctx.modelRegistry);
 * spawn("pi", ["--mode","json","-p","--model", r.modelFlag, /* ... *\/, task], {...});
 * ```
 *
 * @throws if the tier model and every fallback (per-tier rungs + global tail) are all absent
 * from the registry; a family-locked category with the whole family absent throws
 * familyExhaustedMessage.
 */
export function resolveModel(
  category: TaskCategory | string | undefined,
  registry: ModelRegistryLike,
  opts: ResolveOptions = {},
): ResolvedModel {
  if (!registry || typeof registry.find !== "function") {
    throw new Error(
      "resolveModel: registry missing find() — pass ctx.modelRegistry",
    );
  }

  const fbProvider = opts.fallbackProvider ?? FALLBACK.provider;
  const fbId = opts.fallbackId ?? FALLBACK.id;

  const cat: TaskCategory =
    category &&
    typeof category === "string" &&
    (category as TaskCategory) in TIERS
      ? (category as TaskCategory)
      : DEFAULT_CATEGORY;

  const entry = TIERS[cat];
  // Per-tier ordered fallback chain (PORT-PLAN-v0.40.md ③). spawn.ts appends the global FALLBACK
  // tail via orderedFallbacks() and walks this on unavailable-primary + empty-output.
  const tierFallbackFlags = (entry.fallbackModels ?? []).map(
    (f) => `${f.provider}/${f.id}`,
  );
  const found = registry.find(entry.provider, entry.id);

  if (found) {
    return {
      modelFlag: `${found.provider}/${found.id}`,
      provider: found.provider,
      id: found.id,
      thinkingLevel: entry.thinkingLevel,
      category: cat,
      rationale: entry.rationale,
      source: "tier-map",
      fallbackFlags: tierFallbackFlags,
    };
  }

  // Tier model not in the registry — walk the per-tier fallback array in order, then the global
  // fallback: the first rung PRESENT in the registry is the pick (same order the availability
  // walk in spawn.ts uses, so catalog-miss and key-miss land on the same rung). Registry
  // presence ≠ access — spawn.ts still filters the pick by availability and downshifts.
  // Family-locked categories suppress the global tail here too: a registry miss must not
  // cross the family lock.
  const familyLocked = FAMILY_LOCKED_CATEGORIES.has(cat);
  const chainFlags = familyLocked
    ? tierFallbackFlags
    : [...tierFallbackFlags, `${fbProvider}/${fbId}`];
  for (const flag of chainFlags) {
    const sep = flag.indexOf("/");
    const fp = flag.slice(0, sep);
    const fid = flag.slice(sep + 1);
    const fb = registry.find(fp, fid);
    if (fb) {
      return {
        modelFlag: `${fb.provider}/${fb.id}`,
        provider: fb.provider,
        id: fb.id,
        // A registry-fallback resolution KEEPS the tier's declared thinking level: the resolved
        // primary AND every retry rung (hopThinkingLevel reads it as tierThinkingLevel) stay at
        // the tier's level — union max across the chain, never a silent drop to off/high.
        thinkingLevel: entry.thinkingLevel,
        category: cat,
        rationale: `tier '${cat}' model ${entry.provider}/${entry.id} not in registry; fell back to ${fb.provider}/${fb.id} (first configured fallback present). Check opencode auth.json or ~/.pi/agent/models.json.`,
        source: "fallback",
        fallbackFlags: tierFallbackFlags,
      };
    }
  }

  if (familyLocked) {
    // Same DISTINCT loud error as the dispatch-retry walk (spawn.ts) — registry-miss exhaustion
    // of a family-locked category is vehicle-unavailability, not a silent cross-family pick.
    throw new Error(familyExhaustedMessage(cat));
  }

  throw new Error(
    `resolveModel: tier '${cat}' needs ${entry.provider}/${entry.id} and every fallback in [${chainFlags.join(", ")}] is absent from the registry. ` +
      `For vision/artistry: configure opencode (gemini) in auth.json. For Z AI tiers: they are built-in — verify with 'pi --list-models'.`,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Retry-hop thinking level (F1 mechanism fix) — PURE, pinned in fallback-resolver.test.ts
// ─────────────────────────────────────────────────────────────────────────────

/** The thinking level for a RETRY hop — the downshift-unavailable pick and every rung of the
 *  exhausted-walk — so a retry carries the tier's own level instead of silently dropping to
 *  "high": an ultrabrain walk stays @xhigh, a deep walk @max (the union-max discipline the
 *  ultrabrain rationale claims). A caller thinkingOverride always wins; "high" is only the
 *  floor when neither is set (a tier with no declared thinkingLevel — none today; a
 *  registry-fallback resolution carries the tier's level). */
export function hopThinkingLevel(
  thinkingOverride: string | undefined,
  tierThinkingLevel: ThinkingLevel | undefined,
): ThinkingLevel {
  return (
    (thinkingOverride as ThinkingLevel | undefined) ??
    tierThinkingLevel ??
    "high"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Fallback chain resolver (PORT-PLAN-v0.40.md ③) — PURE, unit-testable (no registry/spawn).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build the ordered, deduped retry chain for a primary model: the per-tier fallback array, then the
 * global FALLBACK tail, with the primary and any `exclude`d models removed. spawn.ts filters the
 * result by availability (isAvail) and walks it on (a) unavailable primary (pick first available)
 * and (b) empty-output retry (try each available in order, merging usage across hops).
 *
 * @param primaryFlag         "provider/id" that just failed / is about to be tried first — excluded
 * @param tierFallbacks       per-tier ordered fallbacks as "provider/id" (possibly empty)
 * @param globalFallbackFlag  global FALLBACK as "provider/id" — appended last (dropped if == primary)
 * @param exclude             extra "provider/id" to drop (e.g. models already tried this walk)
 * @returns                   deduped ordered list; primary + excluded removed; global tail appended once
 */
export function orderedFallbacks(
  primaryFlag: string,
  tierFallbacks: string[],
  globalFallbackFlag: string,
  exclude: string[] = [],
): string[] {
  const drop = new Set([primaryFlag, ...exclude].filter((f) => f.length > 0));
  const seen = new Set<string>();
  const chain: string[] = [];
  for (const f of [...tierFallbacks, globalFallbackFlag]) {
    if (f.length === 0 || drop.has(f) || seen.has(f)) continue;
    seen.add(f);
    chain.push(f);
  }
  return chain;
}

// ─────────────────────────────────────────────────────────────────────────────
// Family-locked categories
// ─────────────────────────────────────────────────────────────────────────────

/** Family-locked categories: the fallback walk is LOCKED to the tier's declared model family —
 * the global FALLBACK tail is NOT appended (no cross-tier substitution) and exhaustion of the
 * whole family is a DISTINCT loud error, never a silent strong-for-flash downshift. Today:
 * local-research — substitution would blur the tier semantics the categories exist to encode. */
export const FAMILY_LOCKED_CATEGORIES: ReadonlySet<TaskCategory> =
  new Set<TaskCategory>(["local-research"]);

/** The DISTINCT family-exhaustion error — worded to be distinguishable from the dispatch-guard's
 * operator-only bounce (dispatch-guard.ts) so the operator can tell "vehicle unavailable"
 * from "not authorized". */
export function familyExhaustedMessage(category: TaskCategory): string {
  return `Dispatch failed: '${category}' is family-locked and its entire model family is unavailable or exhausted — operator-only vehicle unavailable; re-dispatch later or escalate to deep.`;
}

/** Ordered fallback chain for a CATEGORY: orderedFallbacks with the global tail suppressed for
 * family-locked categories (buildFallbackChain is what spawn.ts walks; orderedFallbacks stays
 * the pure dedupe primitive + existing test surface). */
export function buildFallbackChain(
  category: TaskCategory | string,
  primaryFlag: string,
  tierFallbacks: string[],
  globalFallbackFlag: string,
  exclude: string[] = [],
): string[] {
  const familyLocked =
    category in TIERS && FAMILY_LOCKED_CATEGORIES.has(category as TaskCategory);
  return orderedFallbacks(
    primaryFlag,
    tierFallbacks,
    familyLocked ? "" : globalFallbackFlag,
    exclude,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Observability: list all tiers + availability (for /tiers command, receipts)
// ─────────────────────────────────────────────────────────────────────────────

export interface TierStatus extends TierEntry {
  category: TaskCategory;
  available: boolean;
}

export function listTiers(registry: ModelRegistryLike): TierStatus[] {
  return (Object.keys(TIERS) as TaskCategory[]).map((category) => {
    const e = TIERS[category];
    return {
      ...e,
      category,
      available: !!registry.find(e.provider, e.id),
    };
  });
}
