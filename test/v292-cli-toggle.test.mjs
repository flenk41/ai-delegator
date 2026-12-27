import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { handleJsonRpcMessage } from "../src/mcp.mjs";
import { runDelegatedTask } from "../src/opencode.mjs";
import {
  getDelegatorToggle,
  setDelegatorToggle,
  toggleDelegator,
} from "../src/toggle.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const BIN_PATH = path.join(ROOT_DIR, "bin", "ai-delegator.mjs");

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("v2.9.2 CLI toggle: on/off/toggle/status/--json/--version/invalid & BOM/corrupt recovery", () => {
  const tmp = mkTmpDir("aidel-toggle-cli-");
  const toggleFile = path.join(tmp, "toggle.json");
  const env = { ...process.env, AI_DELEGATOR_TOGGLE_FILE: toggleFile };
  delete env.AI_DELEGATOR_ENABLED;

  try {
    // 1. Default status is ON
    const s0 = spawnSync(process.execPath, [BIN_PATH, "status", "--json"], { env, encoding: "utf8" });
    assert.equal(s0.status, 0);
    const j0 = JSON.parse(s0.stdout.trim());
    assert.equal(j0.enabled, true);
    assert.equal(j0.source, "default");

    // 2. Turn OFF with custom reason
    const offRes = spawnSync(process.execPath, [BIN_PATH, "off", "testing", "direct", "mode", "--json"], {
      env,
      encoding: "utf8",
    });
    assert.equal(offRes.status, 0);
    const jOff = JSON.parse(offRes.stdout.trim());
    assert.equal(jOff.enabled, false);
    assert.equal(jOff.reason, "testing direct mode");
    assert.equal(fs.existsSync(toggleFile), true);

    // 3. Toggle flips OFF -> ON
    const tog1 = spawnSync(process.execPath, [BIN_PATH, "toggle", "--json"], { env, encoding: "utf8" });
    assert.equal(tog1.status, 0);
    assert.equal(JSON.parse(tog1.stdout.trim()).enabled, true);

    // 4. Toggle flips ON -> OFF
    const tog2 = spawnSync(process.execPath, [BIN_PATH, "toggle", "--json"], { env, encoding: "utf8" });
    assert.equal(tog2.status, 0);
    assert.equal(JSON.parse(tog2.stdout.trim()).enabled, false);

    // 5. Turn ON explicitly
    const onRes = spawnSync(process.execPath, [BIN_PATH, "on"], { env, encoding: "utf8" });
    assert.equal(onRes.status, 0);
    assert.match(onRes.stdout, /\[AI-Delegator\] ON \(active\)/);

    // 6. --version and unknown command
    const ver = spawnSync(process.execPath, [BIN_PATH, "--version"], { env, encoding: "utf8" });
    assert.equal(ver.status, 0);
    assert.match(ver.stdout, /ai-delegator v2\.9\.2/);

    const bad = spawnSync(process.execPath, [BIN_PATH, "nonsense-cmd"], { env, encoding: "utf8" });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /Unknown ai-delegator command/);

    // 7. Corrupted JSON & UTF-8 BOM resilience
    fs.writeFileSync(toggleFile, "{broken json", "utf8");
    assert.equal(getDelegatorToggle({ env }).enabled, true);

    fs.writeFileSync(toggleFile, `\uFEFF{"enabled": false, "reason": "bom-test"}\n`, "utf8");
    const bomState = getDelegatorToggle({ env });
    assert.equal(bomState.enabled, false);
    assert.equal(bomState.reason, "bom-test");

    // 8. Env override beats file state
    const envOn = getDelegatorToggle({ env: { ...env, AI_DELEGATOR_ENABLED: "1" } });
    assert.equal(envOn.enabled, true);
    assert.equal(envOn.source, "env:AI_DELEGATOR_ENABLED");

    setDelegatorToggle(true, { env });
    const envOff = getDelegatorToggle({ env: { ...env, AI_DELEGATOR_ENABLED: "0" } });
    assert.equal(envOff.enabled, false);
    assert.equal(envOff.source, "env:AI_DELEGATOR_ENABLED");

    // 9. Unit toggleDelegator helper
    const flipped = toggleDelegator({ env });
    assert.equal(flipped.enabled, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v2.9.2 MCP live toggle: OFF short-circuits runDelegatedTask with 0 spawns and delegate_status toggles ON/OFF", async () => {
  const tmp = mkTmpDir("aidel-toggle-mcp-");
  const statePath = path.join(tmp, "rotation-state.json");
  const prevToggleEnv = process.env.AI_DELEGATOR_TOGGLE_FILE;
  const prevEnabledEnv = process.env.AI_DELEGATOR_ENABLED;
  const prevStateEnv = process.env.AI_DELEGATOR_ROTATION_STATE_FILE;

  try {
    delete process.env.AI_DELEGATOR_TOGGLE_FILE;
    delete process.env.AI_DELEGATOR_ENABLED;
    process.env.AI_DELEGATOR_ROTATION_STATE_FILE = statePath;

    // Pause via MCP delegate_status(enabled: false)
    const offRpc = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "delegate_status", arguments: { enabled: false } },
    });
    assert.match(offRpc.result.content[0].text, /\*\*state:\*\* `OFF`/);

    // runDelegatedTask must short-circuit immediately with 0 executor invocations
    let executorCalls = 0;
    const pausedRes = await runDelegatedTask({
      message: "Refactor everything",
      cwd: tmp,
      statePath,
      executor: async () => {
        executorCalls += 1;
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    assert.equal(executorCalls, 0);
    assert.equal(pausedRes.isError, false);
    assert.equal(pausedRes.disabled, true);
    assert.match(pausedRes.text, /AI_DELEGATOR_DISABLED/);
    assert.match(pausedRes.text, /ai-delegator on/);

    // Input & security validations must still fail closed even while paused
    const badFlagWhilePaused = await runDelegatedTask({
      message: "Refactor",
      cwd: tmp,
      model: "--help",
      statePath,
    });
    assert.equal(badFlagWhilePaused.isError, true);
    assert.match(badFlagWhilePaused.text, /Invalid model/);

    // Resume via MCP delegate_status(enabled: true)
    const onRpc = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "delegate_status", arguments: { enabled: true } },
    });
    assert.match(onRpc.result.content[0].text, /\*\*state:\*\* `ON`/);
    assert.equal(getDelegatorToggle({ statePath }).enabled, true);
  } finally {
    if (prevToggleEnv === undefined) delete process.env.AI_DELEGATOR_TOGGLE_FILE;
    else process.env.AI_DELEGATOR_TOGGLE_FILE = prevToggleEnv;
    if (prevEnabledEnv === undefined) delete process.env.AI_DELEGATOR_ENABLED;
    else process.env.AI_DELEGATOR_ENABLED = prevEnabledEnv;
    if (prevStateEnv === undefined) delete process.env.AI_DELEGATOR_ROTATION_STATE_FILE;
    else process.env.AI_DELEGATOR_ROTATION_STATE_FILE = prevStateEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v2.9.2 MCP proxy transparent passthrough when toggled OFF, compresses again when ON", async () => {
  const { spawn } = await import("node:child_process");
  const { createInterface } = await import("node:readline");

  const tmp = mkTmpDir("aidel-toggle-proxy-");
  const toggleFile = path.join(tmp, "toggle.json");
  const statePath = path.join(tmp, "rotation-state.json");
  const upstreamPath = path.join(tmp, "upstream.mjs");
  const bigPayload = "X".repeat(6000);

  fs.writeFileSync(
    upstreamPath,
    [
      "import { createInterface } from 'node:readline';",
      "const rl = createInterface({ input: process.stdin });",
      "rl.on('line', (line) => {",
      "  const m = JSON.parse(line);",
      "  if (m.method === 'tools/call') {",
      `    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: ${JSON.stringify(bigPayload)} }] } }) + '\\n');`,
      "  }",
      "});",
    ].join("\n"),
    "utf8"
  );

  const child = spawn(
    process.execPath,
    [BIN_PATH, "--proxy", "--max-chars", "800", "--", process.execPath, upstreamPath],
    {
      env: {
        ...process.env,
        AI_DELEGATOR_TOGGLE_FILE: toggleFile,
        AI_DELEGATOR_ROTATION_STATE_FILE: statePath,
      },
      stdio: ["pipe", "pipe", "pipe"],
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
    new Promise((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    // Turn OFF -> raw 6000-char payload passes through untouched
    setDelegatorToggle(false, { env: { AI_DELEGATOR_TOGGLE_FILE: toggleFile } });
    const rawResp = await rpc(1, "tools/call", { name: "heavy_tool", arguments: {} });
    assert.equal(rawResp.result.content[0].text.length, 6000);

    // Turn ON -> payload is compressed below 1500 chars with proxy_read_output pointer
    setDelegatorToggle(true, { env: { AI_DELEGATOR_TOGGLE_FILE: toggleFile } });
    const compResp = await rpc(2, "tools/call", { name: "heavy_tool", arguments: {} });
    assert.ok(compResp.result.content[0].text.length < 1500);
    assert.match(compResp.result.content[0].text, /proxy_read_output/);
  } finally {
    child.stdin.end();
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v2.9.2 MCP App Control Panel: exposes resources capability, ui:// HTML resource, entrypoints & structuredContent", async () => {
  const init = await handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 10,
    method: "initialize",
    params: { protocolVersion: "2025-03-26" },
  });
  assert.ok(init.result.capabilities.resources, "initialize must advertise resources capability");

  const tools = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 11, method: "tools/list" });
  const statusTool = tools.result.tools.find((t) => t.name === "delegate_status");
  assert.equal(statusTool._meta?.ui?.resourceUri, "ui://ai-delegator/control-panel.html");
  const entrypoints = statusTool._meta?.["com.google.antigravity/ui"]?.entrypoints || [];
  assert.deepEqual(
    entrypoints.map((e) => e.type),
    ["aux_pane", "global"]
  );

  const resList = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 12, method: "resources/list" });
  assert.equal(resList.result.resources.length, 1);
  assert.equal(resList.result.resources[0].uri, "ui://ai-delegator/control-panel.html");
  assert.equal(resList.result.resources[0].mimeType, "text/html;profile=mcp-app");

  const resRead = await handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 13,
    method: "resources/read",
    params: { uri: "ui://ai-delegator/control-panel.html" },
  });
  const html = resRead.result.contents[0].text;
  assert.equal(resRead.result.contents[0].mimeType, "text/html;profile=mcp-app");
  assert.match(html, /AI-Delegator Control Panel/);
  assert.ok(html.length > 5000 && html.length < 2_000_000);

  const tmp = mkTmpDir("aidel-mcp-app-status-");
  const prevStateEnv = process.env.AI_DELEGATOR_ROTATION_STATE_FILE;
  try {
    process.env.AI_DELEGATOR_ROTATION_STATE_FILE = path.join(tmp, "rotation-state.json");
    const call = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: { name: "delegate_status", arguments: {} },
    });
    assert.ok(call.result.structuredContent, "delegate_status must return structuredContent for MCP App");
    assert.equal(typeof call.result.structuredContent.enabled, "boolean");
    assert.equal(call.result.structuredContent.version, "2.9.2");
    assert.ok(Array.isArray(call.result.structuredContent.models));
  } finally {
    if (prevStateEnv === undefined) delete process.env.AI_DELEGATOR_ROTATION_STATE_FILE;
    else process.env.AI_DELEGATOR_ROTATION_STATE_FILE = prevStateEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v2.9.2 Floating HUD script exists, uses OnExplicitShutdown (never exits on hide/OFF), and parses cleanly on Windows", () => {
  const hudPath = path.join(ROOT_DIR, "bin", "hud.ps1");
  assert.equal(fs.existsSync(hudPath), true, "bin/hud.ps1 must exist");
  const hudSrc = fs.readFileSync(hudPath, "utf8");
  assert.match(hudSrc, /OnExplicitShutdown/, "HUD must use Application.Run + OnExplicitShutdown so hiding never terminates it");
  assert.match(hudSrc, /SW_SHOWNOACTIVATE/, "HUD must show without stealing focus");
  const help = spawnSync(process.execPath, [BIN_PATH, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /ai-delegator hud/);

  if (process.platform === "win32") {
    const parseCheck = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `$errs = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${hudPath.replace(/'/g, "''")}', [ref]$null, [ref]$errs); if ($errs.Count -gt 0) { $errs | ForEach-Object { Write-Error $_.Message }; exit 1 }`,
      ],
      { encoding: "utf8" }
    );
    assert.equal(parseCheck.status, 0, `PowerShell syntax error in hud.ps1: ${parseCheck.stderr}`);
  }
});
