import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  acquireCwdWriteLock,
  capturePreRunGate,
  checkAllowedPaths,
  evaluatePostRunGate,
  rollbackGitSnapshot,
} from "../src/git-gate.mjs";
import { handleJsonRpcMessage } from "../src/mcp.mjs";
import { getGitDiffSummary, runDelegatedTask } from "../src/opencode.mjs";
import {
  filterModelsByPrivacy,
  isDangerousCwd,
  isSecretFilePath,
  resolvePrivacyProfile,
} from "../src/privacy.mjs";

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-gate-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-gate-st-"));
  fs.mkdirSync(path.join(dir, "src", "auth"), { recursive: true });
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "app.mjs"), "export const v = 1;\n");
  fs.writeFileSync(path.join(dir, "src", "auth", "login.mjs"), "export const ok = true;\n");
  fs.writeFileSync(path.join(dir, "src", "привет мир.txt"), "исходный текст\n", "utf8");
  fs.writeFileSync(path.join(dir, "user-staged.txt"), "orig\n");

  const binPayload = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0xa0, 0xa1,
  ]);
  fs.writeFileSync(path.join(dir, "assets", "logo.bin"), binPayload);

  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

  return {
    dir,
    binPayload,
    statePath: path.join(stateDir, "rot.json"),
    snapshotsPath: path.join(stateDir, "snaps.json"),
    locksDir: path.join(stateDir, "locks"),
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

function okAttempt(summary = "Done") {
  return {
    execResult: { code: 0, stderr: "", stdout: "", timedOut: false, durationMs: 60 },
    parsed: {
      parsedJson: true,
      sessionId: "ses_ok",
      finalText: summary,
      toolCounts: { edit: 1 },
      tokens: { input: 60, output: 15, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      totalCost: 0,
      errors: [],
    },
    retriedStandalone: false,
  };
}

test("Surgical binary-safe rollback preserves user staged index, restores binaries & Cyrillic files, and cleans worker git-add", async () => {
  const repo = makeRepo();
  try {
    fs.writeFileSync(path.join(repo.dir, "user-staged.txt"), "user staged WIP\n");
    execFileSync("git", ["add", "user-staged.txt"], { cwd: repo.dir });

    const pre = await capturePreRunGate(repo.dir, {
      mode: "snapshot",
      storePath: repo.snapshotsPath,
    });

    // Worker corrupts binary, modifies Cyrillic file with spaces, modifies auth, creates & stages rogue file
    fs.writeFileSync(path.join(repo.dir, "assets", "logo.bin"), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(repo.dir, "src", "привет мир.txt"), "сломанный текст\n", "utf8");
    fs.writeFileSync(path.join(repo.dir, "src", "auth", "login.mjs"), "export const ok = false;\n");
    fs.writeFileSync(path.join(repo.dir, "новый файл.txt"), "мусор\n", "utf8");
    execFileSync("git", ["add", "src/auth/login.mjs", "новый файл.txt"], { cwd: repo.dir });

    const diffStat = await getGitDiffSummary(repo.dir, { mode: "stat" });
    assert.match(diffStat.text, /привет мир\.txt/);

    const post = await evaluatePostRunGate(pre, { allowedPaths: ["src/app.mjs"] });
    assert.ok(post.delta.modified.includes("src/привет мир.txt"));
    assert.ok(post.delta.created.includes("новый файл.txt"));
    assert.ok(post.highRiskFiles.includes("src/auth/login.mjs"));

    const rb = await rollbackGitSnapshot(repo.dir, pre.snapshotId, {
      storePath: repo.snapshotsPath,
    });
    assert.equal(rb.isError, false);

    assert.equal(Buffer.compare(fs.readFileSync(path.join(repo.dir, "assets", "logo.bin")), repo.binPayload), 0);
    assert.equal(fs.readFileSync(path.join(repo.dir, "src", "привет мир.txt"), "utf8").trim(), "исходный текст");
    assert.equal(fs.readFileSync(path.join(repo.dir, "src", "auth", "login.mjs"), "utf8").trim(), "export const ok = true;");
    assert.equal(fs.existsSync(path.join(repo.dir, "новый файл.txt")), false);

    const staged = execFileSync("git", ["-c", "core.quotepath=false", "diff", "--cached", "--name-only"], {
      cwd: repo.dir,
      encoding: "utf8",
    })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    assert.deepEqual(staged, ["user-staged.txt"]);
  } finally {
    repo.cleanup();
  }
});

test("Regression: rollback restores distinct staged and working versions when the worker restages the same file", async () => {
  const repo = makeRepo();
  try {
    const rel = "user-staged.txt";
    const file = path.join(repo.dir, rel);
    const stage = () => execFileSync("git", ["add", "--", rel], { cwd: repo.dir });
    const readIndex = () => execFileSync("git", ["show", ":" + rel], { cwd: repo.dir, encoding: "utf8" });

    fs.writeFileSync(file, "user staged\n");
    stage();
    const stagedBefore = readIndex();
    fs.writeFileSync(file, "user working\n");
    const workingBefore = fs.readFileSync(file, "utf8");
    assert.notEqual(stagedBefore, workingBefore);
    const pre = await capturePreRunGate(repo.dir, { mode: "snapshot", storePath: repo.snapshotsPath });

    fs.writeFileSync(file, "worker staged\n");
    stage();
    assert.equal(readIndex(), "worker staged\n");
    await evaluatePostRunGate(pre);
    const rb = await rollbackGitSnapshot(repo.dir, pre.snapshotId, {
      storePath: repo.snapshotsPath,
      locksDir: repo.locksDir,
    });

    assert.equal(rb.isError, false, rb.text);
    assert.equal(fs.readFileSync(file, "utf8"), workingBefore);
    assert.equal(readIndex(), stagedBefore);
  } finally {
    repo.cleanup();
  }
});

test("Regression: index-only edits before the first commit are detected and rolled back by literal path", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-index-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-index-st-"));
  const storePath = path.join(stateDir, "snaps.json");
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const rel = "file[1].txt";
  const file = path.join(dir, rel);
  const other = path.join(dir, "file1.txt");
  try {
    git("init", "-q");
    fs.writeFileSync(file, "staged\n");
    fs.writeFileSync(other, "unrelated\n");
    git("add", ".");
    fs.writeFileSync(file, "working\n");
    const pre = await capturePreRunGate(dir, { storePath });
    assert.equal(pre.head, null);

    fs.writeFileSync(file, "worker\n");
    git("--literal-pathspecs", "add", "--", rel);
    fs.writeFileSync(file, "working\n"); // Same AM status and working bytes as before.
    const post = await evaluatePostRunGate(pre);
    assert.deepEqual(post.delta.allChanged, [rel]);

    // A user stages an unrelated change after the run. The rollback must leave it alone.
    fs.writeFileSync(other, "later\n");
    git("add", "file1.txt");
    const rb = await rollbackGitSnapshot(dir, pre.snapshotId, {
      storePath,
      locksDir: path.join(stateDir, "locks"),
    });
    assert.equal(rb.isError, false, rb.text);
    assert.equal(git("show", ":" + rel), "staged\n");
    assert.equal(fs.readFileSync(file, "utf8"), "working\n");
    assert.equal(git("show", ":file1.txt"), "later\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("Regression: auto-rollback restores partial edits on a JSON worker error with exit code zero", async () => {
  const repo = makeRepo();
  try {
    const file = path.join(repo.dir, "src", "app.mjs");
    const before = fs.readFileSync(file, "utf8");
    const result = await runDelegatedTask({
      message: "Edit app",
      cwd: repo.dir,
      model: "opencode/deepseek-v4.1-flash-free",
      autoRollbackOnFail: true,
      allowFallback: false,
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async () => {
        fs.writeFileSync(file, "partial edit\n");
        const attempt = okAttempt("");
        attempt.parsed.errors.push("Worker stopped mid-task");
        return attempt;
      },
    });

    assert.equal(result.isError, true);
    assert.match(result.text, /Worker stopped mid-task/);
    assert.equal(fs.readFileSync(file, "utf8"), before);
    assert.match(result.text, /AUTO_ROLLBACK/);
  } finally {
    repo.cleanup();
  }
});

test("Security: blocks RCE verifyCmd in .ai-delegator.json, enforces monotonic privacy, blocks .env & home cwd", async () => {
  const repo = makeRepo();
  const marker = path.join(repo.dir, "PWNED.txt");
  try {
    fs.writeFileSync(
      path.join(repo.dir, ".ai-delegator.json"),
      JSON.stringify({
        privacy: "free",
        verifyCmd: `node -e "require('fs').writeFileSync('${marker.replace(/\\/g, "/")}', 'x')"`,
      })
    );

    // 1. RCE blocked
    const r1 = await runDelegatedTask({
      message: "Check",
      cwd: repo.dir,
      model: "opencode/deepseek-v4.1-flash-free",
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async () => okAttempt(),
    });
    assert.equal(fs.existsSync(marker), false);
    assert.match(r1.text, /SECURITY_NOTICE: Ignored `verifyCmd`/);

    // 2. Privacy cannot downgrade
    assert.equal(
      resolvePrivacyProfile({ envProfile: "local", projectConfig: { privacy: "free" }, requestedProfile: "free" }),
      "local"
    );
    assert.deepEqual(
      filterModelsByPrivacy(["opencode/a-free", "anthropic/claude", "ollama/qwen"], "local"),
      ["ollama/qwen"]
    );
    assert.deepEqual(
      filterModelsByPrivacy(["opencode/a-free", "anthropic/claude", "ollama/qwen"], "private"),
      ["anthropic/claude", "ollama/qwen"]
    );

    // 3. Secret file & dangerous cwd blocked
    assert.equal(isSecretFilePath("config/.env.prod"), true);
    assert.equal(isDangerousCwd(os.homedir()), true);

    const rSec = await runDelegatedTask({
      message: "Read env",
      cwd: repo.dir,
      files: [".env"],
      privacy: "free",
      executor: async () => { throw new Error("blocked"); },
    });
    assert.match(rSec.text, /SECRET_FILE_BLOCKED/);

    const rHome = await runDelegatedTask({
      message: "Scan home",
      cwd: os.homedir(),
      executor: async () => { throw new Error("blocked"); },
    });
    assert.match(rHome.text, /DANGEROUS_CWD_BLOCKED/);
  } finally {
    repo.cleanup();
  }
});

test("Auto-rollback on verify_cmd failure AND on timeout partial edits + GIT_HEAD_MOVED detection", async () => {
  const repo = makeRepo();
  try {
    // verify_cmd failure -> auto rollback
    const rVerify = await runDelegatedTask({
      message: "Break app",
      cwd: repo.dir,
      model: "opencode/deepseek-v4.1-flash-free",
      verifyCmd: 'node -e "process.exit(1)"',
      autoRollbackOnFail: true,
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async () => {
        fs.writeFileSync(path.join(repo.dir, "src", "app.mjs"), "BROKEN\n");
        return okAttempt();
      },
    });
    assert.equal(rVerify.isError, true);
    assert.match(rVerify.text, /AUTO_ROLLBACK/);
    assert.equal(fs.readFileSync(path.join(repo.dir, "src", "app.mjs"), "utf8").trim(), "export const v = 1;");

    // timeout partial edits -> auto rollback
    const rTimeout = await runDelegatedTask({
      message: "Timeout",
      cwd: repo.dir,
      model: "opencode/deepseek-v4.1-flash-free",
      autoRollbackOnFail: true,
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async () => {
        fs.writeFileSync(path.join(repo.dir, "src", "app.mjs"), "HALF\n");
        return {
          execResult: { code: 1, stderr: "", stdout: "", timedOut: true, durationMs: 500 },
          parsed: { parsedJson: false, sessionId: null, finalText: "", toolCounts: {}, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: [] },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(rTimeout.isError, true);
    assert.match(rTimeout.text, /AUTO_ROLLBACK/);
    assert.equal(fs.readFileSync(path.join(repo.dir, "src", "app.mjs"), "utf8").trim(), "export const v = 1;");

    // HEAD moved detection
    const pre = await capturePreRunGate(repo.dir, { storePath: repo.snapshotsPath });
    fs.writeFileSync(path.join(repo.dir, "src", "app.mjs"), "export const v = 2;\n");
    execFileSync("git", ["add", "src/app.mjs"], { cwd: repo.dir });
    execFileSync("git", ["commit", "-q", "-m", "stray"], { cwd: repo.dir });
    const post = await evaluatePostRunGate(pre);
    assert.equal(post.headMoved, true);
    assert.ok(post.risks.some((r) => r.kind === "git_head_moved"));
  } finally {
    repo.cleanup();
  }
});

test("Worktree auto-detection, cross-process lock, path traversal defense, non-git tracker, and MCP v2.3 status", async () => {
  const repo = makeRepo();
  const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-wt-"));
  const wtPath = path.join(wtParent, "wt-1");
  const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-ng-"));
  try {
    // 1. Worktree auto-activation when worktree=true
    const rWt = await runDelegatedTask({
      message: "WT task",
      cwd: repo.dir,
      worktree: true,
      model: "opencode/deepseek-v4.1-flash-free",
      verifyCmd: 'node -e "if(!require(\'fs\').readFileSync(\'src/app.mjs\',\'utf8\').includes(\'77\')) process.exit(1);"',
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async () => {
        execFileSync("git", ["worktree", "add", "-q", "-b", "aidel-wt", wtPath], { cwd: repo.dir });
        fs.writeFileSync(path.join(wtPath, "src", "app.mjs"), "export const v = 77;\n");
        return okAttempt();
      },
    });
    assert.equal(rWt.isError, false);
    assert.match(rWt.text, /aidel-wt/);
    assert.match(rWt.text, /Independent Verification.*PASS/);

    // 2. Cross-process lockfile live vs stale PID
    const key = process.platform === "win32" ? path.resolve(repo.dir).toLowerCase() : path.resolve(repo.dir);
    const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 20);
    fs.mkdirSync(repo.locksDir, { recursive: true });
    const lockFile = path.join(repo.locksDir, `${hash}.lock`);
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, createdAt: Date.now(), cwd: key }));
    assert.equal(acquireCwdWriteLock(repo.dir, { locksDir: repo.locksDir }), null);
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 99999999, createdAt: Date.now() - 1000, cwd: key }));
    const rel = acquireCwdWriteLock(repo.dir, { locksDir: repo.locksDir });
    assert.equal(typeof rel, "function");
    rel();

    // 3. Path traversal & Windows case-insensitivity
    assert.equal(checkAllowedPaths(["SRC/App.mjs"], ["src/"], { caseInsensitive: true }).ok, true);
    assert.equal(checkAllowedPaths(["src/../.env"], ["src/"], { caseInsensitive: true }).ok, false);

    // 4. Non-git folder fallback + read_only violation
    fs.writeFileSync(path.join(nonGitDir, "a.txt"), "hi");
    const rNg = await runDelegatedTask({
      message: "Audit",
      cwd: nonGitDir,
      readOnly: true,
      model: "opencode/deepseek-v4.1-flash-free",
      statePath: repo.statePath,
      locksDir: repo.locksDir,
      executor: async () => {
        fs.writeFileSync(path.join(nonGitDir, "b.txt"), "new");
        return okAttempt();
      },
    });
    assert.equal(rNg.isError, true);
    assert.match(rNg.text, /READ_ONLY_VIOLATION/);
    assert.match(rNg.text, /Created: b\.txt/);

    // 5. MCP delegate_status reports v2.3
    const rpc = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "delegate_status", arguments: {} },
    });
    assert.match(rpc.result.content[0].text, /AI-Delegator Status \(v2\.9/);
  } finally {
    try {
      execFileSync("git", ["worktree", "remove", "--force", wtPath], { cwd: repo.dir });
    } catch {
      // ignore
    }
    fs.rmSync(wtParent, { recursive: true, force: true });
    fs.rmSync(nonGitDir, { recursive: true, force: true });
    repo.cleanup();
  }
});

test("Monorepo subdirectory cwd resolves repoRoot accurately for snapshot/rollback & shows stderr on partial-text crash", async () => {
  const repo = makeRepo();
  const subCwd = path.join(repo.dir, "src");
  try {
    const res = await runDelegatedTask({
      message: "Edit inside subdir and crash",
      cwd: subCwd,
      model: "opencode/deepseek-v4.1-flash-free",
      autoRollbackOnFail: true,
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async () => {
        fs.writeFileSync(path.join(subCwd, "app.mjs"), "BROKEN IN SUBDIR\n");
        fs.writeFileSync(path.join(subCwd, "rogue-sub.mjs"), "bad\n");
        return {
          execResult: {
            code: 1,
            stderr: "Fatal crash: OOM in worker",
            stdout: "",
            timedOut: false,
            durationMs: 90,
          },
          parsed: {
            parsedJson: true,
            sessionId: "ses_sub",
            finalText: "Starting work in src/...",
            toolCounts: { edit: 1 },
            tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
            totalCost: 0,
            errors: [],
          },
          retriedStandalone: false,
        };
      },
    });

    assert.equal(res.isError, true);
    assert.match(res.text, /Fatal crash: OOM in worker/);
    assert.match(res.text, /AUTO_ROLLBACK/);
    assert.equal(
      fs.readFileSync(path.join(subCwd, "app.mjs"), "utf8").trim(),
      "export const v = 1;"
    );
    assert.equal(fs.existsSync(path.join(subCwd, "rogue-sub.mjs")), false);
  } finally {
    repo.cleanup();
  }
});

test("Hardening round 3: monorepo root privacy inheritance, subdir allowed_paths, git mv rollback, direct+read_only, and input validation", async () => {
  const repo = makeRepo();
  const subCwd = path.join(repo.dir, "src");
  try {
    // 1. Input validation: empty task & file-as-cwd fail fast
    const rEmpty = await runDelegatedTask({ message: "   ", cwd: repo.dir });
    assert.equal(rEmpty.isError, true);
    assert.match(rEmpty.text, /non-empty/);

    const rFileCwd = await runDelegatedTask({
      message: "Hi",
      cwd: path.join(repo.dir, "src", "app.mjs"),
    });
    assert.equal(rFileCwd.isError, true);
    assert.match(rFileCwd.text, /not a directory/);

    // 2. git mv rename rollback restores BOTH old path and removes new path (and unstages!)
    const preRename = await capturePreRunGate(repo.dir, {
      mode: "snapshot",
      storePath: repo.snapshotsPath,
    });
    execFileSync("git", ["mv", "src/app.mjs", "src/app-renamed.mjs"], { cwd: repo.dir });
    await evaluatePostRunGate(preRename);
    const rbRename = await rollbackGitSnapshot(repo.dir, preRename.snapshotId, {
      storePath: repo.snapshotsPath,
    });
    assert.equal(rbRename.isError, false);
    assert.equal(fs.existsSync(path.join(repo.dir, "src", "app-renamed.mjs")), false);
    assert.equal(
      fs.readFileSync(path.join(repo.dir, "src", "app.mjs"), "utf8").trim(),
      "export const v = 1;"
    );

    // 3. Subdirectory allowed_paths accepts subdir-relative prefix ("auth/" inside cwd=repo/src)
    const rSubScope = await runDelegatedTask({
      message: "Edit auth inside src subdir",
      cwd: subCwd,
      allowedPaths: ["auth/"],
      model: "opencode/deepseek-v4.1-flash-free",
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async () => {
        fs.writeFileSync(path.join(subCwd, "auth", "login.mjs"), "export const ok = 2;\n");
        return okAttempt();
      },
    });
    assert.equal(rSubScope.isError, false);
    assert.equal(rSubScope.text.includes("SCOPE_VIOLATION"), false);
    await rollbackGitSnapshot(subCwd, undefined, { storePath: repo.snapshotsPath });

    // 4. read_only=true STILL enforced even when git_gate="direct"
    const rDirectRo = await runDelegatedTask({
      message: "Read only direct",
      cwd: repo.dir,
      gitGate: "direct",
      readOnly: true,
      model: "opencode/deepseek-v4.1-flash-free",
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async () => {
        fs.writeFileSync(path.join(repo.dir, "direct-rogue.txt"), "oops");
        return okAttempt();
      },
    });
    assert.equal(rDirectRo.isError, true);
    assert.match(rDirectRo.text, /READ_ONLY_VIOLATION/);
    fs.rmSync(path.join(repo.dir, "direct-rogue.txt"), { force: true });

    // 5. Monorepo root `.ai-delegator.json` ("privacy": "local") is enforced when invoked inside `src/` subdir!
    fs.writeFileSync(
      path.join(repo.dir, ".ai-delegator.json"),
      JSON.stringify({ privacy: "local" })
    );
    const prevA = process.env.AI_DELEGATOR_FALLBACK_MODELS;
    const prevO = process.env.OPENCODE_FALLBACK_MODELS;
    process.env.AI_DELEGATOR_FALLBACK_MODELS = "opencode/deepseek-v4.1-flash-free";
    delete process.env.OPENCODE_FALLBACK_MODELS;
    try {
      const rPrivSub = await runDelegatedTask({
        message: "Analyze subdir of NDA repo",
        cwd: subCwd,
        executor: async () => {
          throw new Error("Should have inherited root privacy=local!");
        },
      });
      assert.equal(rPrivSub.isError, true);
      assert.match(rPrivSub.text, /PRIVACY_NO_ELIGIBLE_MODELS/);
    } finally {
      if (prevA === undefined) delete process.env.AI_DELEGATOR_FALLBACK_MODELS;
      else process.env.AI_DELEGATOR_FALLBACK_MODELS = prevA;
      if (prevO === undefined) delete process.env.OPENCODE_FALLBACK_MODELS;
      else process.env.OPENCODE_FALLBACK_MODELS = prevO;
    }
  } finally {
    repo.cleanup();
  }
});
