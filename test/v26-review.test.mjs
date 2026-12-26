import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { getActiveTools, handleJsonRpcMessage, TOOLS } from "../src/mcp.mjs";
import {
  buildRuntimeOpenCodeConfig,
  extractFailureReason,
  formatCompactReport,
  getDelegatorStatus,
  parseOpenCodeJsonOutput,
  runDelegatedTask,
  truncateText,
} from "../src/opencode.mjs";
import {
  gcReports,
  getReport,
  listReports,
  loadReport,
  makeReportId,
  saveReport,
  validateReportId,
} from "../src/reports.mjs";
import {
  buildEnglishWorkerDirective,
  compressWorkerSummary,
  computeCoverageGaps,
  detectReviewHotspots,
  hasSignificantNonEnglishText,
  mergeFindings,
  parseCoverageBlock,
  resolveWorkerLang,
} from "../src/review.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function mockAttempt({ sessionId = "ses_v26", finalText = "Done", tokens = { input: 10, output: 5 }, errors = [], code = 0 } = {}) {
  return {
    execResult: { code, stderr: "", stdout: "", timedOut: false, durationMs: 25 },
    parsed: {
      parsedJson: true,
      sessionId,
      finalText,
      toolCounts: { read: 1 },
      tokens: {
        input: tokens.input ?? 0,
        output: tokens.output ?? 0,
        reasoning: tokens.reasoning ?? 0,
        cacheRead: tokens.cacheRead ?? 0,
        cacheWrite: tokens.cacheWrite ?? 0,
      },
      totalCost: 0,
      errors,
    },
    retriedStandalone: false,
  };
}

function withEnv(vars, fn) {
  const prev = {};
  for (const key of Object.keys(vars)) {
    prev[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(vars)) {
        if (prev[key] === undefined) delete process.env[key];
        else process.env[key] = prev[key];
      }
    });
}

test("v2.6 A: report save/load/offset/grep/GC and invalid id rejection", async () => {
  const dir = makeTempDir("aidel-v26-reports-");
  try {
    const longText = Array.from({ length: 80 }, (_, i) => `Line ${i}: item-${i} ${i === 42 ? "NEEDLE" : "other"}`).join("\n");
    const saved = saveReport("ses_report_test", longText, { statePath: path.join(dir, "rotation-state.json") });
    assert.equal(saved.reportId, "ses_report_test");

    const loaded = loadReport("ses_report_test", { statePath: path.join(dir, "rotation-state.json") });
    assert.equal(loaded, longText);

    const r1 = getReport({
      reportId: "ses_report_test",
      offset: 10,
      maxChars: 500,
      statePath: path.join(dir, "rotation-state.json"),
    });
    assert.equal(r1.isError, false);
    assert.ok(r1.text.includes(longText.slice(10, 10 + 50)));

    const rg = getReport({
      reportId: "ses_report_test",
      grep: "needle",
      statePath: path.join(dir, "rotation-state.json"),
    });
    assert.equal(rg.isError, false);
    assert.match(rg.text, /Line 42: item-42 NEEDLE/);
    assert.doesNotMatch(rg.text, /Line 41:/);

    // Invalid ids rejected (path traversal / dot segments / slashes)
    for (const bad of ["../evil", "..", ".", "a/b", "a\\b", "", "bad id", "x..y/../z"]) {
      assert.equal(validateReportId(bad) !== null, true, `should reject ${JSON.stringify(bad)}`);
      const res = getReport({ reportId: bad, statePath: path.join(dir, "rotation-state.json") });
      assert.equal(res.isError, true);
      assert.match(res.text, /Invalid report_id/);
    }
    assert.throws(() => saveReport("../evil", "x"), /Invalid report_id/);
    assert.equal(makeReportId(null).length > 5, true);
    assert.equal(makeReportId("ses_ok").length > 0, true);
    assert.notEqual(makeReportId("../bad"), "../bad");

    // GC keeps newest 50
    const reportsDir = path.join(dir, "reports");
    for (let i = 0; i < 60; i += 1) {
      const id = `gc_${String(i).padStart(3, "0")}`;
      saveReport(id, `content ${i}`, { statePath: path.join(dir, "rotation-state.json") });
      const p = path.join(reportsDir, `${id}.md`);
      const t = new Date(Date.UTC(2026, 0, 1, 0, 0, i));
      fs.utimesSync(p, t, t);
    }
    gcReports(reportsDir, 50);
    const remaining = listReports({ statePath: path.join(dir, "rotation-state.json") });
    assert.equal(remaining.length, 50);
    assert.equal(remaining.includes("gc_000"), false);
    assert.equal(remaining.includes("gc_059"), true);

    // MCP delegate_report tool works with env state override
    await withEnv(
      { AI_DELEGATOR_ROTATION_STATE_FILE: path.join(dir, "rotation-state.json") },
      async () => {
        const call = await handleJsonRpcMessage({
          jsonrpc: "2.0",
          id: 77,
          method: "tools/call",
          params: { name: "delegate_report", arguments: { report_id: "ses_report_test", grep: "needle" } },
        });
        assert.match(call.result.content[0].text, /NEEDLE/);
        const badCall = await handleJsonRpcMessage({
          jsonrpc: "2.0",
          id: 78,
          method: "tools/call",
          params: { name: "delegate_report", arguments: { report_id: "../escape" } },
        });
        assert.equal(badCall.result.isError, true);
        assert.match(badCall.result.content[0].text, /Invalid report_id/);
      }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.6 A/E: runDelegatedTask persists full summary and truncation marker contains report_id", async () => {
  const dir = makeTempDir("aidel-v26-trunc-");
  const stateDir = makeTempDir("aidel-v26-trunc-st-");
  const statePath = path.join(stateDir, "rotation-state.json");
  const longSummary = `Start marker\n${"A".repeat(3000)}\nEND_MARKER_FULL`;
  try {
    const res = await runDelegatedTask({
      message: "Long summary task",
      cwd: dir,
      sessionId: "ses_trunc_v26",
      includeDiff: "none",
      maxOutputChars: 500,
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async () => mockAttempt({ sessionId: "ses_trunc_v26", finalText: longSummary }),
    });
    assert.equal(res.isError, false);
    assert.match(res.text, /- \*\*report_id:\*\* `ses_trunc_v26`/);
    assert.ok(
      res.text.includes('... [truncated ') &&
        res.text.includes('full text: delegate_report(report_id="ses_trunc_v26")]')
    );
    const report = loadReport("ses_trunc_v26", { statePath });
    assert.equal(report, longSummary);
    assert.match(res.text, /AI-Delegator Result \(OK\)/);

    // unit check truncateText marker with report id
    const marker = truncateText("x".repeat(200), 50, { reportId: "ses_x" });
    assert.match(marker, /\.\.\. \[truncated 150 chars - full text: delegate_report\(report_id="ses_x"\)\]$/);

    // Spot-check section appears for edit tasks when changed files have hotspots
    fs.writeFileSync(
      path.join(dir, "auth.js"),
      "const password = login(password); const token = jwt; crypto.createHash('md5'); eval(x); readFile(p); SELECT * FROM users"
    );
    const res2 = await runDelegatedTask({
      message: "Edit auth",
      cwd: dir,
      includeDiff: "none",
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async () => {
        fs.writeFileSync(path.join(dir, "new_auth.js"), "password token hash eval( readFile SELECT ");
        return mockAttempt({ sessionId: "ses_spot_v26", finalText: "Edited new_auth.js" });
      },
    });
    assert.match(res2.text, /### Recommended Strong-Model Spot-Check/);
    assert.match(res2.text, /new_auth\.js - /);
    assert.match(res2.text, /Worker output is NOT verified for completeness/);

    // Explicit formatCompactReport without hotspots omits the section
    const plain = formatCompactReport({
      parsed: mockAttempt().parsed,
      execResult: { code: 0, durationMs: 10, timedOut: false, stderr: "" },
      model: "m/x",
      maxOutputChars: 1000,
      reportId: "r1",
      hotspots: [],
    });
    assert.doesNotMatch(plain.text, /Recommended Strong-Model Spot-Check/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.6 B: detectReviewHotspots categories, path risk bonus, and size skip", () => {
  const dir = makeTempDir("aidel-v26-hot-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "src", "auth.js"),
      "const password = 'x'; token; jwt; crypto.createHash('md5'); eval(code); readFile(x); SELECT * FROM t;"
    );
    fs.writeFileSync(path.join(dir, "money.js"), "const total = price * amount; const charge = fee();");
    fs.writeFileSync(path.join(dir, "plain.js"), "export const x = 1;");
    fs.writeFileSync(path.join(dir, "large.js"), `password ${"x".repeat(520 * 1024)}`);

    const hotspots = detectReviewHotspots(dir, ["src/auth.js", "money.js", "plain.js", "large.js", "missing.js"]);
    assert.equal(hotspots.length, 2);
    const auth = hotspots.find((h) => h.file === "src/auth.js");
    assert.ok(auth);
    assert.deepEqual([...auth.categories].sort(), ["auth", "crypto", "exec", "fs", "sql"]);
    assert.equal(auth.score, auth.categories.length + 1); // high-risk auth path bonus
    const money = hotspots.find((h) => h.file === "money.js");
    assert.ok(money.categories.includes("money"));
    assert.equal(money.score, money.categories.length);
    assert.equal(hotspots[0].file, "src/auth.js");
    assert.equal(detectReviewHotspots(dir, ["plain.js"]).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.6 C: parseCoverageBlock + computeCoverageGaps (files, categories, missing block)", () => {
  const text = [
    "Summary of audit.",
    "COVERAGE:",
    "FILES_READ: src/a.js, src\\b.js",
    "CATEGORY injection: CHECKED - 2",
    "CATEGORY auth-session: CHECKED - none",
  ].join("\n");
  const parsed = parseCoverageBlock(text);
  assert.ok(parsed);
  assert.deepEqual(parsed.filesRead, ["src/a.js", "src\\b.js"]);
  assert.equal(parsed.categories["injection"], "2");
  assert.equal(parsed.categories["auth-session"], "none");
  assert.equal(parseCoverageBlock("no block here"), null);

  const scopeFiles = ["src/a.js", "src/b.js", "src/c.js", "src/d.js"];
  const categories = ["injection", "auth-session", "crypto-secrets"];
  const gaps = computeCoverageGaps({
    coverage: parsed,
    scopeFiles,
    categories,
    readFiles: ["src/c.js", path.join(process.cwd(), "src", "d.js")],
    cwd: process.cwd(),
  });
  assert.equal(gaps.missingBlock, false);
  assert.deepEqual(gaps.missingCategories, ["crypto-secrets"]);
  assert.deepEqual(gaps.filesNotRead, []);
  assert.equal(gaps.filesReadCount, 4);
  assert.equal(gaps.scopeCount, 4);
  assert.equal(gaps.reportedCategories, 2);
  assert.equal(gaps.totalCategories, 3);

  const gaps2 = computeCoverageGaps({
    coverage: parsed,
    scopeFiles: ["src/a.js", "src/b.js", "src/x.js"],
    categories,
    readFiles: [],
  });
  assert.deepEqual(gaps2.filesNotRead, ["src/x.js"]);
  assert.equal(gaps2.filesReadCount, 2);
  assert.equal(gaps2.scopeCount, 3);

  const missing = computeCoverageGaps({
    coverage: null,
    scopeFiles,
    categories,
    readFiles: [],
  });
  assert.equal(missing.missingBlock, true);
  assert.deepEqual(missing.missingCategories, categories);
  assert.equal(missing.reportedCategories, 0);

  // End-to-end coverage alert + line via runDelegatedTask with checklist
  return (async () => {
    const dir = makeTempDir("aidel-v26-cov-");
    const stateDir = makeTempDir("aidel-v26-cov-st-");
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src", "a.js"), "export const a = 1;\n");
      fs.writeFileSync(path.join(dir, "src", "b.js"), "export const b = 2;\n");

      const noBlock = await runDelegatedTask({
        message: "Audit files",
        cwd: dir,
        readOnly: true,
        includeDiff: "none",
        checklist: ["injection"],
        statePath: path.join(stateDir, "rotation-state.json"),
        locksDir: path.join(stateDir, "locks"),
        snapshotsPath: path.join(stateDir, "snaps.json"),
        executor: async (_b, opts) => {
          assert.match(opts.message, /COVERAGE:/);
          return mockAttempt({ sessionId: "ses_cov_missing", finalText: "No coverage block here" });
        },
      });
      assert.match(noBlock.text, /COVERAGE GAP: worker returned no COVERAGE block/);
      assert.match(noBlock.text, /- \*\*coverage:\*\* files 0\/2, categories 0\/1/);

      const partial = await runDelegatedTask({
        message: "Audit files",
        cwd: dir,
        readOnly: true,
        includeDiff: "none",
        checklist: ["injection", "auth-session"],
        statePath: path.join(stateDir, "rotation-state.json"),
        locksDir: path.join(stateDir, "locks"),
        snapshotsPath: path.join(stateDir, "snaps.json"),
        executor: async () =>
          mockAttempt({
            sessionId: "ses_cov_partial",
            finalText: [
              "Findings:",
              "- src/a.js: test issue",
              "COVERAGE:",
              "FILES_READ: src/a.js",
              "CATEGORY injection: CHECKED - 1",
            ].join("\n"),
          }),
      });
      assert.match(partial.text, /COVERAGE GAP: categories not reported: auth-session/);
      assert.match(partial.text, /COVERAGE GAP: 1 files not read: src\/b\.js/);
      assert.match(partial.text, /- \*\*coverage:\*\* files 1\/2, categories 1\/2/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  })();
});

test("v2.6 D/E: mergeFindings overlap/unique and cross_check validation + multi-model run", async () => {
  const merged = mergeFindings([
    {
      model: "opencode/model-a-free",
      text: [
        "- src/auth.js: token check missing in login handler",
        "- src/billing.js: total price rounding bug",
      ].join("\n"),
    },
    {
      model: "opencode/model-b-free",
      text: [
        "1. src/auth.js token check missing in login handler function",
        "- src/utils.js: unused helper",
      ].join("\n"),
    },
  ]);
  const authEntry = merged.find((e) => String(e.file).includes("auth.js"));
  assert.ok(authEntry);
  assert.equal(authEntry.support, 2);
  assert.equal(authEntry.agreed, true);
  const uniqueEntry = merged.find((e) => String(e.file).includes("utils.js"));
  assert.ok(uniqueEntry);
  assert.equal(uniqueEntry.support, 1);
  assert.equal(uniqueEntry.agreed, false);

  // cross_check rejected when read_only false
  const dir = makeTempDir("aidel-v26-cc-");
  const stateDir = makeTempDir("aidel-v26-cc-st-");
  const statePath = path.join(stateDir, "rotation-state.json");
  try {
    const rejected = await runDelegatedTask({
      message: "audit",
      cwd: dir,
      crossCheck: 2,
      readOnly: false,
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async () => mockAttempt(),
    });
    assert.equal(rejected.isError, true);
    assert.match(rejected.text, /requires read_only=true/);

    fs.writeFileSync(path.join(dir, "app.js"), "export const x = 1;\n");
    await withEnv(
      {
        AI_DELEGATOR_FALLBACK_MODELS: "opencode/model-a-free,opencode/model-b-free",
        OPENCODE_FALLBACK_MODELS: undefined,
        AI_DELEGATOR_DEFAULT_MODEL: "",
        OPENCODE_DEFAULT_MODEL: "",
        AI_DELEGATOR_PRIVACY_PROFILE: undefined,
        OPENCODE_PRIVACY_PROFILE: undefined,
      },
      async () => {
        const seenModels = [];
        const seenChecklist = [];
        const cc = await runDelegatedTask({
          message: "Audit auth",
          cwd: dir,
          readOnly: true,
          includeDiff: "none",
          crossCheck: 2,
          checklist: true,
          maxOutputChars: 4000,
          statePath,
          locksDir: path.join(stateDir, "locks"),
          snapshotsPath: path.join(stateDir, "snaps.json"),
          executor: async (_bin, opts) => {
            seenModels.push(opts.model);
            seenChecklist.push(/COVERAGE:/.test(opts.message));
            const isA = opts.model.includes("model-a");
            const sessionId = isA ? "ses_cc_a" : "ses_cc_b";
            const text = isA
              ? [
                  "Findings:",
                  "- src/auth.js: token check missing in login handler",
                  "- src/billing.js: total price rounding bug",
                  "COVERAGE:",
                  "FILES_READ: app.js",
                  "CATEGORY injection: CHECKED - 1",
                ].join("\n")
              : [
                  "Findings:",
                  "- src/auth.js token check missing in login handler function",
                  "- src/utils.js: unused helper",
                  "COVERAGE:",
                  "FILES_READ: app.js",
                  "CATEGORY injection: CHECKED - 2",
                ].join("\n");
            return mockAttempt({
              sessionId,
              finalText: text,
              tokens: isA ? { input: 100, output: 20 } : { input: 200, output: 30 },
            });
          },
        });
        assert.equal(cc.isError, false);
        assert.equal(new Set(seenModels).size, 2);
        assert.deepEqual(seenChecklist, [true, true]);
        assert.match(cc.text, /### Cross-Check \(2 models\)/);
        assert.match(cc.text, /\[2\/2\] src\/auth\.js/);
        assert.match(cc.text, /\[only model-b-free\] \(needs review\) src\/utils\.js/);
        assert.match(cc.text, /agreed \(>=2 models\):\*\* 1/);
        assert.match(cc.text, /unique per model:\*\* model-a-free: 1, model-b-free: 1/);
        assert.match(cc.text, /worker_tokens:\*\* in=300, out=50/);
        assert.ok(cc.reportId);
        const mergedReport = loadReport(cc.reportId, { statePath });
        assert.match(mergedReport, /src\/billing\.js/);
        assert.match(mergedReport, /src\/utils\.js/);
        // Each per-run report was saved
        assert.ok(loadReport("ses_cc_a", { statePath }).includes("src/billing.js"));
        assert.ok(loadReport("ses_cc_b", { statePath }).includes("src/utils.js"));
      }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.6 E: tools/list exposes delegate_report and checklist/cross_check params", async () => {
  const names = TOOLS.map((t) => t.name);
  assert.ok(names.includes("delegate_report"));
  const reportTool = TOOLS.find((t) => t.name === "delegate_report");
  assert.deepEqual(reportTool.inputSchema.required, ["report_id"]);
  assert.ok(reportTool.inputSchema.properties.offset);
  assert.ok(reportTool.inputSchema.properties.max_chars);
  assert.ok(reportTool.inputSchema.properties.grep);
  const taskTool = TOOLS.find((t) => t.name === "delegate_task");
  assert.ok(taskTool.inputSchema.properties.checklist);
  assert.ok(taskTool.inputSchema.properties.cross_check);
  assert.equal(taskTool.inputSchema.properties.timeout_sec.default, 150);
  assert.equal(taskTool.inputSchema.properties.worker_lang.default, "en");
  const contTool = TOOLS.find((t) => t.name === "delegate_continue");
  assert.ok(contTool.inputSchema.properties.checklist);
  assert.ok(contTool.inputSchema.properties.cross_check);
  assert.equal(contTool.inputSchema.properties.timeout_sec.default, 150);
  assert.equal(contTool.inputSchema.properties.worker_lang.default, "en");

  const list = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 5, method: "tools/list", params: {} });
  const rpcNames = list.result.tools.map((t) => t.name);
  assert.ok(rpcNames.includes("delegate_report"));
  assert.ok(rpcNames.includes("delegate_task"));
  const taskSchema = list.result.tools.find((t) => t.name === "delegate_task").inputSchema;
  assert.ok(taskSchema.properties.checklist);
  assert.ok(taskSchema.properties.cross_check);
});

test("v2.6 review hardening: regex precision, markdown COVERAGE, failure reason, cross-check coverage", () => {
  // 1) Regex precision: re.exec() and lowercase `update }` must NOT trigger exec/sql
  const dir = makeTempDir("aidel-v26-prec-");
  try {
    fs.writeFileSync(path.join(dir, "clean.js"), "import { update, insert } from './db.mjs'; const m = /abc/.exec(s);");
    assert.equal(detectReviewHotspots(dir, ["clean.js"]).length, 0);

    fs.writeFileSync(path.join(dir, "real.js"), "import { execFile } from 'node:child_process'; const q = 'SELECT * FROM t';");
    const real = detectReviewHotspots(dir, ["real.js"]);
    assert.equal(real.length, 1);
    assert.deepEqual([...real[0].categories].sort(), ["exec", "sql"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 2) Markdown-formatted COVERAGE block
  const mdCov = parseCoverageBlock([
    "**COVERAGE:**",
    "- **FILES_READ:** `src/a.js`, `src/b.js`",
    "- `CATEGORY` `injection`: CHECKED - 1 finding",
    "- CATEGORY auth-session: CHECKED - none",
  ].join("\n"));
  assert.ok(mdCov);
  assert.deepEqual(mdCov.filesRead, ["src/a.js", "src/b.js"]);
  assert.equal(mdCov.categories.injection, "1 finding");
  assert.equal(mdCov.categories["auth-session"], "none");

  // 3) extractFailureReason picks real error over generic ATTENTION header
  const attention = [
    "## AI-Delegator Result (ATTENTION)",
    "- **status:** backend=`opencode`, exit=1, duration=0.1s",
    "### Stderr",
    "Error: EPERM: operation not permitted, open 'opencode.log'",
  ].join("\n");
  assert.match(extractFailureReason(attention), /EPERM/);
});

test("v2.6 worker_lang: English directive by default, auto opt-out, and non-English token_tip", async () => {
  assert.equal(resolveWorkerLang(null, {}), "en");
  assert.equal(resolveWorkerLang("auto", {}), "auto");
  assert.equal(resolveWorkerLang(null, { AI_DELEGATOR_WORKER_LANG: "auto" }), "auto");
  assert.equal(resolveWorkerLang("en", { AI_DELEGATOR_WORKER_LANG: "auto" }), "en");
  assert.equal(resolveWorkerLang("invalid", {}), "en");
  assert.match(buildEnglishWorkerDirective(), /concise technical English/i);

  assert.equal(hasSignificantNonEnglishText("Fix float drift in src/money.mjs and run tests"), false);
  assert.equal(hasSignificantNonEnglishText('Render button label "Оплата" in checkout.mjs with unit tests'), false);
  assert.equal(hasSignificantNonEnglishText("Исправь все баги в корзине и напиши подробные юнит-тесты для всех модулей"), true);

  const dir = makeTempDir("aidel-v26-lang-");
  const stateDir = makeTempDir("aidel-v26-lang-st-");
  const statePath = path.join(stateDir, "rotation-state.json");
  try {
    let seenEnPrompt = "";
    const rEn = await runDelegatedTask({
      message: "Исправь баги округления в модуле корзины и добавь тесты",
      cwd: dir,
      includeDiff: "none",
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        seenEnPrompt = opts.message;
        return mockAttempt({ sessionId: "ses_lang_en", finalText: "Fixed rounding; 5/5 pass." });
      },
    });
    assert.equal(rEn.isError, false);
    assert.match(seenEnPrompt, /\[WORKER LANGUAGE:/);
    assert.match(rEn.text, /- \*\*token_tip:\*\* Pass `task` in concise English/);

    let seenAutoPrompt = "";
    const rAuto = await runDelegatedTask({
      message: "Исправь баги округления в модуле корзины и добавь тесты",
      cwd: dir,
      workerLang: "auto",
      includeDiff: "none",
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        seenAutoPrompt = opts.message;
        return mockAttempt({ sessionId: "ses_lang_auto", finalText: "Готово." });
      },
    });
    assert.equal(rAuto.isError, false);
    assert.doesNotMatch(seenAutoPrompt, /\[WORKER LANGUAGE:/);
    assert.doesNotMatch(rAuto.text, /\*\*token_tip:\*\*/);

    let seenCleanEnPrompt = "";
    const rClean = await runDelegatedTask({
      message: "Fix rounding in cartService.mjs and add unit tests",
      cwd: dir,
      includeDiff: "none",
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        seenCleanEnPrompt = opts.message;
        return mockAttempt({ sessionId: "ses_lang_clean", finalText: "Fixed; 5/5 pass." });
      },
    });
    assert.match(seenCleanEnPrompt, /\[WORKER LANGUAGE:/);
    assert.doesNotMatch(rClean.text, /\*\*token_tip:\*\*/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.6 token optimizations: minified schemas, minimal toolset, L1 compression, compact status", async () => {
  // 1) Compact, well-documented schema budget (with MCP annotations & per-param descriptions for TDQS) + minimal toolset
  const fullLen = JSON.stringify(TOOLS).length;
  assert.ok(fullLen < 12000, `expected compact annotated TOOLS < 12000 chars, got ${fullLen}`);
  for (const t of TOOLS) {
    assert.ok(t.annotations && typeof t.annotations.readOnlyHint === "boolean", `${t.name} missing annotations`);
    for (const [k, v] of Object.entries(t.inputSchema?.properties || {})) {
      assert.ok(typeof v.description === "string" && v.description.length > 0, `${t.name}.${k} missing description`);
    }
  }
  const minTools = getActiveTools({ AI_DELEGATOR_TOOLSET: "minimal" });
  assert.deepEqual(
    minTools.map((t) => t.name),
    ["delegate_task", "delegate_diff", "delegate_rollback"]
  );
  await withEnv({ AI_DELEGATOR_TOOLSET: "minimal" }, async () => {
    const list = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 91, method: "tools/list", params: {} });
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ["delegate_task", "delegate_diff", "delegate_rollback"]
    );
  });

  // 2) parseOpenCodeJsonOutput tracks postToolText and compressWorkerSummary strips intermediate narration
  const jsonl = [
    JSON.stringify({ type: "text", sessionID: "ses_comp", part: { type: "text", text: "I'll start by inspecting the project." } }),
    JSON.stringify({ type: "tool_use", part: { type: "tool", tool: "read", state: { input: { filePath: "src/a.mjs" } } } }),
    JSON.stringify({ type: "text", part: { type: "text", text: "Now I have the full picture. Fixing the bug." } }),
    JSON.stringify({ type: "tool_use", part: { type: "tool", tool: "edit", state: { input: { filePath: "src/a.mjs" } } } }),
    JSON.stringify({
      type: "text",
      part: {
        type: "text",
        text: "Fixed float drift in `src/money.mjs` using integer cents and verified all 18 tests pass with 0 failures across money, discount, and checkout.",
      },
    }),
  ].join("\n");
  const parsed = parseOpenCodeJsonOutput(jsonl);
  assert.match(parsed.finalText, /I'll start by inspecting/);
  assert.doesNotMatch(parsed.postToolText, /I'll start by inspecting/);
  const l1 = compressWorkerSummary(parsed.finalText, { postToolText: parsed.postToolText });
  assert.doesNotMatch(l1, /I'll start by inspecting/);
  assert.doesNotMatch(l1, /Now I have the full picture/);
  assert.match(l1, /Fixed float drift in `src\/money\.mjs`/);

  // Safety fallback: if post-tool text is tiny ("Done."), do NOT lose pre-tool findings
  const preFindings = "1. [HIGH] SQL injection in userRepo.mjs\n2. [HIGH] Path traversal in fileService.mjs";
  const safeCompressed = compressWorkerSummary(`${preFindings}\n\nDone.`, { postToolText: "Done." });
  assert.match(safeCompressed, /SQL injection/);
  assert.match(safeCompressed, /Path traversal/);

  // 3) Compact delegate_status by default vs verbose: true
  const tmpDir = makeTempDir("aidel-v26-stat-");
  try {
    await withEnv(
      {
        AI_DELEGATOR_ROTATION_STATE_FILE: path.join(tmpDir, "rot.json"),
        AI_DELEGATOR_FALLBACK_MODELS: "opencode/m1-free,opencode/m2-free,opencode/m3-free",
        AI_DELEGATOR_NO_UPDATE_CHECK: "1",
      },
      async () => {
        const compact = await getDelegatorStatus({ verbose: false });
        assert.match(compact.text, /- \*\*model_pool:\*\* 3 eligible \(3 READY, 0 COOLDOWN\)/);
        assert.doesNotMatch(compact.text, /### Model Rotation Pool/);

        const full = await getDelegatorStatus({ verbose: true });
        assert.match(full.text, /### Model Rotation Pool \(3 eligible\)/);
        assert.match(full.text, /1\. `opencode\/m1-free` — \*\*READY\*\*/);
      }
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("v2.6 real-world guardrails: skip CSS/HTML/MD in hotspots and deny worker skill tool by default", () => {
  const dir = makeTempDir("aidel-v26-guard-");
  try {
    fs.writeFileSync(path.join(dir, "styles.css"), ".price, .total { color: red; }\n");
    fs.writeFileSync(path.join(dir, "index.html"), "<div>Total price &amp; password reset</div>\n");
    fs.writeFileSync(path.join(dir, "README.md"), "Handles payment, token, and secret config.\n");
    fs.writeFileSync(path.join(dir, "icon.svg"), "<svg data-price='100'></svg>\n");
    fs.writeFileSync(path.join(dir, "order.mjs"), "export function calcTotal(price) { return price * 1.1; }\n");

    const spots = detectReviewHotspots(dir, [
      "styles.css",
      "index.html",
      "README.md",
      "icon.svg",
      "order.mjs",
    ]);
    assert.deepEqual(
      spots.map((s) => s.file),
      ["order.mjs"]
    );
    assert.deepEqual(spots[0].categories, ["money"]);

    const defCfg = buildRuntimeOpenCodeConfig({ existingConfigContent: "" });
    assert.equal(defCfg.permission.skill, "deny");

    const allowedCfg = buildRuntimeOpenCodeConfig({
      allowWorkerSkills: true,
      existingConfigContent: "",
    });
    assert.equal(allowedCfg.permission.skill, undefined);

    const callerCfg = buildRuntimeOpenCodeConfig({
      existingConfigContent: JSON.stringify({ permission: { skill: "allow" } }),
    });
    assert.equal(callerCfg.permission.skill, "allow");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
