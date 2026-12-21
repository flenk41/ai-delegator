import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { installOpenCodePermissions } from "../bin/install.mjs";
import {
  capturePreRunGate,
  evaluatePostRunGate,
  getSnapshotBlobsDir,
  rollbackGitSnapshot,
  takeFsManifest,
} from "../src/git-gate.mjs";
import { buildRuntimeOpenCodeConfig, runDelegatedTask } from "../src/opencode.mjs";

test("v2.4 #1: large (>4MB) pre-dirty binary files are backed up via content-addressed blob store and restored byte-for-byte", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-v24blob-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-v24blob-st-"));
  const snapshotsPath = path.join(stateDir, "snaps.json");
  const locksDir = path.join(stateDir, "locks");
  try {
    fs.writeFileSync(path.join(dir, "big.bin"), Buffer.alloc(16, 0x11));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "v24@local"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "V24"], { cwd: dir });
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

    // User has an uncommitted 5.5 MB binary edit (> old 4MB limit!)
    const userBigBuf = crypto.randomBytes(5.5 * 1024 * 1024);
    fs.writeFileSync(path.join(dir, "big.bin"), userBigBuf);

    const pre = await capturePreRunGate(dir, { mode: "snapshot", storePath: snapshotsPath });
    // Verify JSON stayed tiny (didn't inline 5.5MB base64!) and blob file was created
    const jsonSize = fs.statSync(snapshotsPath).size;
    assert.ok(jsonSize < 10_000, `snapshots JSON should stay tiny, got ${jsonSize} bytes`);
    const blobsDir = getSnapshotBlobsDir(snapshotsPath);
    assert.ok(fs.readdirSync(blobsDir).some((f) => f.endsWith(".blob")));

    // Worker corrupts the 5.5 MB file
    fs.writeFileSync(path.join(dir, "big.bin"), Buffer.from("CORRUPTED_BY_WORKER"));
    await evaluatePostRunGate(pre);

    // Rollback restores user's exact 5.5 MB uncommitted binary!
    const rb = await rollbackGitSnapshot(dir, pre.snapshotId, {
      storePath: snapshotsPath,
      locksDir,
    });
    assert.equal(rb.isError, false);
    assert.match(rb.text, /preserved-blob:big\.bin/);
    const restoredBuf = fs.readFileSync(path.join(dir, "big.bin"));
    assert.equal(Buffer.compare(restoredBuf, userBigBuf), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.4 #2: non-git folder supports full snapshot, surgical rollback, auto_rollback_on_fail, and >2500 files without truncation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-v24ng-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-v24ng-st-"));
  const statePath = path.join(stateDir, "rot.json");
  const snapshotsPath = path.join(stateDir, "snaps.json");
  const locksDir = path.join(stateDir, "locks");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    const origBin = Buffer.from([0x00, 0xff, 0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
    fs.writeFileSync(path.join(dir, "src", "app.txt"), "original non-git content\n");
    fs.writeFileSync(path.join(dir, "src", "data.bin"), origBin);
    fs.writeFileSync(path.join(dir, "src", "keep.txt"), "must survive delete\n");

    // 1. auto_rollback_on_fail works in non-git folders!
    const res = await runDelegatedTask({
      message: "Break non-git files",
      cwd: dir,
      model: "opencode/deepseek-v4.1-flash-free",
      verifyCmd: 'node -e "process.exit(1)"',
      autoRollbackOnFail: true,
      statePath,
      snapshotsPath,
      locksDir,
      executor: async () => {
        fs.writeFileSync(path.join(dir, "src", "app.txt"), "BROKEN\n");
        fs.writeFileSync(path.join(dir, "src", "data.bin"), Buffer.from([9, 9]));
        fs.rmSync(path.join(dir, "src", "keep.txt"));
        fs.mkdirSync(path.join(dir, "rogue", "nested"), { recursive: true });
        fs.writeFileSync(path.join(dir, "rogue", "nested", "bad.txt"), "junk");
        return {
          execResult: { code: 0, stderr: "", stdout: "", timedOut: false, durationMs: 30 },
          parsed: {
            parsedJson: true,
            sessionId: "ses_ng",
            finalText: "Edited",
            toolCounts: { edit: 1 },
            tokens: { input: 10, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
            totalCost: 0,
            errors: [],
          },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(res.isError, true);
    assert.match(res.text, /AUTO_ROLLBACK/);
    assert.match(res.text, /snapshot_id/);
    assert.equal(
      fs.readFileSync(path.join(dir, "src", "app.txt"), "utf8").trim(),
      "original non-git content"
    );
    assert.equal(Buffer.compare(fs.readFileSync(path.join(dir, "src", "data.bin")), origBin), 0);
    assert.equal(
      fs.readFileSync(path.join(dir, "src", "keep.txt"), "utf8").trim(),
      "must survive delete"
    );
    assert.equal(fs.existsSync(path.join(dir, "rogue")), false);

    // 2. Non-git cross-folder rollback is blocked
    const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-v24ng2-"));
    try {
      const store = JSON.parse(fs.readFileSync(snapshotsPath, "utf8"));
      const snapId = Object.keys(store.snapshots)[0];
      const blocked = await rollbackGitSnapshot(otherDir, snapId, {
        storePath: snapshotsPath,
        locksDir,
      });
      assert.equal(blocked.isError, true);
      assert.match(blocked.text, /belongs to a different directory/);
    } finally {
      fs.rmSync(otherDir, { recursive: true, force: true });
    }

    // 3. takeFsManifest scales past old 2500-file cap without truncation (test 3100 files)
    const manyDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-v24many-"));
    try {
      for (let b = 0; b < 31; b += 1) {
        const sub = path.join(manyDir, `d${b}`);
        fs.mkdirSync(sub);
        for (let i = 0; i < 100; i += 1) {
          fs.writeFileSync(path.join(sub, `f${i}.txt`), "x");
        }
      }
      const { manifest, truncated } = takeFsManifest(manyDir);
      assert.equal(truncated, false);
      assert.equal(manifest.size, 3100);
    } finally {
      fs.rmSync(manyDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.4 #3: buildRuntimeOpenCodeConfig & installOpenCodePermissions enforce secret/destructive/readOnly denies and merge safely", () => {
  // 1. Runtime OPENCODE_CONFIG_CONTENT preserves user settings while enforcing denies
  const cfgFreeRo = buildRuntimeOpenCodeConfig({
    privacyProfile: "free",
    readOnly: true,
    existingConfigContent: JSON.stringify({
      theme: "dark",
      permission: { read: { "docs/*": "allow" } },
    }),
  });
  assert.equal(cfgFreeRo.theme, "dark");
  assert.equal(cfgFreeRo.permission.read["docs/*"], "allow");
  assert.equal(cfgFreeRo.permission.read["*.env"], "deny");
  assert.equal(cfgFreeRo.permission.read["*id_rsa*"], "deny");
  assert.equal(cfgFreeRo.permission.bash["git push*"], "deny");
  assert.equal(cfgFreeRo.permission.bash["*cat *.env*"], "deny");
  assert.equal(cfgFreeRo.permission.edit, "deny");
  assert.equal(cfgFreeRo.permission.write, "deny");
  assert.equal(cfgFreeRo.permission.patch, "deny");

  // Local privacy skips secret-read denies (code stays local) while still denying destructive git push/rm -rf
  const cfgLocal = buildRuntimeOpenCodeConfig({
    privacyProfile: "local",
    readOnly: false,
    existingConfigContent: "",
  });
  assert.equal(cfgLocal.permission.read, undefined);
  assert.equal(cfgLocal.permission.bash["git push*"], "deny");
  assert.equal(cfgLocal.permission.edit, undefined);

  // 2. installOpenCodePermissions merges cleanly into both v1 object and v2 array opencode.json idempotently
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-v24perm-"));
  try {
    const xdg1 = path.join(tmpHome, "cfg1");
    fs.mkdirSync(path.join(xdg1, "opencode"), { recursive: true });
    fs.writeFileSync(
      path.join(xdg1, "opencode", "opencode.json"),
      JSON.stringify({ autoupdate: false, model: "custom/m" })
    );
    const res1 = installOpenCodePermissions({ homeDir: tmpHome, xdgConfigHome: xdg1 });
    const parsed1 = JSON.parse(fs.readFileSync(res1.configPath, "utf8"));
    assert.equal(parsed1.autoupdate, false);
    assert.equal(parsed1.model, "custom/m");
    assert.equal(parsed1.permission.read["*.env"], "deny");
    assert.equal(parsed1.permission.bash["git reset --hard*"], "deny");

    // V2 permissions array format + idempotency
    const xdg2 = path.join(tmpHome, "cfg2");
    fs.mkdirSync(path.join(xdg2, "opencode"), { recursive: true });
    fs.writeFileSync(
      path.join(xdg2, "opencode", "opencode.json"),
      JSON.stringify({ permissions: [{ action: "read", resource: "*", effect: "allow" }] })
    );
    const res2 = installOpenCodePermissions({ homeDir: tmpHome, xdgConfigHome: xdg2 });
    const lenAfterFirst = JSON.parse(fs.readFileSync(res2.configPath, "utf8")).permissions.length;
    installOpenCodePermissions({ homeDir: tmpHome, xdgConfigHome: xdg2 });
    const parsed2 = JSON.parse(fs.readFileSync(res2.configPath, "utf8"));
    assert.equal(parsed2.permissions.length, lenAfterFirst);
    assert.ok(
      parsed2.permissions.some(
        (r) => r.action === "read" && r.resource === "*.env" && r.effect === "deny"
      )
    );
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
