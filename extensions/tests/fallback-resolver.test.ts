// extensions/tests/fallback-resolver.test.ts — PORT-PLAN-v0.40.md ③ fallback-chain tests.
// Run: node --experimental-strip-types fallback-resolver.test.ts   (from extensions/tests/)
//
// Pure tests (no spawn, no pi, no external @earendil-works deps): the orderedFallbacks() helper
// + resolveModel()'s fallbackFlags surface + the strong-model-at-judging invariant. spawn.ts's
// consumption of these (the unavailable + empty-output walks) is traced by review-loop, not here,
// because spawn.ts imports the pi core and cannot run under plain node.
import {
  orderedFallbacks,
  resolveModel,
  TIERS,
  FALLBACK,
  DEFAULT_CATEGORY,
  type ModelRegistryLike,
} from "../orchestration-engine/tier-map.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean): void {
  if (cond) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.log(`  \u2717 ${name}`);
  }
}
function eq<T>(name: string, got: T, want: T): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  check(`${name}${ok ? "" : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`, ok);
}
const GLOBAL = `${FALLBACK.provider}/${FALLBACK.id}`; // "opencode-go/gpt-5.6-luna"
import { STRONG_FLAGSHIP_RE } from "../orchestration-engine/tier-map.ts";

// ── orderedFallbacks: core ordering + tail + exclude ─────────────────────────
eq(
  "per-tier array + global tail, primary excluded",
  orderedFallbacks("zai-coding-cn/glm-5.3", ["opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code"], GLOBAL),
  ["opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code", GLOBAL],
);
eq(
  "empty tier array → just the global tail",
  orderedFallbacks("zai-coding-cn/glm-5.3", [], GLOBAL),
  [GLOBAL],
);
eq(
  "primary duplicated in tier array → excluded (not retried)",
  orderedFallbacks("opencode-go/glm-5.3", ["opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code"], GLOBAL),
  ["opencode-go/kimi-k2.7-code", GLOBAL],
);
eq(
  "global == primary → global tail dropped (not retried)",
  orderedFallbacks(GLOBAL, ["opencode-go/glm-5.3"], GLOBAL),
  ["opencode-go/glm-5.3"],
);
eq(
  "duplicates within tier array → deduped, order preserved",
  orderedFallbacks("zai-coding-cn/glm-5.3", ["opencode-go/glm-5.3", "opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code"], GLOBAL),
  ["opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code", GLOBAL],
);
eq(
  "global appears in tier array AND as tail → emitted once (tier position wins)",
  orderedFallbacks("zai-coding-cn/glm-5.3", ["opencode-go/kimi-k2.7-code", GLOBAL], GLOBAL),
  ["opencode-go/kimi-k2.7-code", GLOBAL],
);
eq(
  "exclude removes additional models (already-tried this walk)",
  orderedFallbacks("zai-coding-cn/glm-5.3", ["opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code"], GLOBAL, ["opencode-go/glm-5.3"]),
  ["opencode-go/kimi-k2.7-code", GLOBAL],
);
eq(
  "exclude can drop the global tail entirely",
  orderedFallbacks("zai-coding-cn/glm-5.3", ["opencode-go/glm-5.3"], GLOBAL, [GLOBAL]),
  ["opencode-go/glm-5.3"],
);
eq(
  "everything excluded → empty chain",
  orderedFallbacks("zai-coding-cn/glm-5.3", [], GLOBAL, [GLOBAL]),
  [],
);

// ── resolveModel: fallbackFlags surface ──────────────────────────────────────
// Mock registry: present iff provider/id in the seeded set.
function mockRegistry(present: Array<[string, string]>): ModelRegistryLike {
  const set = new Set(present.map(([p, i]) => `${p}/${i}`));
  return {
    find(provider: string, id: string) {
      return set.has(`${provider}/${id}`) ? { provider, id } : undefined;
    },
  };
}

const deepResolved = resolveModel("deep", mockRegistry([["zai-coding-cn", "glm-5.4"]]));
eq(
  "resolveModel(deep): source tier-map, modelFlag = primary",
  [deepResolved.source, deepResolved.modelFlag],
  ["tier-map", "zai-coding-cn/glm-5.4"],
);
eq(
  "resolveModel(deep): fallbackFlags = per-tier 3-elem array (NO global tail — spawn.ts appends it)",
  deepResolved.fallbackFlags,
  ["opencode-go/qwen3.8-max", "opencode-go/glm-5.3", "opencode/glm-5.3"],
);
check("resolveModel(deep): fallbackFlags is an array (not undefined/string)", Array.isArray(deepResolved.fallbackFlags));

const quickResolved = resolveModel("quick", mockRegistry([["zai-coding-cn", "glm-5.3-flash"]]));
eq(
  "resolveModel(quick): 3-elem fallbackFlags (external luna → external flash → opencode flash; free tier client-gated)",
  quickResolved.fallbackFlags,
  ["opencode-go/gpt-5.6-luna", "opencode-go/glm-5.3-flash", "opencode/glm-5.3-flash"],
);

// Primary not in registry, no tier rung registered, global present → source "fallback",
// modelFlag = global (the tier rungs are tried first — the registry-miss walk order is pinned
// in fallback-order.test.ts).
const deepFallback = resolveModel("deep", mockRegistry([[FALLBACK.provider, FALLBACK.id]]));
eq(
  "resolveModel(deep) primary-missing, no tier rung registered: source fallback, modelFlag = global",
  [deepFallback.source, deepFallback.modelFlag],
  ["fallback", GLOBAL],
);
eq(
  "resolveModel(deep) primary-missing: fallbackFlags still the per-tier array",
  deepFallback.fallbackFlags,
  ["opencode-go/qwen3.8-max", "opencode-go/glm-5.3", "opencode/glm-5.3"],
);
// F1 2026-11-10 (fallback-carry-thinking): a registry-fallback resolution KEEPS the tier's
// declared thinking level — previously this branch returned no thinkingLevel, so the resolved
// primary spawned @off and every retry rung fell to the "high" floor (a deep walk silently
// dropped from @max, an ultrabrain walk from @xhigh — union-max violation). Pinned end-to-end
// (launch argv per rung) in fallback-carry-thinking.test.ts; this is the pure resolution pin.
eq(
  "F1: resolveModel(deep) primary-missing STILL carries the tier's max level",
  deepFallback.thinkingLevel,
  "max",
);
const ultrabrainFallback = resolveModel("ultrabrain", mockRegistry([[FALLBACK.provider, FALLBACK.id]]));
eq(
  "F1: resolveModel(ultrabrain) primary-missing STILL carries the tier's xhigh level",
  ultrabrainFallback.thinkingLevel,
  "xhigh",
);

// Unknown category → DEFAULT_CATEGORY (unspecified-low), primary zai-coding-cn/glm-5.3-flash
// (rerouted 2026-09-08, operator go — V2 Max volume removed the credit-preservation rationale).
const unknownResolved = resolveModel("nonsense-category", mockRegistry([["zai-coding-cn", "glm-5.3-flash"]]));
eq(
  "resolveModel(unknown): falls to DEFAULT_CATEGORY primary",
  [unknownResolved.category, unknownResolved.modelFlag],
  [DEFAULT_CATEGORY, "zai-coding-cn/glm-5.3-flash"],
);
eq(
  "resolveModel(unknown): DEFAULT_CATEGORY fallbackFlags",
  unknownResolved.fallbackFlags,
  ["opencode-go/gpt-5.6-luna", "opencode/glm-5.3-flash"],
);

// Registry missing find() → throws (contract guard).
let threwNoFind = false;
try {
  // biome-ignore lint/suspicious/noExplicitAny: testing the runtime guard path
  resolveModel("deep", {} as ModelRegistryLike);
} catch {
  threwNoFind = true;
}
check("resolveModel: throws when registry lacks find()", threwNoFind);

// Neither primary nor any fallback in registry → throws.
let threwNeither = false;
try {
  resolveModel("deep", mockRegistry([]));
} catch {
  threwNeither = true;
}
check("resolveModel: throws when neither primary nor any fallback resolves", threwNeither);

// ── Strong-model-at-judging invariant (data guard) ───────────────────────────
// The 3 judging categories' fallback arrays (deep/ultrabrain/unspecified-high) MUST land only on
// strong-tier flagships — glm-5.x / kimi / grok-4.6 / qwen3.8-max / gpt-5.6-luna — never FREE/cheap
// tiers. Plus every category must have ≥1 fallback (global tail is
// spawn.ts's concern, but the per-tier array should be non-empty for resilience).
const JUDGING = ["deep", "ultrabrain", "unspecified-high"] as const;
const STRONG_MODEL_RE_UNUSED_PLACEHOLDER = null; // removed: dead constant (review round 1)
let allJudgingStrong = true;
let allJudgingNonEmpty = true;
for (const cat of JUDGING) {
  const arr = TIERS[cat].fallbackModels ?? [];
  if (arr.length === 0) allJudgingNonEmpty = false;
  for (const fm of arr) {
    const flag = `${fm.provider}/${fm.id}`;
    // strong = the tier-map-exported doctrine regex (single source; R3 review condition 2b)
    if (!STRONG_FLAGSHIP_RE.test(fm.id)) {
      allJudgingStrong = false;
      console.log(`    ✗ ${cat} fallback ${flag} is NOT strong-tier`);
    }
  }
}
check("INVARIANT: all judging-category fallbacks are strong-tier (STRONG_FLAGSHIP_RE: glm-5.x/kimi/grok-4.[67]/qwen3.8-max/gpt-5.6-luna — doctrine: no cheap models at judging nodes)", allJudgingStrong);
check("INVARIANT: all judging categories have ≥1 per-tier fallback", allJudgingNonEmpty);

// Global FALLBACK itself must be strong (it's the tail for judging categories too).
// R3 review condition 2b: the SAME exported doctrine regex as the per-tier invariant above —
// single source, anchored (rejects -free/-mini variants).
check(
  "INVARIANT: global FALLBACK is a strong-tier flagship — safe tail for judging categories",
  STRONG_FLAGSHIP_RE.test(FALLBACK.id),
);

// Every non-judging category also has a non-empty fallbackModels array (resilience floor).
const allCategories = Object.keys(TIERS) as Array<keyof typeof TIERS>;
const allNonEmpty = allCategories.every((c) => (TIERS[c].fallbackModels ?? []).length > 0);
check("FLOOR: every category has ≥1 per-tier fallback entry", allNonEmpty);

// ── Retry-hop thinking level (F1 mechanism fix) ───────────────────────────────
// A retry hop (downshift-unavailable pick + every exhausted-walk rung) carries the TIER's
// thinking level, not a hardcoded "high" — union max across the chain, as the tier rationales
// claim. A caller thinkingOverride always wins; "high" is only the floor when neither is set
// (a tier with no declared thinkingLevel — none today; a registry-fallback resolution carries
// the tier's level since F1 2026-11-10).
import { hopThinkingLevel } from "../orchestration-engine/tier-map.ts";
check("F1: ultrabrain retry hops walk @xhigh (tier default carried, union max)", hopThinkingLevel(undefined, TIERS.ultrabrain.thinkingLevel) === "xhigh");
check("F1: deep retry hops walk @max (tier default carried)", hopThinkingLevel(undefined, TIERS.deep.thinkingLevel) === "max");
check("F1: thinkingOverride WINS over the tier default on a retry hop", hopThinkingLevel("low", TIERS.deep.thinkingLevel) === "low");
check("F1: no override + no tier level → the \"high\" floor (a level-less tier; registry-fallback resolutions carry the tier level since F1 2026-11-10)", hopThinkingLevel(undefined, undefined) === "high");
check("F1: every current tier level round-trips through hopThinkingLevel unchanged", allCategories.every((c) => hopThinkingLevel(undefined, TIERS[c].thinkingLevel) === TIERS[c].thinkingLevel));

// ── F1 spawn-args source lock (the two retry-hop call sites in spawn.ts) ──────
// The checks above pin hopThinkingLevel's OUTCOME; these pin the ARGS actually
// constructed at both call sites — the hop assignment must sit between the
// downshift trigger and the spawnSub call at each site, so the spawned argv's
// --thinking level can never fall back to the fallen model's default.
import { readFileSync } from "node:fs";
import { join } from "node:path";
const spawnSrc = readFileSync(join(import.meta.dirname, "..", "orchestration-engine", "spawn.ts"), "utf8");
check(
  "F1 args: spawnSub constructs --thinking from resolved.thinkingLevel (the args carry the hop)",
  spawnSrc.includes('args.push("--thinking", resolved.thinkingLevel ?? "off");'),
);
// Site 1 — downshift-unavailable: hop assignment precedes source = "downshift-unavailable".
const downshiftSite = spawnSrc.indexOf('source = "downshift-unavailable"');
const hopBeforeDownshift = spawnSrc.lastIndexOf("thinkingLevel = hopThinkingLevel(", downshiftSite);
check(
  "F1 args: downshift-unavailable site assigns hopThinkingLevel BEFORE the site's source marker",
  downshiftSite > 0 && hopBeforeDownshift > 0 && hopBeforeDownshift < downshiftSite,
);
// Site 2 — exhausted-walk: inside the candidate loop, hop assignment precedes the fallback spawn.
const walkLoop = spawnSrc.indexOf("for (const cand of candidates)");
const walkSpawn = spawnSrc.indexOf("await spawnSub(", walkLoop);
const hopInWalk = spawnSrc.indexOf("thinkingLevel = hopThinkingLevel(", walkLoop);
check(
  "F1 args: exhausted-walk loop assigns hopThinkingLevel BEFORE the fallback spawnSub call",
  walkLoop > 0 && hopInWalk > walkLoop && walkSpawn > hopInWalk,
);
// Both sites pass the live thinkingLevel INTO the spawn (the resolved object carries it).
const resolvedSpawnIdx = spawnSrc.indexOf("await spawnSub(category, task, agent, ctx, { modelFlag, thinkingLevel, rationale }", hopInWalk);
check(
  "F1 args: the exhausted-walk spawn receives { modelFlag, thinkingLevel, rationale } — the hopped level is the spawned level",
  hopInWalk > 0 && resolvedSpawnIdx > hopInWalk,
);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
