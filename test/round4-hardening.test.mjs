import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  acquireCwdWriteLock,
  capturePreRunGate,
  evaluatePostRunGate,
  rollbackGitSnapshot,
} from "../src/git-gate.mjs";
import { runDelegatedTask } from "../src/opencode.mjs";
import { isSecretFilePath, loadProjectConfig } from "../src/privacy.mjs";
import { getCandidateQueue, loadRotationState } from "../src/rotation.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_BIN = path.resolve(__dirname, "..", "bin", "ai-delegator.mjs");

function makeSimpleRepo(prefix = "aidel-r4-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}st-`));
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "app.mjs"), "export const v = 1;\n");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "r4@local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "R4"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return {
    dir,
    statePath: path.join(stateDir, "rot.json"),
    snapshotsPath: path.join(stateDir, "snaps.json"),
    locksDir: path.join(stateDir, "locks"),
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

test("Round 4 #1: cross-repo rollback is blocked when snapshotId belongs to a different repository", async () => {
  const repoA = makeSimpleRepo("aidel-r4a-");
  const repoB = makeSimpleRepo("aidel-r4b-");
  try {
    const preA = await capturePreRunGate(repoA.dir, {
      mode: "snapshot",
      storePath: repoA.snapshotsPath,
    });
    fs.writeFileSync(path.join(repoA.dir, "src", "app.mjs"), "export const v = 2;\n");
    await evaluatePostRunGate(preA);

    // Calling rollback on repoB with repoA's snapshotId MUST be rejected and NOT touch repoA!
    const res = await rollbackGitSnapshot(repoB.dir, preA.snapshotId, {
      storePath: repoA.snapshotsPath,
    });
    assert.equal(res.isError, true);
    assert.match(res.text, /belongs to a different repository/);
    assert.equal(
      fs.readFileSync(path.join(repoA.dir, "src", "app.mjs"), "utf8").trim(),
      "export const v = 2;"
    );
  } finally {
    repoA.cleanup();
    repoB.cleanup();
  }
});

test("Round 4 #2: fresh 0-byte lockfile is NOT stolen during TOCTOU race window", () => {
  const repo = makeSimpleRepo("aidel-r4lock-");
  try {
    const key =
      process.platform === "win32"
        ? fs.realpathSync(repo.dir).toLowerCase()
        : fs.realpathSync(repo.dir);
    const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 20);
    fs.mkdirSync(repo.locksDir, { recursive: true });
    const lockFile = path.join(repo.locksDir, `${hash}.lock`);

    // Simulate another process having just created a 0-byte lockfile before writing PID
    fs.writeFileSync(lockFile, "");
    const stolen = acquireCwdWriteLock(repo.dir, { locksDir: repo.locksDir });
    assert.equal(stolen, null);

    // If the empty lockfile is older than 5s (truly orphaned), it IS recovered
    const oldTime = new Date(Date.now() - 10_000);
    fs.utimesSync(lockFile, oldTime, oldTime);
    const recovered = acquireCwdWriteLock(repo.dir, { locksDir: repo.locksDir });
    assert.equal(typeof recovered, "function");
    recovered();
  } finally {
    repo.cleanup();
  }
});

test("Round 4 #3: ALL_MODELS_EXHAUSTED auto-rolls back partial edits left by Model 1 before hitting 429", async () => {
  const repo = makeSimpleRepo("aidel-r4ex-");
  const prevA = process.env.AI_DELEGATOR_FALLBACK_MODELS;
  const prevO = process.env.OPENCODE_FALLBACK_MODELS;
  process.env.AI_DELEGATOR_FALLBACK_MODELS = "opencode/m1-free,opencode/m2-free";
  delete process.env.OPENCODE_FALLBACK_MODELS;

  try {
    const res = await runDelegatedTask({
      message: "Big change",
      cwd: repo.dir,
      autoRollbackOnFail: true,
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async (_bin, opts) => {
        if (opts.model === "opencode/m1-free") {
          fs.writeFileSync(path.join(repo.dir, "src", "app.mjs"), "PARTIAL EDIT BEFORE 429\n");
          fs.mkdirSync(path.join(repo.dir, "src", "nested", "deep"), { recursive: true });
          fs.writeFileSync(path.join(repo.dir, "src", "nested", "deep", "tmp.mjs"), "x\n");
        }
        return {
          execResult: { code: 1, stderr: "429 Free usage exceeded", stdout: "", timedOut: false, durationMs: 30 },
          parsed: { parsedJson: false, sessionId: null, finalText: "", toolCounts: {}, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: ["429 Free usage exceeded"] },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(res.isError, true);
    assert.match(res.text, /ALL_MODELS_EXHAUSTED/);
    assert.match(res.text, /AUTO_ROLLBACK/);
    assert.equal(fs.readFileSync(path.join(repo.dir, "src", "app.mjs"), "utf8").trim(), "export const v = 1;");
    assert.equal(fs.existsSync(path.join(repo.dir, "src", "nested")), false);
  } finally {
    if (prevA === undefined) delete process.env.AI_DELEGATOR_FALLBACK_MODELS;
    else process.env.AI_DELEGATOR_FALLBACK_MODELS = prevA;
    if (prevO === undefined) delete process.env.OPENCODE_FALLBACK_MODELS;
    else process.env.OPENCODE_FALLBACK_MODELS = prevO;
    repo.cleanup();
  }
});

test("Round 4 #4: secret patterns block auth.json/.ssh/id_rsa while allowing normal code like src/auth/tokens.mjs", () => {
  assert.equal(isSecretFilePath("auth.json"), true);
  assert.equal(isSecretFilePath(".ssh/id_rsa"), true);
  assert.equal(isSecretFilePath("~/.aws/credentials"), true);
  assert.equal(isSecretFilePath("src/auth/tokens.mjs"), false);
  assert.equal(isSecretFilePath("src/auth.ts"), false);
});

test("Round 4 #5: UTF-8 BOM JSON files & negative rotation cursor handled cleanly", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-bom-"));
  try {
    // BOM-prefixed .ai-delegator.json
    fs.writeFileSync(
      path.join(dir, ".ai-delegator.json"),
      `\uFEFF${JSON.stringify({ privacy: "private" })}`,
      "utf8"
    );
    assert.equal(loadProjectConfig(dir).privacy, "private");

    // BOM-prefixed rotation state with negative cursor
    const rotPath = path.join(dir, "rot.json");
    fs.writeFileSync(
      rotPath,
      `\uFEFF${JSON.stringify({ cursor: -5, cooldowns: {}, stats: {} })}`,
      "utf8"
    );
    assert.equal(loadRotationState(rotPath).cursor, -5);
    const q = getCandidateQueue(["m/a", "m/b", "m/c"], {
      strategy: "round-robin",
      statePath: rotPath,
    });
    assert.equal(q.candidates.length, 3);
    assert.ok(["m/a", "m/b", "m/c"].includes(q.candidates[0]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Round 4 #6: MCP stdio server waits for in-flight responses when stdin closes immediately", async () => {
  const child = spawn(process.execPath, [SERVER_BIN], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => {
    out += d.toString("utf8");
  });

  // Send request AND immediately close stdin before waiting for response!
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 77, method: "tools/call", params: { name: "delegate_status", arguments: {} } })}\n`
  );
  child.stdin.end();

  await new Promise((resolve) => child.on("close", resolve));
  const lines = out.split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 1);
  const resp = JSON.parse(lines[0]);
  assert.equal(resp.id, 77);
  assert.match(resp.result.content[0].text, /AI-Delegator Status/);
});
