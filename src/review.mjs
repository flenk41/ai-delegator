import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { checkAllowedPaths, HIGH_RISK_PATH_PATTERNS } from "./git-gate.mjs";

export const DEFAULT_CHECKLIST_CATEGORIES = [
  "injection",
  "auth-session",
  "crypto-secrets",
  "money-arithmetic",
  "concurrency-async",
  "authorization-idor",
  "input-validation-redos",
  "error-handling-info-leak",
  "file-path-traversal",
  "business-logic",
];

export const SOURCE_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".cs",
  ".rb",
  ".php",
]);

export const HOTSPOT_MAX_BYTES = 512 * 1024;

export const HOTSPOT_CATEGORY_PATTERNS = {
  money: /price|amount|total|currency|discount|tax|payment|charge|invoice|refund/i,
  auth: /password|token|jwt|session|login|permission|role|tenant/i,
  crypto: /crypto|hash|md5|sha1|hmac|encrypt|secret/i,
  exec: /(?<!\.)\b(?:eval|exec|execFile|execSync|execFileSync|spawn|spawnSync)\s*\(|(?:child_process|cp)\s*\.\s*exec\s*\(|new\s+Function\b|\bchild_process\b/i,
  fs: /readFile|writeFile|path\.join|unlink|createReadStream/i,
  sql: /\b(?:SELECT|INSERT|UPDATE|DELETE)\s+|\bquery\s*\(/,
};

const WALK_SKIP_DIRS = new Set(["node_modules", ".git"]);

export function normalizeChecklist(checklist) {
  if (checklist === true) {
    return { enabled: true, categories: [...DEFAULT_CHECKLIST_CATEGORIES] };
  }
  if (Array.isArray(checklist)) {
    const seen = new Set();
    const categories = [];
    for (const item of checklist) {
      if (typeof item !== "string") continue;
      const clean = item.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      categories.push(clean);
    }
    if (categories.length === 0) return { enabled: false, categories: [] };
    return { enabled: true, categories };
  }
  return { enabled: false, categories: [] };
}

export function buildChecklistPrompt(categories) {
  const list = Array.isArray(categories) && categories.length > 0
    ? categories
    : DEFAULT_CHECKLIST_CATEGORIES;
  const categoryLines = list.map((c) => `CATEGORY ${c}: CHECKED - <findings count or none>`);
  return [
    "[COVERAGE CHECKLIST — Anti-Miss Review]",
    "Read every in-scope file (filtered by allowed_paths, if any) before answering.",
    `Checklist categories: ${list.join(", ")}.`,
    "Finish your response with a block exactly in this format:",
    "COVERAGE:",
    "FILES_READ: <comma-separated relative paths>",
    ...categoryLines,
  ].join("\n");
}

function toPosix(p) {
  return String(p ?? "").replace(/\\/g, "/");
}

function isWinCaseInsensitive() {
  return process.platform === "win32";
}

function normalizeComparableRel(filePath, cwd) {
  let p = String(filePath ?? "").trim();
  if (!p) return "";
  p = toPosix(p);
  if (path.isAbsolute(p) || /^[A-Za-z]:\//.test(p)) {
    try {
      p = toPosix(path.relative(cwd, filePath));
    } catch {
      // keep original
    }
  }
  p = path.posix.normalize(p);
  p = p.replace(/^\.\//, "");
  if (p.startsWith("../")) {
    // keep as-is; out-of-scope paths won't match
  }
  return isWinCaseInsensitive() ? p.toLowerCase() : p;
}

function isSourceFile(rel) {
  const ext = path.extname(String(rel || "")).toLowerCase();
  return SOURCE_EXTENSIONS.has(ext);
}

function tryGitLsFiles(cwd) {
  try {
    const out = execFileSync(
      "git",
      ["-c", "core.quotepath=false", "ls-files"],
      { cwd, encoding: "utf8", timeout: 15000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }
    );
    return out;
  } catch {
    return null;
  }
}

function walkSourceFiles(cwd, cap) {
  const out = [];
  const stack = [{ dir: cwd, rel: "" }];
  while (stack.length > 0 && out.length < cap) {
    const { dir, rel } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      if (out.length >= cap) break;
      if (entry.isDirectory()) {
        if (WALK_SKIP_DIRS.has(entry.name)) continue;
        stack.push({
          dir: path.join(dir, entry.name),
          rel: rel ? `${rel}/${entry.name}` : entry.name,
        });
      } else if (entry.isFile()) {
        const relPath = rel ? `${rel}/${entry.name}` : entry.name;
        if (isSourceFile(relPath)) out.push(relPath);
      }
    }
  }
  return out;
}

/**
 * Lists tracked source files (finite extension set), or walks a non-git dir.
 * Returned paths are cwd-relative POSIX paths (sorted, capped).
 */
export function listSourceFiles(
  cwd,
  { cap = 2000, allowedPaths = null, trackedOnly = false } = {}
) {
  const root = path.resolve(cwd);
  const gitOut = tryGitLsFiles(root);
  let files = [];
  if (gitOut !== null) {
    files = gitOut
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^"|"$/g, ""))
      .filter(Boolean)
      .map((l) => toPosix(l))
      .filter((l) => isSourceFile(l));
  } else if (!trackedOnly) {
    files = walkSourceFiles(root, Math.max(cap * 4, cap)).map(toPosix);
  }
  const seen = new Set();
  const deduped = [];
  for (const f of files) {
    const norm = f.replace(/^\.\//, "");
    const key = isWinCaseInsensitive() ? norm.toLowerCase() : norm;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(norm);
  }
  deduped.sort((a, b) => a.localeCompare(b));
  let filtered = deduped;
  if (Array.isArray(allowedPaths) && allowedPaths.length > 0) {
    filtered = deduped.filter((f) => checkAllowedPaths([f], allowedPaths).ok);
  }
  return filtered.slice(0, Math.max(0, cap));
}

/**
 * Scan text files (<512 KB) for security/bug hotspot categories.
 * Score = number of distinct categories (+1 when path matches HIGH_RISK_PATH_PATTERNS).
 */
export function detectReviewHotspots(cwd, files = []) {
  const root = path.resolve(cwd);
  const list = Array.isArray(files) ? files : [];
  const results = [];
  const seen = new Set();
  for (const raw of list) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const displayRel = toPosix(raw.trim()).replace(/^\.\//, "");
    const key = isWinCaseInsensitive() ? displayRel.toLowerCase() : displayRel;
    if (seen.has(key)) continue;
    seen.add(key);
    const fullPath = path.isAbsolute(raw.trim()) ? raw.trim() : path.join(root, raw.trim());
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size >= HOTSPOT_MAX_BYTES) continue;
    let content;
    try {
      content = fs.readFileSync(fullPath, "utf8");
    } catch {
      continue;
    }
    if (content.includes("\u0000")) continue;
    const categories = [];
    for (const [name, re] of Object.entries(HOTSPOT_CATEGORY_PATTERNS)) {
      if (re.test(content)) categories.push(name);
    }
    if (categories.length === 0) continue;
    const relForMatch = path.isAbsolute(raw.trim())
      ? toPosix(path.relative(root, raw.trim()))
      : displayRel;
    const pathRisk = HIGH_RISK_PATH_PATTERNS.some((re) => re.test(relForMatch));
    const score = categories.length + (pathRisk ? 1 : 0);
    results.push({
      file: relForMatch || displayRel,
      categories,
      pathRisk,
      score,
    });
  }
  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.file.localeCompare(b.file);
  });
  return results;
}

/**
 * Parses the exact COVERAGE block requested from the worker.
 * Returns null when no COVERAGE block is present.
 */
export function parseCoverageBlock(text) {
  const src = String(text ?? "");
  if (!src) return null;
  const markerRe = /(?:^|\n)[ \t]*(?:[-*+#>\s`*]*)COVERAGE:[ \t`* ]*(?=\r?\n|$)/i;
  const matches = [...src.matchAll(new RegExp(markerRe.source, "gi"))];
  if (matches.length === 0) {
    // Tolerate inline "COVERAGE:" followed by FILES_READ on next/whole remainder
    const inline = src.search(/(?:^|\n)[ \t]*(?:[-*+#>\s`*]*)COVERAGE:/i);
    if (inline === -1) return null;
  }
  const last = matches.length > 0 ? matches[matches.length - 1] : null;
  const startIdx = last ? last.index + last[0].length : src.search(/COVERAGE:/i) + "COVERAGE:".length;
  const block = src.slice(startIdx);
  const lines = block.split(/\r?\n/);

  const filesRead = [];
  const categories = {};
  let sawFilesLine = false;
  for (const rawLine of lines) {
    const line = rawLine
      .trim()
      .replace(/^(?:[-*+>]|\d+[.)])\s+/, "")
      .replace(/^\*\*|\*\*$/g, "")
      .trim();
    if (!line) continue;
    const filesMatch = line.match(/^`?FILES_READ`?\s*\*?\*?\s*:\s*\*?\*?\s*(.*)$/i);
    if (filesMatch) {
      sawFilesLine = true;
      for (const part of filesMatch[1].split(",")) {
        const f = part.trim().replace(/^`|`$/g, "");
        if (f) filesRead.push(f);
      }
      continue;
    }
    const catMatch = line.match(/^`?CATEGORY`?\s+`?(.+?)`?\s*\*?\*?\s*:\s*\*?\*?\s*CHECKED\s*[-–—]\s*(.*)$/i);
    if (catMatch) {
      const name = catMatch[1].trim().replace(/^`|`$/g, "");
      const detail = catMatch[2].trim() || "none";
      if (name) categories[name] = detail;
    }
  }
  // A bare "COVERAGE:" with neither FILES_READ nor CATEGORY lines is still a block
  // but treated as present only if there is any recognizable content.
  const hasContent = sawFilesLine || Object.keys(categories).length > 0;
  if (!hasContent && !last) return null;
  return { filesRead, categories };
}

/**
 * Computes coverage gaps between checklist scope and what the worker reported +
 * file paths observed from read-tool events.
 */
export function computeCoverageGaps({
  coverage = null,
  scopeFiles = [],
  categories = [],
  readFiles = [],
  cwd = process.cwd(),
} = {}) {
  const checklistCats = Array.isArray(categories) ? categories.filter((c) => typeof c === "string" && c.trim()) : [];
  const normalizedScope = [];
  const scopeDisplay = new Map();
  const scopeSeen = new Set();
  for (const f of Array.isArray(scopeFiles) ? scopeFiles : []) {
    const norm = normalizeComparableRel(f, cwd);
    if (!norm || scopeSeen.has(norm)) continue;
    scopeSeen.add(norm);
    normalizedScope.push(norm);
    scopeDisplay.set(norm, toPosix(String(f ?? "").trim()).replace(/^\.\//, ""));
  }

  const readSet = new Set();
  const addRead = (f) => {
    const norm = normalizeComparableRel(f, cwd);
    if (norm) readSet.add(norm);
  };
  if (coverage && Array.isArray(coverage.filesRead)) {
    for (const f of coverage.filesRead) addRead(f);
  }
  for (const f of Array.isArray(readFiles) ? readFiles : []) addRead(f);

  const scopeReadCount = normalizedScope.filter((f) => readSet.has(f)).length;
  const filesNotRead = normalizedScope
    .filter((f) => !readSet.has(f))
    .map((f) => scopeDisplay.get(f) || f);

  const missingBlock = !coverage || typeof coverage !== "object";
  if (missingBlock) {
    return {
      missingBlock: true,
      missingCategories: [...checklistCats],
      filesNotRead,
      filesReadCount: scopeReadCount,
      scopeCount: normalizedScope.length,
      reportedCategories: 0,
      totalCategories: checklistCats.length,
    };
  }

  const reportedSet = new Set(
    Object.keys(coverage.categories || {}).map((c) => String(c).trim().toLowerCase())
  );
  const missingCategories = checklistCats.filter(
    (c) => !reportedSet.has(String(c).trim().toLowerCase())
  );
  return {
    missingBlock: false,
    missingCategories,
    filesNotRead,
    filesReadCount: scopeReadCount,
    scopeCount: normalizedScope.length,
    reportedCategories: checklistCats.length - missingCategories.length,
    totalCategories: checklistCats.length,
  };
}

function tokenizeFinding(line) {
  return new Set(
    String(line || "")
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter(Boolean)
  );
}

function jaccard(aSet, bSet) {
  if (aSet.size === 0 && bSet.size === 0) return 1;
  let inter = 0;
  for (const w of aSet) if (bSet.has(w)) inter += 1;
  const union = aSet.size + bSet.size - inter;
  return union === 0 ? 0 : inter / union;
}

function extractFindingLines(text) {
  const out = [];
  const src = String(text ?? "");
  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Stop / skip COVERAGE checklist lines
    if (/^(COVERAGE:|FILES_READ:|CATEGORY\s)/i.test(line)) continue;
    const m = line.match(/^(?:[-*+]|\d+[.)])\s+(.+)$/);
    if (!m) continue;
    const body = m[1].trim();
    if (!body) continue;
    // Skip markdown metadata bullets that aren't findings
    if (/^\*\*(report_id|session_id|status|model|coverage|worker_tokens|agreed|unique|models):\*\*/i.test(body)) {
      continue;
    }
    out.push(body);
  }
  return out;
}

function extractFileKey(line) {
  const match = String(line || "").match(/(?:[A-Za-z]:)?[A-Za-z0-9_@./\\-]+\.[A-Za-z][A-Za-z0-9]{0,7}/);
  if (!match) return null;
  let p = match[0].replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  if (!p) return null;
  return isWinCaseInsensitive() ? p.toLowerCase() : p;
}

/**
 * Merges numbered/bulleted findings across model runs.
 * Findings are keyed by the first file path/basename mentioned and deduped
 * when the same file has word-set Jaccard similarity >= 0.5.
 *
 * runs: [{ model, text }] (also accepts findings arrays)
 */
export function mergeFindings(runs = []) {
  const entries = [];
  const safeRuns = Array.isArray(runs) ? runs : [];
  safeRuns.forEach((run, runIdx) => {
    const model = typeof run?.model === "string" && run.model.trim() ? run.model.trim() : `model-${runIdx + 1}`;
    const lines = Array.isArray(run?.findings)
      ? run.findings.map((f) => String(f ?? "").trim()).filter(Boolean)
      : extractFindingLines(run?.text ?? run?.report ?? "");
    for (const body of lines) {
      const file = extractFileKey(body);
      const words = tokenizeFinding(body);
      let found = null;
      for (const entry of entries) {
        const sameFile =
          entry.file === file ||
          (entry.file !== null &&
            file !== null &&
            path.posix.basename(String(entry.file)) === path.posix.basename(String(file)));
        if (!sameFile) continue;
        if (jaccard(entry.words, words) >= 0.5) {
          found = entry;
          break;
        }
      }
      if (found) {
        found.models.add(model);
      } else {
        entries.push({
          line: body,
          file,
          words,
          models: new Set([model]),
          firstSeen: entries.length,
        });
      }
    }
  });

  const merged = entries.map((e) => {
    const models = Array.from(e.models);
    return {
      line: e.line,
      file: e.file,
      models,
      support: models.length,
      agreed: models.length >= 2,
    };
  });
  merged.sort((a, b) => b.support - a.support);
  return merged;
}
