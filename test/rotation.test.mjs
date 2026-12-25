import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildModelPool,
  getCandidateQueue,
  isRotatableModelError,
  markModelCooldown,
  markModelSuccess,
  parseRetryAfterMs,
  resetRotationCooldowns,
} from "../src/rotation.mjs";
import { runDelegatedTask, spawnCapture } from "../src/opencode.mjs";

function makeTempState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-rot-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-rot-st-"));
  return {
    dir,
    statePath: path.join(stateDir, "rotation-state.json"),
    locksDir: path.join(stateDir, "locks"),
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

test("isRotatableModelError & parseRetryAfterMs", () => {
  assert.equal(isRotatableModelError("HTTP 429 Too Many Requests"), true);
  assert.equal(isRotatableModelError("Free usage exceeded"), true);
  assert.equal(isRotatableModelError("SyntaxError in app.mjs"), false);

  const now = Date.parse("2026-12-21T20:00:00.000Z");
  assert.equal(parseRetryAfterMs('{"retryAfterMs": 45000}', now), 45000);
  assert.equal(parseRetryAfterMs("retry-after: 120", now), 120000);
  assert.equal(parseRetryAfterMs("try again in 15 minutes", now), 900000);
  assert.equal(parseRetryAfterMs("2026-12-21T20:30:00.000Z", now), 1800000);
});

test("cooldown persistence, round-robin, recovery, and reset", () => {
  const tmp = makeTempState();
  try {
    const pool = ["m/one", "m/two", "m/three"];
    const t0 = 1_700_000_000_000;

    markModelCooldown("m/one", "429 try again in 10 minutes", { now: t0, statePath: tmp.statePath });
    const q1 = getCandidateQueue(pool, { strategy: "priority", now: t0 + 1000, statePath: tmp.statePath });
    assert.deepEqual(q1.candidates, ["m/two", "m/three"]);

    const rr1 = getCandidateQueue(pool, { strategy: "round-robin", now: t0 + 2000, statePath: tmp.statePath });
    const rr2 = getCandidateQueue(pool, { strategy: "round-robin", now: t0 + 3000, statePath: tmp.statePath });
    assert.equal(rr1.candidates[0], "m/two");
    assert.equal(rr2.candidates[0], "m/three");

    const qExpired = getCandidateQueue(pool, { strategy: "priority", now: t0 + 10 * 60 * 1000 + 1, statePath: tmp.statePath });
    assert.deepEqual(qExpired.candidates, pool);

    markModelCooldown("m/two", "quota exceeded", { now: t0, statePath: tmp.statePath });
    resetRotationCooldowns(tmp.statePath);
    assert.deepEqual(
      getCandidateQueue(pool, { strategy: "priority", now: t0 + 1000, statePath: tmp.statePath }).candidates,
      pool
    );
    markModelSuccess("m/one", { now: t0 + 5000, statePath: tmp.statePath });
  } finally {
    tmp.cleanup();
  }
});

test("buildModelPool deduplicates cleanly", () => {
  assert.deepEqual(
    buildModelPool({
      requestedModel: "custom/m",
      defaultModel: "opencode/a",
      fallbackModelsEnv: "opencode/a, opencode/b",
      discoveredFreeModels: ["opencode/c", "opencode/b"],
    }),
    ["custom/m", "opencode/a", "opencode/b", "opencode/c"]
  );
});

test("runDelegatedTask rotates on real 429, ignores false 429 in finalText, and reports ALL_MODELS_EXHAUSTED", async () => {
  const tmp = makeTempState();
  const prevA = process.env.AI_DELEGATOR_FALLBACK_MODELS;
  const prevO = process.env.OPENCODE_FALLBACK_MODELS;
  process.env.AI_DELEGATOR_FALLBACK_MODELS = "opencode/first-free,opencode/second-free";
  delete process.env.OPENCODE_FALLBACK_MODELS;

  try {
    // 1. False positive check: finalText mentions 429, no error in stderr/errors -> NO rotation!
    const triedFalse = [];
    const falseRes = await runDelegatedTask({
      message: "Fix 429 test",
      cwd: tmp.dir,
      includeDiff: "none",
      statePath: tmp.statePath,
      locksDir: tmp.locksDir,
      executor: async (_b, opts) => {
        triedFalse.push(opts.model);
        return {
          execResult: { code: 1, stderr: "", stdout: "", timedOut: false, durationMs: 30 },
          parsed: {
            parsedJson: true,
            sessionId: "ses_f",
            finalText: "Fixed 429 rate limit bug, test still failing",
            toolCounts: {},
            tokens: { input: 10, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
            totalCost: 0,
            errors: [],
          },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(falseRes.isError, true);
    assert.deepEqual(triedFalse, ["opencode/first-free"]);

    // 2. Real 429 -> rotates to second-free and remembers cooldown
    const triedReal = [];
    const okRes = await runDelegatedTask({
      message: "Real task",
      cwd: tmp.dir,
      includeDiff: "none",
      statePath: tmp.statePath,
      locksDir: tmp.locksDir,
      executor: async (_b, opts) => {
        triedReal.push(opts.model);
        if (opts.model === "opencode/first-free") {
          return {
            execResult: { code: 1, stderr: "429 Free usage exceeded, try again in 20 minutes", stdout: "", timedOut: false, durationMs: 40 },
            parsed: { parsedJson: false, sessionId: null, finalText: "", toolCounts: {}, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: ["429 Free usage exceeded"] },
            retriedStandalone: false,
          };
        }
        return {
          execResult: { code: 0, stderr: "", stdout: "", timedOut: false, durationMs: 60 },
          parsed: { parsedJson: true, sessionId: "ses_ok", finalText: "Success", toolCounts: { edit: 1 }, tokens: { input: 50, output: 20, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: [] },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(okRes.isError, false);
    assert.deepEqual(triedReal, ["opencode/first-free", "opencode/second-free"]);

    // 3. Exhaust remaining -> ALL_MODELS_EXHAUSTED
    const exRes = await runDelegatedTask({
      message: "Exhaust",
      cwd: tmp.dir,
      includeDiff: "none",
      statePath: tmp.statePath,
      locksDir: tmp.locksDir,
      executor: async () => ({
        execResult: { code: 1, stderr: "429 rate limit", stdout: "", timedOut: false, durationMs: 20 },
        parsed: { parsedJson: false, sessionId: null, finalText: "", toolCounts: {}, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: ["429 rate limit"] },
        retriedStandalone: false,
      }),
    });
    assert.equal(exRes.isError, true);
    assert.match(exRes.text, /ALL_MODELS_EXHAUSTED/);
  } finally {
    if (prevA === undefined) delete process.env.AI_DELEGATOR_FALLBACK_MODELS;
    else process.env.AI_DELEGATOR_FALLBACK_MODELS = prevA;
    if (prevO === undefined) delete process.env.OPENCODE_FALLBACK_MODELS;
    else process.env.OPENCODE_FALLBACK_MODELS = prevO;
    tmp.cleanup();
  }
});

test("v2.6.2 stall watchdog aborts silent processes early and resets on stdout activity", async () => {
  // 1) Completely silent child process should be aborted by stallTimeoutMs (~250ms), well before 5000ms
  const stalledRes = await spawnCapture(
    process.execPath,
    ["-e", "setTimeout(() => console.log('late'), 5000);"],
    { timeoutMs: 5000, stallTimeoutMs: 250 }
  );
  assert.equal(stalledRes.timedOut, true);
  assert.equal(stalledRes.stalled, true);
  assert.ok(stalledRes.durationMs < 3500, `expected quick stall abort, got ${stalledRes.durationMs}ms`);

  // 2) Active child emitting stdout every 200ms for 1000ms must NOT trigger a 650ms stall timeout
  const activeRes = await spawnCapture(
    process.execPath,
    [
      "-e",
      "console.log('start'); let n=0; const id=setInterval(()=>{ console.log('tick '+n); if(++n>=5){ clearInterval(id); } }, 200);",
    ],
    { timeoutMs: 8000, stallTimeoutMs: 650 }
  );
  assert.equal(activeRes.code, 0);
  assert.equal(activeRes.timedOut, false);
  assert.equal(activeRes.stalled, false);
  assert.match(activeRes.stdout, /tick 4/);
});

test("v2.6.2 timeout/stall cooldown & auto-failover rotates on 0-change hang, never rotates after partial edits", async () => {
  const tmp = makeTempState();
  const prevA = process.env.AI_DELEGATOR_FALLBACK_MODELS;
  const prevO = process.env.OPENCODE_FALLBACK_MODELS;
  process.env.AI_DELEGATOR_FALLBACK_MODELS = "opencode/stalled-free,opencode/healthy-free";
  delete process.env.OPENCODE_FALLBACK_MODELS;

  try {
    // 1) Stalled model with 0 file edits -> cooldown + immediate failover inside same call
    const seen = [];
    const seenTimeouts = [];
    const res1 = await runDelegatedTask({
      message: "Build module",
      cwd: tmp.dir,
      includeDiff: "none",
      timeoutSec: 150,
      statePath: tmp.statePath,
      locksDir: tmp.locksDir,
      snapshotsPath: path.join(path.dirname(tmp.statePath), "snaps.json"),
      executor: async (_b, opts, _cwd, tSec) => {
        seen.push(opts.model);
        seenTimeouts.push(tSec);
        if (opts.model === "opencode/stalled-free") {
          return {
            execResult: { code: 1, stderr: "", stdout: "", timedOut: true, stalled: true, durationMs: 45_000 },
            parsed: { parsedJson: false, sessionId: null, finalText: "", toolCounts: {}, tokens: { input: 100, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: [] },
            retriedStandalone: false,
          };
        }
        return {
          execResult: { code: 0, stderr: "", stdout: "", timedOut: false, stalled: false, durationMs: 12_000 },
          parsed: { parsedJson: true, sessionId: "ses_ok_2", finalText: "Done cleanly.", toolCounts: { write: 1 }, tokens: { input: 500, output: 120, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: [] },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(res1.isError, false);
    assert.deepEqual(seen, ["opencode/stalled-free", "opencode/healthy-free"]);
    assert.equal(seenTimeouts[0], 150);
    assert.ok(seenTimeouts[1] <= 105 && seenTimeouts[1] >= 90, `expected remaining budget ~105s, got ${seenTimeouts[1]}`);
    assert.match(res1.text, /rotated_past:.*stalled-free.*stalled/);

    // Next call automatically skips stalled-free while in cooldown
    const seenNext = [];
    const resNext = await runDelegatedTask({
      message: "Second call",
      cwd: tmp.dir,
      includeDiff: "none",
      statePath: tmp.statePath,
      locksDir: tmp.locksDir,
      snapshotsPath: path.join(path.dirname(tmp.statePath), "snaps.json"),
      executor: async (_b, opts) => {
        seenNext.push(opts.model);
        return {
          execResult: { code: 0, stderr: "", stdout: "", timedOut: false, stalled: false, durationMs: 100 },
          parsed: { parsedJson: true, sessionId: "ses_next", finalText: "Fast.", toolCounts: {}, tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: [] },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(resNext.isError, false);
    assert.deepEqual(seenNext, ["opencode/healthy-free"]);

    // 2) Full 150s timeout with 0 changes -> marks cooldown for future calls, does NOT start a 2nd attempt past budget
    resetRotationCooldowns(tmp.statePath);
    const seenBudget = [];
    const resBudget = await runDelegatedTask({
      message: "Full timeout",
      cwd: tmp.dir,
      includeDiff: "none",
      timeoutSec: 150,
      statePath: tmp.statePath,
      locksDir: tmp.locksDir,
      snapshotsPath: path.join(path.dirname(tmp.statePath), "snaps.json"),
      executor: async (_b, opts) => {
        seenBudget.push(opts.model);
        return {
          execResult: { code: 1, stderr: "", stdout: "", timedOut: true, stalled: false, durationMs: 150_000 },
          parsed: { parsedJson: false, sessionId: null, finalText: "", toolCounts: {}, tokens: { input: 50, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: [] },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(resBudget.isError, true);
    assert.deepEqual(seenBudget, ["opencode/stalled-free"]);
    const qAfter = getCandidateQueue(["opencode/stalled-free", "opencode/healthy-free"], { statePath: tmp.statePath, advanceCursor: false });
    assert.deepEqual(qAfter.candidates, ["opencode/healthy-free"]);

    // 3) Safety: timeout AFTER modifying a file must NOT rotate to a second model
    resetRotationCooldowns(tmp.statePath);
    const seenPartial = [];
    const resPartial = await runDelegatedTask({
      message: "Partial edits",
      cwd: tmp.dir,
      includeDiff: "none",
      timeoutSec: 150,
      statePath: tmp.statePath,
      locksDir: tmp.locksDir,
      snapshotsPath: path.join(path.dirname(tmp.statePath), "snaps.json"),
      executor: async (_b, opts) => {
        seenPartial.push(opts.model);
        fs.writeFileSync(path.join(tmp.dir, "partial.txt"), "half-written\n");
        return {
          execResult: { code: 1, stderr: "", stdout: "", timedOut: true, stalled: true, durationMs: 45_000 },
          parsed: { parsedJson: false, sessionId: null, finalText: "", toolCounts: { write: 1 }, tokens: { input: 50, output: 20, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: [] },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(resPartial.isError, true);
    assert.deepEqual(seenPartial, ["opencode/stalled-free"]);
    const qPartial = getCandidateQueue(["opencode/stalled-free", "opencode/healthy-free"], { statePath: tmp.statePath, advanceCursor: false });
    assert.deepEqual(qPartial.candidates, ["opencode/stalled-free", "opencode/healthy-free"]);
  } finally {
    if (prevA === undefined) delete process.env.AI_DELEGATOR_FALLBACK_MODELS;
    else process.env.AI_DELEGATOR_FALLBACK_MODELS = prevA;
    if (prevO === undefined) delete process.env.OPENCODE_FALLBACK_MODELS;
    else process.env.OPENCODE_FALLBACK_MODELS = prevO;
    tmp.cleanup();
  }
});
