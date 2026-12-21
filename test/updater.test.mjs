import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildMcpEntry, parseArgs } from "../bin/install.mjs";
import { runDelegatedTask } from "../src/opencode.mjs";
import {
  checkForGitHubUpdate,
  compareSemver,
  formatUpdateNoticeLine,
  getCachedUpdateNotice,
  parseGitHubRepoSlug,
} from "../src/updater.mjs";

test("updater: parseGitHubRepoSlug & compareSemver handle valid URLs and reject invalid inputs", () => {
  assert.equal(parseGitHubRepoSlug("alice/ai-delegator"), "alice/ai-delegator");
  assert.equal(
    parseGitHubRepoSlug("https://github.com/alice/ai-delegator.git"),
    "alice/ai-delegator"
  );
  assert.equal(
    parseGitHubRepoSlug("git@github.com:alice/ai-delegator.git"),
    "alice/ai-delegator"
  );
  // Reject non-GitHub hosts / SSRF attempts
  assert.equal(parseGitHubRepoSlug("https://evil.example.com/alice/ai-delegator"), null);
  assert.equal(parseGitHubRepoSlug("http://127.0.0.1/a/b"), null);

  assert.ok(compareSemver("2.6.0", "2.5.0") > 0);
  assert.ok(compareSemver("v3.0.0", "2.5.0") > 0);
  assert.equal(compareSemver("2.5.0", "2.5.0"), 0);
  assert.ok(compareSemver("2.4.9", "2.5.0") < 0);
  assert.equal(compareSemver("not-a-ver", "2.5.0"), null);
});

test("updater: checkForGitHubUpdate detects newer release, caches result, falls back to package.json, and respects local privacy", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-upd-"));
  const pkgRoot = path.join(tmp, "pkg");
  const cachePath = path.join(tmp, "update-check.json");
  fs.mkdirSync(pkgRoot, { recursive: true });
  fs.writeFileSync(
    path.join(pkgRoot, "package.json"),
    JSON.stringify({ name: "ai-delegator", version: "2.5.0" })
  );

  try {
    // 1. Privacy "local" MUST NEVER call fetch
    let fetchCalls = 0;
    const localRes = await checkForGitHubUpdate({
      privacyProfile: "local",
      repoOverride: "alice/ai-delegator",
      cachePath,
      pkgRoot,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("should not be called");
      },
    });
    assert.equal(localRes.status, "disabled");
    assert.equal(fetchCalls, 0);

    // 2. GitHub Releases API returns v2.7.0 -> updateAvailable=true + cached
    const mockFetchRelease = async (url) => {
      fetchCalls += 1;
      assert.match(url, /api\.github\.com\/repos\/alice\/ai-delegator\/releases\/latest/);
      return {
        ok: true,
        json: async () => ({
          tag_name: "v2.7.0",
          html_url: "https://github.com/alice/ai-delegator/releases/tag/v2.7.0",
        }),
      };
    };

    const now = 1_700_000_000_000;
    const res1 = await checkForGitHubUpdate({
      privacyProfile: "free",
      repoOverride: "alice/ai-delegator",
      cachePath,
      pkgRoot,
      now,
      fetchImpl: mockFetchRelease,
    });
    assert.equal(res1.status, "ok");
    assert.equal(res1.updateAvailable, true);
    assert.equal(res1.latestVersion, "2.7.0");
    assert.equal(res1.fromCache, false);
    assert.equal(fetchCalls, 1);

    // Second call within TTL hits cache without calling fetch
    const resCached = await checkForGitHubUpdate({
      privacyProfile: "free",
      repoOverride: "alice/ai-delegator",
      cachePath,
      pkgRoot,
      now: now + 60_000,
      fetchImpl: async () => {
        throw new Error("should hit cache");
      },
    });
    assert.equal(resCached.fromCache, true);
    assert.equal(resCached.updateAvailable, true);

    // Sync cached notice works & formats clear AI instruction
    const notice = getCachedUpdateNotice({ cachePath, pkgRoot });
    assert.equal(notice.latestVersion, "2.7.0");
    const line = formatUpdateNoticeLine(notice);
    assert.match(line, /UPDATE_AVAILABLE: AI-Delegator v2\.7\.0/);
    assert.match(line, /pull --ff-only/);

    // 3. Fallback to raw package.json when GitHub Releases returns 404
    const resFallback = await checkForGitHubUpdate({
      privacyProfile: "free",
      forceRefresh: true,
      repoOverride: "alice/ai-delegator",
      cachePath,
      pkgRoot,
      now: now + 120_000,
      fetchImpl: async (url) => {
        if (url.includes("/releases/latest")) return { ok: false, status: 404 };
        if (url.includes("/main/package.json")) {
          return { ok: true, json: async () => ({ version: "2.8.1" }) };
        }
        return { ok: false, status: 404 };
      },
    });
    assert.equal(resFallback.status, "ok");
    assert.equal(resFallback.latestVersion, "2.8.1");
    assert.equal(resFallback.source, "github-branch:main");
    assert.equal(resFallback.updateAvailable, true);

    // 4. After user upgrades package.json to 2.8.1, cached notice automatically disappears
    fs.writeFileSync(
      path.join(pkgRoot, "package.json"),
      JSON.stringify({ name: "ai-delegator", version: "2.8.1" })
    );
    assert.equal(getCachedUpdateNotice({ cachePath, pkgRoot }), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("updater: delegate_task surfaces cached UPDATE_AVAILABLE notice and installer supports --npx & --github-repo", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-upd-task-"));
  const cachePath = path.join(tmp, "update-check.json");
  const prevCacheEnv = process.env.AI_DELEGATOR_UPDATE_CACHE_FILE;
  process.env.AI_DELEGATOR_UPDATE_CACHE_FILE = cachePath;
  try {
    fs.writeFileSync(
      cachePath,
      JSON.stringify({
        status: "ok",
        repo: "alice/ai-delegator",
        currentVersion: "2.5.0",
        latestVersion: "9.9.9",
        updateAvailable: true,
        releaseUrl: "https://github.com/alice/ai-delegator/releases/tag/v9.9.9",
        checkedAt: Date.now(),
      })
    );

    const workDir = path.join(tmp, "work");
    fs.mkdirSync(workDir, { recursive: true });
    const res = await runDelegatedTask({
      message: "Check",
      cwd: workDir,
      model: "opencode/deepseek-v4.1-flash-free",
      includeDiff: "none",
      statePath: path.join(tmp, "rot.json"),
      snapshotsPath: path.join(tmp, "snaps.json"),
      locksDir: path.join(tmp, "locks"),
      executor: async () => ({
        execResult: { code: 0, stderr: "", stdout: "", timedOut: false, durationMs: 25 },
        parsed: {
          parsedJson: true,
          sessionId: "ses_u",
          finalText: "All good",
          toolCounts: {},
          tokens: { input: 10, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
          totalCost: 0,
          errors: [],
        },
        retriedStandalone: false,
      }),
    });
    assert.equal(res.isError, false);
    assert.match(res.text, /UPDATE_AVAILABLE: AI-Delegator v9\.9\.9/);

    // Installer --npx & --github-repo flags
    const parsed = parseArgs(["--npx", "--github-repo", "alice/ai-delegator", "--target", "cursor"]);
    assert.equal(parsed.useNpx, true);
    assert.equal(parsed.githubRepo, "alice/ai-delegator");
    const entry = buildMcpEntry({ useNpx: true, githubRepo: "alice/ai-delegator" });
    assert.equal(entry.command, "npx");
    assert.deepEqual(entry.args, ["-y", "ai-delegator"]);
    assert.equal(entry.env.AI_DELEGATOR_GITHUB_REPO, "alice/ai-delegator");
  } finally {
    if (prevCacheEnv === undefined) delete process.env.AI_DELEGATOR_UPDATE_CACHE_FILE;
    else process.env.AI_DELEGATOR_UPDATE_CACHE_FILE = prevCacheEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
