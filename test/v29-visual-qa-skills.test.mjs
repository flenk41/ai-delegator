import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildMcpEntry, installAntigravity, installClaudeCode } from "../bin/install.mjs";
import { findBrowserBinary, parseUiQaArgs, runUiQa } from "../bin/ui-qa.mjs";
import { runDelegatedTask } from "../src/opencode.mjs";
import { verifyFindingsEvidence } from "../src/review.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("v2.9 Evidence verification flags hallucinated files & out-of-range lines in cross_check", async () => {
  const dir = makeTempDir("aidel-v29-ev-");
  const stateDir = makeTempDir("aidel-v29-ev-st-");
  const prevFb = process.env.AI_DELEGATOR_FALLBACK_MODELS;
  process.env.AI_DELEGATOR_FALLBACK_MODELS = "opencode/model-a-free,opencode/model-b-free";
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/auth.mjs"), "line1\nline2\nline3\nline4\nline5\n");

    const check = verifyFindingsEvidence(dir, [
      { line: "[HIGH] src/auth.mjs:3 missing token check", file: "src/auth.mjs" },
      { line: "[HIGH] src/auth.mjs:999 out of bounds line", file: "src/auth.mjs" },
      { line: "[MED] src/ghost.mjs:10 hallucinated file", file: "src/ghost.mjs" },
    ]);
    assert.equal(check.checkedCount, 3);
    assert.equal(check.verifiedCount, 1);
    assert.equal(check.findings[0].evidence.status, "verified");
    assert.equal(check.findings[1].evidence.status, "unverified_line");
    assert.equal(check.findings[2].evidence.status, "unverified_file");

    const cc = await runDelegatedTask({
      message: "Audit src/auth.mjs and cite path:line",
      cwd: dir,
      readOnly: true,
      crossCheck: 2,
      includeDiff: "none",
      statePath: path.join(stateDir, "rot.json"),
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        const text =
          opts.model === "opencode/model-a-free"
            ? "- [HIGH] src/auth.mjs:3 missing signature check\n- [MED] src/fake.mjs:12 imaginary bug"
            : "- [HIGH] src/auth.mjs:3 missing signature check\n- [LOW] src/auth.mjs:400 invalid line ref";
        return {
          execResult: { code: 0, stderr: "", stdout: "", timedOut: false, stalled: false, durationMs: 50 },
          parsed: {
            parsedJson: true,
            sessionId: `ses_${opts.model}`,
            finalText: text,
            postToolText: text,
            toolCounts: { read: 1 },
            readFiles: ["src/auth.mjs"],
            tokens: { input: 50, output: 30, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
            totalCost: 0,
            errors: [],
          },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(cc.isError, false);
    assert.match(cc.text, /evidence_verified:\*\* 1\/3/);
    assert.match(cc.text, /\[2\/2\].*src\/auth\.mjs:3.*\[verified\]/);
    assert.match(cc.text, /\[UNVERIFIED file — check manually\]/);
    assert.match(cc.text, /\[UNVERIFIED line > 6 — check manually\]/);
  } finally {
    if (prevFb === undefined) delete process.env.AI_DELEGATOR_FALLBACK_MODELS;
    else process.env.AI_DELEGATOR_FALLBACK_MODELS = prevFb;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.9 Agent Skills standard (skills/ Progressive Disclosure) & .claude-plugin marketplace manifests", () => {
  for (const rel of [
    "skills/ai-delegate/SKILL.md",
    "skills/ai-delegate-ui/SKILL.md",
    "skills/ai-critic/SKILL.md",
    ".claude-plugin/plugin.json",
    ".claude-plugin/marketplace.json",
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT_DIR, rel)), `missing ${rel}`);
  }
  const mp = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, ".claude-plugin/marketplace.json"), "utf8"));
  assert.equal(mp.name, "ai-delegator");
  assert.equal(mp.plugins[0].version, "2.9.0");

  const tmpHome = makeTempDir("aidel-v29-sk-");
  try {
    const mcpEntry = buildMcpEntry({ opencodeBin: "C:/opencode-cli.exe" });
    const agyDir = installAntigravity({ homeDir: tmpHome, mcpEntry });
    assert.ok(fs.existsSync(path.join(agyDir, "skills/ai-delegate/SKILL.md")));
    assert.ok(fs.existsSync(path.join(agyDir, "skills/ai-delegate-ui/SKILL.md")));
    assert.ok(fs.existsSync(path.join(agyDir, "skills/ai-critic/SKILL.md")));

    installClaudeCode({ homeDir: tmpHome, mcpEntry });
    assert.ok(fs.existsSync(path.join(tmpHome, ".claude/skills/ai-delegate-ui/SKILL.md")));
    assert.ok(fs.existsSync(path.join(tmpHome, ".claude/skills/ai-critic/SKILL.md")));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("v2.9 Zero-dep Headless Browser UI-QA (bin/ui-qa.mjs) catches contrast, hidden, overflow & console errors and captures PNGs", async (t) => {
  const parsed = parseUiQaArgs(["--url", "http://127.0.0.1:3000", "--min-contrast", "4.5"]);
  assert.equal(parsed.url, "http://127.0.0.1:3000");
  assert.equal(parsed.minContrast, 4.5);

  const browser = findBrowserBinary();
  if (!browser || typeof globalThis.WebSocket !== "function") {
    t.skip("No local Chrome/Edge or WebSocket available in this environment");
    return;
  }

  const badHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    body { margin: 0; background: #1e242c; color: #2b323c; font-family: sans-serif; }
    .wide { width: 2200px; height: 20px; }
    svg { display: block; width: 24px; height: 24px; }
  </style></head><body>
    <div class="wide">Too wide</div>
    <p class="bad-text">Unreadable dark text on dark bg</p>
    <svg id="ghostIcon" hidden viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>
    <script>console.error("BOOM_TEST_ERROR");</script>
  </body></html>`;

  const goodHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    [hidden] { display: none !important; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px; background: #0f172a; color: #f8fafc; font-family: sans-serif; }
    .card { max-width: 680px; padding: 20px; background: #1e293b; border-radius: 12px; }
    svg { display: block; width: 24px; height: 24px; }
  </style></head><body>
    <main class="card"><h1>Clean UI</h1><p>High-contrast readable paragraph.</p>
    <svg id="hiddenIcon" hidden viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg></main>
  </body></html>`;

  const srv = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(req.url === "/bad" ? badHtml : goodHtml);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  const shotsDir = makeTempDir("aidel-v29-shots-");

  try {
    const badRes = await runUiQa({
      url: `http://127.0.0.1:${port}/bad`,
      viewports: [{ name: "desktop", width: 1280, height: 800, mobile: false }],
      settleMs: 150,
    });
    assert.equal(badRes.passed, false);
    const joinedBad = badRes.defects.join("\n");
    assert.match(joinedBad, /CONSOLE_ERROR:.*BOOM_TEST_ERROR/);
    assert.match(joinedBad, /OVERFLOW/);
    assert.match(joinedBad, /HIDDEN_VISIBLE \[desktop\]:.*#ghostIcon/);
    assert.match(joinedBad, /LOW_CONTRAST \[desktop\]:.*\.bad-text/);

    const goodRes = await runUiQa({
      url: `http://127.0.0.1:${port}/good`,
      outDir: shotsDir,
      settleMs: 150,
    });
    assert.equal(goodRes.passed, true, `unexpected defects: ${JSON.stringify(goodRes.defects)}`);
    assert.equal(goodRes.screenshots.length, 2);
    for (const s of goodRes.screenshots) {
      const buf = fs.readFileSync(s);
      assert.ok(buf.length > 1000, `screenshot too small: ${buf.length}`);
      assert.equal(buf[0], 0x89);
      assert.equal(buf[1], 0x50); // P
      assert.equal(buf[2], 0x4e); // N
      assert.equal(buf[3], 0x47); // G
    }
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(shotsDir, { recursive: true, force: true });
  }
});
