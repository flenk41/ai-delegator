import { createInterface } from "node:readline";
import { releaseAllProcessLocks } from "./git-gate.mjs";
import { getReport } from "./reports.mjs";
import {
  getDelegatorStatus,
  getGitDiffSummary,
  listWorkerModels,
  rollbackGitSnapshot,
  runDelegatedTask,
} from "./opencode.mjs";

const SERVER_INFO = {
  name: "ai-delegator",
  version: "2.9.0",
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
      "Delegate coding/tests/audits to OpenCode via Git Safety Gateway. Returns compact summary + diff stat.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["task", "cwd"],
      properties: {
        task: { type: "string", description: "Goal, paths, checks (concise EN; reply to user in their lang)." },
        cwd: { type: "string", description: "Abs project dir." },
        backend: { type: "string", enum: ["opencode"] },
        model: { type: "string" },
        agent: { type: "string" },
        files: { type: "array", items: { type: "string" } },
        title: { type: "string" },
        git_gate: { type: "string", enum: ["snapshot", "worktree", "direct"] },
        worktree: { oneOf: [{ type: "boolean" }, { type: "string" }] },
        read_only: { type: "boolean" },
        allowed_paths: { type: "array", items: { type: "string" } },
        verify_cmd: { type: "string", description: "Post-run verify cmd." },
        auto_rollback_on_fail: { type: "boolean" },
        privacy: { type: "string", enum: ["free", "private", "local"] },
        include_diff: { type: "string", enum: ["stat", "patch", "none"] },
        max_output_chars: { type: "integer", minimum: 500, maximum: 20000, default: 2500 },
        timeout_sec: { type: "integer", minimum: 10, maximum: 1800, default: 150 },
        archived: { type: "boolean" },
        auto_approve: { type: "boolean" },
        standalone: { type: "boolean" },
        allow_fallback: { type: "boolean" },
        checklist: { oneOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }], description: "Coverage checklist (true or string[])." },
        cross_check: { type: "integer", minimum: 1, maximum: 3, description: "2-3 models (read_only=true)." },
        worker_lang: { type: "string", enum: ["en", "auto"], default: "en", description: "'en'=terse EN; 'auto'=off." },
        mcp_servers: { type: "array", items: { type: "string" }, description: "Trusted MCP names for worker." },
        auto_fix_retries: { type: "integer", minimum: 0, maximum: 2, default: 1, description: "Auto-retry verify/UI fails on worker." },
        quality: { type: "string", enum: ["auto", "high"], default: "auto", description: "'high'=block lite models." },
      },
    },
  },
  {
    name: "delegate_continue",
    description: "Continue worker session by session_id.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["session_id", "message", "cwd"],
      properties: {
        session_id: { type: "string" },
        message: { type: "string", description: "Concise EN follow-up." },
        cwd: { type: "string" },
        backend: { type: "string", enum: ["opencode"] },
        model: { type: "string" },
        fork: { type: "boolean" },
        git_gate: { type: "string", enum: ["snapshot", "worktree", "direct"] },
        read_only: { type: "boolean" },
        allowed_paths: { type: "array", items: { type: "string" } },
        verify_cmd: { type: "string" },
        auto_rollback_on_fail: { type: "boolean" },
        privacy: { type: "string", enum: ["free", "private", "local"] },
        include_diff: { type: "string", enum: ["stat", "patch", "none"] },
        max_output_chars: { type: "integer", minimum: 500, maximum: 20000, default: 2500 },
        timeout_sec: { type: "integer", minimum: 10, maximum: 1800, default: 150 },
        allow_fallback: { type: "boolean" },
        checklist: { oneOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }] },
        cross_check: { type: "integer", minimum: 1, maximum: 3 },
        worker_lang: { type: "string", enum: ["en", "auto"], default: "en" },
        mcp_servers: { type: "array", items: { type: "string" } },
        auto_fix_retries: { type: "integer", minimum: 0, maximum: 2, default: 1 },
        quality: { type: "string", enum: ["auto", "high"], default: "auto" },
      },
    },
  },
  {
    name: "delegate_diff",
    description: "Token-budgeted git diff (stat/patch/untracked).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["cwd"],
      properties: {
        cwd: { type: "string" },
        paths: { type: "array", items: { type: "string" } },
        mode: { type: "string", enum: ["stat", "patch", "untracked"] },
        max_chars: { type: "integer", minimum: 500, maximum: 30000, default: 6000 },
      },
    },
  },
  {
    name: "delegate_rollback",
    description: "Revert run to Gateway snapshot (git & non-git, binary-safe).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["cwd"],
      properties: {
        cwd: { type: "string" },
        snapshot_id: { type: "string" },
      },
    },
  },
  {
    name: "delegate_models",
    description: "List worker models (optional substring filter).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        filter: { type: "string" },
      },
    },
  },
  {
    name: "delegate_status",
    description: "Backend, privacy, pool summary, cooldowns, updates.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        reset_cooldowns: { type: "boolean" },
        check_updates: { type: "boolean" },
        verbose: { type: "boolean", description: "Full model pool." },
      },
    },
  },
  {
    name: "delegate_report",
    description: "Read full saved report by report_id (offset, max_chars, grep).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["report_id"],
      properties: {
        report_id: { type: "string" },
        offset: { type: "integer", minimum: 0 },
        max_chars: { type: "integer", minimum: 500, maximum: 20000, default: 4000 },
        grep: { type: "string" },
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
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {}, prompts: {} },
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
            ...(outcome.isError ? { isError: true } : {}),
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
