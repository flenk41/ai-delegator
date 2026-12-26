#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveOpenCodeBinary,
  RUNTIME_DESTRUCTIVE_BASH_DENIES,
  RUNTIME_SECRET_BASH_DENIES,
  RUNTIME_SECRET_READ_DENIES,
} from "../src/opencode.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const SERVER_ENTRY = path.join(ROOT_DIR, "bin", "ai-delegator.mjs");

const CLAUDE_MD_START = "<!-- ai-delegator:start -->";
const CLAUDE_MD_END = "<!-- ai-delegator:end -->";
const LEGACY_CLAUDE_START = "<!-- opencode-delegator:start -->";
const LEGACY_CLAUDE_END = "<!-- opencode-delegator:end -->";

export const DEFAULT_FREE_FALLBACK_MODELS = [
  "opencode/deepseek-v4.1-flash-free",
  "opencode/mimo-v2.6-flash-free",
  "opencode/nemotron-3.5-super-vl-free",
  "opencode/big-pickle",
  "opencode/subq-savant-1.4-free",
  "opencode/hy4-flash-free",
  "opencode/flint-v1.1-free",
  "opencode/iceman-free",
  "opencode/muse-ember-1.1-free",
  "opencode/nemotron-3.5-lightning-free",
];

export const WORKER_PRESETS = {
  free: {
    privacyProfile: "free",
    fallbackModels: DEFAULT_FREE_FALLBACK_MODELS,
    description: "Zero-cost OpenCode free tier (strong models prioritized over lite)",
  },
  "budget-pro": {
    privacyProfile: "private",
    fallbackModels: [
      "deepseek/deepseek-chat",
      "openrouter/deepseek/deepseek-chat-v3",
      "openrouter/qwen/qwen-2.5-coder-32b-instruct",
      "google/gemini-2.5-flash",
      "anthropic/claude-haiku-4-5",
    ],
    description: "High-reliability low-cost paid API workers (10-30x cheaper than flagship, no free-tier 429s)",
  },
  local: {
    privacyProfile: "local",
    fallbackModels: [
      "ollama/qwen2.5-coder:32b",
      "ollama/deepseek-coder-v2",
      "lmstudio/qwen2.5-coder",
    ],
    description: "100% local air-gapped models via Ollama / LM Studio",
  },
};

function isAlreadyProxiedEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  return args.includes("--proxy") && args.includes("--");
}

function getServerMapRef(configObj) {
  if (!configObj || typeof configObj !== "object") return null;
  if (configObj.mcpServers && typeof configObj.mcpServers === "object" && !Array.isArray(configObj.mcpServers)) {
    return { key: "mcpServers", map: configObj.mcpServers };
  }
  if (configObj.servers && typeof configObj.servers === "object" && !Array.isArray(configObj.servers)) {
    return { key: "servers", map: configObj.servers };
  }
  return null;
}

/**
 * Zero-Loss MCP Proxy Auto-Wrapper: wraps heavy external stdio MCP servers
 * (e.g. Blender, Postgres, GitHub, Playwright) with `ai-delegator --proxy`
 * to cut context bloat by 70-85% with 0% strong-model quality loss.
 */
export function wrapMcpServersInConfig(
  configObj,
  {
    targets = ["all"],
    serverEntry = SERVER_ENTRY,
    useNpx = false,
    maxChars = 2500,
  } = {}
) {
  const next = structuredClone(configObj && typeof configObj === "object" ? configObj : {});
  const ref = getServerMapRef(next);
  if (!ref) return { config: next, wrapped: [], skipped: [] };

  const targetList = Array.isArray(targets)
    ? targets.map((t) => String(t || "").trim()).filter(Boolean)
    : String(targets || "all").split(",").map((s) => s.trim()).filter(Boolean);
  const wrapAll = targetList.length === 0 || targetList.includes("all") || targetList.includes("*");
  const targetSet = new Set(targetList);

  const safeMaxChars = Math.max(500, Math.min(20000, Math.trunc(Number(maxChars) || 2500)));
  const wrapped = [];
  const skipped = [];

  for (const [name, entry] of Object.entries(ref.map)) {
    if (!wrapAll && !targetSet.has(name)) continue;
    if (name === "ai-delegator" || name === "opencode-delegator") {
      skipped.push({ name, reason: "self" });
      continue;
    }
    if (!entry || typeof entry !== "object" || typeof entry.command !== "string" || !entry.command.trim()) {
      skipped.push({ name, reason: "non-stdio" });
      continue;
    }
    if (isAlreadyProxiedEntry(entry)) {
      skipped.push({ name, reason: "already-wrapped" });
      continue;
    }
    const origCmd = entry.command;
    const origArgs = Array.isArray(entry.args) ? entry.args.map(String) : [];
    const proxyPrefix = useNpx
      ? { command: "npx", args: ["-y", "ai-delegator", "--proxy", "--max-chars", String(safeMaxChars), "--"] }
      : { command: "node", args: [toPosixPath(serverEntry), "--proxy", "--max-chars", String(safeMaxChars), "--"] };
    ref.map[name] = {
      ...entry,
      command: proxyPrefix.command,
      args: [...proxyPrefix.args, origCmd, ...origArgs],
    };
    wrapped.push(name);
  }

  return { config: next, wrapped, skipped };
}

/**
 * Cleanly restores MCP servers previously wrapped by `wrapMcpServersInConfig`.
 */
export function unwrapMcpServersInConfig(configObj, { targets = ["all"] } = {}) {
  const next = structuredClone(configObj && typeof configObj === "object" ? configObj : {});
  const ref = getServerMapRef(next);
  if (!ref) return { config: next, unwrapped: [] };

  const targetList = Array.isArray(targets)
    ? targets.map((t) => String(t || "").trim()).filter(Boolean)
    : String(targets || "all").split(",").map((s) => s.trim()).filter(Boolean);
  const unwrapAll = targetList.length === 0 || targetList.includes("all") || targetList.includes("*");
  const targetSet = new Set(targetList);
  const unwrapped = [];

  for (const [name, entry] of Object.entries(ref.map)) {
    if (!unwrapAll && !targetSet.has(name)) continue;
    if (!isAlreadyProxiedEntry(entry)) continue;
    const args = entry.args.map(String);
    const sepIdx = args.indexOf("--");
    if (sepIdx === -1 || sepIdx + 1 >= args.length) continue;
    const origCmd = args[sepIdx + 1];
    const origArgs = args.slice(sepIdx + 2);
    ref.map[name] = {
      ...entry,
      command: origCmd,
      args: origArgs,
    };
    unwrapped.push(name);
  }

  return { config: next, unwrapped };
}

export function applyMcpProxyWrapToClients({
  mode = "wrap",
  targets = ["all"],
  configPath = null,
  homeDir = os.homedir(),
  platform = process.platform,
  appData = process.env.APPDATA,
  serverEntry = SERVER_ENTRY,
  useNpx = false,
  maxChars = 2500,
  dryRun = false,
} = {}) {
  const candidateFiles = [];
  if (configPath) {
    candidateFiles.push(path.resolve(configPath));
  } else {
    candidateFiles.push(
      path.join(homeDir, ".gemini", "config", "mcp_config.json"),
      path.join(homeDir, ".cursor", "mcp.json"),
      path.join(homeDir, ".claude.json")
    );
    if (platform === "win32") {
      const base = appData || path.join(homeDir, "AppData", "Roaming");
      candidateFiles.push(path.join(base, "Claude", "claude_desktop_config.json"));
    } else if (platform === "darwin") {
      candidateFiles.push(
        path.join(homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json")
      );
    } else {
      candidateFiles.push(path.join(homeDir, ".config", "Claude", "claude_desktop_config.json"));
    }
  }

  const results = [];
  for (const file of candidateFiles) {
    if (!fs.existsSync(file)) continue;
    const existing = readJsonSafe(file);
    if (mode === "unwrap") {
      const res = unwrapMcpServersInConfig(existing, { targets });
      if (res.unwrapped.length > 0) {
        writeJsonEnsuringDir(file, res.config, dryRun);
      }
      results.push({ file, changed: res.unwrapped, mode });
    } else {
      const res = wrapMcpServersInConfig(existing, { targets, serverEntry, useNpx, maxChars });
      if (res.wrapped.length > 0) {
        writeJsonEnsuringDir(file, res.config, dryRun);
      }
      results.push({ file, changed: res.wrapped, skipped: res.skipped, mode });
    }
  }
  return results;
}

function toPosixPath(p) {
  return p.replace(/\\/g, "/");
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Failed to parse existing JSON config ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function writeFileEnsuringDir(filePath, content, dryRun) {
  if (dryRun) {
    console.log(`[dry-run] write ${filePath}`);
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  console.log(`[ok] wrote ${filePath}`);
}

function writeJsonEnsuringDir(filePath, obj, dryRun) {
  writeFileEnsuringDir(filePath, `${JSON.stringify(obj, null, 2)}\n`, dryRun);
}

function removeIfExists(targetPath, dryRun) {
  if (!fs.existsSync(targetPath)) return;
  if (dryRun) {
    console.log(`[dry-run] remove legacy ${targetPath}`);
    return;
  }
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
    console.log(`[ok] removed legacy ${targetPath}`);
  } catch (err) {
    console.warn(
      `[warn] could not remove legacy ${targetPath} (${err.code || err.message}); uninstall/remove it manually after closing the client.`
    );
  }
}

function stripLegacyBlock(md, startTag, endTag) {
  const s = md.indexOf(startTag);
  const e = md.indexOf(endTag);
  if (s === -1 || e === -1 || e <= s) return md;
  const before = md.slice(0, s).trimEnd();
  const after = md.slice(e + endTag.length).trimStart();
  return [before, after].filter(Boolean).join("\n\n");
}

export function buildMcpEntry({
  serverEntry = SERVER_ENTRY,
  useNpx = false,
  opencodeBin,
  defaultModel,
  fallbackModels = DEFAULT_FREE_FALLBACK_MODELS,
  rotationStrategy = "priority",
  privacyProfile = "free",
  githubRepo = null,
  standalone = false,
} = {}) {
  const env = {};
  if (opencodeBin) env.AI_DELEGATOR_OPENCODE_BIN = toPosixPath(opencodeBin);
  if (defaultModel) env.AI_DELEGATOR_DEFAULT_MODEL = defaultModel;
  const fbList = Array.isArray(fallbackModels)
    ? fallbackModels.filter(Boolean)
    : String(fallbackModels || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  if (fbList.length > 0) {
    env.AI_DELEGATOR_FALLBACK_MODELS = fbList.join(",");
  }
  if (rotationStrategy) {
    env.AI_DELEGATOR_ROTATION_STRATEGY = rotationStrategy;
  }
  if (privacyProfile && privacyProfile !== "free") {
    env.AI_DELEGATOR_PRIVACY_PROFILE = privacyProfile;
  }
  if (githubRepo) {
    env.AI_DELEGATOR_GITHUB_REPO = githubRepo;
  }
  if (standalone) env.AI_DELEGATOR_STANDALONE = "1";

  const entry = useNpx
    ? {
        command: "npx",
        args: ["-y", "ai-delegator"],
      }
    : {
        command: "node",
        args: [toPosixPath(serverEntry)],
      };
  if (Object.keys(env).length > 0) entry.env = env;
  return entry;
}

function loadTemplates() {
  const readSkill = (name, fallbackPath) => {
    const p = path.join(ROOT_DIR, "skills", name, "SKILL.md");
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : fs.readFileSync(fallbackPath, "utf8");
  };
  return {
    agentsMd: fs.readFileSync(path.join(ROOT_DIR, "templates", "AGENTS.md"), "utf8"),
    skillMd: fs.readFileSync(path.join(ROOT_DIR, "templates", "SKILL.md"), "utf8"),
    skillUiMd: readSkill("ai-delegate-ui", path.join(ROOT_DIR, "templates", "SKILL.md")),
    skillCriticMd: readSkill("ai-critic", path.join(ROOT_DIR, "templates", "SKILL.md")),
    cursorRule: fs.readFileSync(
      path.join(ROOT_DIR, "templates", "cursor-rule.mdc"),
      "utf8"
    ),
    safePerms: fs.readFileSync(
      path.join(ROOT_DIR, "templates", "opencode-safe-permissions.json"),
      "utf8"
    ),
    logoSvg: fs.readFileSync(path.join(ROOT_DIR, "assets", "logo.svg"), "utf8"),
  };
}

export function installAntigravity(options) {
  const { homeDir = os.homedir(), mcpEntry, dryRun = false } = options;
  const templates = loadTemplates();
  const pluginsRoot = path.join(homeDir, ".gemini", "config", "plugins");
  const pluginDir = path.join(pluginsRoot, "ai-delegator");

  // Clean up legacy opencode-delegator plugin dir to avoid duplicate MCP/rules
  removeIfExists(path.join(pluginsRoot, "opencode-delegator"), dryRun);

  const pluginJson = {
    name: "ai-delegator",
    displayName: "AI-Delegator",
    version: "2.9.1",
    description:
      "Delegate coding, refactoring, testing, and repo audits to worker CLIs (OpenCode) via MCP with a hardened Git Safety Gateway, model rotation, and privacy profiles.",
    logo: "assets/logo.svg",
    suggestedPrompts: [
      "Check AI-Delegator status and list available worker models",
      "Delegate writing unit tests for this module via AI-Delegator and verify with npm test",
      "Run a read-only AI-Delegator audit to map this repository's architecture",
    ],
  };

  const mcpConfig = {
    mcpServers: {
      "ai-delegator": mcpEntry,
    },
  };

  writeJsonEnsuringDir(path.join(pluginDir, "plugin.json"), pluginJson, dryRun);
  writeJsonEnsuringDir(path.join(pluginDir, "mcp_config.json"), mcpConfig, dryRun);
  writeFileEnsuringDir(
    path.join(pluginDir, "rules", "AGENTS.md"),
    templates.agentsMd,
    dryRun
  );
  writeFileEnsuringDir(
    path.join(pluginDir, "skills", "ai-delegate", "SKILL.md"),
    templates.skillMd,
    dryRun
  );
  writeFileEnsuringDir(
    path.join(pluginDir, "skills", "ai-delegate-ui", "SKILL.md"),
    templates.skillUiMd,
    dryRun
  );
  writeFileEnsuringDir(
    path.join(pluginDir, "skills", "ai-critic", "SKILL.md"),
    templates.skillCriticMd,
    dryRun
  );
  writeFileEnsuringDir(
    path.join(pluginDir, "assets", "logo.svg"),
    templates.logoSvg,
    dryRun
  );

  return pluginDir;
}

export function installCursor(options) {
  const { homeDir = os.homedir(), mcpEntry, dryRun = false } = options;
  const templates = loadTemplates();
  const cursorDir = path.join(homeDir, ".cursor");
  const mcpPath = path.join(cursorDir, "mcp.json");
  const rulePath = path.join(cursorDir, "rules", "ai-delegator.mdc");

  const existing = readJsonSafe(mcpPath);
  const nextServers = { ...(existing.mcpServers || {}) };
  delete nextServers["opencode-delegator"];
  nextServers["ai-delegator"] = mcpEntry;

  writeJsonEnsuringDir(mcpPath, { ...existing, mcpServers: nextServers }, dryRun);
  writeFileEnsuringDir(rulePath, templates.cursorRule, dryRun);
  removeIfExists(
    path.join(cursorDir, "rules", "opencode-delegator.mdc"),
    dryRun
  );
  return { mcpPath, rulePath };
}

export function installClaudeCode(options) {
  const {
    homeDir = os.homedir(),
    mcpEntry,
    dryRun = false,
    updateClaudeMd = true,
  } = options;
  const templates = loadTemplates();
  const claudeDir = path.join(homeDir, ".claude");
  const claudeJsonPath = path.join(homeDir, ".claude.json");
  const skillPath = path.join(claudeDir, "skills", "ai-delegate", "SKILL.md");
  const claudeMdPath = path.join(claudeDir, "CLAUDE.md");

  const mcpPayload = { type: "stdio", ...mcpEntry };

  const mergeClaudeJson = (targetFile) => {
    const existing = readJsonSafe(targetFile);
    const nextServers = { ...(existing.mcpServers || {}) };
    delete nextServers["opencode-delegator"];
    nextServers["ai-delegator"] = mcpPayload;
    writeJsonEnsuringDir(
      targetFile,
      { ...existing, mcpServers: nextServers },
      dryRun
    );
  };

  mergeClaudeJson(claudeJsonPath);

  const nestedClaudeJsonPath = path.join(claudeDir, ".claude.json");
  if (fs.existsSync(nestedClaudeJsonPath)) {
    mergeClaudeJson(nestedClaudeJsonPath);
  }

  writeFileEnsuringDir(skillPath, templates.skillMd, dryRun);
  writeFileEnsuringDir(
    path.join(claudeDir, "skills", "ai-delegate-ui", "SKILL.md"),
    templates.skillUiMd,
    dryRun
  );
  writeFileEnsuringDir(
    path.join(claudeDir, "skills", "ai-critic", "SKILL.md"),
    templates.skillCriticMd,
    dryRun
  );
  removeIfExists(path.join(claudeDir, "skills", "opencode-delegate"), dryRun);

  if (updateClaudeMd) {
    let existingMd = fs.existsSync(claudeMdPath)
      ? fs.readFileSync(claudeMdPath, "utf8")
      : "";
    existingMd = stripLegacyBlock(
      existingMd,
      LEGACY_CLAUDE_START,
      LEGACY_CLAUDE_END
    );
    const block = `${CLAUDE_MD_START}\n${templates.agentsMd.trim()}\n${CLAUDE_MD_END}`;
    let nextMd;
    const startIdx = existingMd.indexOf(CLAUDE_MD_START);
    const endIdx = existingMd.indexOf(CLAUDE_MD_END);
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      nextMd =
        existingMd.slice(0, startIdx) +
        block +
        existingMd.slice(endIdx + CLAUDE_MD_END.length);
    } else if (existingMd.trim().length > 0) {
      nextMd = `${existingMd.trimEnd()}\n\n${block}\n`;
    } else {
      nextMd = `${block}\n`;
    }
    writeFileEnsuringDir(claudeMdPath, nextMd, dryRun);
  }

  return { claudeJsonPath, skillPath, claudeMdPath };
}

export function installClaudeDesktop(options) {
  const {
    homeDir = os.homedir(),
    platform = process.platform,
    appData = process.env.APPDATA,
    mcpEntry,
    dryRun = false,
  } = options;

  let configPath;
  if (platform === "win32") {
    const base = appData || path.join(homeDir, "AppData", "Roaming");
    configPath = path.join(base, "Claude", "claude_desktop_config.json");
  } else if (platform === "darwin") {
    configPath = path.join(
      homeDir,
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json"
    );
  } else {
    configPath = path.join(
      homeDir,
      ".config",
      "Claude",
      "claude_desktop_config.json"
    );
  }

  const existing = readJsonSafe(configPath);
  const nextServers = { ...(existing.mcpServers || {}) };
  delete nextServers["opencode-delegator"];
  nextServers["ai-delegator"] = mcpEntry;

  writeJsonEnsuringDir(
    configPath,
    { ...existing, mcpServers: nextServers },
    dryRun
  );
  return { configPath };
}

export function installOpenCodePermissions(options = {}) {
  const {
    homeDir = os.homedir(),
    xdgConfigHome = process.env.XDG_CONFIG_HOME,
    dryRun = false,
  } = options;
  const configBase = xdgConfigHome || path.join(homeDir, ".config");
  const configPath = path.join(configBase, "opencode", "opencode.json");

  const existing = readJsonSafe(configPath);
  const next = { ...existing };

  if (Array.isArray(existing.permissions)) {
    // OpenCode v2 `permissions` array format: append missing deny rules idempotently
    const rules = [...existing.permissions];
    const hasRule = (action, resource) =>
      rules.some(
        (r) =>
          r &&
          r.action === action &&
          r.resource === resource &&
          r.effect === "deny"
      );
    for (const resource of Object.keys(RUNTIME_SECRET_READ_DENIES)) {
      if (!hasRule("read", resource)) {
        rules.push({ action: "read", resource, effect: "deny" });
      }
    }
    for (const resource of Object.keys({
      ...RUNTIME_DESTRUCTIVE_BASH_DENIES,
      ...RUNTIME_SECRET_BASH_DENIES,
    })) {
      if (!hasRule("shell", resource)) {
        rules.push({ action: "shell", resource, effect: "deny" });
      }
    }
    next.permissions = rules;
  } else {
    const prevPerm =
      existing.permission &&
      typeof existing.permission === "object" &&
      !Array.isArray(existing.permission)
        ? existing.permission
        : {};
    const prevRead =
      prevPerm.read && typeof prevPerm.read === "object" && !Array.isArray(prevPerm.read)
        ? prevPerm.read
        : {};
    const prevBash =
      prevPerm.bash && typeof prevPerm.bash === "object" && !Array.isArray(prevPerm.bash)
        ? prevPerm.bash
        : {};

    next.permission = {
      ...prevPerm,
      read: {
        "*": "allow",
        ...prevRead,
        ...RUNTIME_SECRET_READ_DENIES,
      },
      bash: {
        "*": "allow",
        ...prevBash,
        ...RUNTIME_DESTRUCTIVE_BASH_DENIES,
        ...RUNTIME_SECRET_BASH_DENIES,
      },
    };
  }

  writeJsonEnsuringDir(configPath, next, dryRun);
  return { configPath };
}

export function generatePortableConfigs(options) {
  const {
    outDir = path.join(ROOT_DIR, "generated-configs"),
    mcpEntry,
    dryRun = false,
  } = options;
  const templates = loadTemplates();

  writeJsonEnsuringDir(
    path.join(outDir, "mcp-standard.json"),
    { mcpServers: { "ai-delegator": mcpEntry } },
    dryRun
  );

  writeJsonEnsuringDir(
    path.join(outDir, "vscode-mcp.json"),
    { servers: { "ai-delegator": { type: "stdio", ...mcpEntry } } },
    dryRun
  );

  writeJsonEnsuringDir(
    path.join(outDir, "claude-code-plugin", ".claude-plugin", "plugin.json"),
    {
      name: "ai-delegator",
      version: "2.9.1",
      description:
        "Delegate execution-heavy coding tasks via AI-Delegator MCP with Git Safety Gateway, model rotation, and compact summaries.",
    },
    dryRun
  );
  writeJsonEnsuringDir(
    path.join(outDir, "claude-code-plugin", ".mcp.json"),
    { mcpServers: { "ai-delegator": { type: "stdio", ...mcpEntry } } },
    dryRun
  );
  writeFileEnsuringDir(
    path.join(
      outDir,
      "claude-code-plugin",
      "skills",
      "ai-delegate",
      "SKILL.md"
    ),
    templates.skillMd,
    dryRun
  );
  writeFileEnsuringDir(
    path.join(
      outDir,
      "claude-code-plugin",
      "skills",
      "ai-delegate-ui",
      "SKILL.md"
    ),
    templates.skillUiMd,
    dryRun
  );
  writeFileEnsuringDir(
    path.join(
      outDir,
      "claude-code-plugin",
      "skills",
      "ai-critic",
      "SKILL.md"
    ),
    templates.skillCriticMd,
    dryRun
  );

  writeJsonEnsuringDir(
    path.join(outDir, "cursor-project", ".cursor", "mcp.json"),
    { mcpServers: { "ai-delegator": mcpEntry } },
    dryRun
  );
  writeFileEnsuringDir(
    path.join(
      outDir,
      "cursor-project",
      ".cursor",
      "rules",
      "ai-delegator.mdc"
    ),
    templates.cursorRule,
    dryRun
  );

  writeFileEnsuringDir(path.join(outDir, "AGENTS.md"), templates.agentsMd, dryRun);
  writeFileEnsuringDir(
    path.join(outDir, "opencode-safe-permissions.json"),
    templates.safePerms,
    dryRun
  );

  return outDir;
}

const VALID_TARGETS = new Set([
  "all",
  "antigravity",
  "cursor",
  "claude-code",
  "claude-desktop",
  "opencode-permissions",
  "portable",
]);
const VALID_PRIVACY = new Set(["free", "private", "local"]);
const VALID_STRATEGIES = new Set(["priority", "round-robin", "round_robin", "rr"]);

export function parseArgs(argv) {
  const opts = {
    targets: [],
    opencodeBin: null,
    defaultModel: null,
    preset: null,
    fallbackModels: DEFAULT_FREE_FALLBACK_MODELS,
    fallbackModelsExplicit: false,
    rotationStrategy: "priority",
    privacyProfile: "free",
    privacyExplicit: false,
    standalone: false,
    useNpx: false,
    githubRepo: null,
    wrapMcp: null,
    unwrapMcp: null,
    proxyMaxChars: 2500,
    configPath: null,
    dryRun: false,
    noClaudeMd: false,
    noOpenCodePermissions: false,
    help: false,
  };

  const nextValue = (flag, idx) => {
    const val = argv[idx + 1];
    if (val === undefined || val.startsWith("--")) {
      throw new Error(`Missing value for option ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--standalone") opts.standalone = true;
    else if (arg === "--npx") opts.useNpx = true;
    else if (arg === "--no-claude-md") opts.noClaudeMd = true;
    else if (arg === "--no-opencode-permissions") opts.noOpenCodePermissions = true;
    else if (arg === "--github-repo") {
      opts.githubRepo = nextValue(arg, i);
      i += 1;
    }
    else if (arg === "--target" || arg === "-t") {
      const val = nextValue(arg, i);
      i += 1;
      const list = val
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      for (const t of list) {
        if (!VALID_TARGETS.has(t)) {
          throw new Error(
            `Unknown target "${t}". Valid targets: ${Array.from(VALID_TARGETS).join(", ")}`
          );
        }
      }
      opts.targets.push(...list);
    } else if (arg === "--opencode-bin") {
      opts.opencodeBin = nextValue(arg, i);
      i += 1;
    } else if (arg === "--preset") {
      const val = nextValue(arg, i).trim().toLowerCase();
      i += 1;
      if (!Object.prototype.hasOwnProperty.call(WORKER_PRESETS, val)) {
        throw new Error(
          `Unknown --preset "${val}". Expected: ${Object.keys(WORKER_PRESETS).join(", ")}.`
        );
      }
      opts.preset = val;
    } else if (arg === "--wrap-mcp") {
      opts.wrapMcp = nextValue(arg, i);
      i += 1;
    } else if (arg === "--unwrap-mcp") {
      opts.unwrapMcp = nextValue(arg, i);
      i += 1;
    } else if (arg === "--proxy-max-chars") {
      opts.proxyMaxChars = Number(nextValue(arg, i)) || 2500;
      i += 1;
    } else if (arg === "--config") {
      opts.configPath = nextValue(arg, i);
      i += 1;
    } else if (arg === "--model") {
      opts.defaultModel = nextValue(arg, i);
      i += 1;
    } else if (arg === "--fallback-models") {
      opts.fallbackModels = nextValue(arg, i);
      opts.fallbackModelsExplicit = true;
      i += 1;
    } else if (arg === "--rotation-strategy") {
      const val = nextValue(arg, i).trim().toLowerCase();
      i += 1;
      if (!VALID_STRATEGIES.has(val)) {
        throw new Error(
          `Invalid --rotation-strategy "${val}". Expected: priority or round-robin.`
        );
      }
      opts.rotationStrategy = val === "priority" ? "priority" : "round-robin";
    } else if (arg === "--privacy") {
      const val = nextValue(arg, i).trim().toLowerCase();
      i += 1;
      if (!VALID_PRIVACY.has(val)) {
        throw new Error(
          `Invalid --privacy "${val}". Expected: free, private, or local.`
        );
      }
      opts.privacyProfile = val;
      opts.privacyExplicit = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (opts.preset) {
    const p = WORKER_PRESETS[opts.preset];
    if (!opts.fallbackModelsExplicit) opts.fallbackModels = p.fallbackModels;
    if (!opts.privacyExplicit) opts.privacyProfile = p.privacyProfile;
  }

  if (opts.targets.length === 0 && !opts.wrapMcp && !opts.unwrapMcp) opts.targets = ["all"];
  return opts;
}

function printHelp() {
  console.log(`ai-delegator installer

Usage:
  node bin/install.mjs [options]

Options:
  --target, -t <list>             antigravity, cursor, claude-code, claude-desktop,
                                  opencode-permissions, portable, all (default: all)
  --opencode-bin <path>           Explicit path to opencode / opencode-cli binary
  --model <provider/id>           Set AI_DELEGATOR_DEFAULT_MODEL in MCP env
  --fallback-models <m1,m2,...>   Comma-separated rotation pool (defaults to OpenCode free models)
  --rotation-strategy <mode>      priority (default) or round-robin
  --privacy <profile>             free (default), private, or local (Ollama/LM Studio only)
  --github-repo <owner/repo>      GitHub repo slug for automatic update notifications
  --npx                           Configure MCP clients to invoke \`npx -y ai-delegator\`
  --standalone                    Set AI_DELEGATOR_STANDALONE=1 in MCP env
  --no-claude-md                  Do not update ~/.claude/CLAUDE.md
  --no-opencode-permissions       Do not harden ~/.config/opencode/opencode.json
  --preset <name>                 Worker model preset: free, budget-pro (DeepSeek/Qwen/Flash APIs, no 429s), local (Ollama/LM Studio)
  --wrap-mcp <all|n1,n2>          Zero-Loss Mode: wrap heavy external stdio MCP servers (Blender/DB/GitHub) with --proxy
  --unwrap-mcp <all|n1,n2>        Restore MCP servers previously wrapped by --wrap-mcp
  --proxy-max-chars <n>           Max chars returned by --wrap-mcp proxy (default: 2500)
  --config <path>                 Explicit MCP JSON config path for --wrap-mcp / --unwrap-mcp
  --dry-run                       Print actions without writing files
  --help, -h                      Show this help
`);
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[error] ${err instanceof Error ? err.message : String(err)}`);
    console.error("Run with --help for usage.");
    process.exit(1);
  }
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.wrapMcp || opts.unwrapMcp) {
    const mode = opts.unwrapMcp ? "unwrap" : "wrap";
    const rawTargets = opts.unwrapMcp || opts.wrapMcp;
    const res = applyMcpProxyWrapToClients({
      mode,
      targets: rawTargets.split(",").map((s) => s.trim()).filter(Boolean),
      configPath: opts.configPath,
      useNpx: opts.useNpx,
      maxChars: opts.proxyMaxChars,
      dryRun: opts.dryRun,
    });
    const totalChanged = res.reduce((acc, r) => acc + r.changed.length, 0);
    console.log(
      `[info] MCP proxy ${mode}: ${totalChanged} server(s) updated across ${res.length} config file(s).`
    );
    if (opts.targets.length === 0) {
      console.log("\nDone! Restart or reload your MCP client if it does not hot-reload MCP servers.");
      return;
    }
  }

  const resolved = resolveOpenCodeBinary(opts.opencodeBin);
  const opencodeBin = resolved.path || opts.opencodeBin || undefined;
  if (opencodeBin) {
    console.log(`[info] OpenCode binary: ${opencodeBin} (${resolved.source})`);
  } else {
    console.warn(
      `[warn] OpenCode binary not found automatically. Server will resolve it at runtime or via AI_DELEGATOR_OPENCODE_BIN.`
    );
  }

  const mcpEntry = buildMcpEntry({
    useNpx: opts.useNpx,
    opencodeBin,
    defaultModel: opts.defaultModel,
    fallbackModels: opts.fallbackModels,
    rotationStrategy: opts.rotationStrategy,
    privacyProfile: opts.privacyProfile,
    githubRepo: opts.githubRepo,
    standalone: opts.standalone,
  });

  const expanded = new Set(
    opts.targets.includes("all")
      ? [
          "antigravity",
          "cursor",
          "claude-code",
          "claude-desktop",
          ...(opts.noOpenCodePermissions ? [] : ["opencode-permissions"]),
          "portable",
        ]
      : opts.targets
  );

  if (expanded.has("antigravity")) installAntigravity({ mcpEntry, dryRun: opts.dryRun });
  if (expanded.has("cursor")) installCursor({ mcpEntry, dryRun: opts.dryRun });
  if (expanded.has("claude-code")) {
    installClaudeCode({
      mcpEntry,
      dryRun: opts.dryRun,
      updateClaudeMd: !opts.noClaudeMd,
    });
  }
  if (expanded.has("claude-desktop")) installClaudeDesktop({ mcpEntry, dryRun: opts.dryRun });
  if (expanded.has("opencode-permissions")) {
    installOpenCodePermissions({ dryRun: opts.dryRun });
  }
  if (expanded.has("portable")) generatePortableConfigs({ mcpEntry, dryRun: opts.dryRun });

  console.log("\nDone! Restart or reload your MCP client if it does not hot-reload MCP servers.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
