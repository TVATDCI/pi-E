// extensions/tests/spawn-completion.test.ts — wrapper-hang fix (2026-12-16) part A
// regression: spawnSub must resolve on the sub-agent's FINAL message (a terminal
// assistant message_end with stopReason "stop") instead of waiting for process exit,
// and must bound the child's remaining life with the existing SIGTERM→SIGKILL
// killProc discipline.
//
// Incident (diagnosis data/wrapper-hang-diagnosis-2026-12-16, live-reproduced): a
// bash-capable sub-agent on a broker desk loads the mini-dc bridge; the bridge owner
// child + socket pin the pi event loop forever, `proc.on("close")` never fires after
// clean completion, and the dispatch wrapper sat red 2h52m after the work was done.
//
// Hermetic: the "sub-agent" is a fake `pi` executable on a scratch PATH that emits
// one text delta + one terminal message_end (stopReason "stop") and then STAYS
// ALIVE. No broker, no live dispatch, no extension loading. Two scenarios: the fake
// left default (dies on SIGTERM) and the fake trapping SIGTERM (the broker-pinned
// shape — only the SIGKILL escalation can reap it).
// Run: node --experimental-strip-types spawn-completion.test.ts   (from extensions/tests/)
import { mkdirSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSub } from "../orchestration-engine/spawn.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean): void {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}`); }
}

const base = mkdtempSync(join(tmpdir(), "spawn-completion-"));
const binDir = join(base, "bin");
const pidFile = join(base, "fake-pi.pid");

// The fake sub-agent: writes its pid (so the test can observe its lifecycle), emits
// the final assistant message_end, then pi's no-more-automatic-work event `agent_settled`
// (aborted:false) — the terminal signal the fixed spawnSub keys on — and then STAYS ALIVE
// forever. FAKE_PI_MODE=trap installs a SIGTERM handler — the broker-pinned child shape
// where only the SIGKILL escalation can reap it.
const FAKE_PI_SRC = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.FAKE_PI_PIDFILE, String(process.pid));
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
// A real continuation shape (twin review finding 1): an assistant turn that ends
// "stop" is NOT necessarily the end of the run — an extension may continue it. The
// fake emits a stop message, then a continuation message, and only THEN settles. A
// detector keyed on the stop message settles after the first message and never sees the
// continuation; the agent_settled detector sees both. The output assertion below
// requires the continuation text, which is what makes the old detector fail this test.
emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "WRAPPER-HANG-FIX-PROBE-OUTPUT" } });
emit({ type: "message_end", message: { role: "assistant", stopReason: "stop", usage: { input: 11, output: 7, cost: { total: 0.002 }, totalTokens: 64 } } });
// The continuation arrives LATER than the stop message - past any quiescence a
// message-keyed detector waits out - which is the real continuation hazard.
setTimeout(() => {
  emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: " WRAPPER-HANG-FIX-CONTINUATION" } });
  emit({ type: "message_end", message: { role: "assistant", stopReason: "stop", usage: { input: 11, output: 7, cost: { total: 0.002 }, totalTokens: 64 } } });
  emit({ type: "agent_settled", aborted: false });
}, 1500);
if (process.env.FAKE_PI_MODE === "trap") process.on("SIGTERM", () => { /* trapped: a pinned child ignores SIGTERM */ });
setInterval(() => {}, 1000); // stay alive forever — the wrapper must not need our exit
`;

mkdirSync(binDir, { recursive: true });
const fakePi = join(binDir, "pi");
writeFileSync(fakePi, FAKE_PI_SRC);
chmodSync(fakePi, 0o755);

const prevPath = process.env.PATH ?? "";
process.env.PATH = `${binDir}:${prevPath}`;
process.env.FAKE_PI_PIDFILE = pidFile;
// Twin review finding 5: HOME sandbox (house pattern, fallback-carry-thinking.test.ts) —
// spawnSub's session bookkeeping mkdirs/stats under ~/.pi; keep that in scratch, never the
// live tree. Restored in the finally below.
const prevHome = process.env.HOME;
process.env.HOME = base;

// spawnSub touches ctx.cwd only as a spawn-cwd fallback here (an explicit cwd is
// passed); the minimal seam follows fallback-carry-thinking.test.ts's house pattern.
const ctx = { cwd: base } as unknown as Parameters<typeof spawnSub>[3];

function waitForPidDeath(pid: number, boundMs: number): Promise<boolean> {
  const deadline = Date.now() + boundMs;
  return new Promise((resolveDeath) => {
    const poll = (): void => {
      if (!existsSync(`/proc/${pid}`)) { resolveDeath(true); return; }
      if (Date.now() > deadline) { resolveDeath(false); return; }
      setTimeout(poll, 100);
    };
    poll();
  });
}

function killFakeFromPidFile(): void {
  try {
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    if (pid > 0) process.kill(pid, "SIGKILL");
  } catch { /* pid never written or already gone */ }
}

async function runScenario(mode: "alive" | "trap", resolveBoundMs: number, reapBoundMs: number): Promise<void> {
  process.env.FAKE_PI_MODE = mode;
  const tag = `(${mode})`;
  const p = spawnSub(
    "quick",
    "wrapper-hang regression probe",
    undefined, // no agent → default tools, no bash ⇒ no -e extension flag; fully hermetic
    ctx,
    { modelFlag: "zai-coding-cn/glm-5.3-flash", thinkingLevel: "off", rationale: "test seam" },
    undefined,
    base,
  );
  let result: Awaited<typeof p> | undefined;
  try {
    result = await Promise.race([
      p,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("resolve-bound")), resolveBoundMs)),
    ]);
  } catch {
    // Pre-fix red: the wrapper still equates completion with process exit; the fake
    // stays alive so the promise never settles. Kill the fake — the test must not
    // orphan its own simulator.
    check(`terminal message_end resolves the spawn ${tag}`, false);
    killFakeFromPidFile();
    return;
  }
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  const childAliveAtResolve = existsSync(`/proc/${pid}`);
  check(`terminal message_end resolves the spawn ${tag}`, result.code === 0);
  check(`buffered output carries the whole run incl. the continuation ${tag}`, result.output === "WRAPPER-HANG-FIX-PROBE-OUTPUT WRAPPER-HANG-FIX-CONTINUATION");
  check(`resolved as clean completion, not a timeout ${tag}`, result.timedOut === false);
  check(`resolved while the child was still alive (completion decoupled from exit) ${tag}`, childAliveAtResolve);
  check(`usage captured across both turns incl. the continuation ${tag}`, result.usage?.turns === 2 && Math.abs((result.usage?.cost ?? 0) - 0.004) < 1e-9);
  const reaped = await waitForPidDeath(pid, reapBoundMs);
  check(`child reaped by the grace kill within ${reapBoundMs}ms ${tag}`, reaped);
}

try {
  // (resolve bound, reap bound): resolve must beat the 5 s bound; the grace kill
  // (2 s grace → SIGTERM → 1 s → SIGKILL) must land well inside the reap bound.
  await runScenario("alive", 5000, 8000);
  await runScenario("trap", 5000, 9000);
} finally {
  process.env.PATH = prevPath;
  process.env.HOME = prevHome;
  delete process.env.FAKE_PI_PIDFILE;
  delete process.env.FAKE_PI_MODE;
  try { rmSync(base, { recursive: true, force: true }); } catch { /* scratch best-effort */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
