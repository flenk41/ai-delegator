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
  version: "2.6.0",
};

const SUPPORTED_PROTOCOLS = new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
]);

export const TOOLS = [
  {
    name: "delegate_task",
    description:
      "Delegate multi-file coding, refactoring, tests, or large repo audits to a worker CLI (OpenCode) through the Git Safety Gateway (snapshot/rollback, risk alerts, optional verify_cmd & privacy profile). Returns compact summary + git diff --stat.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["task", "cwd"],
      properties: {
        task: { type: "string", description: "Self-contained goal, paths, constraints, and checks." },
        cwd: { type: "string", description: "Absolute repo/working directory path." },
        backend: { type: "string", enum: ["opencode"], default: "opencode", description: "Worker backend." },
        model: { type: "string", description: "Optional provider/model override." },
        agent: { type: "string", description: "Optional worker agent name." },
        files: { type: "array", items: { type: "string" }, description: "Files to attach (--file)." },
        title: { type: "string", description: "Short session title." },
        git_gate: {
          type: "string",
          enum: ["snapshot", "worktree", "direct"],
          default: "snapshot",
          description: "snapshot (auto rollback point), worktree (isolated branch), or direct.",
        },
        worktree: { oneOf: [{ type: "boolean" }, { type: "string" }], description: "Isolated git worktree." },
        read_only: { type: "boolean", default: false, description: "Flag any file changes as a gate violation." },
        allowed_paths: { type: "array", items: { type: "string" }, description: "Allowed relative path prefixes." },
        verify_cmd: { type: "string", description: "Shell command run independently after worker finishes." },
        auto_rollback_on_fail: { type: "boolean", default: false, description: "Auto-revert git snapshot if verify_cmd or gate fails." },
        privacy: { type: "string", enum: ["free", "private", "local"], description: "Model privacy profile." },
        include_diff: { type: "string", enum: ["stat", "patch", "none"], default: "stat" },
        max_output_chars: { type: "integer", minimum: 500, maximum: 20000, default: 4000 },
        timeout_sec: {
          type: "integer",
          minimum: 10,
          maximum: 1800,
          default: 150,
          description: "Per-run timeout in seconds (default 150s to stay safely under 180s MCP client call timeouts).",
        },
        archived: { type: "boolean", default: true },
        auto_approve: { type: "boolean", default: true },
        standalone: { type: "boolean", default: false },
        allow_fallback: { type: "boolean", default: true },
        checklist: {
          oneOf: [
            { type: "boolean" },
            { type: "array", items: { type: "string" } },
          ],
          default: false,
          description:
            "Opt-in coverage checklist: true => default security/bug categories, or custom string[] categories. Appends COVERAGE requirements to worker prompt and reports coverage gaps.",
        },
        cross_check: {
          type: "integer",
          minimum: 1,
          maximum: 3,
          default: 1,
          description:
            "Opt-in multi-model audit (1 = off; 2 or 3 runs the same read_only task on distinct models, merges findings, saves merged report). Requires read_only=true.",
        },
      },
    },
  },
  {
    name: "delegate_continue",
    description:
      "Continue an existing worker session by session_id for review fixes or follow-up steps.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["session_id", "message", "cwd"],
      properties: {
        session_id: { type: "string" },
        message: { type: "string" },
        cwd: { type: "string" },
        backend: { type: "string", enum: ["opencode"], default: "opencode" },
        model: { type: "string" },
        fork: { type: "boolean", default: false },
        git_gate: { type: "string", enum: ["snapshot", "worktree", "direct"], default: "snapshot" },
        read_only: { type: "boolean", default: false },
        allowed_paths: { type: "array", items: { type: "string" } },
        verify_cmd: { type: "string" },
        auto_rollback_on_fail: { type: "boolean", default: false },
        privacy: { type: "string", enum: ["free", "private", "local"] },
        include_diff: { type: "string", enum: ["stat", "patch", "none"], default: "stat" },
        max_output_chars: { type: "integer", minimum: 500, maximum: 20000, default: 4000 },
        timeout_sec: {
          type: "integer",
          minimum: 10,
          maximum: 1800,
          default: 150,
          description: "Per-run timeout in seconds (default 150s to stay safely under 180s MCP client call timeouts).",
        },
        allow_fallback: { type: "boolean", default: true },
        checklist: {
          oneOf: [
            { type: "boolean" },
            { type: "array", items: { type: "string" } },
          ],
          default: false,
          description: "Opt-in coverage checklist (true => default categories, or custom string[]).",
        },
        cross_check: {
          type: "integer",
          minimum: 1,
          maximum: 3,
          default: 1,
          description: "Opt-in multi-model cross-check (1 = off, 2-3 models; requires read_only=true).",
        },
      },
    },
  },
  {
    name: "delegate_diff",
    description:
      "Inspect token-budgeted git diff (stat, patch, or untracked) for specific files after delegation.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["cwd"],
      properties: {
        cwd: { type: "string" },
        paths: { type: "array", items: { type: "string" } },
        mode: { type: "string", enum: ["stat", "patch", "untracked"], default: "patch" },
        max_chars: { type: "integer", minimum: 500, maximum: 30000, default: 6000 },
      },
    },
  },
  {
    name: "delegate_rollback",
    description:
      "Surgically revert changes from a delegated run back to its Gateway snapshot (works in both git repos and non-git folders; binary-safe; preserves user's prior staged/dirty edits and large blobs).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["cwd"],
      properties: {
        cwd: { type: "string", description: "Absolute repo or working directory path." },
        snapshot_id: { type: "string", description: "Snapshot ID from delegate_task (defaults to latest)." },
      },
    },
  },
  {
    name: "delegate_models",
    description: "List available worker models with optional substring filter.",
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
    description:
      "Check worker backend, binary, privacy profile, GitHub updates, rotation pool, and cooldowns. Set reset_cooldowns=true to clear cooldowns or check_updates=true to force a GitHub version check.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        reset_cooldowns: { type: "boolean", default: false },
        check_updates: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "delegate_report",
    description:
      "Read the full untruncated worker summary saved for a delegation run (or cross-check merged report) by report_id, with optional offset, max_chars, and case-insensitive grep.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["report_id"],
      properties: {
        report_id: { type: "string", description: "Report ID shown as report_id in compact results." },
        offset: { type: "integer", minimum: 0, default: 0, description: "Character offset into the report." },
        max_chars: { type: "integer", minimum: 500, maximum: 20000, default: 4000 },
        grep: { type: "string", description: "Optional case-insensitive substring filter (returns only matching lines)." },
      },
    },
  },
];

export const PROMPTS = [
  {
    name: "ai-delegate",
    description:
      "Orchestrator template for delegating execution-heavy work via AI-Delegator with Git Gateway verification.",
    arguments: [{ name: "goal", description: "Task or feature goal.", required: true }],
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
        maxOutputChars: args.max_output_chars ?? 4000,
        timeoutSec: args.timeout_sec ?? 150,
        archived: args.archived ?? true,
        autoApprove: args.auto_approve ?? true,
        standalone: args.standalone,
        allowFallback: args.allow_fallback ?? true,
        checklist: args.checklist ?? false,
        crossCheck: args.cross_check ?? 1,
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
        maxOutputChars: args.max_output_chars ?? 4000,
        timeoutSec: args.timeout_sec ?? 150,
        allowFallback: args.allow_fallback ?? true,
        checklist: args.checklist ?? false,
        crossCheck: args.cross_check ?? 1,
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
        return { jsonrpc: "2.0", id, result: { tools: TOOLS } };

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
