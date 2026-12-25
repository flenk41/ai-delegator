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

export const HOTSPOT_SKIP_EXTENSIONS = new Set([
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".styl",
  ".html",
  ".htm",
  ".md",
  ".mdx",
  ".txt",
  ".svg",
  ".map",
  ".lock",
  ".snap",
  ".csv",
]);

export const HOTSPOT_CATEGORY_PATTERNS = {
  money: /price|amount|total|currency|discount|tax|payment|charge|invoice|refund/i,
  auth: /password|token|jwt|session|login|permission|role|tenant/i,
  crypto: /crypto|hash|md5|sha1|hmac|encrypt|secret/i,
  exec: /(?<!\.)\b(?:eval|exec|execFile|execSync|execFileSync|spawn|spawnSync)\s*\(|(?:child_process|cp)\s*\.\s*exec\s*\(|new\s+Function\b|\bchild_process\b/i,
  fs: /readFile|writeFile|path\.join|unlink|createReadStream/i,
  sql: /\b(?:SELECT|INSERT|UPDATE|DELETE)\s+|\bquery\s*\(/,
};

const WALK_SKIP_DIRS = new Set(["node_modules", ".git"]);

const NON_LATIN_SCRIPT_RE =
  /[\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\u0600-\u06FF\u0590-\u05FF\u0900-\u097F\u0E00-\u0E7F]/g;

export function resolveWorkerLang(requested = null, env = process.env) {
  const raw =
    typeof requested === "string" && requested.trim()
      ? requested.trim().toLowerCase()
      : typeof env?.AI_DELEGATOR_WORKER_LANG === "string" && env.AI_DELEGATOR_WORKER_LANG.trim()
        ? env.AI_DELEGATOR_WORKER_LANG.trim().toLowerCase()
        : "en";
  return raw === "auto" ? "auto" : "en";
}

export function buildEnglishWorkerDirective() {
  return "[WORKER LANGUAGE: Think, work, and write your final summary strictly in concise technical English (no filler, compact bullets). Preserve the requested target language for user-facing UI strings, docs, and code comments inside edited files.]";
}

export function hasSignificantNonEnglishText(text) {
  const s = String(text ?? "");
  if (!s) return false;
  const nonLatin = s.match(NON_LATIN_SCRIPT_RE);
  if (!nonLatin || nonLatin.length < 12) return false;
  const letters = s.match(/\p{L}/gu);
  if (!letters || letters.length === 0) return false;
  return nonLatin.length / letters.length >= 0.15;
}

export const DEFAULT_COMPACT_MAX_CHARS = 2500;

const FILLER_NARRATION_RE =
  /^(?:i'll|i will|let me|now i(?:'ll| have| will|'m)?|next[,]? i(?:'ll| will)?|first[,]? i(?:'ll| will)?|starting by|let's|now (?:the|let's|checking|running)|checking|inspecting|looking at|i mistyped)\b/i;

/**
 * Hierarchical context compression (L1 compact view of worker output; full raw text stays in L2 reports/<id>.md).
 * Strips intermediate tool-loop narration (text emitted before the final tool call) and filler openers
 * while safely falling back if post-tool text is too short (e.g. "Done.").
 */
export function compressWorkerSummary(fullText, { postToolText = null } = {}) {
  const raw = String(fullText ?? "").trim();
  if (!raw) return "";

  const post = typeof postToolText === "string" ? postToolText.trim() : "";
  let base = raw;
  if (post && post.length < raw.length && (post.length >= 80 || post.length >= raw.length * 0.3)) {
    base = post;
  }

  const paragraphs = base.split(/\n{2,}/);
  const kept = [];
  for (const para of paragraphs) {
    const t = para.trim();
    if (!t) continue;
    const isStructured = /^(?:[-*+#`>|]|\d+[.)]|COVERAGE:|FILES_READ:|CATEGORY\s)/i.test(t);
    const isShortFiller = !isStructured && !t.includes("\n") && t.length < 180 && FILLER_NARRATION_RE.test(t);
    if (isShortFiller) continue;
    kept.push(t);
  }

  const compressed = kept.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!compressed || (raw.length >= 20 && compressed.length < 20)) {
    return raw;
  }
  return compressed;
}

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
    const ext = path.extname(displayRel).toLowerCase();
    if (HOTSPOT_SKIP_EXTENSIONS.has(ext)) continue;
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

// ============================================================================
// v2.7 UI / Frontend Static Quality Gate (zero-dep WCAG 2.1 contrast + XSS + assets)
// ============================================================================

const NAMED_COLORS = {
  white: [255, 255, 255],
  black: [0, 0, 0],
  red: [255, 0, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  silver: [192, 192, 192],
  navy: [0, 0, 128],
  teal: [0, 128, 128],
  yellow: [255, 255, 0],
};

export function parseCssColor(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s || s === "none" || s === "transparent" || s === "inherit" || s === "currentcolor") {
    return null;
  }
  if (/gradient\s*\(|url\s*\(/i.test(s)) return null;
  if (NAMED_COLORS[s]) return NAMED_COLORS[s];

  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hex) {
    const h = hex[1];
    if (h.length === 3) {
      return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
    }
    if (h.length === 8) {
      const a = parseInt(h.slice(6, 8), 16) / 255;
      if (a < 0.85) return null;
    }
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  const rgb = s.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d+(?:\.\d+)?%?))?\s*\)$/);
  if (rgb) {
    if (rgb[4] !== undefined) {
      const a = rgb[4].endsWith("%") ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]);
      if (Number.isFinite(a) && a < 0.85) return null;
    }
    return [
      Math.max(0, Math.min(255, Math.round(Number(rgb[1])))),
      Math.max(0, Math.min(255, Math.round(Number(rgb[2])))),
      Math.max(0, Math.min(255, Math.round(Number(rgb[3])))),
    ];
  }
  return null;
}

function rgbToHex([r, g, b]) {
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
}

export function wcagContrastRatio(rgbA, rgbB) {
  const lum = ([r, g, b]) => {
    const lin = [r, g, b].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const l1 = lum(rgbA);
  const l2 = lum(rgbB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function extractCssBlocks(css) {
  const clean = String(css ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks = [];
  let i = 0;
  const n = clean.length;
  while (i < n) {
    const open = clean.indexOf("{", i);
    if (open === -1) break;
    const selector = clean.slice(i, open).trim();
    // Skip nested at-rules (@media, @keyframes, @supports) by stepping inside or past them
    if (/^@(?:keyframes|-webkit-keyframes)/i.test(selector)) {
      let depth = 1;
      let j = open + 1;
      while (j < n && depth > 0) {
        if (clean[j] === "{") depth += 1;
        else if (clean[j] === "}") depth -= 1;
        j += 1;
      }
      i = j;
      continue;
    }
    if (/^@(?:media|supports|layer)/i.test(selector)) {
      i = open + 1;
      continue;
    }
    const close = clean.indexOf("}", open + 1);
    if (close === -1) break;
    const body = clean.slice(open + 1, close);
    const decls = {};
    for (const part of body.split(";")) {
      const colon = part.indexOf(":");
      if (colon === -1) continue;
      const prop = part.slice(0, colon).trim().toLowerCase();
      const val = part.slice(colon + 1).replace(/!important/gi, "").trim();
      if (prop && val) decls[prop] = val;
    }
    if (selector && !selector.startsWith("}")) {
      blocks.push({ selector: selector.replace(/\s+/g, " "), decls });
    }
    i = close + 1;
  }
  return blocks;
}

function resolveCssValue(val, varMap, depth = 0) {
  if (!val || depth > 4) return val;
  const m = String(val).trim().match(/^var\(\s*(--[A-Za-z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)$/);
  if (!m) return val;
  const target = varMap[m[1]];
  if (target !== undefined) return resolveCssValue(target, varMap, depth + 1);
  if (m[2] !== undefined) return resolveCssValue(m[2].trim(), varMap, depth + 1);
  return val;
}

function extractBackgroundColorToken(rawBg, varMap) {
  const s = String(rawBg ?? "").trim();
  if (!s || /gradient\s*\(|url\s*\(/i.test(s)) return null;
  const resolvedWhole = resolveCssValue(s, varMap);
  const direct = parseCssColor(resolvedWhole);
  if (direct) return direct;
  // Shorthand `background: #fff no-repeat` or `background: var(--card) ...`
  const firstTok = s.split(/\s+/)[0];
  return parseCssColor(resolveCssValue(firstTok, varMap));
}

function scanCssQuality(rel, content) {
  const alerts = [];
  const blocks = extractCssBlocks(content);
  const rootVars = {};
  const darkVars = {};
  const allDeclaredVars = new Set();

  for (const b of blocks) {
    for (const [k, v] of Object.entries(b.decls)) {
      if (!k.startsWith("--")) continue;
      allDeclaredVars.add(k);
      if (/:root\b/i.test(b.selector) && !/data-theme|dark/i.test(b.selector)) {
        rootVars[k] = v;
      } else if (/data-theme\s*=\s*['"]?dark|\.dark\b/i.test(b.selector)) {
        darkVars[k] = v;
      } else if (rootVars[k] === undefined) {
        rootVars[k] = v;
      }
    }
  }

  // Determine default body text color in :root theme
  let bodyColor = null;
  for (const b of blocks) {
    if (/^(?:html\s*,\s*)?body$/i.test(b.selector) && b.decls.color) {
      bodyColor = parseCssColor(resolveCssValue(b.decls.color, rootVars));
    }
  }

  const seenAlerts = new Set();
  const pushAlert = (severity, kind, message) => {
    const key = `${kind}:${message}`;
    if (seenAlerts.has(key)) return;
    seenAlerts.add(key);
    alerts.push({ severity, kind, file: rel, message });
  };

  // Check undefined CSS vars (without fallback)
  const varUseRe = /var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g;
  let vm;
  while ((vm = varUseRe.exec(content)) !== null) {
    const name = vm[1];
    if (!allDeclaredVars.has(name)) {
      pushAlert("medium", "css_undef_var", `Undefined CSS variable var(${name}) in ${rel}`);
    }
  }

  // Check WCAG contrast in default (:root) theme
  const decorativeRe = /(?:progress|bar|dot|divider|line|track|thumb|skeleton|spinner|swatch|indicator|avatar|logo|icon-bg|pill-dot)/i;
  const containerRe = /(?:card|panel|box|column|board|controls|form|create|modal|sidebar|header|footer|nav|section|input|select|textarea|table|banner|hero|tile)/i;

  for (const b of blocks) {
    if (/:hover|:focus|:active|::before|::after|data-theme|\.dark\b/i.test(b.selector)) continue;
    const rawBg = b.decls["background-color"] ?? b.decls.background;
    if (!rawBg) continue;
    const bgRgb = extractBackgroundColorToken(rawBg, rootVars);
    if (!bgRgb) continue;

    // Skip thin decorative bars (e.g. height: 8px progress tracks)
    const hMatch = String(b.decls.height || "").match(/^(\d+(?:\.\d+)?)px$/);
    if (hMatch && Number(hMatch[1]) <= 14) continue;

    if (b.decls.color) {
      const fgRgb = parseCssColor(resolveCssValue(b.decls.color, rootVars));
      if (fgRgb) {
        const ratio = wcagContrastRatio(bgRgb, fgRgb);
        if (ratio < 3.0) {
          pushAlert(
            "high",
            "css_contrast",
            `Low WCAG contrast (${ratio.toFixed(2)}:1 < 3.0) in ${rel} (\`${b.selector}\`: ${rgbToHex(fgRgb)} on ${rgbToHex(bgRgb)})`
          );
        }
      }
    } else if (
      bodyColor &&
      !decorativeRe.test(b.selector) &&
      containerRe.test(b.selector) &&
      !/^(?:html|body|\*)$/i.test(b.selector)
    ) {
      const ratio = wcagContrastRatio(bgRgb, bodyColor);
      if (ratio < 3.0) {
        pushAlert(
          "high",
          "css_inherited_contrast",
          `Inherited text contrast failure (${ratio.toFixed(2)}:1 < 3.0) in ${rel} (\`${b.selector}\`: body ${rgbToHex(bodyColor)} on ${rgbToHex(bgRgb)} with no \`color\` override)`
        );
      }
    }
  }

  return alerts;
}

function scanFrontendJsQuality(rel, content) {
  const alerts = [];
  // Skip test files
  if (/(?:^|\/)(?:test|tests|__tests__)\/|\.test\.|\.spec\./i.test(rel)) return alerts;

  // 1) Unescaped user-facing field interpolated inside innerHTML template literal
  const innerHtmlRe = /\.innerHTML\s*\+?=\s*`([\s\S]*?)`/g;
  const userFieldRe = /\$\{\s*[A-Za-z_$][\w$]*\.(?:title|name|description|desc|text|comment|assignee|message|body|note|email|phone|address|author|label)\s*\}/g;
  let im;
  const seenXss = new Set();
  while ((im = innerHtmlRe.exec(content)) !== null) {
    const tpl = im[1];
    if (!/<[a-z]/i.test(tpl)) continue;
    let fm;
    while ((fm = userFieldRe.exec(tpl)) !== null) {
      const expr = fm[0];
      if (!seenXss.has(expr)) {
        seenXss.add(expr);
        alerts.push({
          severity: "high",
          kind: "ui_xss",
          file: rel,
          message: `Potential unescaped \`innerHTML\` interpolation \`${expr}\` in ${rel} (wrap with escapeHtml/textContent)`,
        });
      }
    }
  }

  // 2) Raw enum `.status` rendered directly as button text
  if (/<button\b[^>]*>\s*\$\{[^}]*\.status\}\s*<\/button>/i.test(content)) {
    alerts.push({
      severity: "medium",
      kind: "ui_raw_enum",
      file: rel,
      message: `Raw enum \`.status\` rendered directly inside <button> text in ${rel} (map status codes to localized user-facing labels)`,
    });
  }

  return alerts;
}

function scanHtmlQuality(cwd, rel, content) {
  const alerts = [];
  const htmlDir = path.dirname(path.join(cwd, rel));
  const assetRe = /<(?:link\b[^>]*\bhref|script\b[^>]*\bsrc)=["']([^"']+)["']/gi;
  let m;
  while ((m = assetRe.exec(content)) !== null) {
    const ref = m[1].trim();
    if (!ref || /^(?:https?:|\/\/|data:|mailto:|#)/i.test(ref)) continue;
    const cleanRef = ref.split(/[?#]/)[0];
    if (!/\.(?:css|m?js)$/i.test(cleanRef)) continue;
    const relNoLead = cleanRef.replace(/^\/+/, "");
    const candidateA = path.join(htmlDir, relNoLead);
    const candidateB = path.join(cwd, relNoLead);
    if (!fs.existsSync(candidateA) && !fs.existsSync(candidateB)) {
      alerts.push({
        severity: "high",
        kind: "ui_missing_asset",
        file: rel,
        message: `Missing local asset \`${ref}\` referenced in ${rel}`,
      });
    }
  }
  return alerts;
}

function htmlUsesHiddenAttribute(content) {
  const tagRe = /<([a-z][a-z0-9-]*)(\s[^>]*?)>/gi;
  let m;
  while ((m = tagRe.exec(String(content ?? ""))) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    if (tag === "input" && /\btype\s*=\s*["']?hidden\b/i.test(attrs)) continue;
    // Strip quoted attribute values so class="hidden" or data-state="hidden" won't false-match
    const stripped = attrs.replace(/=\s*(?:"[^"]*"|'[^']*')/g, '=""');
    if (/(?:^|[\s/])hidden(?=\s*=\s*""|\s|\/|$)/i.test(stripped)) {
      return true;
    }
  }
  return false;
}

function cssHasHiddenOverrideRisk(content) {
  const blocks = extractCssBlocks(content);
  let hasGlobalHiddenGuard = false;
  let hasDisplayRule = false;
  for (const b of blocks) {
    const disp = String(b.decls.display || "").trim().toLowerCase();
    if (!disp) continue;
    const selectors = b.selector.split(",").map((s) => s.trim());
    if (disp === "none" && selectors.some((s) => /^(?:\*\s*)?\[hidden\]$/i.test(s))) {
      hasGlobalHiddenGuard = true;
    } else if (disp !== "none" && !/^(?:html|body)$/i.test(b.selector)) {
      hasDisplayRule = true;
    }
  }
  return { risky: hasDisplayRule && !hasGlobalHiddenGuard, hasGlobalHiddenGuard, hasDisplayRule };
}

function extractLocalStylesheetRefs(cwd, htmlRel, htmlContent) {
  const refs = [];
  const htmlDir = path.dirname(path.join(cwd, htmlRel));
  const linkRe = /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = linkRe.exec(String(htmlContent ?? ""))) !== null) {
    const ref = m[1].trim();
    if (!ref || /^(?:https?:|\/\/|data:|mailto:|#)/i.test(ref)) continue;
    const cleanRef = ref.split(/[?#]/)[0];
    if (!/\.css$/i.test(cleanRef)) continue;
    const relNoLead = cleanRef.replace(/^\/+/, "");
    const candA = path.join(htmlDir, relNoLead);
    const candB = path.join(cwd, relNoLead);
    const found = fs.existsSync(candA) ? candA : fs.existsSync(candB) ? candB : null;
    if (found) {
      refs.push({
        fullPath: found,
        rel: toPosix(path.relative(cwd, found)).replace(/^\.\//, ""),
      });
    }
  }
  return refs;
}

/**
 * Deterministic zero-dependency UI/Frontend quality gate for changed web files:
 * catches WCAG 2.1 contrast failures (<3.0:1), undefined CSS custom properties,
 * CSS `[hidden]` attribute overrides, unescaped innerHTML XSS interpolations,
 * raw enum button text, and broken local assets.
 */
export function detectUiQualityAlerts(cwd, files = []) {
  const root = path.resolve(cwd);
  const list = Array.isArray(files) ? files : [];
  const alerts = [];
  const seenFiles = new Set();
  const cssContents = new Map();
  const htmlHiddenFiles = [];

  for (const raw of list) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const rel = toPosix(raw.trim()).replace(/^\.\//, "");
    const key = isWinCaseInsensitive() ? rel.toLowerCase() : rel;
    if (seenFiles.has(key)) continue;
    seenFiles.add(key);

    const ext = path.extname(rel).toLowerCase();
    if (![".css", ".html", ".htm", ".js", ".mjs", ".jsx", ".tsx"].includes(ext)) continue;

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

    if (ext === ".css") {
      cssContents.set(key, { rel, content });
      alerts.push(...scanCssQuality(rel, content));
    } else if (ext === ".html" || ext === ".htm") {
      if (htmlUsesHiddenAttribute(content)) {
        htmlHiddenFiles.push({ rel, content });
      }
      alerts.push(...scanHtmlQuality(root, rel, content));
    } else {
      alerts.push(...scanFrontendJsQuality(rel, content));
    }
  }

  // Cross-file check: HTML boolean `hidden` attribute can be broken by author CSS `display` rules
  // unless the stylesheet explicitly declares `[hidden] { display: none !important; }`.
  if (htmlHiddenFiles.length > 0) {
    const reportedHiddenCss = new Set();
    for (const hf of htmlHiddenFiles) {
      const linked = extractLocalStylesheetRefs(root, hf.rel, hf.content);
      const targets = [];
      for (const l of linked) {
        const k = isWinCaseInsensitive() ? l.rel.toLowerCase() : l.rel;
        if (cssContents.has(k)) {
          targets.push(cssContents.get(k));
        } else {
          try {
            const st = fs.statSync(l.fullPath);
            if (st.isFile() && st.size < HOTSPOT_MAX_BYTES) {
              const txt = fs.readFileSync(l.fullPath, "utf8");
              if (!txt.includes("\u0000")) targets.push({ rel: l.rel, content: txt });
            }
          } catch {
            // ignore
          }
        }
      }
      if (targets.length === 0) {
        for (const entry of cssContents.values()) targets.push(entry);
      }
      for (const css of targets) {
        const cssKey = isWinCaseInsensitive() ? css.rel.toLowerCase() : css.rel;
        if (reportedHiddenCss.has(cssKey)) continue;
        const check = cssHasHiddenOverrideRisk(css.content);
        if (check.risky) {
          reportedHiddenCss.add(cssKey);
          alerts.push({
            severity: "medium",
            kind: "css_hidden_override",
            file: css.rel,
            message: `HTML \`hidden\` attribute (in ${hf.rel}) may be overridden by CSS \`display\` rules in ${css.rel} — add \`[hidden] { display: none !important; }\``,
          });
        }
      }
    }
  }

  return alerts;
}

// ============================================================================
// v2.8 Zero-Loss CLI Output Compaction (mini-RTK) & Automatic Syntax Gate
// ============================================================================

const CLI_NOISE_LINE_RE =
  /^(?:warning:\s+in the working copy of|npm\s+(?:warn|notice)\b|✔\s|✓\s|ok\s+\d+\b|PASS\s+\S|Downloading\s|added \d+ packages)/i;
const CLI_ERROR_LINE_RE =
  /(?:FAIL|ERROR|ERR_|AssertionError|SyntaxError|TypeError|ReferenceError|Traceback|Exception|✖|✗|not ok\s|Expected:|Actual:)/i;

/**
 * Compacts noisy CLI / test-runner logs (zero-loss on failures):
 * drops spinner carriage-return frames, git CRLF warnings, and verbose passing lines
 * while keeping 100% of error lines, stack traces, assertion diffs, and summary totals.
 */
export function compactCliOutput(raw, { passed = false, maxChars = 1800 } = {}) {
  const text = String(raw ?? "").replace(/\r[^\n]*\r/g, "\r");
  const rawLines = text
    .split(/\n/)
    .map((l) => {
      const cr = l.lastIndexOf("\r");
      return (cr >= 0 ? l.slice(cr + 1) : l).trimEnd();
    });

  const nonEmpty = rawLines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return "";

  if (passed) {
    const summaryLines = nonEmpty.filter((l) =>
      /(?:ℹ\s+(?:tests|pass|fail|duration)|Tests?:|\d+\s+passed|ALL CHECKS PASSED|OK\b|PASS\b)/i.test(l)
    );
    const chosen = summaryLines.length > 0 ? summaryLines.slice(-4) : nonEmpty.slice(-3);
    const joined = chosen.join("\n").trim();
    return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars)}\n... [compacted]`;
  }

  let droppedPassing = 0;
  const kept = [];
  for (const line of nonEmpty) {
    const trimmed = line.trim();
    if (CLI_NOISE_LINE_RE.test(trimmed) && !CLI_ERROR_LINE_RE.test(trimmed)) {
      droppedPassing += 1;
      continue;
    }
    kept.push(line);
  }

  const header =
    droppedPassing > 0 ? `[compacted ${droppedPassing} passing/noise line(s)]\n` : "";
  const body = (kept.length > 0 ? kept : nonEmpty.slice(-20)).join("\n").trim();
  const combined = `${header}${body}`;
  if (combined.length <= maxChars) return combined;
  const headBudget = Math.floor(maxChars * 0.65);
  const tailBudget = Math.max(120, maxChars - headBudget - 40);
  return `${combined.slice(0, headBudget)}\n... [omitted ${combined.length - headBudget - tailBudget} chars] ...\n${combined.slice(-tailBudget)}`;
}

let cachedPythonBin = undefined;
function detectPythonBinary() {
  if (cachedPythonBin !== undefined) return cachedPythonBin;
  for (const bin of ["python", "python3"]) {
    try {
      execFileSync(bin, ["--version"], {
        timeout: 3000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      cachedPythonBin = bin;
      return bin;
    } catch {
      // try next
    }
  }
  cachedPythonBin = null;
  return null;
}

/**
 * Automatic zero-config syntax check on changed JS/MJS/CJS/JSON/PY files
 * so syntax regressions are caught & auto-repaired even without verify_cmd.
 */
export function runAutoSyntaxCheck(cwd, files = []) {
  const root = path.resolve(cwd);
  const list = Array.isArray(files) ? files : [];
  const alerts = [];
  const seen = new Set();

  for (const raw of list.slice(0, 40)) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const rel = toPosix(raw.trim()).replace(/^\.\//, "");
    const key = isWinCaseInsensitive() ? rel.toLowerCase() : rel;
    if (seen.has(key)) continue;
    seen.add(key);

    const ext = path.extname(rel).toLowerCase();
    if (![".js", ".mjs", ".cjs", ".json", ".py"].includes(ext)) continue;

    const fullPath = path.isAbsolute(raw.trim()) ? raw.trim() : path.join(root, raw.trim());
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size >= HOTSPOT_MAX_BYTES) continue;

    if (ext === ".json") {
      try {
        const rawTxt = fs.readFileSync(fullPath, "utf8").replace(/^\uFEFF/, "");
        JSON.parse(rawTxt);
      } catch (err) {
        alerts.push({
          severity: "high",
          kind: "syntax_error",
          file: rel,
          message: `Invalid JSON in ${rel}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
      try {
        execFileSync(process.execPath, ["--check", fullPath], {
          cwd: root,
          timeout: 5000,
          windowsHide: true,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err) {
        const detail = String(err?.stderr || err?.message || "syntax error")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 3)
          .join(" | ")
          .slice(0, 260);
        alerts.push({
          severity: "high",
          kind: "syntax_error",
          file: rel,
          message: `JS syntax error in ${rel}: ${detail}`,
        });
      }
      continue;
    }

    if (ext === ".py") {
      const pyBin = detectPythonBinary();
      if (!pyBin) continue;
      try {
        execFileSync(pyBin, ["-m", "py_compile", fullPath], {
          cwd: root,
          timeout: 6000,
          windowsHide: true,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err) {
        const detail = String(err?.stderr || err?.message || "syntax error")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-3)
          .join(" | ")
          .slice(0, 260);
        alerts.push({
          severity: "high",
          kind: "syntax_error",
          file: rel,
          message: `Python syntax error in ${rel}: ${detail}`,
        });
      }
    }
  }

  return alerts;
}

/**
 * Verifies cited `file:line` (or file path) references in cross-check findings against disk
 * so hallucinated files or out-of-range line numbers from worker models are immediately flagged.
 */
export function verifyFindingsEvidence(cwd, findings = []) {
  const root = path.resolve(cwd);
  const list = Array.isArray(findings) ? findings : [];
  const lineCountCache = new Map();
  let verifiedCount = 0;
  let checkedCount = 0;

  const getLineCount = (relPath) => {
    const key = isWinCaseInsensitive() ? relPath.toLowerCase() : relPath;
    if (lineCountCache.has(key)) return lineCountCache.get(key);
    const full = path.isAbsolute(relPath) ? relPath : path.join(root, relPath);
    let count = null;
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.size < HOTSPOT_MAX_BYTES) {
        const txt = fs.readFileSync(full, "utf8");
        count = txt.length === 0 ? 0 : txt.split(/\r?\n/).length;
      } else if (st.isFile()) {
        count = Infinity;
      }
    } catch {
      count = null;
    }
    lineCountCache.set(key, count);
    return count;
  };

  const annotated = list.map((entry) => {
    const lineText = String(entry?.line ?? "");
    const refMatch = lineText.match(
      /([A-Za-z0-9_@./\\-]+\.[A-Za-z][A-Za-z0-9]{0,7})(?::(\d+)|#L(\d+)|\s*\(line\s+(\d+)\)|\s+line\s+(\d+))?/i
    );
    const citedFile = refMatch ? refMatch[1].replace(/\\/g, "/").replace(/^\.\//, "") : entry?.file || null;
    const citedLineRaw = refMatch
      ? refMatch[2] || refMatch[3] || refMatch[4] || refMatch[5] || null
      : null;
    const citedLine = citedLineRaw ? Number(citedLineRaw) : null;

    if (!citedFile) {
      return {
        ...entry,
        evidence: { status: "no_file", file: null, line: null, totalLines: null },
      };
    }

    checkedCount += 1;
    const totalLines = getLineCount(citedFile);
    if (totalLines === null) {
      return {
        ...entry,
        evidence: { status: "unverified_file", file: citedFile, line: citedLine, totalLines: null },
      };
    }
    if (citedLine !== null && (!Number.isInteger(citedLine) || citedLine < 1 || citedLine > totalLines)) {
      return {
        ...entry,
        evidence: { status: "unverified_line", file: citedFile, line: citedLine, totalLines },
      };
    }
    verifiedCount += 1;
    return {
      ...entry,
      evidence: { status: "verified", file: citedFile, line: citedLine, totalLines },
    };
  });

  return { findings: annotated, verifiedCount, checkedCount };
}
