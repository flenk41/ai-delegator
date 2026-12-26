import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { TOOLS } from "../src/mcp.mjs";
import { resolveStandaloneDefault, runDelegatedTask } from "../src/opencode.mjs";
import { detectUiQualityAlerts, parseCssColor, wcagContrastRatio } from "../src/review.mjs";
import { classifyModelTier, filterModelsByQuality, rankFreeModels } from "../src/rotation.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function mockAttempt(sessionId = "ses_v27", finalText = "Done.") {
  return {
    execResult: { code: 0, stderr: "", stdout: "", timedOut: false, stalled: false, durationMs: 200 },
    parsed: {
      parsedJson: true,
      sessionId,
      finalText,
      postToolText: finalText,
      toolCounts: { write: 2 },
      readFiles: [],
      tokens: { input: 200, output: 80, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      totalCost: 0,
      errors: [],
    },
    retriedStandalone: false,
  };
}

test("v2.7 model quality tiers: strong models rank above lite/lightning and quality='high' blocks lite fallbacks", async () => {
  assert.equal(classifyModelTier("opencode/deepseek-v4.1-flash-free"), "strong");
  assert.equal(classifyModelTier("opencode/big-pickle"), "strong");
  assert.equal(classifyModelTier("opencode/nemotron-3.5-super-vl-free"), "strong");
  assert.equal(classifyModelTier("opencode/nemotron-3.5-lightning-free"), "lite");
  assert.equal(classifyModelTier("openai/gpt-4o-mini"), "lite");
  assert.equal(classifyModelTier("google/gemini-2.5-flash-lite"), "lite");

  const ranked = rankFreeModels([
    "opencode/nemotron-3.5-lightning-free",
    "opencode/big-pickle",
    "opencode/deepseek-v4.1-flash-free",
    "opencode/nemotron-3.5-super-vl-free",
  ]);
  assert.deepEqual(ranked, [
    "opencode/deepseek-v4.1-flash-free",
    "opencode/big-pickle",
    "opencode/nemotron-3.5-super-vl-free",
    "opencode/nemotron-3.5-lightning-free",
  ]);

  assert.deepEqual(
    filterModelsByQuality(ranked, "high"),
    [
      "opencode/deepseek-v4.1-flash-free",
      "opencode/big-pickle",
      "opencode/nemotron-3.5-super-vl-free",
    ]
  );

  // Schema budget check still passes with MCP annotations & parameter descriptions
  assert.ok(JSON.stringify(TOOLS).length < 12000, `TOOLS schema grew too large: ${JSON.stringify(TOOLS).length}`);

  const dir = makeTempDir("aidel-v27-qual-");
  const stateDir = makeTempDir("aidel-v27-qual-st-");
  const prevFb = process.env.AI_DELEGATOR_FALLBACK_MODELS;
  process.env.AI_DELEGATOR_FALLBACK_MODELS = "opencode/nemotron-3.5-lightning-free";
  try {
    // 1) quality="high" fails closed instead of silently running on a lite model
    const blocked = await runDelegatedTask({
      message: "Design UI",
      cwd: dir,
      quality: "high",
      includeDiff: "none",
      statePath: path.join(stateDir, "rot.json"),
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async () => mockAttempt(),
    });
    assert.equal(blocked.isError, true);
    assert.match(blocked.text, /QUALITY_NO_ELIGIBLE_MODELS/);

    // 2) quality="auto" runs on lite model but emits explicit QUALITY [WARN]
    const warned = await runDelegatedTask({
      message: "Quick helper",
      cwd: dir,
      quality: "auto",
      includeDiff: "none",
      statePath: path.join(stateDir, "rot.json"),
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async () => mockAttempt(),
    });
    assert.equal(warned.isError, false);
    assert.match(warned.text, /QUALITY \[WARN\]: Executed on lite\/fast fallback model/);
  } finally {
    if (prevFb === undefined) delete process.env.AI_DELEGATOR_FALLBACK_MODELS;
    else process.env.AI_DELEGATOR_FALLBACK_MODELS = prevFb;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.7 UI quality gate catches WCAG contrast, undefined CSS vars, innerHTML XSS, raw enum buttons, and missing assets with 0 false positives on clean UI", () => {
  assert.deepEqual(parseCssColor("#fff"), [255, 255, 255]);
  assert.deepEqual(parseCssColor("#212529"), [33, 37, 41]);
  assert.equal(parseCssColor("rgba(0,0,0,0.2)"), null);
  const badRatio = wcagContrastRatio([33, 37, 41], [52, 58, 64]);
  assert.ok(badRatio < 1.5, `expected ~1.34, got ${badRatio}`);

  const dir = makeTempDir("aidel-v27-ui-");
  try {
    fs.mkdirSync(path.join(dir, "bad"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "bad/styles.css"),
      [
        ":root { --bg: #f8f9fa; --fg: #212529; --card-dark: #343a40; }",
        "body { background: var(--bg); color: var(--fg); }",
        ".search-input { background: var(--card-dark); color: var(--fg); }",
        ".kpi-card { background: var(--card-dark); padding: 12px; }",
        ".broken { color: var(--nonexistent-token); }",
      ].join("\n")
    );
    fs.writeFileSync(
      path.join(dir, "bad/app.js"),
      [
        "function render(task) {",
        "  card.innerHTML = `<div>${task.title}</div><button>${task.status}</button>`;",
        "}",
      ].join("\n")
    );
    fs.writeFileSync(
      path.join(dir, "bad/index.html"),
      `<!doctype html><link rel="stylesheet" href="missing.css"><script src="app.js"></script>`
    );

    const badAlerts = detectUiQualityAlerts(dir, ["bad/styles.css", "bad/app.js", "bad/index.html"]);
    const kinds = new Set(badAlerts.map((a) => a.kind));
    assert.ok(kinds.has("css_contrast"), "should catch explicit low contrast");
    assert.ok(kinds.has("css_inherited_contrast"), "should catch dark card inheriting dark body text");
    assert.ok(kinds.has("css_undef_var"), "should catch undefined CSS variable");
    assert.ok(kinds.has("ui_xss"), "should catch unescaped innerHTML interpolation");
    assert.ok(kinds.has("ui_raw_enum"), "should catch raw enum button text");
    assert.ok(kinds.has("ui_missing_asset"), "should catch missing CSS asset");

    // Clean UI produces 0 alerts
    fs.mkdirSync(path.join(dir, "good"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "good/styles.css"),
      [
        ":root { --bg: #0c101a; --surface: #161d2e; --text: #f3f6fc; --accent: #6366f1; }",
        "body { background: var(--bg); color: var(--text); }",
        ".kpi-card { background: var(--surface); color: var(--text); }",
        ".progress-bar { height: 8px; background: var(--accent); }",
      ].join("\n")
    );
    fs.writeFileSync(
      path.join(dir, "good/app.js"),
      `card.innerHTML = \`<div>\${escapeHtml(task.title)}</div><button>\${STATUS_LABELS[task.status]}</button>\`;`
    );
    fs.writeFileSync(
      path.join(dir, "good/index.html"),
      `<!doctype html><link rel="stylesheet" href="styles.css"><script src="app.js"></script>`
    );
    const goodAlerts = detectUiQualityAlerts(dir, ["good/styles.css", "good/app.js", "good/index.html"]);
    assert.deepEqual(goodAlerts, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.7 UI auto-fix retry automatically sends WCAG contrast bugs back to worker before returning", async () => {
  const dir = makeTempDir("aidel-v27-uifix-");
  const stateDir = makeTempDir("aidel-v27-uifix-st-");
  try {
    let calls = 0;
    let sawUiPrompt = false;
    const res = await runDelegatedTask({
      message: "Build card CSS",
      cwd: dir,
      includeDiff: "none",
      autoFixRetries: 1,
      statePath: path.join(stateDir, "rot.json"),
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        calls += 1;
        fs.mkdirSync(path.join(dir, "public"), { recursive: true });
        if (calls === 1) {
          fs.writeFileSync(
            path.join(dir, "public/styles.css"),
            ":root { --fg: #212529; --card: #343a40; }\n.input { background: var(--card); color: var(--fg); }\n"
          );
          return mockAttempt("ses_ui_fix", "Wrote CSS.");
        }
        sawUiPrompt = /AUTO-FIX UI QUALITY GATE/.test(opts.message) && /Low WCAG contrast/.test(opts.message);
        fs.writeFileSync(
          path.join(dir, "public/styles.css"),
          ":root { --fg: #f8f9fa; --card: #343a40; }\n.input { background: var(--card); color: var(--fg); }\n"
        );
        return mockAttempt("ses_ui_fix", "Fixed contrast to #f8f9fa on #343a40.");
      },
    });
    assert.equal(res.isError, false);
    assert.equal(calls, 2);
    assert.equal(sawUiPrompt, true);
    assert.match(res.text, /UI gate PASS/);
    assert.doesNotMatch(res.text, /UI \[HIGH\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.7.1 standalone defaults to true (preventing daemon zombie writes) with env/arg opt-out", async () => {
  assert.equal(resolveStandaloneDefault(undefined, {}), true);
  assert.equal(resolveStandaloneDefault(undefined, { AI_DELEGATOR_STANDALONE: "0" }), false);
  assert.equal(resolveStandaloneDefault(undefined, { AI_DELEGATOR_STANDALONE: "false" }), false);
  assert.equal(resolveStandaloneDefault(undefined, { OPENCODE_STANDALONE: "0" }), false);
  assert.equal(resolveStandaloneDefault(false, { AI_DELEGATOR_STANDALONE: "1" }), false);
  assert.equal(resolveStandaloneDefault(true, { AI_DELEGATOR_STANDALONE: "0" }), true);

  const dir = makeTempDir("aidel-v271-std-");
  const stateDir = makeTempDir("aidel-v271-std-st-");
  const prevStd = process.env.AI_DELEGATOR_STANDALONE;
  delete process.env.AI_DELEGATOR_STANDALONE;
  try {
    let seenStandalone = null;
    await runDelegatedTask({
      message: "Check standalone default",
      cwd: dir,
      includeDiff: "none",
      statePath: path.join(stateDir, "rot.json"),
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        seenStandalone = opts.standalone;
        return mockAttempt();
      },
    });
    assert.equal(seenStandalone, true);
  } finally {
    if (prevStd === undefined) delete process.env.AI_DELEGATOR_STANDALONE;
    else process.env.AI_DELEGATOR_STANDALONE = prevStd;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.7.1 surfaces ready_strong_models directly in STALLED and ALL_MODELS_EXHAUSTED output", async () => {
  const dir = makeTempDir("aidel-v271-ready-");
  const stateDir = makeTempDir("aidel-v271-ready-st-");
  const prevFb = process.env.AI_DELEGATOR_FALLBACK_MODELS;
  process.env.AI_DELEGATOR_FALLBACK_MODELS =
    "opencode/big-pickle,opencode/deepseek-v4.1-flash-free,opencode/nemotron-3.5-lightning-free";
  try {
    // 1) Stall on big-pickle with partial file edit (no rotation) -> shows remaining ready strong model
    const stalled = await runDelegatedTask({
      message: "Partial edit stall",
      cwd: dir,
      includeDiff: "none",
      statePath: path.join(stateDir, "rot1.json"),
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async () => {
        fs.writeFileSync(path.join(dir, "part.txt"), "halfway");
        return {
          execResult: { code: 1, stderr: "", stdout: "", timedOut: true, stalled: true, durationMs: 45000 },
          parsed: {
            parsedJson: true,
            sessionId: "ses_stall",
            finalText: "",
            postToolText: "",
            toolCounts: { write: 1 },
            readFiles: [],
            tokens: { input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
            totalCost: 0,
            errors: [],
          },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(stalled.isError, true);
    assert.match(stalled.text, /STALLED/);
    assert.match(stalled.text, /ready_strong_models:.*opencode\/deepseek-v4\.1-flash-free/);
    assert.doesNotMatch(stalled.text, /ready_strong_models:.*nemotron-3\.5-lightning-free/);

    // 2) All models hit 429 -> ALL_MODELS_EXHAUSTED shows ready_strong_models: none — handle directly
    const exhausted = await runDelegatedTask({
      message: "All 429",
      cwd: dir,
      includeDiff: "none",
      statePath: path.join(stateDir, "rot2.json"),
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async () => ({
        execResult: { code: 1, stderr: "429 Too Many Requests", stdout: "", timedOut: false, stalled: false, durationMs: 50 },
        parsed: {
          parsedJson: false,
          sessionId: null,
          finalText: "",
          postToolText: "",
          toolCounts: {},
          readFiles: [],
          tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
          totalCost: 0,
          errors: ["429 rate limit exceeded"],
        },
        retriedStandalone: false,
      }),
    });
    assert.equal(exhausted.isError, true);
    assert.match(exhausted.text, /ALL_MODELS_EXHAUSTED/);
    assert.match(exhausted.text, /ready_strong_models:.*none — handle directly/);
  } finally {
    if (prevFb === undefined) delete process.env.AI_DELEGATOR_FALLBACK_MODELS;
    else process.env.AI_DELEGATOR_FALLBACK_MODELS = prevFb;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.7.1 UI quality gate detects CSS display overriding HTML hidden attribute without false positives", () => {
  const dir = makeTempDir("aidel-v271-hidden-");
  try {
    // 1) Buggy: HTML uses boolean `hidden` on <svg>, CSS sets display:flex + only scoped `.modal[hidden]` (no global `[hidden]`)
    fs.mkdirSync(path.join(dir, "buggy"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "buggy/index.html"),
      `<link rel="stylesheet" href="styles.css"><button><svg class="icon-play"></svg><svg class="icon-pause" hidden></svg></button>`
    );
    fs.writeFileSync(
      path.join(dir, "buggy/styles.css"),
      `body { color: #f3f6fc; background: #0c101a; }\n.modal[hidden] { display: none; }\nbutton svg { display: inline-flex; }\n`
    );
    const buggyAlerts = detectUiQualityAlerts(dir, ["buggy/index.html", "buggy/styles.css"]);
    assert.ok(
      buggyAlerts.some((a) => a.kind === "css_hidden_override" && a.severity === "medium"),
      `expected css_hidden_override, got: ${JSON.stringify(buggyAlerts)}`
    );

    // 2) Fixed: CSS declares `[hidden] { display: none !important; }` -> 0 alerts
    fs.mkdirSync(path.join(dir, "fixed"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "fixed/index.html"),
      `<link rel="stylesheet" href="styles.css"><button><svg class="icon-pause" hidden></svg></button>`
    );
    fs.writeFileSync(
      path.join(dir, "fixed/styles.css"),
      `[hidden] { display: none !important; }\nbutton svg { display: inline-flex; }\n`
    );
    assert.deepEqual(detectUiQualityAlerts(dir, ["fixed/index.html", "fixed/styles.css"]), []);

    // 3) False-positive guard: aria-hidden="true", class="hidden", and <input type="hidden"> must NOT trigger
    fs.mkdirSync(path.join(dir, "safe"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "safe/index.html"),
      `<link rel="stylesheet" href="styles.css"><input type="hidden" name="id"><span class="hidden" aria-hidden="true">x</span>`
    );
    fs.writeFileSync(
      path.join(dir, "safe/styles.css"),
      `.row { display: flex; }\n`
    );
    assert.deepEqual(detectUiQualityAlerts(dir, ["safe/index.html", "safe/styles.css"]), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
