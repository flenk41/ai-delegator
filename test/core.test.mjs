import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  escapeCmdArg,
  formatCompactReport,
  parseOpenCodeJsonOutput,
  resolveNpmCmdShimTarget,
  resolveOpenCodeBinary,
  truncateText,
} from "../src/opencode.mjs";
import {
  buildMcpEntry,
  generatePortableConfigs,
  installAntigravity,
  installClaudeCode,
  installClaudeDesktop,
  installCursor,
} from "../bin/install.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const SERVER_BIN = path.join(ROOT_DIR, "bin", "ai-delegator.mjs");

test("parseOpenCodeJsonOutput extracts session, text, tools, tokens, cost", () => {
  const sampleJsonl = [
    JSON.stringify({ type: "step_start", sessionID: "ses_abc123", part: { type: "step-start" } }),
    JSON.stringify({ type: "tool_use", sessionID: "ses_abc123", part: { type: "tool", tool: "read" } }),
    JSON.stringify({ type: "tool_use", sessionID: "ses_abc123", part: { type: "tool", tool: "edit" } }),
    JSON.stringify({ type: "text", sessionID: "ses_abc123", part: { type: "text", text: "Done." } }),
    JSON.stringify({
      type: "step_finish",
      sessionID: "ses_abc123",
      part: { type: "step-finish", reason: "stop", cost: 0.0025, tokens: { input: 3200, output: 180, cache: { read: 1500 } } },
    }),
  ].join("\n");

  const parsed = parseOpenCodeJsonOutput(sampleJsonl);
  assert.equal(parsed.parsedJson, true);
  assert.equal(parsed.sessionId, "ses_abc123");
  assert.deepEqual(parsed.toolCounts, { read: 1, edit: 1 });
  assert.equal(parsed.tokens.cacheRead, 1500);

  const report = formatCompactReport({
    parsed,
    execResult: { code: 0, durationMs: 2500, timedOut: false, stderr: "" },
    model: "opencode/deepseek-v4.1-flash-free",
    gitDiffText: " src/app.js | 2 +-",
    includeDiff: "stat",
    maxOutputChars: 4000,
    retriedStandalone: false,
  });
  assert.equal(report.isError, false);
  assert.match(report.text, /AI-Delegator Result \(OK\)/);
  assert.match(report.text, /delegate_continue/);
});

test("parseOpenCodeJsonOutput falls back gracefully on ANSI plain text & truncateText enforces budget", () => {
  const parsed = parseOpenCodeJsonOutput("\u001b[32mDone!\u001b[0m");
  assert.equal(parsed.parsedJson, false);
  assert.equal(parsed.finalText, "Done!");
  assert.match(truncateText("a".repeat(200), 50), /truncated 150 chars/);
});

test("resolveOpenCodeBinary override & npm .cmd shim direct Node resolution + escapeCmdArg", () => {
  assert.equal(resolveOpenCodeBinary(process.execPath).path, process.execPath);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-shim-"));
  try {
    const jsPath = path.join(tmp, "node_modules", "opencode", "cli.mjs");
    fs.mkdirSync(path.dirname(jsPath), { recursive: true });
    fs.writeFileSync(jsPath, "console.log('ok');\n");
    const cmdPath = path.join(tmp, "opencode.cmd");
    fs.writeFileSync(
      cmdPath,
      `@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\opencode\\cli.mjs" %*\r\n`
    );
    assert.equal(resolveNpmCmdShimTarget(cmdPath), jsPath);

    // escapeCmdArg preserves spaces/metacharacters inside quotes and breaks % as "^%"
    const escaped = escapeCmdArg('fix a & calc | echo %PATH% "q"');
    assert.equal(escaped.startsWith('"') && escaped.endsWith('"'), true);
    assert.match(escaped, /"\^%"PATH"\^%"/);
    assert.match(escaped, /""q""/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("MCP stdio server completes initialize, tools/list, prompts/list, and ping", async () => {
  const child = spawn(process.execPath, [SERVER_BIN], {
    env: { ...process.env, AI_DELEGATOR_NO_HUD: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let buffer = "";
  const waiters = new Map();
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiters.has(msg.id)) {
        waiters.get(msg.id)(msg);
        waiters.delete(msg.id);
      }
    }
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout ${method}`)), 5000);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    const init = await rpc(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0" },
    });
    assert.equal(init.result.serverInfo.name, "ai-delegator");
    assert.equal(init.result.serverInfo.version, "2.9.2");

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

    const tools = await rpc(2, "tools/list");
    assert.deepEqual(
      tools.result.tools.map((t) => t.name),
      [
        "delegate_task",
        "delegate_continue",
        "delegate_diff",
        "delegate_rollback",
        "delegate_models",
        "delegate_status",
        "delegate_report",
      ]
    );

    const prompts = await rpc(3, "prompts/list");
    assert.equal(prompts.result.prompts[0].name, "ai-delegate");

    const ping = await rpc(4, "ping");
    assert.deepEqual(ping.result, {});
  } finally {
    child.stdin.end();
    await new Promise((r) => child.on("close", r));
  }
});

test("installers migrate legacy opencode-delegator cleanly to ai-delegator without losing other configs", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "aidel-inst-"));
  try {
    // Seed legacy opencode-delegator + user's own unrelated settings
    fs.mkdirSync(path.join(tmpHome, ".gemini", "config", "plugins", "opencode-delegator"), { recursive: true });
    fs.mkdirSync(path.join(tmpHome, ".cursor", "rules"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpHome, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { keepme: { command: "echo" }, "opencode-delegator": { command: "old" } } })
    );
    fs.writeFileSync(path.join(tmpHome, ".cursor", "rules", "opencode-delegator.mdc"), "old rule");
    fs.mkdirSync(path.join(tmpHome, ".claude", "skills", "opencode-delegate"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpHome, ".claude", "CLAUDE.md"),
      "# Keep\n\n<!-- opencode-delegator:start -->\nold block\n<!-- opencode-delegator:end -->\n"
    );

    const mcpEntry = buildMcpEntry({ opencodeBin: "C:/opencode-cli.exe" });

    const agyDir = installAntigravity({ homeDir: tmpHome, mcpEntry });
    assert.ok(fs.existsSync(path.join(agyDir, "plugin.json")));
    assert.equal(fs.existsSync(path.join(tmpHome, ".gemini", "config", "plugins", "opencode-delegator")), false);

    const cursorRes = installCursor({ homeDir: tmpHome, mcpEntry });
    const cursorMcp = JSON.parse(fs.readFileSync(cursorRes.mcpPath, "utf8"));
    assert.ok(cursorMcp.mcpServers.keepme);
    assert.ok(cursorMcp.mcpServers["ai-delegator"]);
    assert.equal(cursorMcp.mcpServers["opencode-delegator"], undefined);
    assert.equal(fs.existsSync(path.join(tmpHome, ".cursor", "rules", "opencode-delegator.mdc")), false);

    const claudeRes = installClaudeCode({ homeDir: tmpHome, mcpEntry });
    const claudeMd = fs.readFileSync(claudeRes.claudeMdPath, "utf8");
    assert.match(claudeMd, /# Keep/);
    assert.match(claudeMd, /ai-delegator:start/);
    assert.equal(claudeMd.includes("opencode-delegator:start"), false);
    assert.equal(fs.existsSync(path.join(tmpHome, ".claude", "skills", "opencode-delegate")), false);

    const desk = installClaudeDesktop({
      homeDir: tmpHome,
      platform: "win32",
      appData: path.join(tmpHome, "AppData", "Roaming"),
      mcpEntry,
    });
    assert.ok(JSON.parse(fs.readFileSync(desk.configPath, "utf8")).mcpServers["ai-delegator"]);

    const portable = generatePortableConfigs({
      outDir: path.join(tmpHome, "generated-configs"),
      mcpEntry,
    });
    assert.ok(fs.existsSync(path.join(portable, "opencode-safe-permissions.json")));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
