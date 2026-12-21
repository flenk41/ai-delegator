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
      const real = fs.realpathSync(candidate);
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
      resolved = fs.realpathSync(resolved);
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
    const models = Array.isArray(parsed.models)
      ? parsed.models.filter((m) => typeof m === "string" && m.trim())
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
      _ignoredVerifyCmd: ignoredVerifyCmd,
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

  return {
    ...rootCfg,
    ...cwdCfg,
    privacy: rootCfg.privacy || cwdCfg.privacy ? strictestPrivacy : undefined,
    _ignoredVerifyCmd: Boolean(rootCfg._ignoredVerifyCmd || cwdCfg._ignoredVerifyCmd),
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
