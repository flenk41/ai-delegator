import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { releaseAllProcessLocks } from "./git-gate.mjs";
import { getReport } from "./reports.mjs";
import { ensureHudRunning } from "./toggle.mjs";
import {
  getDelegatorStatus,
  getGitDiffSummary,
  listWorkerModels,
  rollbackGitSnapshot,
  runDelegatedTask,
} from "./opencode.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTROL_PANEL_HTML_PATH = path.resolve(__dirname, "..", "assets", "control-panel.html");
export const CONTROL_PANEL_URI = "ui://ai-delegator/control-panel.html";
export const CONTROL_PANEL_MIME = "text/html;profile=mcp-app";

const SERVER_INFO = {
  name: "ai-delegator",
  version: "2.9.2",
};

const SUPPORTED_PROTOCOLS = new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
]);

export const MINIMAL_TOOL_NAMES = new Set([
  "delegate_task",
  "delegate_diff",
  "delegate_rollback",
]);

export const TOOLS = [
  {
    name: "delegate_task",
    description:
      "Delegate multi-file coding, refactoring, tests, or read-only codebase audits to an OpenCode/local worker behind the Git Safety Gateway. Snapshots the repo, runs optional verification, and returns a compact summary, report_id, alerts, and git diff stat.",
    annotations: {
      title: "Delegate Task",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["task", "cwd"],
      properties: {
        task: { type: "string", description: "Goal, relevant paths, and acceptance checks (concise English; reply to user in their language)." },
        cwd: { type: "string", description: "Absolute path to the project directory." },
        backend: { type: "string", enum: ["opencode"], description: "Worker CLI backend to execute the task." },
        model: { type: "string", description: "Optional explicit worker model ID (provider/model)." },
        agent: { type: "string", description: "Optional OpenCode agent profile name." },
        files: { type: "array", items: { type: "string" }, description: "Optional list of project-relative file paths to attach as context." },
        title: { type: "string", description: "Optional short session title for logs." },
        git_gate: { type: "string", enum: ["snapshot", "worktree", "direct"], description: "Safety isolation mode: snapshot (default), worktree, or direct." },
        worktree: { oneOf: [{ type: "boolean" }, { type: "string" }], description: "Run inside a separate git worktree (true or branch/name)." },
        read_only: { type: "boolean", description: "Forbid file edits; use for audits and code review." },
        allowed_paths: { type: "array", items: { type: "string" }, description: "Restrict edits to these repo-relative path prefixes." },
        verify_cmd: { type: "string", description: "Independent shell command executed after the worker finishes (e.g. npm test)." },
        auto_rollback_on_fail: { type: "boolean", description: "Automatically revert edits if the worker, scope check, or verify_cmd fails." },
        privacy: { type: "string", enum: ["free", "private", "local"], description: "Privacy tier: local (offline models only), private, or free." },
        include_diff: { type: "string", enum: ["stat", "patch", "none"], description: "Diff verbosity in the response (default: stat)." },
        max_output_chars: { type: "integer", minimum: 500, maximum: 20000, default: 2500, description: "Maximum characters returned in the inline worker summary." },
        timeout_sec: { type: "integer", minimum: 10, maximum: 1800, default: 150, description: "Execution timeout in seconds (clamped safely for MCP clients)." },
        archived: { type: "boolean", description: "Mark the worker session archived after completion." },
        auto_approve: { type: "boolean", description: "Allow non-interactive worker tool execution inside the gateway." },
        standalone: { type: "boolean", description: "Run worker in isolated standalone mode without background daemon." },
        allow_fallback: { type: "boolean", description: "Automatically rotate to another eligible model on 429/stall." },
        checklist: { oneOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }], description: "Audit coverage checklist (true for default security categories or custom string[])." },
        cross_check: { type: "integer", minimum: 1, maximum: 3, description: "Run 2-3 distinct models in parallel and verify cited file:line evidence (requires read_only=true)." },
        worker_lang: { type: "string", enum: ["en", "auto"], default: "en", description: "'en' uses terse English for worker prompts/summaries to save tokens; 'auto' disables." },
        mcp_servers: { type: "array", items: { type: "string" }, description: "Trusted MCP server names from user registry to pass to the worker." },
        auto_fix_retries: { type: "integer", minimum: 0, maximum: 2, default: 1, description: "Automatic follow-up repair rounds on verify_cmd, syntax, or UI failures." },
        quality: { type: "string", enum: ["auto", "high"], default: "auto", description: "'high' blocks lite fallback models for complex UI/architecture tasks." },
      },
    },
  },
  {
    name: "delegate_continue",
    description:
      "Continue an existing AI-Delegator worker session by session_id for targeted follow-up fixes, polish passes, or additional checks through the Git Safety Gateway.",
    annotations: {
      title: "Continue Worker Session",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["session_id", "message", "cwd"],
      properties: {
        session_id: { type: "string", description: "Existing worker session_id returned by a previous delegate_task call." },
        message: { type: "string", description: "Concise English follow-up instruction or requested fix." },
        cwd: { type: "string", description: "Absolute path to the project directory." },
        backend: { type: "string", enum: ["opencode"], description: "Worker CLI backend." },
        model: { type: "string", description: "Optional explicit worker model ID." },
        fork: { type: "boolean", description: "Fork the existing session instead of mutating it in place." },
        git_gate: { type: "string", enum: ["snapshot", "worktree", "direct"], description: "Safety isolation mode." },
        read_only: { type: "boolean", description: "Forbid file edits during this follow-up." },
        allowed_paths: { type: "array", items: { type: "string" }, description: "Restrict edits to these repo-relative path prefixes." },
        verify_cmd: { type: "string", description: "Independent post-run verification command." },
        auto_rollback_on_fail: { type: "boolean", description: "Revert edits automatically if verification fails." },
        privacy: { type: "string", enum: ["free", "private", "local"], description: "Privacy tier (local, private, or free)." },
        include_diff: { type: "string", enum: ["stat", "patch", "none"], description: "Diff format returned in the response." },
        max_output_chars: { type: "integer", minimum: 500, maximum: 20000, default: 2500, description: "Max inline summary characters." },
        timeout_sec: { type: "integer", minimum: 10, maximum: 1800, default: 150, description: "Timeout in seconds." },
        allow_fallback: { type: "boolean", description: "Rotate to another eligible model on 429/stall." },
        checklist: { oneOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }], description: "Audit coverage checklist." },
        cross_check: { type: "integer", minimum: 1, maximum: 3, description: "Parallel cross-check model count (requires read_only=true)." },
        worker_lang: { type: "string", enum: ["en", "auto"], default: "en", description: "Worker prompt language mode ('en' or 'auto')." },
        mcp_servers: { type: "array", items: { type: "string" }, description: "Trusted MCP server names to expose to the worker." },
        auto_fix_retries: { type: "integer", minimum: 0, maximum: 2, default: 1, description: "Automatic repair retries on verify/UI failures." },
        quality: { type: "string", enum: ["auto", "high"], default: "auto", description: "Model quality floor ('auto' or 'high')." },
      },
    },
  },
  {
    name: "delegate_diff",
    description:
      "Inspect token-budgeted git changes (stat, unified patch, or untracked file contents) in a project directory without loading full files into context.",
    annotations: {
      title: "Inspect Delegated Diff",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["cwd"],
      properties: {
        cwd: { type: "string", description: "Absolute path to the project directory." },
        paths: { type: "array", items: { type: "string" }, description: "Optional repo-relative or cwd-relative file paths to filter the diff." },
        mode: { type: "string", enum: ["stat", "patch", "untracked"], description: "Output mode: 'stat' summary, 'patch' hunks, or 'untracked' file contents." },
        max_chars: { type: "integer", minimum: 500, maximum: 30000, default: 6000, description: "Maximum characters returned to protect context budget." },
      },
    },
  },
  {
    name: "delegate_rollback",
    description:
      "Surgically revert a delegated run back to its pre-run Git Safety Gateway snapshot while preserving user-staged changes and prior uncommitted edits (supports git repos and non-git folders).",
    annotations: {
      title: "Rollback Delegated Changes",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["cwd"],
      properties: {
        cwd: { type: "string", description: "Absolute path to the project directory." },
        snapshot_id: { type: "string", description: "Optional snapshot_id from delegate_task (defaults to the latest snapshot for cwd)." },
      },
    },
  },
  {
    name: "delegate_models",
    description:
      "List available worker models detected from the local OpenCode CLI, optionally filtered by a case-insensitive substring.",
    annotations: {
      title: "List Worker Models",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        filter: { type: "string", description: "Optional case-insensitive substring filter (e.g. 'deepseek', 'ollama', 'free')." },
      },
    },
  },
  {
    name: "delegate_status",
    description:
      "Report AI-Delegator runtime health: detected OpenCode binary, privacy profile, active model rotation pool, cooldowns, cumulative token savings, and optional GitHub update status.",
    annotations: {
      title: "Check Delegator Status",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean", description: "Toggle AI-Delegator ON (true) or OFF/paused (false) across all connected IDEs/CLIs without restarting." },
        reset_cooldowns: { type: "boolean", description: "Clear all active model and provider cooldowns before reporting status." },
        check_updates: { type: "boolean", description: "Force a fresh read-only check for newer releases on GitHub (disabled in local privacy mode)." },
        verbose: { type: "boolean", description: "Include the complete model pool list instead of the compact summary." },
      },
    },
    _meta: {
      ui: { resourceUri: CONTROL_PANEL_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "AI-Delegator" },
          { type: "global", title: "AI-Delegator" },
        ],
      },
    },
  },
  {
    name: "delegate_report",
    description:
      "Read or search (case-insensitive grep) a saved full worker or multi-model cross-check report by report_id when the inline summary was truncated.",
    annotations: {
      title: "Read Saved Report",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["report_id"],
      properties: {
        report_id: { type: "string", description: "Report identifier returned in a previous delegate_task or delegate_continue result." },
        offset: { type: "integer", minimum: 0, description: "Character offset to start reading from (for paginating long reports)." },
        max_chars: { type: "integer", minimum: 500, maximum: 20000, default: 4000, description: "Maximum number of characters to return." },
        grep: { type: "string", description: "Optional case-insensitive substring filter to return only matching lines." },
      },
    },
  },
];

export function getActiveTools(env = process.env) {
  const mode = String(env?.AI_DELEGATOR_TOOLSET || "full").trim().toLowerCase();
  if (mode === "minimal") {
    return TOOLS.filter((t) => MINIMAL_TOOL_NAMES.has(t.name));
  }
  return TOOLS;
}

export const PROMPTS = [
  {
    name: "ai-delegate",
    description:
      "Orchestrator template for delegating execution-heavy work via AI-Delegator with Git Gateway verification.",
    arguments: [{ name: "goal", description: "Task or feature goal.", required: true }],
  },
  {
    name: "ai-critic",
    description:
      "Independent Critic Mode: strong model authors critical code/UI, then AI-Delegator runs read-only multi-model cross_check to catch bugs & edge cases.",
    arguments: [{ name: "scope", description: "Files or feature to critique.", required: true }],
  },
];

async function handleToolCall(name, args = {}, { onProgress = null } = {}) {
  switch (name) {
    case "delegate_task":
      return runDelegatedTask({
        backend: args.backend ?? "opencode",
        message: args.task,
        cwd: args.cwd,
        model: args.model,
        agent: args.agent,
        files: args.files,
        title: args.title,
        gitGate: args.git_gate,
        worktree: args.worktree,
        readOnly: Boolean(args.read_only),
        allowedPaths: args.allowed_paths,
        verifyCmd: args.verify_cmd,
        autoRollbackOnFail: Boolean(args.auto_rollback_on_fail),
        privacy: args.privacy,
        includeDiff: args.include_diff ?? "stat",
        maxOutputChars: args.max_output_chars ?? 2500,
        timeoutSec: args.timeout_sec ?? 150,
        archived: args.archived ?? true,
        autoApprove: args.auto_approve ?? true,
        standalone: args.standalone,
        allowFallback: args.allow_fallback ?? true,
        checklist: args.checklist ?? false,
        crossCheck: args.cross_check ?? 1,
        workerLang: args.worker_lang,
        mcpServers: args.mcp_servers,
        autoFixRetries: args.auto_fix_retries,
        quality: args.quality,
        onProgress,
      });

    case "delegate_continue":
      return runDelegatedTask({
        backend: args.backend ?? "opencode",
        sessionId: args.session_id,
        message: args.message,
        cwd: args.cwd,
        model: args.model,
        fork: args.fork ?? false,
        gitGate: args.git_gate,
        readOnly: Boolean(args.read_only),
        allowedPaths: args.allowed_paths,
        verifyCmd: args.verify_cmd,
        autoRollbackOnFail: Boolean(args.auto_rollback_on_fail),
        privacy: args.privacy,
        includeDiff: args.include_diff ?? "stat",
        maxOutputChars: args.max_output_chars ?? 2500,
        timeoutSec: args.timeout_sec ?? 150,
        allowFallback: args.allow_fallback ?? true,
        checklist: args.checklist ?? false,
        crossCheck: args.cross_check ?? 1,
        workerLang: args.worker_lang,
        mcpServers: args.mcp_servers,
        autoFixRetries: args.auto_fix_retries,
        quality: args.quality,
        onProgress,
      });

    case "delegate_diff": {
      const mode =
        args.mode === "stat" || args.mode === "patch" || args.mode === "untracked"
          ? args.mode
          : "patch";
      const res = await getGitDiffSummary(args.cwd, {
        mode,
        paths: Array.isArray(args.paths)
          ? args.paths.filter((p) => typeof p === "string" && p.trim())
          : [],
        maxChars: args.max_chars ?? 6000,
      });
      return { isError: !res.isGitRepo, text: res.text };
    }

    case "delegate_rollback":
      return rollbackGitSnapshot(args.cwd, args.snapshot_id);

    case "delegate_models":
      return listWorkerModels(args.filter);

    case "delegate_status":
      return getDelegatorStatus({
        enabled: typeof args.enabled === "boolean" ? args.enabled : undefined,
        resetCooldowns: Boolean(args.reset_cooldowns),
        checkUpdates: Boolean(args.check_updates),
        verbose: Boolean(args.verbose),
      });

    case "delegate_report":
      return getReport({
        reportId: args.report_id,
        offset: args.offset ?? 0,
        maxChars: args.max_chars ?? 4000,
        grep: args.grep,
      });

    default:
      return { isError: true, text: `Unknown tool: ${name}` };
  }
}

export async function handleJsonRpcMessage(msg, { notify = null } = {}) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
    return {
      jsonrpc: "2.0",
      id: msg?.id ?? null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  const { id, method, params } = msg;
  const isNotification = id === undefined;

  try {
    switch (method) {
      case "initialize": {
        const requestedVersion = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOLS.has(requestedVersion)
          ? requestedVersion
          : "2025-03-26";
        const clientName = String(params?.clientInfo?.name || "").trim().toLowerCase();
        if (
          process.platform === "win32" &&
          process.env.AI_DELEGATOR_NO_HUD !== "1" &&
          !process.env.CI &&
          !process.env.NODE_TEST_CONTEXT &&
          clientName !== "test"
        ) {
          setTimeout(() => {
            try {
              ensureHudRunning();
            } catch {
              // Never disrupt MCP server on HUD launch
            }
          }, 50).unref?.();
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {}, prompts: {}, resources: {} },
            serverInfo: SERVER_INFO,
          },
        };
      }

      case "notifications/initialized":
      case "notifications/cancelled":
        return null;

      case "ping":
        return isNotification ? null : { jsonrpc: "2.0", id, result: {} };

      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: getActiveTools() } };

      case "tools/call": {
        const toolName = params?.name;
        const rawArgs = params?.arguments;
        if (typeof toolName !== "string" || !toolName.trim()) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "Invalid params: 'name' must be a non-empty string" },
          };
        }
        if (
          rawArgs !== undefined &&
          rawArgs !== null &&
          (typeof rawArgs !== "object" || Array.isArray(rawArgs))
        ) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "Invalid params: 'arguments' must be an object" },
          };
        }
        const toolArgs = rawArgs ?? {};
        const progressToken = params?._meta?.progressToken;
        const onProgress =
          progressToken !== undefined && notify
            ? (progress, message) => {
                notify({
                  jsonrpc: "2.0",
                  method: "notifications/progress",
                  params: { progressToken, progress, message },
                });
              }
            : null;

        const outcome = await handleToolCall(toolName, toolArgs, { onProgress });
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: outcome.text }],
            ...(outcome.structuredContent ? { structuredContent: outcome.structuredContent } : {}),
            ...(outcome.isError ? { isError: true } : {}),
          },
        };
      }

      case "resources/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            resources: [
              {
                uri: CONTROL_PANEL_URI,
                name: "AI-Delegator Control Panel",
                description: "Interactive ON/OFF toggle, worker model pool health, and token savings telemetry.",
                mimeType: CONTROL_PANEL_MIME,
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          },
        };

      case "resources/read": {
        const uri = params?.uri;
        if (uri !== CONTROL_PANEL_URI) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown resource URI: ${uri}` },
          };
        }
        const htmlPath =
          process.env.AI_DELEGATOR_APP_HTML && process.env.AI_DELEGATOR_APP_HTML.trim()
            ? process.env.AI_DELEGATOR_APP_HTML.trim()
            : CONTROL_PANEL_HTML_PATH;
        if (!fs.existsSync(htmlPath)) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32603, message: `Control panel HTML not found: ${htmlPath}` },
          };
        }
        const html = fs.readFileSync(htmlPath, "utf8");
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri: CONTROL_PANEL_URI,
                mimeType: CONTROL_PANEL_MIME,
                text: html,
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          },
        };
      }

      case "prompts/list":
        return { jsonrpc: "2.0", id, result: { prompts: PROMPTS } };

      case "prompts/get": {
        const promptName = params?.name;
        if (promptName === "ai-critic") {
          const scope = params?.arguments?.scope || "<changed files or feature>";
          return {
            jsonrpc: "2.0",
            id,
            result: {
              description: "Run independent multi-model cross-check review to beat single-model quality",
              messages: [
                {
                  role: "user",
                  content: {
                    type: "text",
                    text: `Run Independent Critic Mode on ${scope}: call delegate_task(read_only=true, cross_check=2, checklist=true, quality="high") asking two independent worker models to hunt security flaws, race conditions, logic edge cases, and subtle regressions, citing exact path:line evidence for every finding. Inspect [verified] findings and Recommended Strong-Model Spot-Check files directly before fixing.`,
                  },
                },
              ],
            },
          };
        }
        if (promptName !== "ai-delegate") {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown prompt: ${promptName}` },
          };
        }
        const goal = params?.arguments?.goal || "<describe goal>";
        return {
          jsonrpc: "2.0",
          id,
          result: {
            description: "Delegate heavy work via AI-Delegator with Git Gateway checks",
            messages: [
              {
                role: "user",
                content: {
                  type: "text",
                  text: `Act as architect/reviewer for: ${goal}. Delegate implementation/tests/research to delegate_task (pass verify_cmd when tests exist, read_only=true for audits). Review risk alerts via delegate_diff, iterate via delegate_continue, or revert via delegate_rollback.`,
                },
              },
            ],
          },
        };
      }

      default:
        if (isNotification) return null;
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        };
    }
  } catch (err) {
    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

export function startStdioServer() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let inFlight = 0;
  let stdinClosed = false;

  const cleanupAndExit = (code = 0) => {
    releaseAllProcessLocks();
    process.exit(code);
  };

  process.once("SIGINT", () => cleanupAndExit(0));
  process.once("SIGTERM", () => cleanupAndExit(0));
  process.stdout.on("error", () => {
    releaseAllProcessLocks();
  });

  const maybeExit = () => {
    if (stdinClosed && inFlight === 0) {
      cleanupAndExit(0);
    }
  };

  const writeMessage = (payload) => {
    if (!payload || process.stdout.destroyed) return;
    try {
      process.stdout.write(`${JSON.stringify(payload)}\n`);
    } catch {
      releaseAllProcessLocks();
    }
  };

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      writeMessage({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
      return;
    }

    inFlight += 1;
    handleJsonRpcMessage(msg, { notify: writeMessage })
      .then(writeMessage)
      .catch((err) => {
        process.stderr.write(
          `[ai-delegator] unhandled error: ${err instanceof Error ? err.stack : String(err)}\n`
        );
      })
      .finally(() => {
        inFlight -= 1;
        maybeExit();
      });
  });

  rl.on("close", () => {
    stdinClosed = true;
    maybeExit();
  });
}
