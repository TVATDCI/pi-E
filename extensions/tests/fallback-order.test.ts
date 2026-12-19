// extensions/tests/fallback-order.test.ts — registry-miss/availability fallback ORDER matrix.
// Run: node --experimental-strip-types fallback-order.test.ts   (from extensions/tests/)
//
// Pins the resolver-order contract: a missing or unavailable primary tries the FIRST USABLE
// configured per-tier fallback before the global tail — at BOTH layers:
//   - resolveModel (tier-map.ts): registry-miss walks the per-tier array in order; the first
//     rung PRESENT in the registry is the pick (registry presence ≠ access); family-locked
//     categories suppress the global tail on registry-miss too.
//   - resolveAndSpawn (spawn.ts): the availability walk (isAvail) already walks per-tier-first;
//     the resolver's registry-miss pick inherits it, so catalog-miss and key-miss land on the
//     same rung.
//   - attribution: the dispatch record (returned result AND dispatch-log receipt) keeps the
//     registry-miss fallback classification ("fallback") + its reason even when agentSource is
//     set; explicit model/persona overrides keep their own attribution; later downshifts overwrite.
//
// End-to-end through the REAL resolveAndSpawn with a fake `pi` on PATH that logs the exact
// launch argv per invocation — assertions read the FIRST dispatched --model (the launch option
// that reached the executor), never merely returned output. Catalog (find) and access
// (getAvailable) are mocked as SEPARATE lists: catalog presence is not access.
import { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAndSpawn } from "../orchestration-engine/spawn.ts";
import { resolveModel, familyExhaustedMessage, TIERS, FALLBACK, type ModelRegistryLike } from "../orchestration-engine/tier-map.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean): void {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.log(`  \u2717 ${name}`); }
}
function eq<T>(name: string, got: T, want: T): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  check(`${name}${ok ? "" : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`, ok);
}

// ── scratch world: HOME + fake pi on PATH (argv logged per invocation) ────────
const SCRATCH = mkdtempSync(join(tmpdir(), "fm-order-"));
process.env.HOME = SCRATCH; // session bookkeeping lands in scratch, never the live tree
const SHIM_DIR = join(SCRATCH, "shim");
mkdirSync(SHIM_DIR, { recursive: true });
// Fake `pi`: logs argv (JSON line) → plays the next scripted outcome (empty | ok | error).
const SHIM = `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.FAKE_PI_ARGVLOG, JSON.stringify(process.argv.slice(2)) + "\\n");
const n = parseInt((fs.readFileSync(process.env.FAKE_PI_COUNTER, "utf8") || "0").trim() || "0", 10);
fs.writeFileSync(process.env.FAKE_PI_COUNTER, String(n + 1));
const outcomes = fs.readFileSync(process.env.FAKE_PI_OUTCOMES, "utf8").split("\\n").filter(Boolean);
const outcome = outcomes[n] || "empty";
if (outcome === "ok") {
  console.log('{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"stub ok"}}');
  console.log('{"type":"message_end","message":{"role":"assistant","usage":{"input":10,"output":20,"cacheRead":0,"cacheWrite":0,"cost":{"total":0.001},"totalTokens":30}}}');
} else if (outcome === "error") {
  console.log('{"type":"message_end","message":{"stopReason":"error","errorMessage":"GoUsageLimitError: 429 monthly cap"}}');
}
process.exit(0);
`;
writeFileSync(join(SHIM_DIR, "pi"), SHIM);
chmodSync(join(SHIM_DIR, "pi"), 0o755);
process.env.PATH = `${SHIM_DIR}:${process.env.PATH}`;
// A scratch persona that PINS a model (persona-override leg).
mkdirSync(join(SCRATCH, ".pi", "agent", "agents"), { recursive: true });
writeFileSync(
  join(SCRATCH, ".pi", "agent", "agents", "pinner.md"),
  "---\nname: pinner\ndescription: test persona pinning a model\ntools: read,grep,find,ls\nmodel: opencode-go/kimi-k3\n---\nYou are pinner.\n",
);
// A scratch persona with NO model pin (inherited-agent-source leg: agentSource labels the
// dispatch, but must never relabel a registry-miss fallback).
writeFileSync(
  join(SCRATCH, ".pi", "agent", "agents", "plainagent.md"),
  "---\nname: plainagent\ndescription: test persona without a model pin\ntools: read,grep,find,ls\n---\nYou are plainagent.\n",
);

// ── mock registry + pi/ctx mocks ─────────────────────────────────────────────
// catalog = find() (registry presence); accessible = getAvailable() (key configured).
function mockRegistry(catalog: string[], accessible: string[]) {
  const cat = new Set(catalog);
  const acc = new Set(accessible);
  return {
    find: (provider: string, id: string) => (cat.has(`${provider}/${id}`) ? { provider, id } : undefined),
    getAvailable: () => [...acc].map((mf) => { const i = mf.indexOf("/"); return { provider: mf.slice(0, i), id: mf.slice(i + 1) }; }),
  };
}
const piMock = {
  entries: [] as Array<Record<string, unknown>>,
  appendEntry(type: string, data: Record<string, unknown>) { this.entries.push({ type, ...data }); },
};
const ctxOf = (registry: ReturnType<typeof mockRegistry>) =>
  ({ modelRegistry: registry, cwd: SCRATCH, hasUI: false }) as unknown as Parameters<typeof resolveAndSpawn>[5];

interface Invocation { model: string; thinking: string; argv: string[] }
async function runScenario(name: string, category: string, catalog: string[], accessible: string[], outcomes: string[], options?: { modelOverride?: string; thinkingOverride?: string }, agent?: string, agentSource?: string) {
  const argvLog = join(SCRATCH, `argv-${name}.log`);
  const outcomesFile = join(SCRATCH, `outcomes-${name}.txt`);
  const counter = join(SCRATCH, `counter-${name}.txt`);
  writeFileSync(outcomesFile, outcomes.join("\n") + "\n");
  writeFileSync(counter, "0");
  process.env.FAKE_PI_ARGVLOG = argvLog;
  process.env.FAKE_PI_OUTCOMES = outcomesFile;
  process.env.FAKE_PI_COUNTER = counter;
  const entryStart = piMock.entries.length;
  const result = await resolveAndSpawn(piMock as never, `task-${name}`, category as never, agent, SCRATCH, ctxOf(mockRegistry(catalog, accessible)), undefined, undefined, agentSource, options);
  // The dispatch-log receipt for THIS scenario (last dispatch-log entry appended during the run).
  const receipt = piMock.entries.slice(entryStart).filter((e) => e.type === "dispatch-log").at(-1);
  // A scenario that dispatches ZERO times (abort/exhaustion paths) never creates the argv log.
  const invocations: Invocation[] = existsSync(argvLog)
    ? readFileSync(argvLog, "utf-8").split("\n").filter(Boolean).map((l) => {
        const argv: string[] = JSON.parse(l);
        return { model: argv[argv.indexOf("--model") + 1], thinking: argv[argv.indexOf("--thinking") + 1], argv };
      })
    : [];
  return { result, invocations, receipt };
}

const globalFlag = `${FALLBACK.provider}/${FALLBACK.id}`; // opencode-go/gpt-5.6-luna
const GLM_5_4 = "zai-coding-cn/glm-5.4";
const QWEN = "opencode-go/qwen3.8-max";
const OC_GO_5_3 = "opencode-go/glm-5.3";
const OC_5_3 = "opencode/glm-5.3";
const DEEP_CHAIN = (TIERS.deep.fallbackModels ?? []).map((f) => `${f.provider}/${f.id}`);
eq("fixture sanity: deep per-tier chain order", DEEP_CHAIN, [QWEN, OC_GO_5_3, OC_5_3]);

// ── 1. Registry miss with Qwen and Luna available → first dispatched = Qwen ──
{
  const { result, invocations, receipt } = await runScenario("r1", "deep", [QWEN, OC_GO_5_3, OC_5_3, globalFlag], [QWEN, OC_GO_5_3, OC_5_3, globalFlag], ["ok"]);
  eq("1. registry-miss deep: the EXACT first dispatched --model is the configured first fallback (qwen), not the global tail", invocations[0]?.model, QWEN);
  eq("1. registry-miss deep: first dispatched thinking = tier level (max)", invocations[0]?.thinking, "max");
  check("1. registry-miss deep: exactly one invocation (stub ok)", invocations.length === 1);
  eq("1. registry-miss deep: returned modelFlag is the exact launched model", result.modelFlag, QWEN);
  eq("1. registry-miss deep: source classifies the registry-miss fallback, not the tier primary", result.source, "fallback");
  check("1. registry-miss deep: rationale names the registry miss and the actual fallback model", result.rationale.includes("not in registry") && result.rationale.includes("qwen3.8-max"));
  eq("1. registry-miss deep: receipt (dispatch-log) source = fallback", receipt?.source, "fallback");
  eq("1. registry-miss deep: receipt modelFlag = the exact launched model", receipt?.modelFlag, QWEN);
  check("1. registry-miss deep: receipt rationale = the returned registry-miss rationale", receipt?.rationale === result.rationale);
}

// ── 2. Qwen unavailable (catalog-only, no key), later rung usable → first dispatched =
//      opencode-go/glm-5.3 (per-tier order), NOT luna ──────────────────────────
{
  const { result, invocations } = await runScenario("r2", "deep", [QWEN, OC_GO_5_3, OC_5_3, globalFlag], [OC_GO_5_3, globalFlag], ["ok"]);
  eq("2. qwen unavailable: first dispatched --model is the next usable CONFIGURED rung (opencode-go/glm-5.3), not the global tail", invocations[0]?.model, OC_GO_5_3);
  eq("2. qwen unavailable: thinking stays tier max", invocations[0]?.thinking, "max");
  eq("2. qwen unavailable: downshift-unavailable source", result.source, "downshift-unavailable");
  check("2. qwen unavailable: rationale attributes the downshift (from → to)", result.rationale.includes("unavailable") && result.rationale.includes(OC_GO_5_3));
}

// ── 3. No tier leg usable (catalog full, nothing accessible) → abort error, zero dispatch ──
{
  const { result, invocations } = await runScenario("r3", "deep", [GLM_5_4, QWEN, OC_GO_5_3, OC_5_3, globalFlag], [], []);
  check("3. no usable leg: ZERO invocations (nothing dispatched)", invocations.length === 0);
  eq("3. no usable leg: outcome error + code 1", [result.outcome, result.code], ["error", 1]);
  check("3. no usable leg: output names the unavailable primary and the walk", result.output.includes("'zai-coding-cn/glm-5.4' is unavailable") && result.output.includes("no fallback"));
}
// 3b. Total registry absence → resolveModel throws (no catalog leg at all).
{
  let threw = "";
  try { resolveModel("deep", mockRegistry([], []) as unknown as ModelRegistryLike); }
  catch (e) { threw = String((e as Error).message); }
  check("3b. empty registry: resolveModel throws (primary + every fallback absent)", threw.startsWith("resolveModel: tier 'deep'"));
}

// ── 4. Family-locked local-research ──────────────────────────────────────────
// 4a. Registry-miss: family absent from registry, luna registered+available → the resolver
//     throws the DISTINCT family-exhaustion error (no luna pick, no dispatch).
{
  let threw = "";
  try { resolveModel("local-research", mockRegistry([globalFlag], [globalFlag]) as unknown as ModelRegistryLike); }
  catch (e) { threw = String((e as Error).message); }
  check("4a. family locked, registry-miss, family absent: throws familyExhaustedMessage (global tail suppressed)", threw === familyExhaustedMessage("local-research"));
}
// 4b. Registry-miss with a family rung present: the pick stays INSIDE the family.
{
  const { invocations } = await runScenario("r4b", "local-research", ["opencode-go/glm-5.3-flash", globalFlag], ["opencode-go/glm-5.3-flash", globalFlag], ["ok"]);
  eq("4b. family locked, registry-miss, family rung present: first dispatched is the FAMILY rung, never luna", invocations[0]?.model, "opencode-go/glm-5.3-flash");
}
// 4c. Dispatch-retry leg: family registered but no keys, luna live → family-exhausted result.
{
  const { result, invocations } = await runScenario("r4c", "local-research", ["zai-coding-cn/glm-5.3-flash", "opencode-go/glm-5.3-flash", "opencode/glm-5.3-flash", globalFlag], [globalFlag], ["ok"]);
  check("4c. family locked, no glm keys, luna live: ZERO invocations (no cross-family substitution)", invocations.length === 0);
  eq("4c. family locked: source family-exhausted + the distinct message", [result.source, result.output === familyExhaustedMessage("local-research")], ["family-exhausted", true]);
}

// ── 5. Available primary → primary dispatched (positive control) ─────────────
{
  const { result, invocations, receipt } = await runScenario("r5", "deep", [GLM_5_4, QWEN, OC_GO_5_3, OC_5_3, globalFlag], [GLM_5_4, QWEN, OC_GO_5_3, OC_5_3, globalFlag], ["ok"]);
  eq("5. available primary: first dispatched --model is the tier primary", invocations[0]?.model, GLM_5_4);
  eq("5. available primary: thinking = tier max", invocations[0]?.thinking, "max");
  eq("5. available primary: source tier-map", result.source, "tier-map");
  eq("5. available primary: rationale is the tier's own (no fallback relabel)", result.rationale, TIERS.deep.rationale);
  eq("5. available primary: receipt source = tier-map, modelFlag = the primary", [receipt?.source, receipt?.modelFlag], ["tier-map", GLM_5_4]);
}

// ── 6. Explicit overrides intact ─────────────────────────────────────────────
{
  // 6a. modelOverride (clarify-override) wins over tier + registry state.
  const a = await runScenario("r6a", "deep", [GLM_5_4, "opencode-go/kimi-k3", globalFlag], [GLM_5_4, "opencode-go/kimi-k3", globalFlag], ["ok"], { modelOverride: "opencode-go/kimi-k3" });
  eq("6a. modelOverride: first dispatched --model is the override, not the tier primary", a.invocations[0]?.model, "opencode-go/kimi-k3");
  eq("6a. modelOverride: source clarify-override", a.result.source, "clarify-override");
  check("6a. modelOverride: rationale names the clarify override", a.result.rationale.includes("clarify override"));
  // 6b. Persona model pin (persona-override) wins over the tier primary.
  const b = await runScenario("r6b", "deep", [GLM_5_4, "opencode-go/kimi-k3", globalFlag], [GLM_5_4, "opencode-go/kimi-k3", globalFlag], ["ok"], undefined, "pinner");
  eq("6b. persona pin: first dispatched --model is the persona's model", b.invocations[0]?.model, "opencode-go/kimi-k3");
  eq("6b. persona pin: source persona-override", b.result.source, "persona-override");
  check("6b. persona pin: rationale names the persona override", b.result.rationale.includes("persona override"));
  // 6c. thinkingOverride wins on the dispatched argv (registry-miss pick inherits the override).
  const c = await runScenario("r6c", "deep", [QWEN, globalFlag], [QWEN, globalFlag], ["ok"], { thinkingOverride: "high" });
  eq("6c. thinkingOverride: first dispatched --thinking is the override (high), not tier max", c.invocations[0]?.thinking, "high");
  // 6d. Explicit model override + registry-miss: the override keeps its attribution (the
  //     fallback classification never relabels an explicit override).
  const d = await runScenario("r6d", "deep", [QWEN, "opencode-go/kimi-k3", globalFlag], [QWEN, "opencode-go/kimi-k3", globalFlag], ["ok"], { modelOverride: "opencode-go/kimi-k3" });
  eq("6d. modelOverride + registry-miss: first dispatched --model is the override", d.invocations[0]?.model, "opencode-go/kimi-k3");
  eq("6d. modelOverride + registry-miss: source stays clarify-override (not fallback)", d.result.source, "clarify-override");
  // 6e. Persona pin + registry-miss: the persona attribution wins over the fallback label.
  const e = await runScenario("r6e", "deep", [QWEN, "opencode-go/kimi-k3", globalFlag], [QWEN, "opencode-go/kimi-k3", globalFlag], ["ok"], undefined, "pinner");
  eq("6e. persona pin + registry-miss: first dispatched --model is the persona's model", e.invocations[0]?.model, "opencode-go/kimi-k3");
  eq("6e. persona pin + registry-miss: source stays persona-override (not fallback)", e.result.source, "persona-override");
}

// ── 7. Deduplication + full exhaustion walk ──────────────────────────────────
{
  const { result, invocations } = await runScenario("r7", "deep", [GLM_5_4, QWEN, OC_GO_5_3, OC_5_3, globalFlag], [GLM_5_4, QWEN, OC_GO_5_3, OC_5_3, globalFlag], ["empty", "empty", "empty", "empty", "empty"]);
  const models = invocations.map((i) => i.model);
  eq("7. full exhaustion: walk = primary then per-tier rungs then the global tail, each ONCE", models, [GLM_5_4, QWEN, OC_GO_5_3, OC_5_3, globalFlag]);
  check("7. full exhaustion: zero duplicate dispatches (dedupe holds on the real path)", new Set(models).size === models.length);
  check("7. full exhaustion: every rung dispatched @max (thinking propagation)", invocations.every((i) => i.thinking === "max"));
  eq("7. full exhaustion: outcome error + all-failed rationale", [result.outcome, result.code], ["error", 1]);
  check("7. full exhaustion: rationale names the failing chain", result.rationale.includes("failed"));
}
// 7b. Registry-miss walk dedupes the resolver pick from the retry chain.
{
  const { result, invocations } = await runScenario("r7b", "deep", [QWEN, OC_GO_5_3, globalFlag], [QWEN, OC_GO_5_3, globalFlag], ["empty", "empty", "empty"]);
  const models = invocations.map((i) => i.model);
  eq("7b. registry-miss walk: pick (qwen) excluded from its own retry chain, then rungs, then tail", models, [QWEN, OC_GO_5_3, globalFlag]);
  check("7b. registry-miss walk: no duplicates", new Set(models).size === models.length);
  eq("7b. registry-miss walk: later downshift-exhausted overwrites the fallback classification", result.source, "downshift-exhausted");
  check("7b. registry-miss walk: all-failed rationale names the walked chain", result.rationale.includes("failed"));
}

// ── 8. Inherited agent source (agentSource) ─────────────────────────────────
{
  // 8a. Ordinary primary dispatch through an inherited (functional) agent: the agentSource
  //     attribution is kept — the record is not relabeled tier-map.
  const a = await runScenario("r8a", "deep", [GLM_5_4, QWEN, OC_GO_5_3, globalFlag], [GLM_5_4, QWEN, OC_GO_5_3, globalFlag], ["ok"], undefined, "plainagent", "functional-agent");
  eq("8a. agentSource + available primary: first dispatched --model is the tier primary", a.invocations[0]?.model, GLM_5_4);
  eq("8a. agentSource + available primary: source is the inherited agent source", a.result.source, "functional-agent");
  eq("8a. agentSource + available primary: receipt source = agentSource, modelFlag = the primary", [a.receipt?.source, a.receipt?.modelFlag], ["functional-agent", GLM_5_4]);
  // 8b. Registry-miss fallback WITH agentSource present: the fallback classification + reason
  //     are retained (the record names the actual fallback model, never the agent-source label).
  const b = await runScenario("r8b", "deep", [QWEN, OC_GO_5_3, globalFlag], [QWEN, OC_GO_5_3, globalFlag], ["ok"], undefined, "plainagent", "functional-agent");
  eq("8b. agentSource + registry-miss: first dispatched --model is the registry-miss fallback (qwen)", b.invocations[0]?.model, QWEN);
  eq("8b. agentSource + registry-miss: source classifies the fallback, not the agent source", b.result.source, "fallback");
  check("8b. agentSource + registry-miss: rationale names the registry miss and the actual model", b.result.rationale.includes("not in registry") && b.result.rationale.includes("qwen3.8-max"));
  eq("8b. agentSource + registry-miss: receipt source = fallback, modelFlag = the launched fallback", [b.receipt?.source, b.receipt?.modelFlag], ["fallback", QWEN]);
  check("8b. agentSource + registry-miss: receipt rationale = the returned registry-miss rationale", b.receipt?.rationale === b.result.rationale);
  eq("8b. agentSource + registry-miss: receipt carries the inherited agent", b.receipt?.agent, "plainagent");
}

rmSync(SCRATCH, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
