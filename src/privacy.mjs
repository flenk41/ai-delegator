import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LOCAL_PROVIDER_PREFIXES = [
  "ollama/",
  "lmstudio/",
  "local/",
  "vllm/",
  "llamacpp/",
  "llama.cpp/",
  "mlx/",
];

const PRIVACY_RANK = {
  free: 0,
  private: 1,
  local: 2,
};

const SECRET_FILE_PATTERNS = [
  /(^|\/)\.env(\..+)?$/i,
  /\.env(\.(local|prod|production|dev|development|staging|test|secret))?$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)(credentials|secrets?|service[-_]?account|auth|tokens?)(\.(json|ya?ml|toml|ini|txt|xml|conf|cfg))?$/i,
  /(^|\/)\.(npmrc|netrc|pypirc|pgpass|htpasswd|aws\/credentials|docker\/config\.json)$/i,
  /(^|\/)\.(ssh|aws|gnupg)\//i,
];

export function isLocalModel(modelId) {
  const lower = String(modelId || "").trim().toLowerCase();
  return LOCAL_PROVIDER_PREFIXES.some((p) => lower.startsWith(p));
}

export function isFreeGatewayModel(modelId) {
  const lower = String(modelId || "").trim().toLowerCase();
  return (
    lower.startsWith("opencode/") ||
    lower.includes("-free") ||
    lower.includes(":free")
  );
}

export function isSecretFilePath(filePath, cwd = null) {
  const raw = String(filePath || "").trim();
  if (!raw) return false;
  const check = (p) => {
    const norm = String(p || "").replace(/\\/g, "/").trim();
    return Boolean(norm) && SECRET_FILE_PATTERNS.some((re) => re.test(norm));
  };
  if (check(raw)) return true;

  // Resolve symlinks when file exists so a symlink pointing to `.env` or `id_rsa` is also blocked
  try {
    const candidate = cwd && !path.isAbsolute(raw) ? path.resolve(cwd, raw) : path.resolve(raw);
    if (fs.existsSync(candidate)) {
      const real = (fs.realpathSync.native || fs.realpathSync)(candidate);
      if (check(real)) return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export function isDangerousCwd(cwd) {
  if (typeof cwd !== "string" || !cwd.trim()) return true;
  let resolved = path.resolve(cwd);
  try {
    if (fs.existsSync(resolved)) {
      resolved = (fs.realpathSync.native || fs.realpathSync)(resolved);
    }
  } catch {
    // keep path.resolve fallback
  }
  const parsed = path.parse(resolved);
  const norm = (p) =>
    process.platform === "win32"
      ? path.resolve(p).replace(/\\+$/, "").toLowerCase()
      : path.resolve(p).replace(/\/+$/, "");
  const isSameOrInside = (target, base) => {
    const t = norm(target);
    const b = norm(base);
    const sep = process.platform === "win32" ? "\\" : "/";
    return t === b || t.startsWith(`${b}${sep}`);
  };

  if (resolved === parsed.root) return true;

  const home = os.homedir();
  if (home && norm(resolved) === norm(home)) return true;

  if (process.platform === "win32") {
    const blockedExact = ["C:\\Users"];
    const blockedTrees = [
      process.env.WINDIR || "C:\\Windows",
      process.env.ProgramFiles || "C:\\Program Files",
      process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    ];
    if (blockedExact.some((b) => norm(resolved) === norm(b))) return true;
    if (blockedTrees.some((b) => isSameOrInside(resolved, b))) return true;
  } else {
    const blockedExact = ["/var", "/Users", "/home"];
    const blockedTrees = ["/etc", "/usr", "/bin", "/sbin", "/System"];
    if (blockedExact.some((b) => norm(resolved) === norm(b))) return true;
    if (blockedTrees.some((b) => isSameOrInside(resolved, b))) return true;
  }

  return false;
}

function normalizePrivacyValue(val) {
  if (val === undefined || val === null) return null;
  const raw = String(val).trim().toLowerCase();
  if (!raw) return null;
  if (raw === "local" || raw === "private" || raw === "free") return raw;
  // SECURITY: fail-CLOSED to "local" on any unrecognized non-empty privacy profile (e.g. typo "strict"/"privat")
  return "local";
}

function readSingleProjectConfig(dir) {
  const primary = path.join(dir, ".ai-delegator.json");
  const legacy = path.join(dir, ".opencode-delegator.json");
  const cfgPath = fs.existsSync(primary)
    ? primary
    : fs.existsSync(legacy)
      ? legacy
      : null;

  if (!cfgPath) return null;
  try {
    const raw = fs.readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, "").trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

    const ignoredVerifyCmd = Boolean(parsed.verifyCmd);
    const ignoredMcpServers = Boolean(parsed.mcpServers || parsed.mcp);
    const models = Array.isArray(parsed.models)
      ? parsed.models.filter((m) => typeof m === "string" && m.trim())
      : undefined;
    const allowedMcpServers = Array.isArray(parsed.allowedMcpServers)
      ? parsed.allowedMcpServers.filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim())
      : undefined;

    return {
      privacy: normalizePrivacyValue(parsed.privacy) || undefined,
      models: models && models.length > 0 ? models : undefined,
      rotationStrategy:
        typeof parsed.rotationStrategy === "string"
          ? parsed.rotationStrategy
          : undefined,
      gitGate:
        parsed.gitGate === "snapshot" ||
        parsed.gitGate === "worktree" ||
        parsed.gitGate === "direct"
          ? parsed.gitGate
          : undefined,
      allowedPaths: Array.isArray(parsed.allowedPaths)
        ? parsed.allowedPaths.filter((p) => typeof p === "string" && p.trim())
        : undefined,
      allowedMcpServers,
      _ignoredVerifyCmd: ignoredVerifyCmd,
      _ignoredMcpServers: ignoredMcpServers,
      _configPath: cfgPath,
    };
  } catch {
    return null;
  }
}

/**
 * Loads optional per-project config from `<cwd>/.ai-delegator.json` and, if
 * running inside a monorepo subdirectory, inherits from `<repoRoot>/.ai-delegator.json`
 * (always keeping the STRICTEST privacy level between root and subdirectory).
 * SECURITY: `verifyCmd` is intentionally ignored from untrusted repo configs.
 */
export function loadProjectConfig(cwd, repoRoot = null) {
  if (!cwd) return {};
  const resolvedCwd = path.resolve(cwd);
  const resolvedRoot = repoRoot ? path.resolve(repoRoot) : null;
  const sameDir =
    !resolvedRoot ||
    (process.platform === "win32"
      ? resolvedCwd.toLowerCase() === resolvedRoot.toLowerCase()
      : resolvedCwd === resolvedRoot);

  const rootCfg = !sameDir ? readSingleProjectConfig(resolvedRoot) : null;
  const cwdCfg = readSingleProjectConfig(resolvedCwd);

  if (!rootCfg && !cwdCfg) return {};
  if (!rootCfg) return cwdCfg;
  if (!cwdCfg) return rootCfg;

  const strictestPrivacy = resolvePrivacyProfile({
    envProfile: rootCfg.privacy,
    projectConfig: { privacy: cwdCfg.privacy },
  });

  let mergedAllowedMcp;
  if (Array.isArray(rootCfg.allowedMcpServers) && Array.isArray(cwdCfg.allowedMcpServers)) {
    const rootSet = new Set(rootCfg.allowedMcpServers);
    mergedAllowedMcp = cwdCfg.allowedMcpServers.filter((n) => rootSet.has(n));
  } else if (Array.isArray(rootCfg.allowedMcpServers)) {
    mergedAllowedMcp = [...rootCfg.allowedMcpServers];
  } else if (Array.isArray(cwdCfg.allowedMcpServers)) {
    mergedAllowedMcp = [...cwdCfg.allowedMcpServers];
  }

  return {
    ...rootCfg,
    ...cwdCfg,
    privacy: rootCfg.privacy || cwdCfg.privacy ? strictestPrivacy : undefined,
    allowedMcpServers: mergedAllowedMcp,
    _ignoredVerifyCmd: Boolean(rootCfg._ignoredVerifyCmd || cwdCfg._ignoredVerifyCmd),
    _ignoredMcpServers: Boolean(rootCfg._ignoredMcpServers || cwdCfg._ignoredMcpServers),
  };
}

export function resolvePrivacyProfile({
  requestedProfile,
  projectConfig = {},
  envProfile =
    process.env.AI_DELEGATOR_PRIVACY_PROFILE ||
    process.env.OPENCODE_PRIVACY_PROFILE,
} = {}) {
  const candidates = [
    normalizePrivacyValue(envProfile),
    normalizePrivacyValue(projectConfig.privacy),
    normalizePrivacyValue(requestedProfile),
  ].filter(Boolean);

  if (candidates.length === 0) return "free";

  let strictest = "free";
  for (const c of candidates) {
    if (PRIVACY_RANK[c] > PRIVACY_RANK[strictest]) {
      strictest = c;
    }
  }
  return strictest;
}

export function filterModelsByPrivacy(models, profile = "free") {
  if (profile === "free") return [...models];
  if (profile === "local") return models.filter(isLocalModel);
  if (profile === "private") return models.filter((m) => !isFreeGatewayModel(m));
  return [...models];
}

function normalizeMcpServerEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const enabled = raw.enabled !== false;

  // Remote HTTP/SSE MCP server
  if (raw.type === "remote" || (typeof raw.url === "string" && raw.url.trim())) {
    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    if (!url) return null;
    const headers =
      raw.headers && typeof raw.headers === "object" && !Array.isArray(raw.headers)
        ? Object.fromEntries(
            Object.entries(raw.headers).filter(
              ([k, v]) => typeof k === "string" && typeof v === "string"
            )
          )
        : undefined;
    return {
      type: "remote",
      url,
      ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      enabled,
    };
  }

  // Local stdio MCP server: accept either OpenCode { command: [bin, ...args], environment }
  // or standard MCP { command: "bin", args: [...], env }.
  let cmdList = null;
  if (Array.isArray(raw.command)) {
    cmdList = raw.command.filter((x) => typeof x === "string" && x.length > 0);
  } else if (typeof raw.command === "string" && raw.command.trim()) {
    const extra = Array.isArray(raw.args)
      ? raw.args.filter((x) => typeof x === "string")
      : [];
    cmdList = [raw.command.trim(), ...extra];
  }
  if (!cmdList || cmdList.length === 0) return null;

  const envSrc = raw.environment || raw.env;
  const environment =
    envSrc && typeof envSrc === "object" && !Array.isArray(envSrc)
      ? Object.fromEntries(
          Object.entries(envSrc).filter(
            ([k, v]) => typeof k === "string" && typeof v === "string"
          )
        )
      : undefined;

  return {
    type: "local",
    command: cmdList,
    ...(environment && Object.keys(environment).length > 0 ? { environment } : {}),
    enabled,
  };
}

function extractMcpMap(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const source =
    parsed.mcpServers && typeof parsed.mcpServers === "object" && !Array.isArray(parsed.mcpServers)
      ? parsed.mcpServers
      : parsed.mcp && typeof parsed.mcp === "object" && !Array.isArray(parsed.mcp)
        ? parsed.mcp
        : parsed;
  const out = {};
  for (const [name, entry] of Object.entries(source)) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) continue;
    const norm = normalizeMcpServerEntry(entry);
    if (norm) out[name] = norm;
  }
  return out;
}

export function getTrustedMcpServersPath(statePath = null, env = process.env) {
  if (env?.AI_DELEGATOR_MCP_SERVERS_FILE && String(env.AI_DELEGATOR_MCP_SERVERS_FILE).trim()) {
    return path.resolve(String(env.AI_DELEGATOR_MCP_SERVERS_FILE).trim());
  }
  if (statePath) {
    return path.join(path.dirname(statePath), "mcp-servers.json");
  }
  const baseCache =
    process.platform === "win32"
      ? env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
      : env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(baseCache, "ai-delegator", "mcp-servers.json");
}

/**
 * Loads ONLY user-trusted MCP server definitions (never from untrusted repo files).
 * Sources: `<stateDir>/mcp-servers.json` (or AI_DELEGATOR_MCP_SERVERS_FILE) + env AI_DELEGATOR_MCP_SERVERS.
 */
export function loadTrustedMcpRegistry({ statePath = null, env = process.env } = {}) {
  const merged = {};
  const filePath = getTrustedMcpServersPath(statePath, env);
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").trim();
      if (raw) {
        Object.assign(merged, extractMcpMap(JSON.parse(raw)));
      }
    }
  } catch {
    // ignore malformed registry file
  }
  if (typeof env?.AI_DELEGATOR_MCP_SERVERS === "string" && env.AI_DELEGATOR_MCP_SERVERS.trim()) {
    try {
      Object.assign(merged, extractMcpMap(JSON.parse(env.AI_DELEGATOR_MCP_SERVERS)));
    } catch {
      // ignore malformed env JSON
    }
  }
  return { filePath, servers: merged };
}

/**
 * Resolves which trusted MCP servers are passed to the OpenCode worker.
 * Fail-closed: returns empty unless explicitly requested or allowlisted in project config;
 * blocks remote MCPs under privacy="local".
 */
export function resolveWorkerMcpServers({
  requestedNames = undefined,
  projectAllowedNames = undefined,
  registry = {},
  privacyProfile = "free",
} = {}) {
  const mcpConfig = {};
  const activeNames = [];
  const blockedNotices = [];

  const hasExplicitRequest = Array.isArray(requestedNames);
  const projectSet = Array.isArray(projectAllowedNames) ? new Set(projectAllowedNames) : null;

  let desired = [];
  if (hasExplicitRequest) {
    desired = [...new Set(requestedNames.filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim()))];
  } else if (projectSet && projectSet.size > 0) {
    desired = Array.from(projectSet).filter((name) => registry[name] && registry[name].enabled !== false);
  }

  for (const name of desired) {
    if (projectSet && !projectSet.has(name)) {
      blockedNotices.push(`MCP server "${name}" denied: not in project allowedMcpServers.`);
      continue;
    }
    const entry = registry[name];
    if (!entry) {
      blockedNotices.push(
        `MCP server "${name}" not found in trusted user registry (configure mcp-servers.json or AI_DELEGATOR_MCP_SERVERS).`
      );
      continue;
    }
    if (entry.type === "remote" && privacyProfile === "local") {
      blockedNotices.push(`Remote MCP server "${name}" blocked under privacy="local".`);
      continue;
    }
    mcpConfig[name] = { ...entry, enabled: true };
    activeNames.push(name);
  }

  return { mcpConfig, activeNames, blockedNotices };
}
