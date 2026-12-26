import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  ".idea",
  ".vscode",
]);

export const HIGH_RISK_PATH_PATTERNS = [
  /(^|\/)(auth|security|rbac|acl|permission|oauth|jwt|crypto|secret|token)/i,
  /(^|\/)(payment|billing|stripe|checkout|invoice)/i,
  /(^|\/)(migration|migrations|schema\.sql|prisma\/migrations)/i,
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|dockerfile|docker-compose)/i,
  /(^|\/)\.github\/workflows\//i,
];

const INLINE_DIRTY_BACKUP_BYTES = 256 * 1024;
const DEFAULT_MAX_BLOB_BACKUP_BYTES = 100 * 1024 * 1024;
const NON_GIT_MANIFEST_MAX_FILES = 50_000;
const NON_GIT_HASH_LIMIT_FILES = 3_000;
const NON_GIT_BACKUP_MAX_FILES = 5_000;
const NON_GIT_BACKUP_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const LOCK_STALE_MS = 2 * 60 * 60 * 1000;
const activeCwdLocks = new Set();
const activeLockFiles = new Set();

export function releaseAllProcessLocks() {
  for (const lf of activeLockFiles) {
    try {
      fs.rmSync(lf, { force: true });
    } catch {
      // ignore
    }
  }
  activeLockFiles.clear();
  activeCwdLocks.clear();
}

/**
 * Always injects `-c core.quotepath=false` so Cyrillic / non-ASCII paths are
 * returned as raw UTF-8 instead of octal-escaped strings.
 */
function runGitRaw(args, cwd, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    let settled = false;
    let child;
    try {
      child = spawn("git", ["-c", "core.quotepath=false", ...args], {
        cwd,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({
        code: 1,
        stdoutBuf: Buffer.alloc(0),
        stderr: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    const outChunks = [];
    const errChunks = [];
    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }, timeoutMs);
    const finish = (code, errMsg = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: code ?? 1,
        stdoutBuf: Buffer.concat(outChunks),
        stderr: errMsg ?? Buffer.concat(errChunks).toString("utf8"),
      });
    };
    child.stdout?.on("data", (d) => outChunks.push(d));
    child.stderr?.on("data", (d) => errChunks.push(d));
    child.on("error", (err) => finish(1, err.message));
    child.on("close", (code) => finish(code));
  });
}

async function runGit(args, cwd, timeoutMs = 15_000) {
  const res = await runGitRaw(args, cwd, timeoutMs);
  return {
    code: res.code,
    stdout: res.stdoutBuf.toString("utf8"),
    stderr: res.stderr,
  };
}

function getCacheRoot() {
  const baseCache =
    process.env.XDG_CACHE_HOME ||
    (process.platform === "win32"
      ? process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache")
      : path.join(os.homedir(), ".cache"));
  return path.join(baseCache, "ai-delegator");
}

export function canonicalPath(p) {
  const resolved = path.resolve(p);
  try {
    return typeof fs.realpathSync.native === "function"
      ? fs.realpathSync.native(resolved)
      : fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function normalizeLockKey(cwd) {
  const resolved = canonicalPath(cwd);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

export function acquireCwdWriteLock(cwd, { locksDir = null } = {}) {
  const key = normalizeLockKey(cwd);
  if (activeCwdLocks.has(key)) return null;

  const dir =
    locksDir ||
    process.env.AI_DELEGATOR_LOCKS_DIR ||
    process.env.OPENCODE_LOCKS_DIR ||
    path.join(getCacheRoot(), "locks");
  const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 20);
  const lockFile = path.join(dir, `${hash}.lock`);
  let fileLocked = false;

  const tryAcquireFile = () => {
    fs.mkdirSync(dir, { recursive: true });
    const fd = fs.openSync(lockFile, "wx");
    try {
      fs.writeFileSync(
        fd,
        JSON.stringify({ pid: process.pid, createdAt: Date.now(), cwd: key }),
        "utf8"
      );
    } finally {
      fs.closeSync(fd);
    }
    fileLocked = true;
  };

  try {
    tryAcquireFile();
  } catch (err) {
    if (err && err.code === "EEXIST") {
      let stale = false;
      try {
        const stat = fs.statSync(lockFile);
        const rawText = fs.readFileSync(lockFile, "utf8").replace(/^\uFEFF/, "").trim();
        if (!rawText) {
          // Guard against TOCTOU race where another process just created the 0-byte file
          stale = Date.now() - stat.mtimeMs > 5000;
        } else {
          const raw = JSON.parse(rawText);
          const age = Date.now() - Number(raw.createdAt || stat.mtimeMs || 0);
          if (age > LOCK_STALE_MS || (raw.pid !== process.pid && !isPidAlive(raw.pid))) {
            stale = true;
          }
        }
      } catch {
        try {
          const stat = fs.statSync(lockFile);
          stale = Date.now() - stat.mtimeMs > 5000;
        } catch {
          stale = true;
        }
      }

      if (!stale) return null;

      try {
        fs.rmSync(lockFile, { force: true });
        tryAcquireFile();
      } catch {
        return null;
      }
    }
  }

  activeCwdLocks.add(key);
  if (fileLocked) activeLockFiles.add(lockFile);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeCwdLocks.delete(key);
    if (fileLocked) {
      activeLockFiles.delete(lockFile);
      try {
        fs.rmSync(lockFile, { force: true });
      } catch {
        // ignore
      }
    }
  };
}

export function getSnapshotsPath() {
  if (process.env.AI_DELEGATOR_SNAPSHOTS_FILE) {
    return process.env.AI_DELEGATOR_SNAPSHOTS_FILE;
  }
  if (process.env.OPENCODE_SNAPSHOTS_FILE) {
    return process.env.OPENCODE_SNAPSHOTS_FILE;
  }
  return path.join(getCacheRoot(), "git-snapshots.json");
}

function loadSnapshots(storePath = getSnapshotsPath()) {
  try {
    if (fs.existsSync(storePath)) {
      const raw = fs.readFileSync(storePath, "utf8").replace(/^\uFEFF/, "").trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return {
            snapshots:
              parsed.snapshots &&
              typeof parsed.snapshots === "object" &&
              !Array.isArray(parsed.snapshots)
                ? parsed.snapshots
                : {},
          };
        }
      }
    }
  } catch {
    // ignore
  }
  return { snapshots: {} };
}

function getMaxBlobBackupBytes() {
  const raw = process.env.AI_DELEGATOR_MAX_BACKUP_MB;
  if (raw !== undefined && raw !== "") {
    const mb = Number(raw);
    if (Number.isFinite(mb) && mb === 0) return Number.POSITIVE_INFINITY;
    if (Number.isFinite(mb) && mb > 0) return Math.floor(mb * 1024 * 1024);
  }
  return DEFAULT_MAX_BLOB_BACKUP_BYTES;
}

export function getSnapshotBlobsDir(storePath = getSnapshotsPath()) {
  return path.join(path.dirname(storePath), "snapshot-blobs");
}

function hashFileStreamedSha256(filePath) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function saveFileToBlobStore(filePath, blobsDir) {
  const sha256 = hashFileStreamedSha256(filePath);
  fs.mkdirSync(blobsDir, { recursive: true });
  const blobPath = path.join(blobsDir, `${sha256}.blob`);
  if (!fs.existsSync(blobPath)) {
    const tmpBlob = `${blobPath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    fs.copyFileSync(filePath, tmpBlob);
    try {
      fs.renameSync(tmpBlob, blobPath);
    } catch {
      if (!fs.existsSync(blobPath)) {
        fs.copyFileSync(tmpBlob, blobPath);
      }
      try {
        fs.rmSync(tmpBlob, { force: true });
      } catch {
        // ignore
      }
    }
  }
  return sha256;
}

function gcUnreferencedBlobs(snapshotsObj, storePath) {
  const blobsDir = getSnapshotBlobsDir(storePath);
  if (!fs.existsSync(blobsDir)) return;
  const referenced = new Set();
  for (const snap of Object.values(snapshotsObj || {})) {
    if (!snap || typeof snap !== "object") continue;
    for (const h of Object.values(snap.dirtyBlobBackups || {})) {
      if (typeof h === "string" && h) referenced.add(`${h}.blob`);
    }
    for (const h of Object.values(snap.fsBlobs || {})) {
      if (typeof h === "string" && h) referenced.add(`${h}.blob`);
    }
  }
  try {
    for (const entry of fs.readdirSync(blobsDir)) {
      if (entry.endsWith(".blob") && !referenced.has(entry)) {
        try {
          fs.rmSync(path.join(blobsDir, entry), { force: true });
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

function saveSnapshots(data, storePath = getSnapshotsPath()) {
  let tmpPath = null;
  let prunedOld = false;
  try {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const entries = Object.entries(data.snapshots || {});
    if (entries.length > 40) {
      entries.sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0));
      data.snapshots = Object.fromEntries(entries.slice(0, 40));
      prunedOld = true;
    }
    const payload = `${JSON.stringify(data, null, 2)}\n`;
    tmpPath = `${storePath}.${process.pid}.${crypto
      .randomBytes(3)
      .toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, payload, "utf8");
    try {
      fs.renameSync(tmpPath, storePath);
    } catch {
      fs.writeFileSync(storePath, payload, "utf8");
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
    if (prunedOld) gcUnreferencedBlobs(data.snapshots, storePath);
    return true;
  } catch {
    if (tmpPath) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
    return false;
  }
}

export async function isGitRepository(cwd) {
  const res = await runGit(["rev-parse", "--is-inside-work-tree"], cwd, 8000);
  return res.code === 0 && res.stdout.trim() === "true";
}

export async function getGitTopLevel(cwd) {
  const res = await runGit(["rev-parse", "--show-toplevel"], cwd, 8000);
  if (res.code !== 0 || !res.stdout.trim()) return canonicalPath(cwd);
  return canonicalPath(res.stdout.trim());
}

export async function listGitWorktrees(cwd) {
  const res = await runGit(["worktree", "list", "--porcelain"], cwd, 10_000);
  if (res.code !== 0) return [];
  const trees = [];
  let current = null;
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (current) trees.push(current);
      current = null;
      continue;
    }
    if (line.startsWith("worktree ")) {
      if (current) trees.push(current);
      current = { path: canonicalPath(line.slice(9).trim()), head: null, branch: null };
    } else if (current && line.startsWith("HEAD ")) {
      current.head = line.slice(5).trim();
    } else if (current && line.startsWith("branch ")) {
      current.branch = line.slice(7).trim().replace(/^refs\/heads\//, "");
    }
  }
  if (current) trees.push(current);
  return trees;
}

export function findNewWorktree(beforeList = [], afterList = []) {
  const norm = (p) => normalizeLockKey(p);
  const beforeSet = new Set(beforeList.map((w) => norm(w.path)));
  for (const w of afterList) {
    if (!beforeSet.has(norm(w.path)) && fs.existsSync(w.path)) {
      return w;
    }
  }
  return null;
}

function hashFileQuick(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    if (stat.size <= 512 * 1024) {
      const buf = fs.readFileSync(filePath);
      return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
    }
    return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {
    return null;
  }
}

export async function takeGitWorkingState(cwd) {
  const res = await runGitRaw(["status", "--porcelain", "-z", "-uall"], cwd, 20_000);
  const files = new Map();
  const untracked = [];
  const dirty = [];
  const staged = [];

  if (res.code !== 0) {
    return { ok: false, files, untracked, dirty, staged };
  }

  const tokens = res.stdoutBuf.toString("utf8").split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const rel = entry.slice(3).replace(/\\/g, "/");
    let origRel = null;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      origRel = (tokens[i + 1] || "").replace(/\\/g, "/") || null;
      i += 1;
    }

    const full = path.join(cwd, rel);
    const exists = fs.existsSync(full);
    const hash = exists ? hashFileQuick(full) : null;
    files.set(rel, { status: `${x}${y}`, hash, exists });

    // For renames (`git mv old new`), also track removed source path so rollback restores it!
    if ((x === "R" || y === "R") && origRel) {
      const origFull = path.join(cwd, origRel);
      const origExists = fs.existsSync(origFull);
      if (!origExists) {
        files.set(origRel, { status: "D ", hash: null, exists: false });
        if (x === "R") staged.push(origRel);
      }
    }

    if (x === "?" && y === "?") {
      untracked.push(rel);
    } else {
      if (x !== " " && x !== "?") staged.push(rel);
      if (y !== " " && y !== "?") dirty.push(rel);
    }
  }

  return { ok: true, files, untracked, dirty, staged };
}

export function diffGitWorkingStates(beforeState, afterState, headChangedFiles = []) {
  const created = [];
  const modified = [];
  const deleted = [];
  const touched = new Set();

  for (const [rel, afterInfo] of afterState.files.entries()) {
    const beforeInfo = beforeState.files.get(rel);
    if (!beforeInfo) {
      if (!afterInfo.exists || afterInfo.status.includes("D")) {
        deleted.push(rel);
      } else if (
        afterInfo.status === "??" ||
        afterInfo.status.startsWith("A") ||
        afterInfo.status.startsWith("R") ||
        afterInfo.status.startsWith("C")
      ) {
        created.push(rel);
      } else {
        modified.push(rel);
      }
      touched.add(rel);
    } else if (
      beforeInfo.hash !== afterInfo.hash ||
      beforeInfo.status !== afterInfo.status ||
      beforeInfo.exists !== afterInfo.exists
    ) {
      if (!afterInfo.exists) deleted.push(rel);
      else modified.push(rel);
      touched.add(rel);
    }
  }

  const headTouchedExisting = new Set(
    Array.isArray(headChangedFiles)
      ? headChangedFiles
      : [
          ...(headChangedFiles?.added || []),
          ...(headChangedFiles?.modified || []),
        ]
  );

  for (const [rel, beforeInfo] of beforeState.files.entries()) {
    if (!afterState.files.has(rel)) {
      if (beforeInfo.status === "??" && !headTouchedExisting.has(rel)) {
        deleted.push(rel);
      } else {
        modified.push(rel);
      }
      touched.add(rel);
    }
  }

  if (Array.isArray(headChangedFiles)) {
    for (const rel of headChangedFiles) {
      if (!touched.has(rel)) {
        modified.push(rel);
        touched.add(rel);
      }
    }
  } else if (headChangedFiles && typeof headChangedFiles === "object") {
    for (const rel of headChangedFiles.added || []) {
      if (!touched.has(rel)) {
        created.push(rel);
        touched.add(rel);
      }
    }
    for (const rel of headChangedFiles.deleted || []) {
      if (!touched.has(rel)) {
        deleted.push(rel);
        touched.add(rel);
      }
    }
    for (const rel of headChangedFiles.modified || []) {
      if (!touched.has(rel)) {
        modified.push(rel);
        touched.add(rel);
      }
    }
  }

  created.sort();
  modified.sort();
  deleted.sort();
  return {
    created,
    modified,
    deleted,
    allChanged: [...created, ...modified, ...deleted],
  };
}

export function takeFsManifest(cwd, maxFiles = NON_GIT_MANIFEST_MAX_FILES) {
  const manifest = new Map();
  let count = 0;
  let truncated = false;

  function walk(dir, relPrefix) {
    if (count >= maxFiles) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= maxFiles) {
        truncated = true;
        return;
      }
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(
          path.join(dir, entry.name),
          relPrefix ? `${relPrefix}/${entry.name}` : entry.name
        );
      } else if (entry.isFile()) {
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        let sig = null;
        if (count < NON_GIT_HASH_LIMIT_FILES) {
          sig = hashFileQuick(full);
        } else {
          try {
            const st = fs.statSync(full);
            if (st.isFile()) sig = `stat:${st.size}:${Math.trunc(st.mtimeMs)}`;
          } catch {
            sig = null;
          }
        }
        if (sig) {
          manifest.set(rel, sig);
          count += 1;
        }
      }
    }
  }

  walk(cwd, "");
  return { manifest, truncated };
}

export function diffFsManifests(beforeMap, afterMap) {
  const created = [];
  const modified = [];
  const deleted = [];

  for (const [rel, h] of afterMap.entries()) {
    if (!beforeMap.has(rel)) created.push(rel);
    else if (beforeMap.get(rel) !== h) modified.push(rel);
  }
  for (const rel of beforeMap.keys()) {
    if (!afterMap.has(rel)) deleted.push(rel);
  }
  created.sort();
  modified.sort();
  deleted.sort();
  return {
    created,
    modified,
    deleted,
    allChanged: [...created, ...modified, ...deleted],
  };
}

export async function capturePreRunGate(
  cwd,
  { mode = "snapshot", storePath = getSnapshotsPath() } = {}
) {
  cwd = canonicalPath(cwd);
  const isGit = await isGitRepository(cwd);
  const snapshotId = `snap_${crypto.randomBytes(4).toString("hex")}`;
  const createdAt = Date.now();

  const blobsDir = getSnapshotBlobsDir(storePath);
  const maxBlobBytes = getMaxBlobBackupBytes();

  if (!isGit) {
    const resolvedRoot = path.resolve(cwd);
    const { manifest: fsBefore, truncated } = takeFsManifest(resolvedRoot);
    const fsBlobs = {};
    const skippedLargeBackups = [];
    let fsBackupTruncated = false;

    if (mode === "snapshot") {
      let backedFiles = 0;
      let backedBytes = 0;
      for (const rel of fsBefore.keys()) {
        if (backedFiles >= NON_GIT_BACKUP_MAX_FILES) {
          fsBackupTruncated = true;
          break;
        }
        const full = path.join(resolvedRoot, rel);
        try {
          const st = fs.statSync(full);
          if (!st.isFile()) continue;
          if (st.size > maxBlobBytes) {
            skippedLargeBackups.push(rel);
            continue;
          }
          if (backedBytes + st.size > NON_GIT_BACKUP_MAX_TOTAL_BYTES) {
            fsBackupTruncated = true;
            continue;
          }
          fsBlobs[rel] = saveFileToBlobStore(full, blobsDir);
          backedFiles += 1;
          backedBytes += st.size;
        } catch {
          // ignore unreadable files
        }
      }

      const store = loadSnapshots(storePath);
      store.snapshots[snapshotId] = {
        snapshotId,
        isGit: false,
        cwd: resolvedRoot,
        repoRoot: resolvedRoot,
        fsBeforeKeys: Array.from(fsBefore.keys()),
        fsBlobs,
        skippedLargeBackups,
        fsBackupTruncated,
        createdAt,
      };
      saveSnapshots(store, storePath);
    }

    return {
      snapshotId,
      isGit: false,
      mode,
      cwd: resolvedRoot,
      repoRoot: resolvedRoot,
      createdAt,
      fsBefore,
      fsTruncated: truncated,
      fsBackupTruncated,
      storePath,
    };
  }

  // Always resolve git top-level so subdirectory cwds (monorepos) map repo-relative paths accurately!
  const repoRoot = await getGitTopLevel(cwd);
  const headRes = await runGit(["rev-parse", "HEAD"], repoRoot);
  const head = headRes.code === 0 ? headRes.stdout.trim() : null;
  const worktreesBefore =
    mode === "worktree" ? await listGitWorktrees(repoRoot) : [];

  const gitBefore = await takeGitWorkingState(repoRoot);
  const preUntracked = gitBefore.untracked;
  const preDirty = gitBefore.dirty;
  const preStaged = gitBefore.staged;

  let stashHash = null;
  let indexTree = null;
  const dirtyBackups = {};
  const dirtyBlobBackups = {};
  const skippedLargeBackups = [];
  if (mode === "snapshot") {
    const stashRes = await runGit(["stash", "create"], repoRoot);
    if (stashRes.code === 0 && stashRes.stdout.trim()) {
      stashHash = stashRes.stdout.trim();
      // The stash's second parent records the index, independent of working files.
      indexTree = `${stashHash}^2`;
    } else if (preStaged.length > 0) {
      // With no initial commit, stash create cannot save the index.
      const tree = await runGit(["write-tree"], repoRoot);
      if (tree.code === 0) indexTree = tree.stdout.trim();
    }
    for (const rel of new Set([...preDirty, ...preStaged, ...preUntracked])) {
      const full = path.join(repoRoot, rel);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch (err) {
        if (err && err.code === "ENOENT") {
          dirtyBackups[rel] = null;
        }
        continue;
      }
      if (!stat.isFile()) continue;
      if (stat.size <= INLINE_DIRTY_BACKUP_BYTES) {
        try {
          dirtyBackups[rel] = fs.readFileSync(full, "base64");
        } catch {
          skippedLargeBackups.push(rel);
        }
      } else if (stat.size <= maxBlobBytes) {
        try {
          dirtyBlobBackups[rel] = saveFileToBlobStore(full, blobsDir);
        } catch {
          skippedLargeBackups.push(rel);
        }
      } else {
        skippedLargeBackups.push(rel);
      }
    }
  }

  const record = {
    snapshotId,
    isGit: true,
    cwd,
    repoRoot,
    head,
    stashHash,
    indexTree,
    preUntracked,
    preDirty,
    preStaged,
    dirtyBackups,
    dirtyBlobBackups,
    skippedLargeBackups,
    createdAt,
  };

  if (mode === "snapshot") {
    const store = loadSnapshots(storePath);
    store.snapshots[snapshotId] = record;
    saveSnapshots(store, storePath);
  }

  return {
    snapshotId,
    isGit: true,
    mode,
    cwd,
    repoRoot,
    createdAt,
    head,
    stashHash,
    indexTree,
    worktreesBefore,
    preUntrackedSet: new Set(preUntracked),
    gitBefore,
    storePath,
  };
}

function normalizeRelPath(p, caseInsensitive = process.platform === "win32") {
  let norm = String(p || "")
    .replace(/\\/g, "/")
    .trim();
  norm = path.posix.normalize(norm).replace(/^\.\//, "").replace(/\/+$/, "");
  if (norm === ".") norm = "";
  return caseInsensitive ? norm.toLowerCase() : norm;
}

export function checkAllowedPaths(
  changedFiles,
  allowedPaths = [],
  { caseInsensitive = process.platform === "win32", cwdSubdir = "" } = {}
) {
  if (!Array.isArray(allowedPaths) || allowedPaths.length === 0) {
    return { ok: true, violations: [] };
  }
  const subNorm = cwdSubdir ? normalizeRelPath(cwdSubdir, caseInsensitive) : "";
  const expandedAllowed = [];
  let allowWholeRepo = false;
  for (const raw of allowedPaths) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim().replace(/\\/g, "/");
    if (trimmed === "." || trimmed === "./") {
      if (subNorm) {
        expandedAllowed.push(subNorm);
      } else {
        allowWholeRepo = true;
      }
      continue;
    }
    const p = normalizeRelPath(trimmed, caseInsensitive);
    if (!p || p.startsWith("..") || p.startsWith("/")) continue;
    expandedAllowed.push(p);
    // When running inside a monorepo subdirectory, also allow subdir-relative prefix (e.g. "src/" -> "packages/web/src/")
    if (subNorm && !p.startsWith(`${subNorm}/`) && p !== subNorm) {
      expandedAllowed.push(`${subNorm}/${p}`);
    }
  }
  if (allowWholeRepo) {
    return { ok: true, violations: [] };
  }
  // SECURITY: fail-CLOSED when allowed_paths was non-empty but every entry was invalid/traversal!
  if (expandedAllowed.length === 0) {
    return {
      ok: changedFiles.length === 0,
      violations: [...changedFiles],
    };
  }

  const violations = [];
  for (const file of changedFiles) {
    const norm = normalizeRelPath(file, caseInsensitive);
    if (!norm || norm.startsWith("..") || norm.startsWith("/")) {
      violations.push(file);
      continue;
    }
    const allowed = expandedAllowed.some(
      (prefix) => norm === prefix || norm.startsWith(`${prefix}/`)
    );
    if (!allowed) violations.push(file);
  }
  return { ok: violations.length === 0, violations };
}

export async function detectRiskSignals(cwd, delta, isGit, baseHead = null) {
  const risks = [];
  const highRiskFiles = [];

  for (const file of delta.allChanged) {
    if (HIGH_RISK_PATH_PATTERNS.some((re) => re.test(file))) {
      highRiskFiles.push(file);
    }
  }

  if (highRiskFiles.length > 0) {
    risks.push({
      level: "high",
      kind: "sensitive_files",
      files: highRiskFiles,
      message: `Sensitive files modified: ${highRiskFiles.join(", ")}`,
    });
  }

  if (delta.deleted.length > 0) {
    risks.push({
      level: "medium",
      kind: "deleted_files",
      files: delta.deleted,
      message: `Files deleted (${delta.deleted.length}): ${delta.deleted.slice(0, 8).join(", ")}`,
    });
  }

  if (isGit && delta.modified.length > 0) {
    const diffArgs = baseHead
      ? ["diff", "--numstat", baseHead, "--", ...delta.modified]
      : ["diff", "--numstat", "--", ...delta.modified];
    const numstat = await runGit(diffArgs, cwd);
    if (numstat.code === 0) {
      const largeDeletions = [];
      for (const line of numstat.stdout.split(/\r?\n/)) {
        const parts = line.trim().split(/\t+/);
        if (parts.length >= 3) {
          const del = Number(parts[1]);
          if (Number.isFinite(del) && del >= 50) {
            largeDeletions.push(`${parts[2]} (-${del})`);
          }
        }
      }
      if (largeDeletions.length > 0) {
        risks.push({
          level: "medium",
          kind: "large_deletions",
          files: largeDeletions,
          message: `Large deletions (>=50 lines): ${largeDeletions.join(", ")}`,
        });
      }
    }
  }

  return { risks, highRiskFiles };
}

export async function evaluatePostRunGate(
  preGate,
  { readOnly = false, allowedPaths = [], targetCwd = null } = {}
) {
  let detectedWorktree = null;
  const baseGitRoot = preGate.repoRoot || preGate.cwd;
  let evalCwd = targetCwd || (preGate.isGit ? baseGitRoot : preGate.cwd);

  if (preGate.isGit && preGate.mode === "worktree" && !targetCwd) {
    const worktreesAfter = await listGitWorktrees(baseGitRoot);
    detectedWorktree = findNewWorktree(preGate.worktreesBefore, worktreesAfter);
    if (detectedWorktree) {
      evalCwd = detectedWorktree.path;
    }
  }

  let headMoved = false;
  let postHead = null;
  let headChangedFiles = [];
  const headDelta = { added: [], modified: [], deleted: [] };
  if (preGate.isGit) {
    const postHeadRes = await runGit(["rev-parse", "HEAD"], evalCwd);
    postHead = postHeadRes.code === 0 ? postHeadRes.stdout.trim() : null;
    if (postHead && preGate.head !== postHead) {
      headMoved = true;
      if (preGate.head) {
        const diffHead = await runGitRaw(
          ["diff", "--name-status", "-z", `${preGate.head}..${postHead}`],
          evalCwd
        );
        if (diffHead.code === 0) {
          const tokens = diffHead.stdoutBuf.toString("utf8").split("\0");
          for (let i = 0; i < tokens.length; i += 1) {
            const status = tokens[i];
            if (!status) continue;
            const code = status[0];
            if (code === "R" || code === "C") {
              const oldPath = (tokens[i + 1] || "").replace(/\\/g, "/");
              const newPath = (tokens[i + 2] || "").replace(/\\/g, "/");
              i += 2;
              if (code === "R" && oldPath) {
                headDelta.deleted.push(oldPath);
                headChangedFiles.push(oldPath);
              }
              if (newPath) {
                headDelta.added.push(newPath);
                headChangedFiles.push(newPath);
              }
            } else {
              const filePath = (tokens[i + 1] || "").replace(/\\/g, "/");
              i += 1;
              if (!filePath) continue;
              headChangedFiles.push(filePath);
              if (code === "A") headDelta.added.push(filePath);
              else if (code === "D") headDelta.deleted.push(filePath);
              else headDelta.modified.push(filePath);
            }
          }
        }
      } else {
        // Unborn HEAD (0 commits before run) -> worker created initial commit(s)!
        const treeRes = await runGitRaw(
          ["ls-tree", "-r", "--name-only", "-z", postHead],
          evalCwd
        );
        if (treeRes.code === 0) {
          for (const rawFile of treeRes.stdoutBuf.toString("utf8").split("\0")) {
            const filePath = rawFile.replace(/\\/g, "/").trim();
            if (!filePath) continue;
            headChangedFiles.push(filePath);
            if (preGate.gitBefore?.files?.has(filePath)) {
              headDelta.modified.push(filePath);
            } else {
              headDelta.added.push(filePath);
            }
          }
        }
      }
    }
  }

  let delta;
  let fsTruncated = Boolean(preGate.fsTruncated);

  if (detectedWorktree) {
    const emptyState = { files: new Map() };
    const wtState = await takeGitWorkingState(evalCwd);
    delta = diffGitWorkingStates(emptyState, wtState, headDelta);
  } else if (preGate.isGit && preGate.gitBefore?.ok) {
    const gitAfter = await takeGitWorkingState(evalCwd);
    delta = diffGitWorkingStates(preGate.gitBefore, gitAfter, headDelta);
    // Restaging can change just the index while status (e.g. MM) and file bytes stay identical.
    if (preGate.indexTree && preGate.gitBefore.staged.length > 0) {
      const diff = await runGit(
        ["diff", "--cached", "--no-renames", "--name-only", "-z", preGate.indexTree, "--"],
        evalCwd
      );
      if (diff.code === 0) {
        const changed = new Set(delta.allChanged);
        const stagedBefore = new Set(preGate.gitBefore.staged);
        for (const rel of diff.stdout.split("\0")) {
          if (stagedBefore.has(rel) && !changed.has(rel)) {
            delta.modified.push(rel);
            delta.allChanged.push(rel);
          }
        }
      }
    }
  } else {
    const { manifest: fsAfter, truncated } = takeFsManifest(evalCwd);
    fsTruncated = fsTruncated || truncated;
    delta = diffFsManifests(preGate.fsBefore, fsAfter);
  }

  const cwdSubdir =
    preGate.isGit && preGate.repoRoot
      ? path.relative(canonicalPath(preGate.repoRoot), canonicalPath(preGate.cwd)).replace(/\\/g, "/")
      : "";
  const readOnlyViolated = readOnly && (delta.allChanged.length > 0 || headMoved);
  const scopeCheck = checkAllowedPaths(delta.allChanged, allowedPaths, {
    cwdSubdir: cwdSubdir && !cwdSubdir.startsWith("..") ? cwdSubdir : "",
  });
  const { risks, highRiskFiles } = await detectRiskSignals(
    evalCwd,
    delta,
    preGate.isGit,
    preGate.head || postHead
  );

  if (headMoved) {
    risks.unshift({
      level: "high",
      kind: "git_head_moved",
      files: headChangedFiles,
      message: `Git HEAD moved during run (${preGate.head ? preGate.head.slice(0, 7) : "(unborn)"} -> ${postHead?.slice(0, 7)}); worker created commit(s) or switched branch`,
    });
  }
  if (!preGate.isGit && fsTruncated) {
    risks.push({
      level: "low",
      kind: "non_git_truncated",
      files: [],
      message: `Non-git folder exceeded ${NON_GIT_MANIFEST_MAX_FILES}-file manifest cap; initialize git for unlimited change tracking`,
    });
  }

  if (preGate.mode === "snapshot") {
    const store = loadSnapshots(preGate.storePath);
    if (store.snapshots[preGate.snapshotId]) {
      store.snapshots[preGate.snapshotId].runDelta = delta;
      if (preGate.isGit) store.snapshots[preGate.snapshotId].postHead = postHead;
      saveSnapshots(store, preGate.storePath);
    }
  }

  return {
    snapshotId: preGate.snapshotId,
    isGit: preGate.isGit,
    evalCwd,
    detectedWorktree,
    headMoved,
    preHead: preGate.head || null,
    postHead,
    delta,
    readOnlyViolated,
    scopeViolations: scopeCheck.violations,
    risks,
    highRiskFiles,
  };
}

export async function rollbackGitSnapshot(
  cwd,
  snapshotId,
  { storePath = getSnapshotsPath(), locksDir = null, skipLock = false } = {}
) {
  if (typeof cwd !== "string" || !cwd.trim() || !fs.existsSync(cwd)) {
    return { isError: true, text: `Directory does not exist: ${cwd}` };
  }
  if (snapshotId !== undefined && snapshotId !== null && typeof snapshotId !== "string") {
    return { isError: true, text: `Invalid snapshot_id: must be a string.` };
  }
  const isGit = await isGitRepository(cwd);
  const repoRoot = isGit ? await getGitTopLevel(cwd) : path.resolve(cwd);
  const releaseLock = skipLock
    ? () => {}
    : acquireCwdWriteLock(repoRoot, { locksDir });
  if (!releaseLock) {
    return {
      isError: true,
      text: `## Git Gateway Rollback Blocked (CONCURRENT_WRITE_LOCK)\nAnother task is currently writing in \`${repoRoot}\`. Wait for it to finish before rolling back.`,
    };
  }

  try {
    if (!isGit) {
      return _rollbackNonGitSnapshotUnlocked(cwd, repoRoot, snapshotId, storePath);
    }
    return await _rollbackGitSnapshotUnlocked(cwd, repoRoot, snapshotId, storePath);
  } finally {
    releaseLock();
  }
}

function _rollbackNonGitSnapshotUnlocked(cwd, root, snapshotId, storePath) {
  const store = loadSnapshots(storePath);
  const blobsDir = getSnapshotBlobsDir(storePath);
  const entries = Object.values(store.snapshots || {}).filter(
    (s) =>
      s.isGit === false &&
      (normalizeLockKey(s.cwd) === normalizeLockKey(cwd) ||
        (s.repoRoot && normalizeLockKey(s.repoRoot) === normalizeLockKey(root)))
  );

  let target = snapshotId ? store.snapshots?.[snapshotId] : null;
  if (!target && !snapshotId && entries.length > 0) {
    entries.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    target = entries[0];
  }

  if (!target) {
    return {
      isError: true,
      text: snapshotId
        ? `Snapshot not found: ${snapshotId}`
        : `No saved snapshots found for non-git directory ${cwd}`,
    };
  }

  const targetRoot = target.repoRoot || target.cwd;
  if (snapshotId && normalizeLockKey(targetRoot) !== normalizeLockKey(root)) {
    return {
      isError: true,
      text: `Snapshot \`${snapshotId}\` belongs to a different directory (\`${targetRoot}\`), not \`${root}\`.`,
    };
  }

  const fsBlobs = target.fsBlobs || {};
  const fsBeforeKeys = new Set(target.fsBeforeKeys || Object.keys(fsBlobs));
  const skippedLargeBackups = new Set(target.skippedLargeBackups || []);
  const restored = [];
  const removed = [];
  const warnings = [];

  const restoreFromBlob = (rel) => {
    const full = path.join(root, rel);
    if (skippedLargeBackups.has(rel)) {
      warnings.push(
        `Skipped restoring large file \`${rel}\` (exceeded backup size cap).`
      );
      return;
    }
    const sha = fsBlobs[rel];
    if (!sha) {
      warnings.push(
        `No blob backup available for \`${rel}\` (non-git backup budget exceeded; run \`git init\` for full versioned history).`
      );
      return;
    }
    const blobPath = path.join(blobsDir, `${sha}.blob`);
    if (!fs.existsSync(blobPath)) {
      warnings.push(`Snapshot blob missing for \`${rel}\` (${sha.slice(0, 12)}).`);
      return;
    }
    try {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.copyFileSync(blobPath, full);
      restored.push(rel);
    } catch (err) {
      warnings.push(`Failed to restore \`${rel}\`: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runDelta = target.runDelta;
  if (runDelta && Array.isArray(runDelta.allChanged)) {
    for (const rel of runDelta.created || []) {
      if (!fsBeforeKeys.has(rel)) {
        try {
          const full = path.join(root, rel);
          fs.rmSync(full, { force: true });
          removed.push(rel);
          cleanupEmptyParentDirs(full, root);
        } catch {
          // ignore
        }
      }
    }
    for (const rel of [...(runDelta.modified || []), ...(runDelta.deleted || [])]) {
      restoreFromBlob(rel);
    }
  } else {
    // Crash-recovery non-git rollback (missing runDelta)
    const { manifest: live } = takeFsManifest(root);
    for (const rel of live.keys()) {
      if (!fsBeforeKeys.has(rel)) {
        try {
          const full = path.join(root, rel);
          fs.rmSync(full, { force: true });
          removed.push(rel);
          cleanupEmptyParentDirs(full, root);
        } catch {
          // ignore
        }
      }
    }
    for (const [rel, sha] of Object.entries(fsBlobs)) {
      const full = path.join(root, rel);
      let needsRestore = !fs.existsSync(full);
      if (!needsRestore) {
        try {
          needsRestore = hashFileStreamedSha256(full) !== sha;
        } catch {
          needsRestore = true;
        }
      }
      if (needsRestore) restoreFromBlob(rel);
    }
  }

  const lines = [
    `## Gateway Rollback Complete (non-git snapshot)`,
    `- **snapshot_id:** \`${target.snapshotId}\``,
    `- **mode:** ${runDelta ? "surgical blob-backed (non-git)" : "crash-recovery blob-backed (non-git)"}`,
    `- **removed_new_files:** ${removed.length > 0 ? removed.join(", ") : "(none)"}`,
    `- **restored:** ${restored.length > 0 ? restored.join(", ") : "(directory clean)"}`,
  ];
  if (warnings.length > 0) {
    lines.push("", "### Warnings", ...warnings.map((w) => `- ${w}`));
  }
  return { isError: false, text: lines.join("\n") };
}

function cleanupEmptyParentDirs(fileFullPath, repoRoot) {
  const normRoot = normalizeLockKey(repoRoot);
  const sep = process.platform === "win32" ? "\\" : "/";
  let dir = path.dirname(fileFullPath);
  while (true) {
    const normDir = normalizeLockKey(dir);
    if (normDir === normRoot || !normDir.startsWith(`${normRoot}${sep}`)) break;
    try {
      const items = fs.readdirSync(dir);
      if (items.length === 0) {
        fs.rmdirSync(dir);
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

async function _rollbackGitSnapshotUnlocked(cwd, repoRoot, snapshotId, storePath) {
  const store = loadSnapshots(storePath);
  const entries = Object.values(store.snapshots || {}).filter(
    (s) =>
      normalizeLockKey(s.cwd) === normalizeLockKey(cwd) ||
      (s.repoRoot && normalizeLockKey(s.repoRoot) === normalizeLockKey(repoRoot))
  );

  let target = snapshotId ? store.snapshots?.[snapshotId] : null;
  if (!target && !snapshotId && entries.length > 0) {
    entries.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    target = entries[0];
  }

  if (!target) {
    return {
      isError: true,
      text: snapshotId
        ? `Snapshot not found: ${snapshotId}`
        : `No saved git snapshots found for ${cwd}`,
    };
  }

  // SECURITY: Verify explicit snapshotId actually belongs to this repository (prevents cross-repo rollback!)
  const targetRoot = target.repoRoot || target.cwd;
  if (snapshotId && normalizeLockKey(targetRoot) !== normalizeLockKey(repoRoot)) {
    return {
      isError: true,
      text: `Snapshot \`${snapshotId}\` belongs to a different repository (\`${targetRoot}\`), not \`${repoRoot}\`.`,
    };
  }

  const root = target.repoRoot || repoRoot;
  const blobsDir = getSnapshotBlobsDir(storePath);
  const restored = [];
  const removed = [];
  const warnings = [];
  const preUntracked = new Set(target.preUntracked || []);
  const preStaged = new Set(target.preStaged || []);
  const dirtyBackups = target.dirtyBackups || {};
  const dirtyBlobBackups = target.dirtyBlobBackups || {};
  const skippedLargeBackups = new Set(target.skippedLargeBackups || []);

  const restoreDirtyBlob = (rel, full) => {
    const sha = dirtyBlobBackups[rel];
    const blobPath = path.join(blobsDir, `${sha}.blob`);
    if (!fs.existsSync(blobPath)) {
      warnings.push(
        `Skipped overwriting pre-dirty large file \`${rel}\` because cached blob (${sha.slice(0, 12)}) was missing.`
      );
      return;
    }
    try {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.copyFileSync(blobPath, full);
      restored.push(`preserved-blob:${rel}`);
    } catch (err) {
      warnings.push(
        `Failed to restore pre-dirty blob \`${rel}\`: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const currentHeadRes = await runGit(["rev-parse", "HEAD"], root);
  const currentHead =
    currentHeadRes.code === 0 ? currentHeadRes.stdout.trim() : null;
  if (currentHead && target.head !== currentHead) {
    warnings.push(
      `HEAD moved since snapshot (${target.head ? target.head.slice(0, 7) : "(unborn)"} -> ${currentHead.slice(0, 7)}). Restoring file contents to snapshot baseline${target.head ? `; run \`git reset --mixed ${target.head.slice(0, 7)}\` if you also want to undo worker commits` : ""}.`
    );
  }

  const runDelta = target.runDelta;
  // Restore only the run's affected paths. Older snapshots stored just stashHash.
  const indexPaths = runDelta?.allChanged?.filter((rel) => preStaged.has(rel)) ?? [...preStaged];
  if (indexPaths.length > 0) {
    const indexTree = target.indexTree || (target.stashHash && `${target.stashHash}^2`);
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})(?:\^2)?$/.test(indexTree)) {
      return { isError: true, text: "Cannot restore staged changes: snapshot has no valid Git index reference." };
    }
    const reset = await runGit(
      ["--literal-pathspecs", "reset", "-q", indexTree, "--", ...indexPaths],
      root
    );
    if (reset.code !== 0) {
      return { isError: true, text: `Cannot restore staged changes: ${reset.stderr.trim() || "git reset failed"}` };
    }
  }
  if (runDelta && Array.isArray(runDelta.allChanged)) {
    for (const rel of runDelta.created || []) {
      if (!preUntracked.has(rel)) {
        if (!preStaged.has(rel)) {
          await runGit(["rm", "--cached", "-q", "--ignore-unmatch", "--", rel], root);
        }
        try {
          const full = path.join(root, rel);
          fs.rmSync(full, { force: true });
          removed.push(rel);
          cleanupEmptyParentDirs(full, root);
        } catch {
          // ignore
        }
      }
    }

    const toRestore = [...(runDelta.modified || []), ...(runDelta.deleted || [])];
    for (const rel of toRestore) {
      const full = path.join(root, rel);
      if (!preStaged.has(rel)) {
        if (currentHead) {
          await runGit(["reset", "-q", "--", rel], root);
        } else {
          // Unborn HEAD (brand-new git init repo with 0 commits): `git reset` fails, use `git rm --cached`
          await runGit(["rm", "--cached", "-q", "--ignore-unmatch", "--", rel], root);
        }
      }

      if (skippedLargeBackups.has(rel)) {
        warnings.push(
          `Skipped overwriting pre-dirty file \`${rel}\` (exceeded max blob backup cap) to avoid destroying prior uncommitted edits.`
        );
      } else if (Object.prototype.hasOwnProperty.call(dirtyBlobBackups, rel)) {
        restoreDirtyBlob(rel, full);
      } else if (Object.prototype.hasOwnProperty.call(dirtyBackups, rel)) {
        try {
          if (dirtyBackups[rel] === null) {
            fs.rmSync(full, { force: true });
          } else {
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, Buffer.from(dirtyBackups[rel], "base64"));
          }
          restored.push(`preserved:${rel}`);
        } catch {
          // ignore
        }
      } else if (target.head) {
        const showRaw = await runGitRaw(["show", `${target.head}:${rel}`], root);
        if (showRaw.code === 0) {
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, showRaw.stdoutBuf);
          restored.push(rel);
        } else {
          const coRes = await runGit(["checkout", target.head, "--", rel], root);
          if (coRes.code === 0) restored.push(rel);
        }
      }
    }
  } else {
    // Crash-recovery baseline rollback (snapshot exists, but process died before evaluatePostRunGate saved runDelta)
    const liveState = await takeGitWorkingState(root);
    for (const [rel, info] of liveState.files.entries()) {
      const full = path.join(root, rel);
      const isNewUntracked = info.status === "??" && !preUntracked.has(rel);
      const isNewStaged =
        (info.status.startsWith("A") || info.status.startsWith("R") || info.status.startsWith("C")) &&
        !preStaged.has(rel) &&
        !preUntracked.has(rel);

      if (isNewUntracked || isNewStaged) {
        if (isNewStaged) {
          await runGit(["rm", "--cached", "-q", "--ignore-unmatch", "--", rel], root);
        }
        try {
          fs.rmSync(full, { force: true });
          removed.push(rel);
          cleanupEmptyParentDirs(full, root);
        } catch {
          // ignore
        }
        continue;
      }

      if (!preStaged.has(rel)) {
        if (currentHead) {
          await runGit(["reset", "-q", "--", rel], root);
        } else {
          await runGit(["rm", "--cached", "-q", "--ignore-unmatch", "--", rel], root);
        }
      }

      if (skippedLargeBackups.has(rel)) {
        warnings.push(
          `Skipped overwriting pre-dirty file \`${rel}\` (exceeded max blob backup cap) to avoid destroying prior uncommitted edits.`
        );
      } else if (Object.prototype.hasOwnProperty.call(dirtyBlobBackups, rel)) {
        restoreDirtyBlob(rel, full);
      } else if (Object.prototype.hasOwnProperty.call(dirtyBackups, rel)) {
        try {
          if (dirtyBackups[rel] === null) fs.rmSync(full, { force: true });
          else {
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, Buffer.from(dirtyBackups[rel], "base64"));
          }
          restored.push(`preserved:${rel}`);
        } catch {
          // ignore
        }
      } else if (target.head) {
        const showRaw = await runGitRaw(["show", `${target.head}:${rel}`], root);
        if (showRaw.code === 0) {
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, showRaw.stdoutBuf);
          restored.push(rel);
        }
      }
    }
    // Also restore any pre-dirty files (inline or blob) that the worker reverted back to HEAD (so they aren't in liveState)
    for (const [rel, b64] of Object.entries(dirtyBackups)) {
      if (liveState.files.has(rel)) continue;
      const full = path.join(root, rel);
      try {
        if (b64 === null) fs.rmSync(full, { force: true });
        else {
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, Buffer.from(b64, "base64"));
        }
        restored.push(`preserved:${rel}`);
      } catch {
        // ignore
      }
    }
    for (const rel of Object.keys(dirtyBlobBackups)) {
      if (liveState.files.has(rel)) continue;
      restoreDirtyBlob(rel, path.join(root, rel));
    }
  }

  const lines = [
    `## Git Gateway Rollback Complete`,
    `- **snapshot_id:** \`${target.snapshotId}\``,
    `- **mode:** ${runDelta ? "surgical binary-safe (only run-touched files; user index preserved)" : "full-baseline"}`,
    `- **removed_new_files:** ${removed.length > 0 ? removed.join(", ") : "(none)"}`,
    `- **restored:** ${restored.length > 0 ? restored.join(", ") : "(working tree clean)"}`,
  ];
  if (warnings.length > 0) {
    lines.push("", "### Warnings", ...warnings.map((w) => `- ${w}`));
  }

  return { isError: false, text: lines.join("\n") };
}
