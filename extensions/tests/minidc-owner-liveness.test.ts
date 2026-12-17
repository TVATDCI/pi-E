// extensions/tests/minidc-owner-liveness.test.ts — wrapper-hang fix (2026-12-16) part B
// regression: OWNER_SOURCE's 15 s background loop must detect a dead spawning parent
// and process.exit(0) within one interval — an orphaned owner must never re-claim
// forever. Three shapes, all hermetic (no broker, no bridge server, no live dispatch;
// MINIDC_BRIDGE_ADDR is left unset so the owner's bridge-server block no-ops):
//   (1) orphan shape: the recorded parent pid is GONE (the abort/timeout SIGTERM-kill
//       shape — the two real incident orphans ran 18-23 h on exactly this shape);
//   (2) pid-reuse shape: the recorded pid names a LIVE process whose /proc starttime
//       differs (the same starttime guard the client already uses via selfStatOf);
//   (3) negative control: the recorded pid IS the live parent with the matching
//       starttime — the owner must still be alive past one interval (no false kill).
// Red-first: on the pre-fix tree (1)/(2) never exit; only (3) passes.
// Run: node --experimental-strip-types minidc-owner-liveness.test.ts   (from extensions/tests/)
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_SOURCE } from "../minidc-broker-client.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean): void {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}`); }
}

// The client's own /proc stat seam (selfStatOf): starttime = field 22 = index 19 after comm.
function procStartTime(pid: number): string {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, "utf8");
    return raw.slice(raw.lastIndexOf(")") + 2).split(/\s+/)[19] ?? "";
  } catch {
    return "";
  }
}

const base = mkdtempSync(join(tmpdir(), "owner-liveness-"));
const MIN_ENV = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };

function startOwner(sessionPid: string, starttime: string): ChildProcess {
  return spawn(process.execPath, ["-e", OWNER_SOURCE], {
    stdio: ["ignore", "ignore", "ignore"],
    env: {
      ...MIN_ENV,
      // no broker at this path: connect() falls into the bounded reconnect backoff —
      // harmless, and it keeps the control owner alive for the full interval
      MINIDC_SOCKET: join(base, "absent-broker.socket"),
      MINIDC_SESSION_PID: sessionPid,
      MINIDC_SESSION_STARTTIME: starttime,
      MINIDC_PEERCRED_HELPER: join(base, "no-helper"),
      // MINIDC_BRIDGE_ADDR deliberately unset ⇒ the owner's bridge-server block no-ops
    },
  });
}

function exitOutcome(child: ChildProcess, boundMs: number): Promise<{ exited: boolean; code: number | null; ms: number }> {
  const started = Date.now();
  return new Promise((res) => {
    const timer = setTimeout(() => res({ exited: false, code: null, ms: Date.now() - started }), boundMs);
    child.on("exit", (code) => {
      clearTimeout(timer);
      res({ exited: true, code, ms: Date.now() - started });
    });
  });
}

// (1) a real pid that is gone: spawn a nonce child, capture pid + starttime, let it exit.
const nonce = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
const noncePid = nonce.pid;
const nonceStarttime = noncePid !== undefined ? procStartTime(noncePid) : "";
await new Promise<void>((res) => nonce.on("exit", () => res()));

if (noncePid === undefined || !nonceStarttime) {
  check("nonce child produced a pid with a readable starttime", false);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(1);
}

const BOUND_MS = 19_000;      // one 15 s interval + slack
const CHECKPOINT_MS = 16_500; // > one interval: the liveness check must have run at t≈15 s

const orphanShape = startOwner(String(noncePid), nonceStarttime);              // (1) parent gone
const reuseShape = startOwner(String(process.pid), "12345");                   // (2) live pid, foreign starttime
const control = startOwner(String(process.pid), procStartTime(process.pid));   // (3) live parent, true starttime

// Listeners MUST attach before any await: an owner that dies inside a sibling's wait
// window has already emitted 'exit' by the time a late listener would attach, and the
// bound would misreport it as never-exited (the standalone-vs-runner flake this fixed).
const orphanP = exitOutcome(orphanShape, BOUND_MS);
const reuseP = exitOutcome(reuseShape, BOUND_MS);
const controlP = exitOutcome(control, CHECKPOINT_MS);

const orphanResult = await orphanP;
const reuseResult = await reuseP;
const controlResult = await controlP;

check("orphaned owner (recorded parent absent) exits within one interval", orphanResult.exited && orphanResult.code === 0 && orphanResult.ms <= BOUND_MS);
check("pid-reuse guard: recorded pid alive with a foreign starttime exits within one interval", reuseResult.exited && reuseResult.code === 0 && reuseResult.ms <= BOUND_MS);
check("control: healthy owner (live parent, matching starttime) survives past one interval", !controlResult.exited);

// cleanup: whatever is still alive must not outlive the test
for (const c of [orphanShape, reuseShape, control]) {
  try { c.kill("SIGKILL"); } catch { /* already gone */ }
}
try { rmSync(base, { recursive: true, force: true }); } catch { /* scratch best-effort */ }

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
