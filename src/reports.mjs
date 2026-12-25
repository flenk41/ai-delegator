import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getReportsDir, getRotationStatePath } from "./rotation.mjs";

export const REPORT_ID_REGEX = /^[A-Za-z0-9_.-]+$/;
export const MAX_STORED_REPORTS = 50;
export const DEFAULT_REPORT_MAX_CHARS = 4000;
export const MIN_REPORT_MAX_CHARS = 500;
export const MAX_REPORT_MAX_CHARS = 20000;

export function isValidReportId(reportId) {
  if (typeof reportId !== "string") return false;
  const id = reportId.trim();
  if (!id || id !== reportId) return false;
  if (id.length > 160) return false;
  if (id === "." || id === "..") return false;
  return REPORT_ID_REGEX.test(id);
}

export function validateReportId(reportId) {
  if (!isValidReportId(reportId)) {
    return `Invalid report_id: must match /^[A-Za-z0-9_.-]+$/ and contain no path separators or traversal (got ${JSON.stringify(reportId)}).`;
  }
  return null;
}

export function makeReportId(sessionId = null, { now = Date.now() } = {}) {
  if (typeof sessionId === "string" && isValidReportId(sessionId.trim())) {
    return sessionId.trim();
  }
  const rand = crypto.randomBytes(4).toString("hex");
  return `rpt_${now}_${rand}`;
}

function resolveReportsDir({ statePath, reportsDir } = {}) {
  if (reportsDir) return reportsDir;
  return getReportsDir(statePath || getRotationStatePath());
}

export function reportFilePath(reportId, options = {}) {
  const err = validateReportId(reportId);
  if (err) throw new Error(err);
  const dir = resolveReportsDir(options);
  const filePath = path.join(dir, `${reportId}.md`);
  // Defensive containment check: validateReportId already forbids separators, but keep belt-and-suspenders.
  if (path.dirname(path.resolve(filePath)) !== path.resolve(dir)) {
    throw new Error(`Invalid report_id: path escapes reports directory (${reportId}).`);
  }
  return filePath;
}

export function gcReports(reportsDir, maxReports = MAX_STORED_REPORTS) {
  let entries;
  try {
    entries = fs.readdirSync(reportsDir, { withFileTypes: true });
  } catch {
    return { removed: [] };
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const fullPath = path.join(reportsDir, entry.name);
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(fullPath).mtimeMs;
    } catch {
      continue;
    }
    files.push({ name: entry.name, fullPath, mtimeMs });
  }
  if (files.length <= maxReports) return { removed: [] };
  files.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return b.name.localeCompare(a.name);
  });
  const removed = [];
  for (const old of files.slice(maxReports)) {
    try {
      fs.rmSync(old.fullPath, { force: true });
      removed.push(old.name);
    } catch {
      // ignore
    }
  }
  return { removed };
}

export function saveReport(reportId, content, options = {}) {
  const err = validateReportId(reportId);
  if (err) throw new Error(err);
  const filePath = reportFilePath(reportId, options);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = String(content ?? "");
  let tmpPath = null;
  try {
    tmpPath = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmpPath, payload, "utf8");
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      fs.writeFileSync(filePath, payload, "utf8");
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
  } catch (e) {
    if (tmpPath) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
    throw e;
  }
  gcReports(dir, MAX_STORED_REPORTS);
  return { reportId, filePath };
}

export function loadReport(reportId, options = {}) {
  const err = validateReportId(reportId);
  if (err) throw new Error(err);
  const filePath = reportFilePath(reportId, options);
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, "utf8");
}

export function listReports(options = {}) {
  const dir = resolveReportsDir(options);
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3))
      .filter((id) => isValidReportId(id));
  } catch {
    return [];
  }
}

/**
 * Tool implementation for `delegate_report`:
 * returns a slice of the persisted full worker summary with optional
 * case-insensitive line grep, offset and max_chars budget.
 */
export function getReport({
  reportId,
  offset = 0,
  maxChars = DEFAULT_REPORT_MAX_CHARS,
  grep = null,
  statePath = getRotationStatePath(),
  reportsDir = null,
} = {}) {
  const idErr = validateReportId(reportId);
  if (idErr) {
    return {
      isError: true,
      text: `## AI-Delegator Report (INVALID_REPORT_ID)\n${idErr}`,
    };
  }
  let content;
  try {
    content = loadReport(reportId, { statePath, reportsDir });
  } catch (e) {
    return {
      isError: true,
      text: `Failed to load report \`${reportId}\`: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  if (content === null) {
    return {
      isError: true,
      text: `Report not found: \`${reportId}\` (looked in \`${resolveReportsDir({ statePath, reportsDir })}\`).`,
    };
  }

  const parsedOffset = Number.isFinite(Number(offset)) ? Math.max(0, Math.trunc(Number(offset))) : 0;
  let parsedMax = Number.isFinite(Number(maxChars))
    ? Math.trunc(Number(maxChars))
    : DEFAULT_REPORT_MAX_CHARS;
  parsedMax = Math.max(MIN_REPORT_MAX_CHARS, Math.min(MAX_REPORT_MAX_CHARS, parsedMax));

  let text = content;
  const grepStr = typeof grep === "string" ? grep.trim() : "";
  if (grepStr) {
    const needle = grepStr.toLowerCase();
    text = content
      .split(/\r?\n/)
      .filter((line) => line.toLowerCase().includes(needle))
      .join("\n");
    if (!text) {
      return {
        isError: false,
        text: "(no matching lines)",
      };
    }
  }

  const slice = text.slice(parsedOffset, parsedOffset + parsedMax);
  const remaining = Math.max(0, text.length - parsedOffset - slice.length);
  const footer =
    remaining > 0
      ? `\n\n... [${remaining} more chars; call delegate_report(report_id="${reportId}", offset=${parsedOffset + slice.length})]`
      : "";
  return { isError: false, text: `${slice}${footer}` };
}

export function getStatsPath({ statePath = getRotationStatePath() } = {}) {
  return path.join(path.dirname(statePath), "stats.json");
}

const EMPTY_STATS = {
  runs: 0,
  workerInputTokens: 0,
  workerOutputTokens: 0,
  workerCacheTokens: 0,
  compressedCharsSaved: 0,
  proxyCalls: 0,
  autoFixSavedTurns: 0,
};

export function loadStats({ statePath = getRotationStatePath() } = {}) {
  const p = getStatsPath({ statePath });
  try {
    if (!fs.existsSync(p)) return { ...EMPTY_STATS };
    const raw = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "").trim();
    if (!raw) return { ...EMPTY_STATS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ...EMPTY_STATS };
    return {
      runs: Number(parsed.runs) || 0,
      workerInputTokens: Number(parsed.workerInputTokens) || 0,
      workerOutputTokens: Number(parsed.workerOutputTokens) || 0,
      workerCacheTokens: Number(parsed.workerCacheTokens) || 0,
      compressedCharsSaved: Number(parsed.compressedCharsSaved) || 0,
      proxyCalls: Number(parsed.proxyCalls) || 0,
      autoFixSavedTurns: Number(parsed.autoFixSavedTurns) || 0,
    };
  } catch {
    return { ...EMPTY_STATS };
  }
}

export function recordStats(delta = {}, { statePath = getRotationStatePath() } = {}) {
  try {
    const cur = loadStats({ statePath });
    for (const k of Object.keys(EMPTY_STATS)) {
      const inc = Number(delta[k]);
      if (Number.isFinite(inc) && inc > 0) cur[k] += inc;
    }
    const p = getStatsPath({ statePath });
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cur, null, 2), "utf8");
    try {
      fs.renameSync(tmp, p);
    } catch {
      fs.writeFileSync(p, JSON.stringify(cur, null, 2), "utf8");
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
    return cur;
  } catch {
    return null;
  }
}
