import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  acquireCwdWriteLock,
  capturePreRunGate,
  evaluatePostRunGate,
  rollbackGitSnapshot,
} from "../src/git-gate.mjs";
import { runDelegatedTask } from "../src/opencode.mjs";
import { isDangerousCwd, isSecretFilePath } from "../src/privacy.mjs";

test("Round 7 #1: unborn HEAD initial commit by worker triggers headMoved, readOnly violation, accurate delta, and clean rollback", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r7unborn-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r7unborn-st-"));
  const snapshotsPath = path.join(stateDir, "snaps.json");
  const locksDir = path.join(stateDir, "locks");
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "r7@local"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "R7"], { cwd: dir });
    fs.writeFileSync(path.join(dir, "user-note.txt"), "original note\n");

    const pre = await capturePreRunGate(dir, { mode: "snapshot", storePath: snapshotsPath });
    assert.equal(pre.head, null);

    // Worker modifies user-note.txt, adds newfile.mjs, AND creates the repo's VERY FIRST commit!
    fs.writeFileSync(path.join(dir, "user-note.txt"), "mutated note\n");
    fs.writeFileSync(path.join(dir, "newfile.mjs"), "export const n = 1;\n");
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "initial rogue commit"], { cwd: dir });

    const post = await evaluatePostRunGate(pre, { readOnly: true });
    assert.equal(post.headMoved, true);
    assert.equal(post.readOnlyViolated, true);
    assert.ok(post.risks.some((r) => r.kind === "git_head_moved" && r.message.includes("(unborn)")));
    assert.ok(post.delta.created.includes("newfile.mjs"));
    // user-note.txt was pre-untracked & committed — must NOT be falsely classified as deleted!
    assert.equal(post.delta.deleted.includes("user-note.txt"), false);
    assert.ok(post.delta.modified.includes("user-note.txt"));

    const rb = await rollbackGitSnapshot(dir, pre.snapshotId, {
      storePath: snapshotsPath,
      locksDir,
    });
    assert.equal(rb.isError, false);
    assert.equal(fs.existsSync(path.join(dir, "newfile.mjs")), false);
    assert.equal(
      fs.readFileSync(path.join(dir, "user-note.txt"), "utf8").trim(),
      "original note"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("Round 7 #2: read_only + auto_rollback_on_fail respects active repo write lock instead of bypassing it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r7lock-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r7lock-st-"));
  const statePath = path.join(stateDir, "rot.json");
  const snapshotsPath = path.join(stateDir, "snaps.json");
  const locksDir = path.join(stateDir, "locks");
  try {
    fs.writeFileSync(path.join(dir, "a.mjs"), "export const a = 1;\n");
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "r7@local"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "R7"], { cwd: dir });
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

    // Hold an external write lock simulating another active mutating task
    const release = acquireCwdWriteLock(dir, { locksDir });
    assert.equal(typeof release, "function");
    try {
      const res = await runDelegatedTask({
        message: "Audit",
        cwd: dir,
        readOnly: true,
        autoRollbackOnFail: true,
        model: "opencode/deepseek-v4.1-flash-free",
        statePath,
        snapshotsPath,
        locksDir,
        executor: async () => {
          // Rogue worker writes a file during read_only audit
          fs.writeFileSync(path.join(dir, "rogue.txt"), "bad");
          return {
            execResult: { code: 0, stderr: "", stdout: "", timedOut: false, durationMs: 30 },
            parsed: {
              parsedJson: true,
              sessionId: "ses_r7",
              finalText: "Done",
              toolCounts: {},
              tokens: { input: 10, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
              totalCost: 0,
              errors: [],
            },
            retriedStandalone: false,
          };
        },
      });
      assert.equal(res.isError, true);
      assert.match(res.text, /READ_ONLY_VIOLATION/);
      // Rollback must NOT bypass the active write lock held by the other writer!
      assert.match(res.text, /CONCURRENT_WRITE_LOCK/);
    } finally {
      release();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("Round 7 #3: isDangerousCwd blocks OS subdirectories and isSecretFilePath blocks prod.env without false positives", () => {
  if (process.platform === "win32") {
    assert.equal(isDangerousCwd("C:\\Windows\\System32"), true);
    assert.equal(isDangerousCwd("C:\\Program Files\\Common Files"), true);
  } else {
    assert.equal(isDangerousCwd("/etc/ssh"), true);
    assert.equal(isDangerousCwd("/usr/local/bin"), true);
  }

  assert.equal(isSecretFilePath("prod.env"), true);
  assert.equal(isSecretFilePath("config/staging.env.local"), true);
  assert.equal(isSecretFilePath("src/env.ts"), false);
  assert.equal(isSecretFilePath("src/vite-env.d.ts"), false);
  assert.equal(isSecretFilePath("src/dotenv.mjs"), false);
});
