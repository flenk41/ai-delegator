import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { capturePreRunGate, rollbackGitSnapshot } from "../src/git-gate.mjs";
import { spawnCapture } from "../src/opencode.mjs";

test("Round 8 #1: Windows .cmd shim preserves spaces/special chars and blocks BatBadBut quote-breakout & %PATH% expansion", async () => {
  if (process.platform !== "win32") return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel space r8 "));
  try {
    const cmd = path.join(dir, "my wrapper.cmd");
    const nodeHelper = path.join(dir, "echo.mjs");
    const pwn = path.join(dir, "PWNED.txt");
    fs.writeFileSync(nodeHelper, "console.log(JSON.stringify(process.argv.slice(2)));\n");
    fs.writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${nodeHelper}" %*\r\n`);

    const evilArgs = [
      "--file",
      "C:\\Program Files\\my prompt.md",
      `foo" & echo pwn > ${pwn} & echo "bar`,
      `hello\\" & echo pwn2 > ${pwn} & "x`,
      `test %PATH% & echo pwn3 > ${pwn} | calc`,
      "a=b",
      "c;d",
      "trailing\\",
    ];

    const res = await spawnCapture(cmd, evilArgs, { timeoutMs: 8000 });
    assert.equal(res.code, 0, `stderr=${res.stderr}`);
    assert.equal(fs.existsSync(pwn), false);
    assert.equal(res.stdout.toLowerCase().includes("windows\\system32"), false);
    assert.deepEqual(JSON.parse(res.stdout.trim()), evilArgs);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Round 8 #2: spawnCapture resolves cleanly on synchronous spawn error (null byte in args) instead of rejecting", async () => {
  const res = await spawnCapture(process.execPath, ["-e", "console.log(1)\0"], {
    timeoutMs: 3000,
  });
  assert.equal(res.code, 1);
  assert.ok(res.spawnError && /null byte/i.test(res.spawnError));
});

test("Round 8 #3: crash-recovery rollback (missing runDelta) removes worker-staged new files and preserves user's pre-staged index", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r8crash-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r8crash-st-"));
  const snapshotsPath = path.join(stateDir, "snaps.json");
  const locksDir = path.join(stateDir, "locks");
  try {
    fs.writeFileSync(path.join(dir, "app.mjs"), "export const v = 1;\n");
    fs.writeFileSync(path.join(dir, "user-staged.txt"), "orig\n");
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "r8@local"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "R8"], { cwd: dir });
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

    // User stages an edit before run
    fs.writeFileSync(path.join(dir, "user-staged.txt"), "user WIP staged\n");
    execFileSync("git", ["add", "user-staged.txt"], { cwd: dir });

    // Snapshot captured, then simulate process crash BEFORE evaluatePostRunGate (no runDelta saved!)
    const pre = await capturePreRunGate(dir, { mode: "snapshot", storePath: snapshotsPath });
    fs.writeFileSync(path.join(dir, "app.mjs"), "CORRUPTED\n");
    fs.mkdirSync(path.join(dir, "junk", "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "junk", "sub", "staged-new.txt"), "rogue\n");
    execFileSync("git", ["add", "junk/sub/staged-new.txt"], { cwd: dir });

    const rb = await rollbackGitSnapshot(dir, pre.snapshotId, {
      storePath: snapshotsPath,
      locksDir,
    });
    assert.equal(rb.isError, false);
    assert.equal(fs.readFileSync(path.join(dir, "app.mjs"), "utf8").trim(), "export const v = 1;");
    assert.equal(fs.existsSync(path.join(dir, "junk")), false);
    assert.equal(
      fs.readFileSync(path.join(dir, "user-staged.txt"), "utf8").trim(),
      "user WIP staged"
    );
    const staged = execFileSync("git", ["diff", "--cached", "--name-only"], {
      cwd: dir,
      encoding: "utf8",
    })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    assert.deepEqual(staged, ["user-staged.txt"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
