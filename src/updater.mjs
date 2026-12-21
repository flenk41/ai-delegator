import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PACKAGE_ROOT = path.resolve(__dirname, "..");

const DEFAULT_CHECK_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const FETCH_TIMEOUT_MS = 2500;
const REPO_SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)/;

function getCacheRoot() {
  const baseCache =
    process.env.XDG_CACHE_HOME ||
    (process.platform === "win32"
      ? process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache")
      : path.join(os.homedir(), ".cache"));
  return path.join(baseCache, "ai-delegator");
}

export function getUpdateCachePath() {
  if (process.env.AI_DELEGATOR_UPDATE_CACHE_FILE) {
    return process.env.AI_DELEGATOR_UPDATE_CACHE_FILE;
  }
  return path.join(getCacheRoot(), "update-check.json");
}

export function getInstalledPackageInfo(pkgRoot = PACKAGE_ROOT) {
  try {
    const raw = fs
      .readFileSync(path.join(pkgRoot, "package.json"), "utf8")
      .replace(/^\uFEFF/, "")
      .trim();
    const pkg = JSON.parse(raw);
    return {
      version: typeof pkg.version === "string" ? pkg.version.trim() : "0.0.0",
      repository: pkg.repository || null,
    };
  } catch {
    return { version: "0.0.0", repository: null };
  }
}

export function parseGitHubRepoSlug(raw) {
  if (!raw) return null;
  let str = typeof raw === "string" ? raw : raw?.url || "";
  str = String(str).trim();
  if (!str) return null;

  // Direct "owner/repo"
  if (REPO_SLUG_RE.test(str) && !str.includes("://")) {
    return str.replace(/\.git$/i, "");
  }

  // https://github.com/owner/repo(.git) or git@github.com:owner/repo(.git)
  const httpsMatch = str.match(/github\.com[/:]([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?(?:[/?#].*)?$/i);
  if (httpsMatch && REPO_SLUG_RE.test(httpsMatch[1])) {
    return httpsMatch[1];
  }
  return null;
}

export function resolveGitHubRepo({
  envRepo = process.env.AI_DELEGATOR_GITHUB_REPO,
  pkgRoot = PACKAGE_ROOT,
} = {}) {
  const fromEnv = parseGitHubRepoSlug(envRepo);
  if (fromEnv) return fromEnv;

  const pkg = getInstalledPackageInfo(pkgRoot);
  const fromPkg = parseGitHubRepoSlug(pkg.repository);
  if (fromPkg) return fromPkg;

  // Auto-detect GitHub remote when user cloned the repository from GitHub
  try {
    const url = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: pkgRoot,
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const fromGit = parseGitHubRepoSlug(url);
    if (fromGit) return fromGit;
  } catch {
    // Not a git clone or no origin remote
  }

  return null;
}

export function parseSemver(versionStr) {
  const m = String(versionStr || "").trim().match(SEMVER_RE);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * Returns >0 if `a > b`, 0 if equal, <0 if `a < b`, or null if either is invalid.
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function loadUpdateCache(cachePath = getUpdateCachePath()) {
  try {
    if (fs.existsSync(cachePath)) {
      const raw = fs.readFileSync(cachePath, "utf8").replace(/^\uFEFF/, "").trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed;
        }
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function saveUpdateCache(data, cachePath = getUpdateCachePath()) {
  let tmpPath = null;
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const payload = `${JSON.stringify(data, null, 2)}\n`;
    tmpPath = `${cachePath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, payload, "utf8");
    try {
      fs.renameSync(tmpPath, cachePath);
    } catch {
      fs.writeFileSync(cachePath, payload, "utf8");
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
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

export function isUpdateCheckDisabled(privacyProfile = "free") {
  if (privacyProfile === "local") return true;
  const flag = String(process.env.AI_DELEGATOR_NO_UPDATE_CHECK || "").trim().toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes";
}

async function fetchWithTimeout(fetchImpl, url, headers = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      method: "GET",
      headers: {
        "User-Agent": "ai-delegator-updater",
        ...headers,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks GitHub for a newer release or newer `package.json` on `main`.
 * Never auto-downloads or executes code; strictly read-only metadata check.
 */
export async function checkForGitHubUpdate({
  privacyProfile = "free",
  forceRefresh = false,
  cachePath = getUpdateCachePath(),
  pkgRoot = PACKAGE_ROOT,
  repoOverride = undefined,
  ttlMs = DEFAULT_CHECK_TTL_MS,
  now = Date.now(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const { version: currentVersion } = getInstalledPackageInfo(pkgRoot);

  if (isUpdateCheckDisabled(privacyProfile)) {
    return {
      status: "disabled",
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      repo: null,
      releaseUrl: null,
    };
  }

  const repo = repoOverride !== undefined ? parseGitHubRepoSlug(repoOverride) : resolveGitHubRepo({ pkgRoot });
  if (!repo) {
    return {
      status: "unconfigured",
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      repo: null,
      releaseUrl: null,
    };
  }

  const cached = loadUpdateCache(cachePath);
  if (
    !forceRefresh &&
    cached &&
    cached.repo === repo &&
    cached.checkedAt &&
    now - Number(cached.checkedAt) < ttlMs
  ) {
    const cmp = cached.latestVersion ? compareSemver(cached.latestVersion, currentVersion) : null;
    return {
      ...cached,
      currentVersion,
      updateAvailable: cmp !== null && cmp > 0,
      fromCache: true,
    };
  }

  if (typeof fetchImpl !== "function") {
    return {
      status: "unavailable",
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      repo,
      releaseUrl: `https://github.com/${repo}`,
    };
  }

  let latestVersion = null;
  let releaseUrl = `https://github.com/${repo}`;
  let source = null;

  // 1. Try official GitHub Releases API
  try {
    const relRes = await fetchWithTimeout(
      fetchImpl,
      `https://api.github.com/repos/${repo}/releases/latest`,
      { Accept: "application/vnd.github+json" }
    );
    if (relRes && relRes.ok) {
      const data = await relRes.json();
      const tag = String(data?.tag_name || "").trim();
      if (parseSemver(tag)) {
        latestVersion = tag.replace(/^v/i, "");
        releaseUrl = typeof data?.html_url === "string" && data.html_url ? data.html_url : releaseUrl;
        source = "github-release";
      }
    }
  } catch {
    // Fall through to raw package.json fallback
  }

  // 2. Fallback: raw package.json on main branch (works even before first GitHub Release is published)
  if (!latestVersion) {
    for (const branch of ["main", "master"]) {
      try {
        const rawRes = await fetchWithTimeout(
          fetchImpl,
          `https://raw.githubusercontent.com/${repo}/${branch}/package.json`
        );
        if (rawRes && rawRes.ok) {
          const pkg = await rawRes.json();
          const ver = String(pkg?.version || "").trim();
          if (parseSemver(ver)) {
            latestVersion = ver.replace(/^v/i, "");
            releaseUrl = `https://github.com/${repo}`;
            source = `github-branch:${branch}`;
            break;
          }
        }
      } catch {
        // ignore and try next branch
      }
    }
  }

  if (!latestVersion) {
    return {
      status: "error",
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      repo,
      releaseUrl,
    };
  }

  const cmp = compareSemver(latestVersion, currentVersion);
  const result = {
    status: "ok",
    repo,
    source,
    currentVersion,
    latestVersion,
    updateAvailable: cmp !== null && cmp > 0,
    releaseUrl,
    checkedAt: now,
  };

  saveUpdateCache(result, cachePath);
  return { ...result, fromCache: false };
}

/**
 * Synchronous, zero-latency check against the local update cache (safe for hot paths like delegate_task).
 */
export function getCachedUpdateNotice({
  privacyProfile = "free",
  cachePath = getUpdateCachePath(),
  pkgRoot = PACKAGE_ROOT,
} = {}) {
  if (isUpdateCheckDisabled(privacyProfile)) return null;
  const cached = loadUpdateCache(cachePath);
  if (!cached || !cached.latestVersion || !cached.repo) return null;
  const { version: currentVersion } = getInstalledPackageInfo(pkgRoot);
  const cmp = compareSemver(cached.latestVersion, currentVersion);
  if (cmp === null || cmp <= 0) return null;
  return {
    currentVersion,
    latestVersion: cached.latestVersion,
    repo: cached.repo,
    releaseUrl: cached.releaseUrl || `https://github.com/${cached.repo}`,
    installDir: pkgRoot,
  };
}

/**
 * Triggers a non-blocking background refresh only if the local cache is missing or expired.
 */
export function triggerBackgroundUpdateRefresh({
  privacyProfile = "free",
  cachePath = getUpdateCachePath(),
  pkgRoot = PACKAGE_ROOT,
  ttlMs = DEFAULT_CHECK_TTL_MS,
  now = Date.now(),
} = {}) {
  if (isUpdateCheckDisabled(privacyProfile)) return;
  const cached = loadUpdateCache(cachePath);
  if (cached && cached.checkedAt && now - Number(cached.checkedAt) < ttlMs) {
    return;
  }
  // Fire-and-forget; swallow all network/abort errors
  checkForGitHubUpdate({ privacyProfile, cachePath, pkgRoot, ttlMs, now }).catch(() => {});
}

export function formatUpdateNoticeLine(info) {
  if (!info || !info.latestVersion) return null;
  const dirPosix = String(info.installDir || PACKAGE_ROOT).replace(/\\/g, "/");
  return `UPDATE_AVAILABLE: AI-Delegator v${info.latestVersion} is available on GitHub (installed v${info.currentVersion}, ${info.releaseUrl}). Inform the user and offer to update via: git -C "${dirPosix}" pull --ff-only && node "${dirPosix}/bin/install.mjs" --target all`;
}
