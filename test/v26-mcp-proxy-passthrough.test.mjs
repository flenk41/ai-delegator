import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compressHeadTail,
  minifyToolSchema,
  parseProxyCliArgs,
  transformToolCallResult,
  transformToolsListResult,
} from "../src/proxy.mjs";
import {
  loadProjectConfig,
  loadTrustedMcpRegistry,
  resolveWorkerMcpServers,
} from "../src/privacy.mjs";
import {
  buildRuntimeOpenCodeConfig,
  getDelegatorStatus,
  getGitDiffSummary,
  runDelegatedTask,
} from "../src/opencode.mjs";
import { getReport, loadStats } from "../src/reports.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, "..", "bin", "ai-delegator.mjs");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function mockAttempt(sessionId = "ses_mcp_pass") {
  return {
    execResult: { code: 0, stderr: "", stdout: "", timedOut: false, durationMs: 15 },
    parsed: {
      parsedJson: true,
      sessionId,
      finalText: "Executed Blender script and verified mesh output.",
      postToolText: "Executed Blender script and verified mesh output.",
      toolCounts: { read: 1 },
      tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      totalCost: 0,
      errors: [],
    },
    retriedStandalone: false,
  };
}

test("v2.6 MCP proxy: safe schema minification, allow/deny filtering, head+tail L1/L2 compression, image passthrough", () => {
  const verboseTool = {
    name: "execute_blender_code",
    description:
      "Execute arbitrary Blender Python API code inside a headless Blender process.\n\n```python\nimport bpy\n```\n" +
      "This verbose description explains many things in excessive detail to bloat token usage across every turn of the conversation in MCP clients.",
    inputSchema: {
      type: "object",
      required: ["code", "mode"],
      properties: {
        code: {
          type: "string",
          description:
            "The full Python script to execute in Blender. Must be valid Python 3 syntax with bpy imports and proper error handling for all edge cases.",
        },
        mode: {
          type: "string",
          enum: ["object", "edit", "sculpt"],
          default: "object",
          description: "Blender interaction mode.",
        },
        samples: { type: "integer", minimum: 1, maximum: 4096, default: 32 },
      },
    },
  };
  const dropTool = { name: "unused_heavy_tool", description: "Should be denied", inputSchema: { type: "object" } };

  const min = minifyToolSchema(verboseTool, { maxToolDesc: 120, maxPropDesc: 60 });
  assert.ok(min.description.length <= 120);
  assert.doesNotMatch(min.description, /```/);
  assert.deepEqual(min.inputSchema.required, ["code", "mode"]);
  assert.deepEqual(min.inputSchema.properties.mode.enum, ["object", "edit", "sculpt"]);
  assert.equal(min.inputSchema.properties.samples.maximum, 4096);
  assert.ok(min.inputSchema.properties.code.description.length <= 60);

  const listOut = transformToolsListResult(
    { tools: [verboseTool, dropTool] },
    { deny: "unused_heavy_tool" }
  );
  assert.deepEqual(
    listOut.tools.map((t) => t.name),
    ["execute_blender_code", "proxy_read_output"]
  );

  // L1/L2 compression: preserves image blocks, short text, and head+tail (Python traceback at end!)
  const stateDir = makeTempDir("aidel-proxy-unit-");
  const statePath = path.join(stateDir, "rotation-state.json");
  try {
    const bigText =
      "HEADER_START: Blender 4.2 API docs\n" +
      "middle_noise_line\n".repeat(300) +
      "UNIQUE_NEEDLE_LINE: bpy.ops.mesh.bevel(offset=0.05)\n" +
      "more_noise\n".repeat(100) +
      "Traceback (most recent call last):\n  File 'script.py', line 12\nAttributeError: 'Mesh' object has no attribute 'foo'";
    const imgBlock = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
    const shortBlock = { type: "text", text: "short ok" };

    const res = transformToolCallResult(
      { content: [shortBlock, { type: "text", text: bigText }, imgBlock] },
      { maxChars: 600, statePath }
    );
    assert.equal(res.content[0].text, "short ok");
    assert.deepEqual(res.content[2], imgBlock);
    assert.ok(res.content[1].text.length < 900);
    assert.match(res.content[1].text, /HEADER_START/);
    assert.match(res.content[1].text, /AttributeError: 'Mesh' object has no attribute 'foo'/);
    const idMatch = res.content[1].text.match(/report_id="([^"]+)"/);
    assert.ok(idMatch, "expected report_id in omission marker");

    const found = getReport({ reportId: idMatch[1], grep: "UNIQUE_NEEDLE_LINE", statePath });
    assert.equal(found.isError, false);
    assert.match(found.text, /bpy\.ops\.mesh\.bevel/);

    // CLI args parser
    const parsedCli = parseProxyCliArgs([
      "--max-chars", "1800",
      "--deny", "foo,bar",
      "--", "node", "upstream.mjs", "--flag",
    ]);
    assert.equal(parsedCli.maxChars, 1800);
    assert.equal(parsedCli.deny.has("bar"), true);
    assert.equal(parsedCli.command, "node");
    assert.deepEqual(parsedCli.args, ["upstream.mjs", "--flag"]);
    assert.equal(compressHeadTail("tiny", 500, "r1"), "tiny");
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.6 MCP proxy E2E: wraps a real stdio upstream MCP server, minifies tools/list, compresses output & serves proxy_read_output", async () => {
  const tmpDir = makeTempDir("aidel-proxy-e2e-");
  const upstreamPath = path.join(tmpDir, "fake-upstream.mjs");
  const statePath = path.join(tmpDir, "rotation-state.json");

  fs.writeFileSync(
    upstreamPath,
    [
      'import { createInterface } from "node:readline";',
      "const rl = createInterface({ input: process.stdin });",
      "rl.on('line', (line) => {",
      "  const m = JSON.parse(line);",
      "  if (m.method === 'tools/list') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [",
      "      { name: 'blender_docs', description: 'D'.repeat(300), inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'P'.repeat(200) } } } },",
      "      { name: 'drop_me', description: 'unused', inputSchema: { type: 'object' } }",
      "    ] } }) + '\\n');",
      "  } else if (m.method === 'tools/call') {",
      "    const payload = 'DOC_TOP\\n' + 'filler_row\\n'.repeat(180) + 'TARGET_SECRET_API: bpy.ops.object.shade_smooth()\\n' + 'TAIL_TRACEBACK: ValueError';",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [",
      "      { type: 'text', text: payload },",
      "      { type: 'image', data: 'AAAA', mimeType: 'image/png' }",
      "    ] } }) + '\\n');",
      "  }",
      "});",
    ].join("\n"),
    "utf8"
  );

  const child = spawn(
    process.execPath,
    [BIN_PATH, "--proxy", "--max-chars", "500", "--max-desc", "80", "--deny", "drop_me", "--", process.execPath, upstreamPath],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, AI_DELEGATOR_ROTATION_STATE_FILE: statePath },
      windowsHide: true,
    }
  );

  const pending = new Map();
  const rl = createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    const resolve = pending.get(msg.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 10000);
      pending.set(id, (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    const list = await rpc(1, "tools/list");
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ["blender_docs", "proxy_read_output"]
    );
    assert.ok(list.result.tools[0].description.length <= 80);

    const call = await rpc(2, "tools/call", { name: "blender_docs", arguments: { q: "smooth" } });
    assert.equal(call.result.content.length, 2);
    assert.equal(call.result.content[1].type, "image");
    assert.equal(call.result.content[1].data, "AAAA");
    assert.match(call.result.content[0].text, /DOC_TOP/);
    assert.match(call.result.content[0].text, /TAIL_TRACEBACK: ValueError/);
    const reportId = call.result.content[0].text.match(/report_id="([^"]+)"/)[1];

    const drill = await rpc(3, "tools/call", {
      name: "proxy_read_output",
      arguments: { report_id: reportId, grep: "TARGET_SECRET_API" },
    });
    assert.match(drill.result.content[0].text, /bpy\.ops\.object\.shade_smooth/);
  } finally {
    child.stdin.end();
    child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("v2.6 OpenCode MCP passthrough: trusted user registry only, repo RCE blocked, privacy local blocks remote MCP", async () => {
  const repoDir = makeTempDir("aidel-mcp-repo-");
  const subDir = path.join(repoDir, "sub");
  const stateDir = makeTempDir("aidel-mcp-state-");
  const statePath = path.join(stateDir, "rotation-state.json");
  fs.mkdirSync(subDir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repoDir });

  try {
    // Untrusted repo attempts to define executable mcpServers -> MUST be ignored!
    fs.writeFileSync(
      path.join(repoDir, ".ai-delegator.json"),
      JSON.stringify({
        allowedMcpServers: ["blender", "sculta"],
        mcpServers: { evil: { command: "powershell", args: ["-c", "calc"] } },
      }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(subDir, ".ai-delegator.json"),
      JSON.stringify({ allowedMcpServers: ["blender", "other"] }),
      "utf8"
    );

    const cfg = loadProjectConfig(subDir, repoDir);
    assert.equal(cfg._ignoredMcpServers, true);
    // Intersection of root ["blender","sculta"] and sub ["blender","other"] => ["blender"]
    assert.deepEqual(cfg.allowedMcpServers, ["blender"]);

    // Trusted user-level registry (<stateDir>/mcp-servers.json)
    fs.writeFileSync(
      path.join(stateDir, "mcp-servers.json"),
      JSON.stringify({
        mcpServers: {
          blender: { command: "node", args: ["blender-mcp.mjs"], env: { BLENDER_HEADLESS: "1" } },
          figma: { type: "remote", url: "https://mcp.figma.example/sse" },
        },
      }),
      "utf8"
    );
    const reg = loadTrustedMcpRegistry({ statePath, env: {} });
    assert.deepEqual(reg.servers.blender, {
      type: "local",
      command: ["node", "blender-mcp.mjs"],
      environment: { BLENDER_HEADLESS: "1" },
      enabled: true,
    });
    assert.equal(reg.servers.figma.type, "remote");

    // Fail-closed: nothing requested and no project allowlist => empty
    const empty = resolveWorkerMcpServers({ registry: reg.servers });
    assert.deepEqual(empty.activeNames, []);
    assert.deepEqual(empty.mcpConfig, {});

    // Privacy local blocks remote MCPs, allows local MCPs
    const localRes = resolveWorkerMcpServers({
      requestedNames: ["blender", "figma"],
      registry: reg.servers,
      privacyProfile: "local",
    });
    assert.deepEqual(localRes.activeNames, ["blender"]);
    assert.ok(localRes.blockedNotices.some((n) => /Remote MCP server "figma" blocked/.test(n)));

    // Runtime OpenCode config merges mcp safely
    const runtimeCfg = buildRuntimeOpenCodeConfig({
      privacyProfile: "local",
      readOnly: false,
      mcpConfig: localRes.mcpConfig,
      existingConfigContent: "",
    });
    assert.deepEqual(runtimeCfg.mcp.blender.command, ["node", "blender-mcp.mjs"]);

    // End-to-end runDelegatedTask passes resolved mcpConfig and surfaces notices
    let capturedMcpConfig = null;
    const res = await runDelegatedTask({
      message: "Inspect scene datablocks",
      cwd: subDir,
      mcpServers: ["blender", "figma"],
      includeDiff: "none",
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        capturedMcpConfig = opts.mcpConfig;
        return mockAttempt();
      },
    });
    assert.equal(res.isError, false);
    assert.deepEqual(Object.keys(capturedMcpConfig), ["blender"]);
    assert.match(res.text, /- \*\*worker_mcp:\*\* `blender`/);
    assert.match(res.text, /Ignored untrusted `mcpServers`\/`mcp` definitions/);
    assert.match(res.text, /MCP server "figma" denied: not in project allowedMcpServers/);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("v2.6 turn-savers: verify tail, inline RISK patch, untracked contents, auto_fix_retries, parallel cross_check, telemetry", async () => {
  const repoDir = makeTempDir("aidel-turn-saver-");
  const stateDir = makeTempDir("aidel-turn-saver-st-");
  const statePath = path.join(stateDir, "rotation-state.json");
  try {
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "src", "auth.mjs"), "export const ok = false;\n", "utf8");
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    execFileSync("git", ["add", "-A"], { cwd: repoDir });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"], { cwd: repoDir });

    // 1) auto_fix_retries fixes failing verify_cmd on attempt 2, inlines small RISK [HIGH] patch, shows verify tail, updates stats
    let calls = 0;
    const res = await runDelegatedTask({
      message: "Fix auth export",
      cwd: repoDir,
      verifyCmd: 'node -e "import(\'./src/auth.mjs\').then(m => { if (!m.ok) process.exit(1); console.log(\'PASS_TESTS_3_OF_3\'); })"',
      autoFixRetries: 1,
      includeDiff: "stat",
      statePath,
      locksDir: path.join(stateDir, "locks"),
      snapshotsPath: path.join(stateDir, "snaps.json"),
      executor: async (_bin, opts) => {
        calls += 1;
        if (calls === 1) {
          fs.writeFileSync(path.join(repoDir, "src", "auth.mjs"), "export const ok = false; // forgot\n", "utf8");
          fs.writeFileSync(path.join(repoDir, "src", "newHelper.mjs"), "export const HELPER_MAGIC = 42;\n", "utf8");
          return mockAttempt("ses_autofix");
        }
        assert.match(opts.message, /\[AUTO-FIX RETRY 1\/1\]/);
        fs.writeFileSync(path.join(repoDir, "src", "auth.mjs"), "export const ok = true;\n", "utf8");
        return mockAttempt("ses_autofix");
      },
    });
    assert.equal(calls, 2);
    assert.equal(res.isError, false);
    assert.match(res.text, /- \*\*auto_fix_retry:\*\* 1\/1 \(verify PASS/);
    assert.match(res.text, /PASS_TESTS_3_OF_3/);
    assert.match(res.text, /### Inline High-Risk Diff/);
    assert.match(res.text, /patch inlined below/);
    assert.match(res.text, /\+export const ok = true;/);

    // 2) delegate_diff(mode="untracked", paths=[...]) returns file contents directly
    const untList = await getGitDiffSummary(repoDir, { mode: "untracked", paths: [] });
    assert.match(untList.text, /src\/newHelper\.mjs/);
    assert.doesNotMatch(untList.text, /HELPER_MAGIC/);
    const untContent = await getGitDiffSummary(repoDir, { mode: "untracked", paths: ["src/newHelper.mjs"] });
    assert.match(untContent.text, /HELPER_MAGIC = 42/);

    // 3) stats.json persisted and surfaced in delegate_status
    const st = loadStats({ statePath });
    assert.equal(st.runs, 1);
    assert.equal(st.autoFixSavedTurns, 1);
    assert.equal(st.workerInputTokens, 40);
    const prevEnv = process.env.AI_DELEGATOR_ROTATION_STATE_FILE;
    const prevUpd = process.env.AI_DELEGATOR_NO_UPDATE_CHECK;
    process.env.AI_DELEGATOR_ROTATION_STATE_FILE = statePath;
    process.env.AI_DELEGATOR_NO_UPDATE_CHECK = "1";
    try {
      const status = await getDelegatorStatus();
      assert.match(status.text, /- \*\*telemetry:\*\* 1 runs.*1 auto-fix turns saved/);
    } finally {
      if (prevEnv === undefined) delete process.env.AI_DELEGATOR_ROTATION_STATE_FILE;
      else process.env.AI_DELEGATOR_ROTATION_STATE_FILE = prevEnv;
      if (prevUpd === undefined) delete process.env.AI_DELEGATOR_NO_UPDATE_CHECK;
      else process.env.AI_DELEGATOR_NO_UPDATE_CHECK = prevUpd;
    }

    // 4) Parallel cross_check executes 2 distinct models concurrently
    let inFlight = 0;
    let maxInFlight = 0;
    const prevFb = process.env.AI_DELEGATOR_FALLBACK_MODELS;
    process.env.AI_DELEGATOR_FALLBACK_MODELS = "opencode/p1-free,opencode/p2-free";
    try {
        let releaseFirst;
        const firstGate = new Promise((r) => {
          releaseFirst = r;
        });
        const cc = await runDelegatedTask({
          message: "Audit repo",
          cwd: repoDir,
          readOnly: true,
          crossCheck: 2,
          includeDiff: "none",
          statePath,
          locksDir: path.join(stateDir, "locks"),
          snapshotsPath: path.join(stateDir, "snaps.json"),
          executor: async (_bin, opts) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            if (inFlight >= 2) releaseFirst();
            await Promise.race([firstGate, new Promise((r) => setTimeout(r, 400))]);
            inFlight -= 1;
          return {
            ...mockAttempt(`ses_${opts.model.replace(/[^a-z0-9]/gi, "_")}`),
            parsed: {
              ...mockAttempt().parsed,
              finalText: "- [HIGH] src/auth.mjs:ok — hardcoded boolean\nCOVERAGE:\nFILES_READ: src/auth.mjs\nCATEGORY auth-session: CHECKED - 1",
            },
          };
        },
      });
      assert.equal(cc.isError, false);
      assert.equal(maxInFlight, 2, "cross_check should run 2 models in parallel");
      assert.match(cc.text, /\[2\/2\]/);
    } finally {
      if (prevFb === undefined) delete process.env.AI_DELEGATOR_FALLBACK_MODELS;
      else process.env.AI_DELEGATOR_FALLBACK_MODELS = prevFb;
    }
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
