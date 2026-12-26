import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { getReport, makeReportId, recordStats, saveReport } from "./reports.mjs";
import { getRotationStatePath } from "./rotation.mjs";
import { getDelegatorToggle } from "./toggle.mjs";

export const DEFAULT_PROXY_MAX_CHARS = 2500;
export const DEFAULT_PROXY_TOOL_DESC = 160;
export const DEFAULT_PROXY_PROP_DESC = 90;
export const DEFAULT_PROXY_HELPER_TOOL = "proxy_read_output";

export function parseCsvSet(raw) {
  if (!raw) return null;
  const list = (Array.isArray(raw) ? raw : String(raw).split(","))
    .map((s) => String(s ?? "").trim())
    .filter(Boolean);
  return list.length > 0 ? new Set(list) : null;
}

export function compressDescription(text, maxChars) {
  if (typeof text !== "string") return text;
  const clean = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\r?\n+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!maxChars || maxChars <= 0 || clean.length <= maxChars) return clean;
  const cut = clean.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = cut.lastIndexOf(" ");
  const trimmed = lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${trimmed.replace(/[,;:\s]+$/, "")}…`;
}

function minifySchemaNode(node, maxPropDesc) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((item) => minifySchemaNode(item, maxPropDesc));
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "description" && typeof v === "string") {
      const c = compressDescription(v, maxPropDesc);
      if (c) out[k] = c;
    } else if (k === "properties" && v && typeof v === "object" && !Array.isArray(v)) {
      const props = {};
      for (const [pk, pv] of Object.entries(v)) {
        props[pk] = minifySchemaNode(pv, maxPropDesc);
      }
      out[k] = props;
    } else if (
      (k === "items" || k === "additionalProperties" || k === "oneOf" || k === "anyOf" || k === "allOf") &&
      v &&
      typeof v === "object"
    ) {
      out[k] = minifySchemaNode(v, maxPropDesc);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Minifies an upstream MCP tool schema without dropping types, enums, required
 * fields, numeric bounds, defaults, or short constraints.
 */
export function minifyToolSchema(
  tool,
  { maxToolDesc = DEFAULT_PROXY_TOOL_DESC, maxPropDesc = DEFAULT_PROXY_PROP_DESC } = {}
) {
  if (!tool || typeof tool !== "object") return tool;
  const copy = { ...tool };
  if (typeof copy.description === "string") {
    copy.description = compressDescription(copy.description, maxToolDesc);
  }
  if (copy.inputSchema && typeof copy.inputSchema === "object") {
    copy.inputSchema = minifySchemaNode(copy.inputSchema, maxPropDesc);
  }
  return copy;
}

export function buildProxyReadTool(name = DEFAULT_PROXY_HELPER_TOOL) {
  return {
    name,
    description: "Read saved full output of a compressed upstream MCP call (offset, max_chars, grep).",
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
  };
}

export function transformToolsListResult(
  result,
  {
    allow = null,
    deny = null,
    maxToolDesc = DEFAULT_PROXY_TOOL_DESC,
    maxPropDesc = DEFAULT_PROXY_PROP_DESC,
    helperToolName = DEFAULT_PROXY_HELPER_TOOL,
  } = {}
) {
  if (!result || typeof result !== "object" || !Array.isArray(result.tools)) {
    return result;
  }
  const allowSet = allow instanceof Set ? allow : parseCsvSet(allow);
  const denySet = deny instanceof Set ? deny : parseCsvSet(deny);

  const filtered = result.tools
    .filter((t) => {
      const name = String(t?.name || "");
      if (!name) return false;
      if (allowSet && !allowSet.has(name)) return false;
      if (denySet && denySet.has(name)) return false;
      return true;
    })
    .map((t) => minifyToolSchema(t, { maxToolDesc, maxPropDesc }));

  if (helperToolName && !filtered.some((t) => t.name === helperToolName)) {
    filtered.push(buildProxyReadTool(helperToolName));
  }

  return { ...result, tools: filtered };
}

/**
 * Head+tail compression (70% head, 30% tail) so error tracebacks and final
 * status lines at the end of long MCP outputs are preserved intact.
 */
export function compressHeadTail(
  text,
  maxChars,
  reportId,
  helperToolName = DEFAULT_PROXY_HELPER_TOOL
) {
  const s = String(text ?? "");
  if (!maxChars || maxChars <= 0 || s.length <= maxChars) return s;
  const headLen = Math.max(100, Math.floor(maxChars * 0.7));
  const tailLen = Math.max(80, maxChars - headLen);
  const omitted = Math.max(0, s.length - headLen - tailLen);
  if (omitted <= 0) return s;
  const marker = `\n\n... [omitted ${omitted} chars; full output: ${helperToolName}(report_id="${reportId}", grep="...")]\n\n`;
  return `${s.slice(0, headLen)}${marker}${s.slice(s.length - tailLen)}`;
}

/**
 * Compresses oversized text blocks in an upstream `tools/call` result while
 * leaving short text, images, audio, and resource blocks completely untouched.
 */
export function transformToolCallResult(
  result,
  {
    maxChars = DEFAULT_PROXY_MAX_CHARS,
    statePath = getRotationStatePath(),
    reportsDir = null,
    helperToolName = DEFAULT_PROXY_HELPER_TOOL,
  } = {}
) {
  if (!result || typeof result !== "object" || !Array.isArray(result.content)) {
    return result;
  }
  let changed = false;
  const nextContent = result.content.map((block) => {
    if (!block || block.type !== "text" || typeof block.text !== "string") {
      return block;
    }
    if (block.text.length <= maxChars) {
      return block;
    }
    const reportId = makeReportId(null);
    try {
      saveReport(reportId, block.text, { statePath, reportsDir });
    } catch {
      // Fall back to returning original block if disk persistence fails
      return block;
    }
    changed = true;
    const compressed = compressHeadTail(block.text, maxChars, reportId, helperToolName);
    const saved = Math.max(0, block.text.length - compressed.length);
    recordStats({ proxyCalls: 1, compressedCharsSaved: saved }, { statePath });
    return {
      ...block,
      text: compressed,
    };
  });
  return changed ? { ...result, content: nextContent } : result;
}

export function parseProxyCliArgs(argv = [], env = process.env) {
  const opts = {
    maxChars: Number(env.AI_DELEGATOR_PROXY_MAX_CHARS) || DEFAULT_PROXY_MAX_CHARS,
    maxToolDesc: Number(env.AI_DELEGATOR_PROXY_MAX_DESC) || DEFAULT_PROXY_TOOL_DESC,
    maxPropDesc: Number(env.AI_DELEGATOR_PROXY_MAX_PROP_DESC) || DEFAULT_PROXY_PROP_DESC,
    allow: parseCsvSet(env.AI_DELEGATOR_PROXY_ALLOW),
    deny: parseCsvSet(env.AI_DELEGATOR_PROXY_DENY),
    helperToolName: env.AI_DELEGATOR_PROXY_HELPER_TOOL || DEFAULT_PROXY_HELPER_TOOL,
    command: null,
    args: [],
  };

  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a === "--") {
      i += 1;
      break;
    }
    if (a === "--max-chars" && argv[i + 1]) {
      opts.maxChars = Math.max(500, Math.min(20000, Number(argv[i + 1]) || DEFAULT_PROXY_MAX_CHARS));
      i += 2;
    } else if (a === "--max-desc" && argv[i + 1]) {
      opts.maxToolDesc = Math.max(40, Math.min(500, Number(argv[i + 1]) || DEFAULT_PROXY_TOOL_DESC));
      i += 2;
    } else if (a === "--max-prop-desc" && argv[i + 1]) {
      opts.maxPropDesc = Math.max(30, Math.min(300, Number(argv[i + 1]) || DEFAULT_PROXY_PROP_DESC));
      i += 2;
    } else if (a === "--allow" && argv[i + 1]) {
      opts.allow = parseCsvSet(argv[i + 1]);
      i += 2;
    } else if (a === "--deny" && argv[i + 1]) {
      opts.deny = parseCsvSet(argv[i + 1]);
      i += 2;
    } else if (a === "--helper-tool" && argv[i + 1]) {
      opts.helperToolName = String(argv[i + 1]).trim() || DEFAULT_PROXY_HELPER_TOOL;
      i += 2;
    } else if (!a.startsWith("-")) {
      break;
    } else {
      i += 1;
    }
  }

  if (i < argv.length) {
    opts.command = argv[i];
    opts.args = argv.slice(i + 1);
  }
  return opts;
}

/**
 * Starts a stdio MCP token-compression proxy in front of any upstream stdio MCP server.
 */
export function startMcpProxy(options = {}) {
  const {
    command,
    args = [],
    maxChars = DEFAULT_PROXY_MAX_CHARS,
    maxToolDesc = DEFAULT_PROXY_TOOL_DESC,
    maxPropDesc = DEFAULT_PROXY_PROP_DESC,
    allow = null,
    deny = null,
    helperToolName = DEFAULT_PROXY_HELPER_TOOL,
    statePath = getRotationStatePath(),
    reportsDir = null,
  } = options;

  if (!command || typeof command !== "string") {
    process.stderr.write(
      "Usage: ai-delegator --proxy [--max-chars 2500] [--max-desc 160] [--allow a,b] [--deny c,d] -- <upstream-cmd> [args...]\n"
    );
    process.exitCode = 2;
    return null;
  }

  const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
  const child = isWinCmd
    ? spawn("cmd.exe", ["/d", "/s", "/c", command, ...args], {
        stdio: ["pipe", "pipe", "inherit"],
        windowsHide: true,
      })
    : spawn(command, args, {
        stdio: ["pipe", "pipe", "inherit"],
        shell: false,
        windowsHide: true,
      });

  const pendingMethods = new Map();
  const writeClient = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  const clientRl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  clientRl.on("line", (raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      child.stdin.write(`${raw}\n`);
      return;
    }

    if (
      msg &&
      msg.method === "tools/call" &&
      msg.params?.name === helperToolName &&
      msg.id !== undefined
    ) {
      const a = msg.params?.arguments || {};
      const outcome = getReport({
        reportId: a.report_id,
        offset: a.offset ?? 0,
        maxChars: a.max_chars ?? 4000,
        grep: a.grep,
        statePath,
        reportsDir,
      });
      writeClient({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          content: [{ type: "text", text: outcome.text }],
          ...(outcome.isError ? { isError: true } : {}),
        },
      });
      return;
    }

    if (msg && msg.id !== undefined && typeof msg.method === "string") {
      pendingMethods.set(String(msg.id), msg.method);
    }
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  });

  const childRl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  childRl.on("line", (raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${raw}\n`);
      return;
    }

    if (msg && msg.id !== undefined && msg.result && !msg.error) {
      const key = String(msg.id);
      const method = pendingMethods.get(key);
      if (method) {
        pendingMethods.delete(key);
        const proxyEnabled = getDelegatorToggle({ statePath }).enabled;
        if (proxyEnabled && method === "tools/list") {
          msg = {
            ...msg,
            result: transformToolsListResult(msg.result, {
              allow,
              deny,
              maxToolDesc,
              maxPropDesc,
              helperToolName,
            }),
          };
        } else if (proxyEnabled && method === "tools/call") {
          msg = {
            ...msg,
            result: transformToolCallResult(msg.result, {
              maxChars,
              statePath,
              reportsDir,
              helperToolName,
            }),
          };
        }
      }
    } else if (msg && msg.id !== undefined) {
      pendingMethods.delete(String(msg.id));
    }

    writeClient(msg);
  });

  const cleanup = () => {
    try {
      if (!child.killed) child.kill();
    } catch {
      // ignore
    }
  };
  clientRl.on("close", () => {
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
  });
  child.on("exit", (code) => {
    if (typeof code === "number" && code !== 0) process.exitCode = code;
    process.exit();
  });
  child.on("error", (err) => {
    process.stderr.write(`AI-Delegator MCP proxy failed to start upstream "${command}": ${err.message}\n`);
    process.exit(1);
  });
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);

  return child;
}
