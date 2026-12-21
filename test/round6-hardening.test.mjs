import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { parseArgs } from "../bin/install.mjs";
import {
  capturePreRunGate,
  checkAllowedPaths,
  evaluatePostRunGate,
  rollbackGitSnapshot,
} from "../src/git-gate.mjs";
import { handleJsonRpcMessage } from "../src/mcp.mjs";
import { getGitDiffSummary, runDelegatedTask } from "../src/opencode.mjs";
import { resolvePrivacyProfile } from "../src/privacy.mjs";
import { loadRotationState, markModelCooldown } from "../src/rotation.mjs";

function makeRepo(prefix = "aidel-r6-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}st-`));
  fs.mkdirSync(path.join(dir, "packages", "api", "src"), { recursive: true });
  const bigLines =
    Array.from({ length: 70 }, (_, i) => `export const x${i} = ${i};`).join("\n") + "\n";
  fs.writeFileSync(path.join(dir, "packages", "api", "src", "big.mjs"), bigLines);
  fs.writeFileSync(
    path.join(dir, "packages", "api", "src", "keep.mjs"),
    "export const keep = true;\n"
  );
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "r6@local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "R6"], { cwd: dir });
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

test("Round 6 #1: checkAllowedPaths fails CLOSED on all-invalid/traversal paths and respects '.' inside subdir", () => {
  // All-traversal or absolute paths MUST NOT fail open!
  const r1 = checkAllowedPaths(["src/app.mjs"], ["../outside"]);
  assert.equal(r1.ok, false);
  assert.deepEqual(r1.violations, ["src/app.mjs"]);

  const r2 = checkAllowedPaths(["src/app.mjs"], ["/etc/passwd", "   "]);
  assert.equal(r2.ok, false);
  assert.deepEqual(r2.violations, ["src/app.mjs"]);

  // "." inside monorepo subdir restricts changes to that subdir
  const r3 = checkAllowedPaths(["packages/api/index.mjs", "packages/web/index.mjs"], ["."], {
    cwdSubdir: "packages/api",
  });
  assert.equal(r3.ok, false);
  assert.deepEqual(r3.violations, ["packages/web/index.mjs"]);
});

test("Round 6 #2: resolvePrivacyProfile fails CLOSED to 'local' on unrecognized values (typos never leak to free)", () => {
  assert.equal(resolvePrivacyProfile({ envProfile: "strict" }), "local");
  assert.equal(resolvePrivacyProfile({ projectConfig: { privacy: "privat" } }), "local");
  assert.equal(resolvePrivacyProfile({ requestedProfile: "offline-only" }), "local");
  // Empty/unset still defaults to free
  assert.equal(resolvePrivacyProfile({ envProfile: "", requestedProfile: undefined }), "free");
});

test("Round 6 #3: committed worker additions, deletions, and large deletions (headMoved) are detected AND rolled back", async () => {
  const repo = makeRepo("aidel-r6hm-");
  try {
    const pre = await capturePreRunGate(repo.dir, {
      mode: "snapshot",
      storePath: repo.snapshotsPath,
    });

    // Worker creates new file, deletes keep.mjs, deletes 65 lines in big.mjs, AND commits!
    fs.writeFileSync(path.join(repo.dir, "packages", "api", "src", "evil.mjs"), "evil\n");
    fs.rmSync(path.join(repo.dir, "packages", "api", "src", "keep.mjs"));
    fs.writeFileSync(
      path.join(repo.dir, "packages", "api", "src", "big.mjs"),
      "export const x0 = 0;\n"
    );
    execFileSync("git", ["add", "-A"], { cwd: repo.dir });
    execFileSync("git", ["commit", "-q", "-m", "worker rogue commit"], { cwd: repo.dir });

    const post = await evaluatePostRunGate(pre);
    assert.equal(post.headMoved, true);
    assert.ok(post.delta.created.includes("packages/api/src/evil.mjs"));
    assert.ok(post.delta.deleted.includes("packages/api/src/keep.mjs"));
    assert.ok(post.risks.some((r) => r.kind === "deleted_files"));
    assert.ok(post.risks.some((r) => r.kind === "large_deletions"));

    const rb = await rollbackGitSnapshot(repo.dir, pre.snapshotId, {
      storePath: repo.snapshotsPath,
      locksDir: repo.locksDir,
    });
    assert.equal(rb.isError, false);
    assert.equal(fs.existsSync(path.join(repo.dir, "packages", "api", "src", "evil.mjs")), false);
    assert.equal(
      fs.readFileSync(path.join(repo.dir, "packages", "api", "src", "keep.mjs"), "utf8").trim(),
      "export const keep = true;"
    );
    assert.ok(
      fs
        .readFileSync(path.join(repo.dir, "packages", "api", "src", "big.mjs"), "utf8")
        .includes("export const x69 = 69;")
    );
  } finally {
    repo.cleanup();
  }
});

test("Round 6 #4: unborn HEAD (0 commits) rollback unstages worker-staged file via git rm --cached without crashing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r6unborn-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r6unborn-st-"));
  const snapshotsPath = path.join(stateDir, "snaps.json");
  const locksDir = path.join(stateDir, "locks");
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    fs.writeFileSync(path.join(dir, "draft.txt"), "user original draft\n");

    const pre = await capturePreRunGate(dir, { mode: "snapshot", storePath: snapshotsPath });
    // Worker modifies user's pre-untracked draft AND runs `git add` in an unborn repo
    fs.writeFileSync(path.join(dir, "draft.txt"), "worker corrupted draft\n");
    execFileSync("git", ["add", "draft.txt"], { cwd: dir });

    await evaluatePostRunGate(pre);
    const rb = await rollbackGitSnapshot(dir, pre.snapshotId, {
      storePath: snapshotsPath,
      locksDir,
    });
    assert.equal(rb.isError, false);
    assert.equal(
      fs.readFileSync(path.join(dir, "draft.txt"), "utf8").trim(),
      "user original draft"
    );
    const staged = execFileSync("git", ["ls-files", "--cached"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    assert.equal(staged, "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("Round 6 #5: corrupted JSON stores ({} / []) and negative cooldownSec are handled safely", async () => {
  const repo = makeRepo("aidel-r6json-");
  try {
    fs.writeFileSync(repo.snapshotsPath, "{}");
    const pre = await capturePreRunGate(repo.dir, {
      mode: "snapshot",
      storePath: repo.snapshotsPath,
    });
    assert.ok(pre.snapshotId.startsWith("snap_"));

    fs.writeFileSync(repo.statePath, "[]");
    const loaded = loadRotationState(repo.statePath);
    assert.equal(Array.isArray(loaded.cooldowns), false);
    assert.equal(typeof loaded.cooldowns, "object");

    const now = 1_700_000_000_000;
    const cd = markModelCooldown("opencode/m1", "429 limit", {
      now,
      statePath: repo.statePath,
      defaultCooldownSec: -50,
    });
    assert.ok(cd.cooldownUntil > now);
  } finally {
    repo.cleanup();
  }
});

test("Round 6 #6: monorepo subdir worktree runs verify_cmd in matching subdir AND delegate_diff resolves deleted repo-root paths", async () => {
  const repo = makeRepo("aidel-r6mono-");
  const apiDir = path.join(repo.dir, "packages", "api");
  const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-r6wt-"));
  const wtPath = path.join(wtParent, "wt-sub");
  try {
    // 1. Deleted file diff from subdir using repo-root-relative path
    fs.rmSync(path.join(apiDir, "src", "keep.mjs"));
    const diff = await getGitDiffSummary(apiDir, {
      mode: "patch",
      paths: ["packages/api/src/keep.mjs"],
    });
    assert.equal(diff.isGitRepo, true);
    assert.match(diff.text, /-export const keep = true;/);
    execFileSync("git", ["checkout", "--", "packages/api/src/keep.mjs"], { cwd: repo.dir });

    // 2. Worktree mode from monorepo subdir runs verify_cmd inside `<wt>/packages/api`
    const res = await runDelegatedTask({
      message: "Edit in worktree subdir",
      cwd: apiDir,
      worktree: true,
      model: "opencode/deepseek-v4.1-flash-free",
      verifyCmd:
        'node -e "if(!require(\'fs\').readFileSync(\'src/keep.mjs\',\'utf8\').includes(\'wt_ok\')) process.exit(1);"',
      statePath: repo.statePath,
      snapshotsPath: repo.snapshotsPath,
      locksDir: repo.locksDir,
      executor: async () => {
        execFileSync("git", ["worktree", "add", "-q", "-b", "aidel-r6-wt", wtPath], {
          cwd: repo.dir,
        });
        fs.writeFileSync(
          path.join(wtPath, "packages", "api", "src", "keep.mjs"),
          "export const keep = 'wt_ok';\n"
        );
        return {
          execResult: { code: 0, stderr: "", stdout: "", timedOut: false, durationMs: 40 },
          parsed: {
            parsedJson: true,
            sessionId: "ses_r6",
            finalText: "Updated in worktree",
            toolCounts: { edit: 1 },
            tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
            totalCost: 0,
            errors: [],
          },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(res.isError, false);
    assert.match(res.text, /Independent Verification.*PASS/);
  } finally {
    try {
      execFileSync("git", ["worktree", "remove", "--force", wtPath], { cwd: repo.dir });
    } catch {
      // ignore
    }
    fs.rmSync(wtParent, { recursive: true, force: true });
    repo.cleanup();
  }
});

test("Round 6 #7: flag injection blocked on title/worktree/files, non-string cwd safe, malformed MCP tools/call returns -32602", async () => {
  const repo = makeRepo("aidel-r6inj-");
  try {
    const rTitle = await runDelegatedTask({ message: "hi", cwd: repo.dir, title: "--bad" });
    assert.equal(rTitle.isError, true);
    assert.match(rTitle.text, /Invalid title/);

    const rWt = await runDelegatedTask({ message: "hi", cwd: repo.dir, worktree: "-branch" });
    assert.equal(rWt.isError, true);
    assert.match(rWt.text, /Invalid worktree/);

    const rFiles = await runDelegatedTask({ message: "hi", cwd: repo.dir, files: ["--print-logs"] });
    assert.equal(rFiles.isError, true);
    assert.match(rFiles.text, /Invalid files entry/);

    const rBadCwd = await runDelegatedTask({ message: "hi", cwd: 12345 });
    assert.equal(rBadCwd.isError, true);
    assert.match(rBadCwd.text, /does not exist/);

    const diffBadCwd = await getGitDiffSummary(12345);
    assert.equal(diffBadCwd.isGitRepo, false);

    const rbBadCwd = await rollbackGitSnapshot(12345);
    assert.equal(rbBadCwd.isError, true);

    const rpcArrArgs = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "delegate_status", arguments: ["bad"] },
    });
    assert.equal(rpcArrArgs.error.code, -32602);

    const rpcBadName = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: 999, arguments: {} },
    });
    assert.equal(rpcBadName.error.code, -32602);
  } finally {
    repo.cleanup();
  }
});

test("Round 6 #8: installer parseArgs rejects missing flag values and invalid privacy/target/strategy", () => {
  assert.throws(() => parseArgs(["--model", "--dry-run"]), /Missing value/);
  assert.throws(() => parseArgs(["--privacy", "strict"]), /Invalid --privacy/);
  assert.throws(() => parseArgs(["--rotation-strategy", "random"]), /Invalid --rotation-strategy/);
  assert.throws(() => parseArgs(["--target", "unknown-client"]), /Unknown target/);
  assert.throws(() => parseArgs(["--unknown-flag"]), /Unknown option/);

  const ok = parseArgs(["--target", "cursor,portable", "--privacy", "local", "--dry-run"]);
  assert.deepEqual(ok.targets, ["cursor", "portable"]);
  assert.equal(ok.privacyProfile, "local");
  assert.equal(ok.dryRun, true);
});
