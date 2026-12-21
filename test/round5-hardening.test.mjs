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
import { getGitDiffSummary, runDelegatedTask } from "../src/opencode.mjs";

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r5-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r5-st-"));
  fs.mkdirSync(path.join(dir, "src", "auth"), { recursive: true });
  const bigLines = Array.from({ length: 80 }, (_, i) => `export const line${i} = ${i};`).join("\n") + "\n";
  fs.writeFileSync(path.join(dir, "src", "big.mjs"), bigLines);
  fs.writeFileSync(path.join(dir, "src", "auth", "login.mjs"), "export const ok = true;\n");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "r5@local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "R5"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return {
    dir,
    snapshotsPath: path.join(stateDir, "snaps.json"),
    locksDir: path.join(stateDir, "locks"),
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

test("Round 5 #1: large_deletions alert catches staged deletions (git add)", async () => {
  const repo = makeRepo();
  try {
    const pre = await capturePreRunGate(repo.dir, { storePath: repo.snapshotsPath });
    // Worker deletes 75 lines AND stages the change
    fs.writeFileSync(path.join(repo.dir, "src", "big.mjs"), "export const line0 = 0;\n");
    execFileSync("git", ["add", "src/big.mjs"], { cwd: repo.dir });

    const post = await evaluatePostRunGate(pre);
    assert.ok(post.risks.some((r) => r.kind === "large_deletions"));
  } finally {
    repo.cleanup();
  }
});

test("Round 5 #2: delegate_diff from monorepo subdirectory resolves repo-root-relative paths cleanly", async () => {
  const repo = makeRepo();
  const subCwd = path.join(repo.dir, "src");
  try {
    fs.writeFileSync(path.join(repo.dir, "src", "auth", "login.mjs"), "export const ok = false;\n");
    // Pass repo-root-relative path "src/auth/login.mjs" while cwd is repo/src
    const diff = await getGitDiffSummary(subCwd, {
      mode: "patch",
      paths: ["src/auth/login.mjs"],
    });
    assert.equal(diff.isGitRepo, true);
    assert.match(diff.text, /export const ok = false/);
  } finally {
    repo.cleanup();
  }
});

test("Round 5 #3: rollbackGitSnapshot refuses to run while repo is write-locked by an active task", async () => {
  const repo = makeRepo();
  try {
    const pre = await capturePreRunGate(repo.dir, { storePath: repo.snapshotsPath });
    const release = acquireCwdWriteLock(repo.dir, { locksDir: repo.locksDir });
    assert.equal(typeof release, "function");
    try {
      const blocked = await rollbackGitSnapshot(repo.dir, pre.snapshotId, {
        storePath: repo.snapshotsPath,
        locksDir: repo.locksDir,
      });
      assert.equal(blocked.isError, true);
      assert.match(blocked.text, /CONCURRENT_WRITE_LOCK/);
    } finally {
      release();
    }
  } finally {
    repo.cleanup();
  }
});

test("Round 5 #4: rejects flag-injection values starting with '-' in model/agent/session_id", async () => {
  const repo = makeRepo();
  try {
    const r1 = await runDelegatedTask({ message: "hi", cwd: repo.dir, model: "--help" });
    assert.equal(r1.isError, true);
    assert.match(r1.text, /Invalid model/);

    const r2 = await runDelegatedTask({ message: "hi", cwd: repo.dir, agent: "--auto" });
    assert.equal(r2.isError, true);
    assert.match(r2.text, /Invalid agent/);

    const r3 = await runDelegatedTask({ message: "hi", cwd: repo.dir, sessionId: "--standalone" });
    assert.equal(r3.isError, true);
    assert.match(r3.text, /Invalid session_id/);
  } finally {
    repo.cleanup();
  }
});
