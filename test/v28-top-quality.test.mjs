import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  applyMcpProxyWrapToClients,
  parseArgs,
  unwrapMcpServersInConfig,
  WORKER_PRESETS,
  wrapMcpServersInConfig,
} from "../bin/install.mjs";
import { handleJsonRpcMessage, PROMPTS, TOOLS } from "../src/mcp.mjs";
import { resolveSafeTimeoutSec, runDelegatedTask } from "../src/opencode.mjs";
import { compactCliOutput, runAutoSyntaxCheck } from "../src/review.mjs";
import {
  extractProviderPrefix,
  isProviderWideQuotaError,
  resetRotationCooldowns,
} from "../src/rotation.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function mockOk(sessionId = "ses_v28", text = "Done.") {
  return {
    execResult: { code: 0, stderr: "", stdout: "", timedOut: false, stalled: false, durationMs: 80 },
    parsed: {
      parsedJson: true,
      sessionId,
      finalText: text,
      postToolText: text,
      toolCounts: { write: 1 },
      readFiles: [],
      tokens: { input: 100, output: 40, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      totalCost: 0,
      errors: [],
    },
    retriedStandalone: false,
  };
}

test("v2.8 Zero-Loss Mode: --wrap-mcp / --unwrap-mcp round-trip and mini-RTK CLI output compaction", () => {
  const original = {
    mcpServers: {
      "ai-delegator": { command: "node", args: ["C:/ai-delegator/bin/ai-delegator.mjs"] },
      blender: {
        command: "D:/MCP/blender/python.exe",
        args: ["-I", "D:/MCP/blender_offline.py"],
        env: { BLENDER_PATH: "D:/Blender/blender.exe" },
      },
      remoteApi: { url: "https://mcp.example.com/sse" },
    },
  };

  const w1 = wrapMcpServersInConfig(original, {
    targets: ["all"],
    serverEntry: "C:/AI-Delegator/bin/ai-delegator.mjs",
    maxChars: 2400,
  });
  assert.deepEqual(w1.wrapped, ["blender"]);
  assert.equal(w1.config.mcpServers["ai-delegator"].command, "node");
  assert.equal(w1.config.mcpServers.remoteApi.url, "https://mcp.example.com/sse");
  assert.equal(w1.config.mcpServers.blender.command, "node");
  assert.deepEqual(w1.config.mcpServers.blender.args, [
    "C:/AI-Delegator/bin/ai-delegator.mjs",
    "--proxy",
    "--max-chars",
    "2400",
    "--",
    "D:/MCP/blender/python.exe",
    "-I",
    "D:/MCP/blender_offline.py",
  ]);
  assert.deepEqual(w1.config.mcpServers.blender.env, { BLENDER_PATH: "D:/Blender/blender.exe" });

  // Idempotent: second wrap skips already-wrapped server
  const w2 = wrapMcpServersInConfig(w1.config, { targets: ["all"] });
  assert.deepEqual(w2.wrapped, []);
  assert.ok(w2.skipped.some((s) => s.name === "blender" && s.reason === "already-wrapped"));

  // Clean lossless unwrap restores exact original command/args/env
  const u1 = unwrapMcpServersInConfig(w1.config, { targets: ["blender"] });
  assert.deepEqual(u1.unwrapped, ["blender"]);
  assert.deepEqual(u1.config, original);

  // Disk applyMcpProxyWrapToClients works on explicit --config file
  const dir = makeTempDir("aidel-v28-wrap-");
  try {
    const cfgPath = path.join(dir, "mcp_config.json");
    fs.writeFileSync(cfgPath, JSON.stringify(original, null, 2));
    const rWrap = applyMcpProxyWrapToClients({ mode: "wrap", targets: ["blender"], configPath: cfgPath });
    assert.deepEqual(rWrap[0].changed, ["blender"]);
    const onDisk = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    assert.ok(onDisk.mcpServers.blender.args.includes("--proxy"));
    const rUnwrap = applyMcpProxyWrapToClients({ mode: "unwrap", targets: ["all"], configPath: cfgPath });
    assert.deepEqual(rUnwrap[0].changed, ["blender"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath, "utf8")), original);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Mini-RTK CLI output compaction strips noise while keeping failures and summary
  const noisyFail = [
    "warning: in the working copy of 'a.js', LF will be replaced by CRLF",
    "✔ test 1 passed (2ms)",
    "✔ test 2 passed (1ms)",
    "✔ test 3 passed (1ms)",
    "✖ failing test: checkout total",
    "  AssertionError: expected 100 to equal 99",
    "ℹ tests 4",
    "ℹ pass 3",
    "ℹ fail 1",
  ].join("\n");
  const compFail = compactCliOutput(noisyFail, { passed: false, maxChars: 1200 });
  assert.match(compFail, /compacted 4 passing\/noise/);
  assert.match(compFail, /AssertionError: expected 100 to equal 99/);
  assert.match(compFail, /ℹ fail 1/);
  assert.doesNotMatch(compFail, /✔ test 1 passed/);

  const compPass = compactCliOutput("✔ a\n✔ b\nℹ tests 12\nℹ pass 12\nℹ fail 0", { passed: true });
  assert.match(compPass, /ℹ pass 12/);
  assert.doesNotMatch(compPass, /✔ a/);
});

test("v2.8 Provider Circuit-Breaker trips after 2 provider-wide quota hits, fails over to other provider, and fast-fails next call", async () => {
  assert.equal(extractProviderPrefix("opencode/big-pickle"), "opencode");
  assert.equal(extractProviderPrefix("deepseek/deepseek-chat"), "deepseek");
  assert.equal(isProviderWideQuotaError("Free usage limit reached. Connect a provider or subscribe."), true);
  assert.equal(isProviderWideQuotaError("HTTP 429 Too Many Requests"), false);

  const dir = makeTempDir("aidel-v28-cb-");
  const stateDir = makeTempDir("aidel-v28-cb-st-");
  const statePath = path.join(stateDir, "rot.json");
  const prevFb = process.env.AI_DELEGATOR_FALLBACK_MODELS;
  process.env.AI_DELEGATOR_FALLBACK_MODELS =
    "opencode/m1-free,opencode/m2-free,opencode/m3-free,opencode/m4-free,deepseek/deepseek-chat";

  try {
    // 1) m1 & m2 hit provider-wide quota -> opencode circuit trips -> skips m3 & m4 -> succeeds on deepseek!
    const tried1 = [];
    const r1 = await runDelegatedTask({
      message: "Test multi-provider failover",
      cwd: dir,
      includeDiff: "none",
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        tried1.push(opts.model);
        if (opts.model.startsWith("opencode/")) {
          return {
            execResult: { code: 1, stderr: "Free usage limit reached. Connect a provider.", stdout: "", timedOut: false, stalled: false, durationMs: 30 },
            parsed: { parsedJson: false, sessionId: null, finalText: "", postToolText: "", toolCounts: {}, readFiles: [], tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: ["Free usage limit reached. Connect a provider."] },
            retriedStandalone: false,
          };
        }
        return mockOk("ses_ds", "DeepSeek completed cleanly.");
      },
    });
    assert.equal(r1.isError, false);
    assert.deepEqual(tried1, ["opencode/m1-free", "opencode/m2-free", "deepseek/deepseek-chat"]);
    assert.match(r1.text, /tripped `opencode` circuit/);

    // 2) Pool with ONLY opencode/* models trips after 2 attempts and fast-fails subsequent call with 0 executor calls!
    resetRotationCooldowns(statePath);
    process.env.AI_DELEGATOR_FALLBACK_MODELS = "opencode/a-free,opencode/b-free,opencode/c-free,opencode/d-free";
    const tried2 = [];
    const r2 = await runDelegatedTask({
      message: "Trip opencode circuit",
      cwd: dir,
      includeDiff: "none",
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        tried2.push(opts.model);
        return {
          execResult: { code: 1, stderr: "Free usage limit reached. Subscribe to OpenCode Go.", stdout: "", timedOut: false, stalled: false, durationMs: 25 },
          parsed: { parsedJson: false, sessionId: null, finalText: "", postToolText: "", toolCounts: {}, readFiles: [], tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, totalCost: 0, errors: ["Free usage limit reached."] },
          retriedStandalone: false,
        };
      },
    });
    assert.equal(r2.isError, true);
    assert.deepEqual(tried2, ["opencode/a-free", "opencode/b-free"]);
    assert.match(r2.text, /PROVIDER_CIRCUIT_OPEN/);
    assert.match(r2.text, /skipped 2 via provider circuit-breaker/);

    // Next call must fast-fail with ZERO executor invocations!
    let nextCalls = 0;
    const r3 = await runDelegatedTask({
      message: "Fast fail check",
      cwd: dir,
      includeDiff: "none",
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async () => {
        nextCalls += 1;
        return mockOk();
      },
    });
    assert.equal(r3.isError, true);
    assert.equal(nextCalls, 0);
    assert.match(r3.text, /PROVIDER_CIRCUIT_OPEN/);
    assert.match(r3.text, /provider_circuit_open:.*`opencode`/);
  } finally {
    if (prevFb === undefined) delete process.env.AI_DELEGATOR_FALLBACK_MODELS;
    else process.env.AI_DELEGATOR_FALLBACK_MODELS = prevFb;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.8 Safe MCP timeout clamp, automatic JS/JSON syntax gate, auto-fix repair & escalation", async () => {
  assert.deepEqual(resolveSafeTimeoutSec(180, {}), { effectiveSec: 150, clamped: true, requestedSec: 180 });
  assert.deepEqual(resolveSafeTimeoutSec(120, {}), { effectiveSec: 120, clamped: false, requestedSec: 120 });
  assert.deepEqual(
    resolveSafeTimeoutSec(300, { AI_DELEGATOR_MAX_MCP_TIMEOUT_SEC: "0" }),
    { effectiveSec: 300, clamped: false, requestedSec: 300 }
  );

  const dir = makeTempDir("aidel-v28-syn-");
  const stateDir = makeTempDir("aidel-v28-syn-st-");
  try {
    // Direct unit check on runAutoSyntaxCheck
    fs.writeFileSync(path.join(dir, "bad.mjs"), "export function x( { return 1; }\n");
    fs.writeFileSync(path.join(dir, "bad.json"), "{ invalid json");
    fs.writeFileSync(path.join(dir, "good.mjs"), "export const ok = 42;\n");
    const synAlerts = runAutoSyntaxCheck(dir, ["bad.mjs", "bad.json", "good.mjs"]);
    assert.equal(synAlerts.length, 2);
    assert.ok(synAlerts.some((a) => a.file === "bad.mjs" && /JS syntax error/.test(a.message)));
    assert.ok(synAlerts.some((a) => a.file === "bad.json" && /Invalid JSON/.test(a.message)));

    // Clean workspace for end-to-end auto-fix & escalation tests
    fs.rmSync(path.join(dir, "bad.mjs"));
    fs.rmSync(path.join(dir, "bad.json"));

    // 1) Worker writes broken syntax with timeoutSec=180 -> clamped to 150s + auto-fixed on retry -> PASS!
    let calls1 = 0;
    let seenTimeout = null;
    const repaired = await runDelegatedTask({
      message: "Write helper",
      cwd: dir,
      timeoutSec: 180,
      includeDiff: "none",
      autoFixRetries: 1,
      statePath: path.join(stateDir, "rot1.json"),
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps1.json"),
      executor: async (_bin, _opts, _cwd, tSec) => {
        calls1 += 1;
        if (calls1 === 1) {
          seenTimeout = tSec;
          fs.writeFileSync(path.join(dir, "broken.mjs"), "const a = ;\n");
          return mockOk("ses_syn1", "Wrote broken.mjs.");
        }
        fs.writeFileSync(path.join(dir, "broken.mjs"), "export const a = 1;\n");
        return mockOk("ses_syn1", "Fixed syntax.");
      },
    });
    assert.equal(seenTimeout, 150);
    assert.equal(calls1, 2);
    assert.match(repaired.text, /TIMEOUT_CLAMPED/);
    assert.match(repaired.text, /UI gate PASS/);
    assert.doesNotMatch(repaired.text, /SYNTAX \[HIGH\]/);
    assert.doesNotMatch(repaired.text, /ESCALATE:/);

    // 2) Worker STILL leaves broken syntax after retry -> emits ESCALATE!
    const dir2 = makeTempDir("aidel-v28-esc-");
    try {
      let calls2 = 0;
      const escalated = await runDelegatedTask({
        message: "Stuck worker",
        cwd: dir2,
        includeDiff: "none",
        autoFixRetries: 1,
        statePath: path.join(stateDir, "rot2.json"),
        locksDir: path.join(stateDir, "locks"),
        snapshotsPath: path.join(stateDir, "snaps2.json"),
        executor: async () => {
          calls2 += 1;
          fs.writeFileSync(path.join(dir2, "still_bad.mjs"), "function oops( {\n");
          return mockOk("ses_esc", "Tried again.");
        },
      });
      assert.equal(calls2, 2);
      assert.match(escalated.text, /SYNTAX \[HIGH\]/);
      assert.match(escalated.text, /ESCALATE: Worker still failed after auto-fix retry/);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.8 Worker presets (--preset budget-pro / local) and Independent Critic Mode (ai-critic prompt)", async () => {
  const bp = parseArgs(["--preset", "budget-pro"]);
  assert.equal(bp.privacyProfile, "private");
  assert.deepEqual(bp.fallbackModels, WORKER_PRESETS["budget-pro"].fallbackModels);
  assert.ok(bp.fallbackModels.includes("deepseek/deepseek-chat"));

  const loc = parseArgs(["--preset", "local"]);
  assert.equal(loc.privacyProfile, "local");
  assert.ok(loc.fallbackModels.some((m) => m.startsWith("ollama/")));

  const wrapOnly = parseArgs(["--wrap-mcp", "blender,github", "--proxy-max-chars", "2200"]);
  assert.equal(wrapOnly.wrapMcp, "blender,github");
  assert.equal(wrapOnly.proxyMaxChars, 2200);
  assert.deepEqual(wrapOnly.targets, []);

  // MCP prompts/list exposes ai-critic without bloating TOOLS schema
  assert.ok(JSON.stringify(TOOLS).length < 12000);
  assert.ok(PROMPTS.some((p) => p.name === "ai-critic"));
  const critic = await handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 42,
    method: "prompts/get",
    params: { name: "ai-critic", arguments: { scope: "src/auth.mjs" } },
  });
  assert.match(critic.result.messages[0].content.text, /cross_check=2/);
  assert.match(critic.result.messages[0].content.text, /src\/auth\.mjs/);
});
