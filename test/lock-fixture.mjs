import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { acquireCwdWriteLock } from "../src/git-gate.mjs";

// Probe the real lock via the long path, then let the tests contend via the
// original temp path (which may be an 8.3 alias on Windows runners).
export function getLockFixture({ dir, locksDir }) {
  const release = acquireCwdWriteLock(fs.realpathSync.native(dir), { locksDir });
  assert.equal(typeof release, "function");
  try {
    const names = fs.readdirSync(locksDir).filter((name) => name.endsWith(".lock"));
    assert.equal(names.length, 1);
    const lockFile = path.join(locksDir, names[0]);
    const owner = JSON.parse(fs.readFileSync(lockFile, "utf8"));
    assert.equal(owner.pid, process.pid);
    return { lockFile, owner };
  } finally {
    // Drop the in-memory lock so contention must be detected on disk.
    release();
  }
}
