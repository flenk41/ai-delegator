import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_COOLDOWN_SEC = 900;
const MAX_COOLDOWN_SEC = 6 * 3600;

const FREE_MODEL_PREFERENCE = [
  "deepseek",
  "mimo",
  "big-pickle",
  "nemotron-3.5-super",
  "qwen",
  "glm",
  "subq",
  "hy4",
  "flint",
  "iceman",
  "muse",
  "nemotron",
];

const LITE_MODEL_RE =
  /(?:^|[/_.-])(?:lightning|flash-lite|mini|nano|tiny|haiku|small)(?:$|[/_.-])/i;

export function classifyModelTier(model) {
  const s = String(model || "").trim();
  if (!s) return "strong";
  return LITE_MODEL_RE.test(s) ? "lite" : "strong";
}

export function filterModelsByQuality(pool, quality = "auto") {
  const list = Array.isArray(pool) ? pool : [];
  if (String(quality || "auto").toLowerCase() !== "high") return list;
  return list.filter((m) => classifyModelTier(m) !== "lite");
}

let memoryState = {
  cursor: 0,
  cooldowns: {},
  providerCooldowns: {},
  stats: {},
};

export function extractProviderPrefix(modelId) {
  const s = String(modelId || "").trim().toLowerCase();
  const slash = s.indexOf("/");
  if (slash <= 0) return null;
  return s.slice(0, slash);
}

export function isProviderWideQuotaError(text) {
  const s = String(text || "").toLowerCase();
  if (!s) return false;
  const patterns = [
    /free usage (?:limit|exceeded)/,
    /connect a provider/,
    /subscribe to/,
    /insufficient[_\s-]?quota/,
    /out of credits/,
    /credit[s]?\s*(?:exhausted|exceeded|insufficient|balance)/,
    /account[\s_-]?quota/,
    /billing[\s_-]?(?:limit|quota|hard)/,
  ];
  return patterns.some((re) => re.test(s));
}

export function getRotationStatePath() {
  if (process.env.AI_DELEGATOR_ROTATION_STATE_FILE) {
    return process.env.AI_DELEGATOR_ROTATION_STATE_FILE;
  }
  if (process.env.OPENCODE_ROTATION_STATE_FILE) {
    return process.env.OPENCODE_ROTATION_STATE_FILE;
  }
  const baseCache =
    process.env.XDG_CACHE_HOME ||
    (process.platform === "win32"
      ? process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache")
      : path.join(os.homedir(), ".cache"));
  return path.join(baseCache, "ai-delegator", "rotation-state.json");
}

export function getStateDir(statePath = getRotationStatePath()) {
  return path.dirname(statePath);
}

export function getReportsDir(statePath = getRotationStatePath()) {
  return path.join(getStateDir(statePath), "reports");
}

export function loadRotationState(statePath = getRotationStatePath()) {
  try {
    if (fs.existsSync(statePath)) {
      const raw = fs.readFileSync(statePath, "utf8").replace(/^\uFEFF/, "").trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return {
            cursor: Number(parsed.cursor || 0),
            cooldowns:
              parsed.cooldowns &&
              typeof parsed.cooldowns === "object" &&
              !Array.isArray(parsed.cooldowns)
                ? parsed.cooldowns
                : {},
            providerCooldowns:
              parsed.providerCooldowns &&
              typeof parsed.providerCooldowns === "object" &&
              !Array.isArray(parsed.providerCooldowns)
                ? parsed.providerCooldowns
                : {},
            stats:
              parsed.stats &&
              typeof parsed.stats === "object" &&
              !Array.isArray(parsed.stats)
                ? parsed.stats
                : {},
          };
        }
      }
    }
  } catch {
    // Fallback to in-memory state if disk read fails
  }
  return structuredClone(memoryState);
}

export function saveRotationState(state, statePath = getRotationStatePath()) {
  memoryState = structuredClone(state);
  const payload = `${JSON.stringify(state, null, 2)}\n`;
  let tmpPath = null;
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    tmpPath = `${statePath}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmpPath, payload, "utf8");
    try {
      fs.renameSync(tmpPath, statePath);
    } catch {
      fs.writeFileSync(statePath, payload, "utf8");
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
    return true;
  } catch {
    if (tmpPath) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
    return false;
  }
}

export function resetRotationCooldowns(statePath = getRotationStatePath()) {
  const state = loadRotationState(statePath);
  state.cooldowns = {};
  state.providerCooldowns = {};
  state.cursor = 0;
  saveRotationState(state, statePath);
  return state;
}

export function parseModelList(raw) {
  if (!raw) return [];
  return String(raw)
    .split(/[,\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function dedupeModels(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item || "").trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function rankFreeModels(models) {
  const scoreOf = (m) => {
    const lower = m.toLowerCase();
    const litePenalty = classifyModelTier(lower) === "lite" ? 100 : 0;
    for (let i = 0; i < FREE_MODEL_PREFERENCE.length; i += 1) {
      if (lower.includes(FREE_MODEL_PREFERENCE[i])) return litePenalty + i;
    }
    return litePenalty + FREE_MODEL_PREFERENCE.length + 1;
  };
  return [...models].sort((a, b) => {
    const diff = scoreOf(a) - scoreOf(b);
    return diff !== 0 ? diff : a.localeCompare(b);
  });
}

export function getRotationStrategy() {
  const raw = String(
    process.env.AI_DELEGATOR_ROTATION_STRATEGY ||
      process.env.OPENCODE_ROTATION_STRATEGY ||
      "priority"
  ).toLowerCase();
  return raw === "round-robin" || raw === "round_robin" || raw === "rr"
    ? "round-robin"
    : "priority";
}

export function buildModelPool({
  requestedModel,
  defaultModel =
    process.env.AI_DELEGATOR_DEFAULT_MODEL ||
    process.env.OPENCODE_DEFAULT_MODEL,
  fallbackModelsEnv =
    process.env.AI_DELEGATOR_FALLBACK_MODELS ||
    process.env.OPENCODE_FALLBACK_MODELS,
  discoveredFreeModels = [],
  allowFallback = true,
} = {}) {
  const configuredFallbacks = parseModelList(fallbackModelsEnv);

  if (requestedModel && !allowFallback) {
    return [requestedModel];
  }

  const ordered = [];
  if (requestedModel) ordered.push(requestedModel);
  if (defaultModel) ordered.push(defaultModel);
  ordered.push(...configuredFallbacks);
  if (discoveredFreeModels.length > 0) {
    ordered.push(...rankFreeModels(discoveredFreeModels));
  }
  return dedupeModels(ordered);
}

export function isRotatableModelError(text) {
  const s = String(text || "").toLowerCase();
  if (!s) return false;
  const patterns = [
    /\b429\b/,
    /rate[\s_-]?limit/,
    /too many requests/,
    /free usage exceeded/,
    /usage limit/,
    /quota/,
    /insufficient[_\s-]?quota/,
    /credit[s]?\s*(exhausted|exceeded|insufficient|limit|balance)/,
    /out of credits/,
    /limit exceeded/,
    /daily limit/,
    /token limit/,
    /overloaded/,
    /capacity/,
    /\b503\b/,
    /service unavailable/,
    /model[_\s-]?(not found|unavailable|deprecated|disabled)/,
    /provider returned error/,
    /temporarily unavailable/,
  ];
  return patterns.some((re) => re.test(s));
}

export function parseRetryAfterMs(text, now = Date.now()) {
  const s = String(text || "");
  if (!s) return null;

  const msMatch = s.match(/retry[_-]?after[_-]?ms["']?\s*[:=]\s*(\d+)/i);
  if (msMatch) {
    const ms = Number(msMatch[1]);
    if (Number.isFinite(ms) && ms > 0) return ms;
  }

  const secHeaderMatch = s.match(/retry[_-]?after["']?\s*[:=]\s*(\d+)/i);
  if (secHeaderMatch) {
    const sec = Number(secHeaderMatch[1]);
    if (Number.isFinite(sec) && sec > 0) return sec * 1000;
  }

  const humanMatch = s.match(
    /(?:try again|retry|wait|reset[s]?|available)\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec(?:onds?)?|m|min(?:utes?)?|h|hours?)/i
  );
  if (humanMatch) {
    const val = Number(humanMatch[1]);
    const unit = humanMatch[2].toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      if (unit.startsWith("ms") || unit.startsWith("milli")) return val;
      if (unit.startsWith("s")) return val * 1000;
      if (unit.startsWith("m")) return val * 60 * 1000;
      if (unit.startsWith("h")) return val * 3600 * 1000;
    }
  }

  const isoMatch = s.match(
    /\b(20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))\b/
  );
  if (isoMatch) {
    const ts = Date.parse(isoMatch[1]);
    if (Number.isFinite(ts) && ts > now) {
      return Math.min(ts - now, 24 * 3600 * 1000);
    }
  }

  return null;
}

export function markModelCooldown(
  model,
  errorText,
  {
    now = Date.now(),
    statePath = getRotationStatePath(),
    defaultCooldownSec,
  } = {}
) {
  const parsedCooldown = Number(
    defaultCooldownSec ??
      (process.env.AI_DELEGATOR_COOLDOWN_SEC || process.env.OPENCODE_COOLDOWN_SEC)
  );
  const safeDefaultCooldownSec =
    Number.isFinite(parsedCooldown) && parsedCooldown > 0
      ? parsedCooldown
      : DEFAULT_COOLDOWN_SEC;

  const state = loadRotationState(statePath);
  const prev = state.cooldowns[model] || {};
  const hits = Number(prev.hits || 0) + 1;

  const hintedMs = parseRetryAfterMs(errorText, now);
  const backoffSec = Math.min(
    safeDefaultCooldownSec * Math.pow(2, Math.min(hits - 1, 3)),
    MAX_COOLDOWN_SEC
  );
  const cooldownMs = hintedMs
    ? Math.max(5000, Math.min(hintedMs, 24 * 3600 * 1000))
    : backoffSec * 1000;

  state.cooldowns[model] = {
    cooldownUntil: now + cooldownMs,
    hits,
    lastError: String(errorText || "").slice(0, 240),
    updatedAt: now,
  };
  saveRotationState(state, statePath);
  return state.cooldowns[model];
}

export function markProviderCooldown(
  provider,
  errorText,
  {
    now = Date.now(),
    statePath = getRotationStatePath(),
    defaultCooldownSec,
  } = {}
) {
  const key = String(provider || "").trim().toLowerCase();
  if (!key) return null;
  const parsedCooldown = Number(
    defaultCooldownSec ??
      (process.env.AI_DELEGATOR_PROVIDER_COOLDOWN_SEC ||
        process.env.AI_DELEGATOR_COOLDOWN_SEC ||
        process.env.OPENCODE_COOLDOWN_SEC)
  );
  const safeDefaultCooldownSec =
    Number.isFinite(parsedCooldown) && parsedCooldown > 0
      ? parsedCooldown
      : DEFAULT_COOLDOWN_SEC;

  const state = loadRotationState(statePath);
  if (!state.providerCooldowns || typeof state.providerCooldowns !== "object") {
    state.providerCooldowns = {};
  }
  const prev = state.providerCooldowns[key] || {};
  const hits = Number(prev.hits || 0) + 1;
  const hintedMs = parseRetryAfterMs(errorText, now);
  const backoffSec = Math.min(
    safeDefaultCooldownSec * Math.pow(2, Math.min(hits - 1, 2)),
    MAX_COOLDOWN_SEC
  );
  const cooldownMs = hintedMs
    ? Math.max(5000, Math.min(hintedMs, 24 * 3600 * 1000))
    : backoffSec * 1000;

  state.providerCooldowns[key] = {
    cooldownUntil: now + cooldownMs,
    hits,
    lastError: String(errorText || "").slice(0, 240),
    updatedAt: now,
  };
  saveRotationState(state, statePath);
  return state.providerCooldowns[key];
}

export function markModelSuccess(
  model,
  { now = Date.now(), statePath = getRotationStatePath() } = {}
) {
  const state = loadRotationState(statePath);
  if (state.cooldowns[model]) delete state.cooldowns[model];
  const prov = extractProviderPrefix(model);
  if (prov && state.providerCooldowns?.[prov]) {
    delete state.providerCooldowns[prov];
  }
  const prevStats = state.stats[model] || { runs: 0 };
  state.stats[model] = {
    runs: Number(prevStats.runs || 0) + 1,
    lastSuccessAt: now,
  };
  saveRotationState(state, statePath);
  return state;
}

export function getCandidateQueue(
  pool,
  {
    strategy = getRotationStrategy(),
    now = Date.now(),
    statePath = getRotationStatePath(),
    advanceCursor = true,
  } = {}
) {
  const state = loadRotationState(statePath);
  if (!state.providerCooldowns || typeof state.providerCooldowns !== "object") {
    state.providerCooldowns = {};
  }
  let pruned = false;

  const openProviders = [];
  const openProviderMap = new Map();
  for (const [prov, pcd] of Object.entries(state.providerCooldowns)) {
    if (pcd && pcd.cooldownUntil > now) {
      const entry = {
        provider: prov,
        remainingMs: pcd.cooldownUntil - now,
        hits: pcd.hits || 1,
        lastError: pcd.lastError || "",
      };
      openProviders.push(entry);
      openProviderMap.set(prov, entry);
    } else {
      delete state.providerCooldowns[prov];
      pruned = true;
    }
  }

  const healthy = [];
  const cooling = [];

  for (const model of pool) {
    const prov = extractProviderPrefix(model);
    const pcd = prov ? openProviderMap.get(prov) : null;
    if (pcd) {
      cooling.push({
        model,
        remainingMs: pcd.remainingMs,
        hits: pcd.hits,
        lastError: pcd.lastError,
        providerCircuitOpen: true,
        provider: prov,
      });
      continue;
    }
    const cd = state.cooldowns[model];
    if (cd && cd.cooldownUntil > now) {
      cooling.push({
        model,
        remainingMs: cd.cooldownUntil - now,
        hits: cd.hits || 1,
        lastError: cd.lastError || "",
      });
    } else {
      if (cd && cd.cooldownUntil <= now) {
        delete state.cooldowns[model];
        pruned = true;
      }
      healthy.push(model);
    }
  }

  let orderedHealthy = healthy;
  if (strategy === "round-robin" && healthy.length > 1) {
    const safeCursor = Math.abs(Math.trunc(Number(state.cursor) || 0));
    const startIdx = safeCursor % healthy.length;
    orderedHealthy = [
      ...healthy.slice(startIdx),
      ...healthy.slice(0, startIdx),
    ];
    if (advanceCursor) {
      state.cursor = (startIdx + 1) % healthy.length;
      pruned = true;
    }
  }

  if (pruned) saveRotationState(state, statePath);

  return { candidates: orderedHealthy, cooling, openProviders, state };
}

export function formatDurationShort(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}
