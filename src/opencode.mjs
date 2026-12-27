import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  acquireCwdWriteLock,
  canonicalPath,
  capturePreRunGate,
  evaluatePostRunGate,
  getGitTopLevel,
  getSnapshotsPath,
  isGitRepository,
  rollbackGitSnapshot,
} from "./git-gate.mjs";
import {
  filterModelsByPrivacy,
  isDangerousCwd,
  isSecretFilePath,
  loadProjectConfig,
  loadTrustedMcpRegistry,
  resolvePrivacyProfile,
  resolveWorkerMcpServers,
} from "./privacy.mjs";
import {
  buildModelPool,
  classifyModelTier,
  extractProviderPrefix,
  filterModelsByQuality,
  formatDurationShort,
  getCandidateQueue,
  getRotationStatePath,
  getRotationStrategy,
  isProviderWideQuotaError,
  isRotatableModelError,
  loadRotationState,
  markModelCooldown,
  markModelSuccess,
  markProviderCooldown,
  resetRotationCooldowns,
} from "./rotation.mjs";
import {
  checkForGitHubUpdate,
  formatUpdateNoticeLine,
  getCachedUpdateNotice,
  PACKAGE_ROOT,
  triggerBackgroundUpdateRefresh,
} from "./updater.mjs";
import { getReport, loadStats, makeReportId, recordStats, saveReport } from "./reports.mjs";
import { getDelegatorToggle, setDelegatorToggle } from "./toggle.mjs";
import {
  buildChecklistPrompt,
  buildEnglishWorkerDirective,
  compactCliOutput,
  compressWorkerSummary,
  computeCoverageGaps,
  DEFAULT_CHECKLIST_CATEGORIES,
  DEFAULT_COMPACT_MAX_CHARS,
  detectReviewHotspots,
  detectUiQualityAlerts,
  hasSignificantNonEnglishText,
  listSourceFiles,
  mergeFindings,
  normalizeChecklist,
  parseCoverageBlock,
  resolveWorkerLang,
  runAutoSyntaxCheck,
  verifyFindingsEvidence,
} from "./review.mjs";

const ANSI_REGEX =
  // eslint-disable-next-line no-control-regex
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

let cachedFreeModels = { binPath: null, fetchedAt: 0, models: [] };
const FREE_MODELS_CACHE_TTL_MS = 10 * 60 * 1000;

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_REGEX, "");
}

export function truncateText(text, maxChars, options = {}) {
  const clean = String(text ?? "").trim();
  if (!maxChars || maxChars <= 0 || clean.length <= maxChars) {
    return clean;
  }
  const omitted = clean.length - maxChars;
  const reportId =
    typeof options === "string" ? options : options && typeof options === "object" ? options.reportId : null;
  if (reportId) {
    return `${clean.slice(0, maxChars)}\n\n... [truncated ${omitted} chars - full text: delegate_report(report_id="${reportId}")]`;
  }
  return `${clean.slice(0, maxChars)}\n\n... [truncated ${omitted} chars to save context tokens]`;
}

function isExecutableFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findInPath(names) {
  const pathEnv = process.env.PATH || process.env.Path || "";
  const sep = process.platform === "win32" ? ";" : ":";
  const dirs = pathEnv.split(sep).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .filter(Boolean)
          .map((e) => e.toLowerCase())
      : [""];

  for (const dir of dirs) {
    for (const name of names) {
      const hasExt = path.extname(name).length > 0;
      const candidates = hasExt
        ? [path.join(dir, name)]
        : exts.map((ext) => path.join(dir, `${name}${ext}`));
      for (const candidate of candidates) {
        if (isExecutableFile(candidate)) return candidate;
      }
    }
  }
  return null;
}

export function resolveOpenCodeBinary(explicitPath) {
  let override = explicitPath;
  let source = "arg:explicitPath";
  if (!override && process.env.AI_DELEGATOR_OPENCODE_BIN) {
    override = process.env.AI_DELEGATOR_OPENCODE_BIN;
    source = "env:AI_DELEGATOR_OPENCODE_BIN";
  } else if (!override && process.env.OPENCODE_BIN) {
    override = process.env.OPENCODE_BIN;
    source = "env:OPENCODE_BIN";
  }
  if (override) {
    if (isExecutableFile(override)) {
      return { path: override, source };
    }
    return {
      path: null,
      source,
      error: `Configured OpenCode binary does not exist: ${override}`,
    };
  }

  const fromPath = findInPath(["opencode", "opencode-cli"]);
  if (fromPath) return { path: fromPath, source: "PATH" };

  const home = os.homedir();
  const candidates = [];

  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const appData =
      process.env.APPDATA || path.join(home, "AppData", "Roaming");
    candidates.push(
      path.join(
        localAppData,
        "Programs",
        "ai.opencode.desktop",
        "resources",
        "opencode-cli.exe"
      ),
      path.join(home, ".opencode", "bin", "opencode.exe"),
      path.join(home, ".opencode", "bin", "opencode-cli.exe"),
      path.join(appData, "npm", "opencode.cmd"),
      path.join(home, ".bun", "bin", "opencode.exe"),
      path.join(home, ".local", "bin", "opencode.exe"),
      path.join(home, "scoop", "shims", "opencode.exe")
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/OpenCode.app/Contents/Resources/opencode-cli",
      "/Applications/OpenCode.app/Contents/MacOS/opencode-cli",
      path.join(home, ".opencode", "bin", "opencode"),
      "/opt/homebrew/bin/opencode",
      "/usr/local/bin/opencode",
      path.join(home, ".local", "bin", "opencode"),
      path.join(home, ".bun", "bin", "opencode")
    );
  } else {
    candidates.push(
      path.join(home, ".opencode", "bin", "opencode"),
      path.join(home, ".local", "bin", "opencode"),
      path.join(home, ".bun", "bin", "opencode"),
      "/usr/local/bin/opencode",
      "/usr/bin/opencode"
    );
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return { path: candidate, source: "auto-detected" };
    }
  }

  return {
    path: null,
    source: "not-found",
    error:
      "OpenCode CLI not found in PATH or standard install directories. Set AI_DELEGATOR_OPENCODE_BIN or OPENCODE_BIN to the full path of opencode / opencode-cli.",
  };
}

function killProcessTree(child) {
  if (!child || child.killed) return;
  if (process.platform === "win32" && child.pid) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      }).unref();
    } catch {
      // fall through
    }
    setTimeout(() => {
      try {
        if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 300).unref();
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // ignore
  }
  setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, 3000).unref();
}

function isWindowsCmdShim(command) {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(String(command || ""));
}

/**
 * Resolves a Node.js `.cmd` npm shim directly to its target `.js`/`.mjs`/`.cjs`
 * entrypoint so we can invoke `node <script>` directly without `cmd.exe /c`!
 */
export function resolveNpmCmdShimTarget(cmdPath) {
  try {
    const content = fs.readFileSync(cmdPath, "utf8");
    const match = content.match(/"%dp0%\\([^"]+\.(?:m?js|cjs))"/i);
    if (!match) return null;
    const relTarget = match[1].replace(/\\/g, path.sep);
    const resolved = path.resolve(path.dirname(cmdPath), relTarget);
    return fs.existsSync(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * Safely quotes and escapes an argument for Windows `cmd.exe /d /s /c "..."`
 * (used only for non-Node `.cmd`/`.bat` shims). Preserves spaces, `=`, `;`, `,`
 * as a single token while preventing CVE-2024-27980 quote-breakout injection
 * and `%ENV%` variable expansion.
 */
export function escapeCmdArg(arg) {
  let s = String(arg ?? "").replace(/[\r\n]+/g, " ");
  if (s.length === 0) return '""';
  s = s
    .replace(/(\\*)"/g, '$1$1""')
    .replace(/(\\*)%/g, '$1$1"^%"')
    .replace(/(\\+)$/, "$1$1");
  return `"${s}"`;
}

export function spawnCapture(command, args, options = {}) {
  const {
    cwd,
    env,
    timeoutMs = 150_000,
    stallTimeoutMs = 0,
    maxBufferBytes = 10 * 1024 * 1024,
    shell = false,
    onStdoutLine = null,
  } = options;

  return new Promise((resolve) => {
    const start = Date.now();
    let settled = false;
    let spawnCmd = command;
    let spawnArgs = args;
    let verbatim = undefined;

    if (!shell && isWindowsCmdShim(command)) {
      const nodeScript = resolveNpmCmdShimTarget(command);
      if (nodeScript) {
        // Bypass cmd.exe completely by running the resolved Node script directly!
        spawnCmd = process.execPath;
        spawnArgs = [nodeScript, ...args];
      } else {
        spawnCmd = process.env.ComSpec || "cmd.exe";
        const innerCmd = [escapeCmdArg(command), ...args.map(escapeCmdArg)].join(" ");
        // Wrap in outer quotes so `cmd /d /s /c` strips ONLY the outer pair and preserves inner quotes!
        spawnArgs = ["/d", "/s", "/c", `"${innerCmd}"`];
        verbatim = true;
      }
    }

    let child;
    try {
      child = spawn(spawnCmd, spawnArgs, {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
        shell,
        windowsVerbatimArguments: verbatim,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({
        code: 1,
        signal: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        stalled: false,
        spawnError: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let lineBuf = "";
    let timedOut = false;
    let stalled = false;
    let spawnError = null;
    let stallTimer = null;

    const resetStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      if (settled || !(stallTimeoutMs > 0)) return;
      stallTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        stalled = true;
        killProcessTree(child);
      }, stallTimeoutMs);
    };

    const appendLimited = (current, str) => {
      if (current.length >= maxBufferBytes) return current;
      const remaining = maxBufferBytes - current.length;
      return current + (str.length > remaining ? str.slice(0, remaining) : str);
    };

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (stallTimer) clearTimeout(stallTimer);
      if (onStdoutLine && lineBuf.trim()) onStdoutLine(lineBuf);
      resolve({
        code: code ?? (spawnError ? 1 : 0),
        signal: signal ?? null,
        stdout,
        stderr,
        timedOut,
        stalled,
        spawnError: spawnError ? spawnError.message : null,
        durationMs: Date.now() - start,
      });
    };

    child.stdout?.on("data", (chunk) => {
      if (chunk && chunk.length > 0) resetStallTimer();
      const str = chunk.toString("utf8");
      stdout = appendLimited(stdout, str);
      if (onStdoutLine) {
        lineBuf += str;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) onStdoutLine(line);
        }
      }
    });
    child.stderr?.on("data", (chunk) => {
      if (chunk && chunk.length > 0) resetStallTimer();
      stderr = appendLimited(stderr, chunk.toString("utf8"));
    });

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            killProcessTree(child);
          }, timeoutMs)
        : null;
    resetStallTimer();

    child.on("error", (err) => {
      spawnError = err;
      // Resolve promptly even on Node versions where 'close' does not follow 'error'
      finish(typeof err?.errno === "number" ? err.errno : 1, null);
    });

    child.on("close", (code, signal) => {
      finish(code, signal);
    });
  });
}

export async function runVerifyCommand(verifyCmd, cwd, timeoutSec = 120) {
  const res = await spawnCapture(verifyCmd, [], {
    cwd,
    shell: true,
    timeoutMs: Math.max(10, Number(timeoutSec) || 120) * 1000,
    maxBufferBytes: 2 * 1024 * 1024,
  });
  const combined = stripAnsi(
    [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n")
  );
  const passed = res.code === 0 && !res.timedOut;
  return {
    cmd: verifyCmd,
    passed,
    code: res.code,
    timedOut: res.timedOut,
    durationMs: res.durationMs,
    output: compactCliOutput(combined, { passed, maxChars: passed ? 450 : 1800 }),
  };
}

export function parseOpenCodeJsonOutput(stdout) {
  const lines = String(stdout ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let sessionId = null;
  const textParts = [];
  let lastTurnTextParts = [];
  const toolCounts = new Map();
  const readFiles = [];
  const errors = [];
  let tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  let totalCost = 0;
  let parsedEventCount = 0;
  let lastFinishReason = null;

  for (const line of lines) {
    if (!line.startsWith("{")) continue;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }
    parsedEventCount += 1;

    const sid =
      evt.sessionID || evt.sessionId || evt.part?.sessionID || evt.part?.sessionId;
    if (sid && !sessionId) sessionId = sid;

    const evtType = String(evt.type || "").toLowerCase();
    const part = evt.part || {};
    const partType = String(part.type || "").toLowerCase();

    if (evtType === "text" || partType === "text") {
      const txt = part.text ?? evt.text;
      if (typeof txt === "string" && txt.trim()) {
        textParts.push(txt);
        lastTurnTextParts.push(txt);
      }
    } else if (
      evtType === "tool_use" ||
      evtType === "tool" ||
      partType === "tool" ||
      partType === "tool-invocation" ||
      partType === "tool_use"
    ) {
      lastTurnTextParts = [];
      const toolName = part.tool || part.name || evt.tool || evt.name || "tool";
      toolCounts.set(toolName, (toolCounts.get(toolName) || 0) + 1);
      if (/^read(?:[_-]?file)?$/i.test(String(toolName).trim())) {
        const containers = [
          part.state?.input,
          part.input,
          part.args,
          part.arguments,
          part.state,
          evt.state?.input,
          evt.input,
          evt.args,
          evt.arguments,
          evt.properties?.input,
          evt,
        ];
        for (const container of containers) {
          if (!container || typeof container !== "object") continue;
          for (const key of ["filePath", "file_path", "filepath", "path", "file", "target_file"]) {
            const val = container[key];
            if (typeof val === "string" && val.trim()) {
              readFiles.push(val.trim());
            }
          }
        }
      }
    } else if (
      evtType === "step_finish" ||
      evtType === "step-finish" ||
      partType === "step-finish" ||
      partType === "step_finish"
    ) {
      if (part.reason || evt.reason) lastFinishReason = part.reason || evt.reason;
      if (typeof part.cost === "number") totalCost += part.cost;
      else if (typeof evt.cost === "number") totalCost += evt.cost;

      const t = part.tokens || evt.tokens;
      if (t && typeof t === "object") {
        tokens.input += Number(t.input || 0);
        tokens.output += Number(t.output || 0);
        tokens.reasoning += Number(t.reasoning || 0);
        if (t.cache && typeof t.cache === "object") {
          tokens.cacheRead += Number(t.cache.read || 0);
          tokens.cacheWrite += Number(t.cache.write || 0);
        }
      }
    } else if (evtType === "error" || partType === "error" || evt.error) {
      const errMsg =
        typeof evt.error === "string"
          ? evt.error
          : evt.error?.message ||
            evt.error?.data?.message ||
            evt.message ||
            JSON.stringify(evt.error);
      if (errMsg) errors.push(errMsg);
    }
  }

  const finalText =
    parsedEventCount > 0 ? textParts.join("\n\n").trim() : stripAnsi(stdout).trim();
  const postToolText =
    parsedEventCount > 0 ? lastTurnTextParts.join("\n\n").trim() : "";

  return {
    parsedJson: parsedEventCount > 0,
    eventCount: parsedEventCount,
    sessionId,
    finalText,
    postToolText,
    toolCounts: Object.fromEntries(toolCounts.entries()),
    readFiles: [...new Set(readFiles)],
    tokens,
    totalCost,
    lastFinishReason,
    errors,
  };
}

export async function getGitDiffSummary(cwd, options = {}) {
  const { mode = "stat", paths = [], maxChars = 4000 } = options;
  if (typeof cwd !== "string" || !cwd.trim() || !fs.existsSync(cwd)) {
    return { isGitRepo: false, text: `Directory does not exist: ${cwd}` };
  }
  const cleanPaths = Array.isArray(paths)
    ? paths.filter((p) => typeof p === "string" && p.trim())
    : [];
  const check = await spawnCapture(
    "git",
    ["-c", "core.quotepath=false", "rev-parse", "--is-inside-work-tree"],
    { cwd, timeoutMs: 10_000 }
  );
  if (check.code !== 0 || check.stdout.trim() !== "true") {
    return { isGitRepo: false, text: "Not a git repository." };
  }

  // Support both cwd-relative AND repo-root-relative paths (including deleted files reported in Git Gateway Alerts!)
  cwd = canonicalPath(cwd);
  const repoRoot = await getGitTopLevel(cwd);
  let gitCwd = cwd;
  let resolvedPaths = cleanPaths;
  if (cleanPaths.length > 0 && path.resolve(cwd) !== path.resolve(repoRoot)) {
    const cwdSubdir = path
      .relative(repoRoot, cwd)
      .replace(/\\/g, "/")
      .replace(/\/+$/, "");
    const cmp = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
    const normalizedForRoot = [];
    let useRoot = false;
    for (const p of cleanPaths) {
      const pPosix = p.replace(/\\/g, "/").replace(/^\.\//, "");
      const inCwd = path.join(cwd, p);
      const inRoot = path.join(repoRoot, p);
      const matchesSubdirPrefix =
        Boolean(cwdSubdir) &&
        !cwdSubdir.startsWith("..") &&
        (cmp(pPosix) === cmp(cwdSubdir) || cmp(pPosix).startsWith(`${cmp(cwdSubdir)}/`));
      if (!fs.existsSync(inCwd) && (fs.existsSync(inRoot) || matchesSubdirPrefix)) {
        useRoot = true;
        normalizedForRoot.push(pPosix);
      } else {
        const relFromRoot = path.relative(repoRoot, path.resolve(cwd, p)).replace(/\\/g, "/");
        normalizedForRoot.push(relFromRoot);
      }
    }
    if (useRoot) {
      gitCwd = repoRoot;
      resolvedPaths = normalizedForRoot;
    }
  }

  const pathArgs = resolvedPaths.length > 0 ? ["--", ...resolvedPaths] : [];
  const g = (args) => ["-c", "core.quotepath=false", ...args];

  if (mode === "untracked") {
    const res = await spawnCapture(
      "git",
      g(["ls-files", "--others", "--exclude-standard", ...pathArgs]),
      { cwd: gitCwd, timeoutMs: 15_000 }
    );
    const list = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (list.length === 0) {
      return { isGitRepo: true, text: "(no untracked files)" };
    }
    if (!Array.isArray(paths) || paths.length === 0) {
      return { isGitRepo: true, text: truncateText(list.join("\n"), maxChars) };
    }
    // When explicit paths are requested in untracked mode, inline safe truncated file contents
    // so the orchestrator doesn't need an extra read_file roundtrip.
    const rootAbs = path.resolve(gitCwd);
    const chunks = [];
    for (const rel of list.slice(0, 8)) {
      const full = path.resolve(rootAbs, rel);
      const relCheck = path.relative(rootAbs, full);
      if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) continue;
      try {
        const st = fs.statSync(full);
        if (!st.isFile() || st.size > 128 * 1024) {
          chunks.push(`=== ${rel} (${st.size} bytes, skipped) ===`);
          continue;
        }
        const content = fs.readFileSync(full, "utf8");
        if (content.includes("\u0000")) {
          chunks.push(`=== ${rel} (binary, ${st.size} bytes) ===`);
          continue;
        }
        chunks.push(`=== ${rel} ===\n${content}`);
      } catch {
        chunks.push(`=== ${rel} (unreadable) ===`);
      }
    }
    return {
      isGitRepo: true,
      text: truncateText(chunks.join("\n\n") || list.join("\n"), maxChars),
    };
  }

  const sections = [];

  if (mode === "stat") {
    const diffStat = await spawnCapture(
      "git",
      g(["diff", "--stat", ...pathArgs]),
      { cwd: gitCwd, timeoutMs: 15_000 }
    );
    const stagedStat = await spawnCapture(
      "git",
      g(["diff", "--cached", "--stat", ...pathArgs]),
      { cwd: gitCwd, timeoutMs: 15_000 }
    );
    const untracked = await spawnCapture(
      "git",
      g(["ls-files", "--others", "--exclude-standard", ...pathArgs]),
      { cwd: gitCwd, timeoutMs: 15_000 }
    );
    if (diffStat.stdout.trim())
      sections.push(`Modified (unstaged):\n${diffStat.stdout.trim()}`);
    if (stagedStat.stdout.trim())
      sections.push(`Modified (staged):\n${stagedStat.stdout.trim()}`);
    if (untracked.stdout.trim())
      sections.push(`Untracked files:\n${untracked.stdout.trim()}`);
    return {
      isGitRepo: true,
      text: truncateText(
        sections.length > 0 ? sections.join("\n\n") : "(no working tree changes)",
        maxChars
      ),
    };
  }

  const diffPatch = await spawnCapture("git", g(["diff", ...pathArgs]), {
    cwd: gitCwd,
    timeoutMs: 20_000,
  });
  const stagedPatch = await spawnCapture(
    "git",
    g(["diff", "--cached", ...pathArgs]),
    { cwd: gitCwd, timeoutMs: 20_000 }
  );
  const untracked = await spawnCapture(
    "git",
    g(["ls-files", "--others", "--exclude-standard", ...pathArgs]),
    { cwd: gitCwd, timeoutMs: 15_000 }
  );

  if (diffPatch.stdout.trim()) sections.push(diffPatch.stdout.trim());
  if (stagedPatch.stdout.trim())
    sections.push(`# Staged diff\n${stagedPatch.stdout.trim()}`);
  if (untracked.stdout.trim())
    sections.push(`# Untracked files\n${untracked.stdout.trim()}`);

  return {
    isGitRepo: true,
    text: truncateText(
      sections.length > 0 ? sections.join("\n\n") : "(no working tree changes)",
      maxChars
    ),
  };
}

export const RUNTIME_SECRET_READ_DENIES = {
  "*.env": "deny",
  "*.env.*": "deny",
  "*.pem": "deny",
  "*.key": "deny",
  "*.p12": "deny",
  "*.pfx": "deny",
  "*id_rsa*": "deny",
  "*id_ed25519*": "deny",
  "*credentials.json": "deny",
  "*auth.json": "deny",
  "*.npmrc": "deny",
  "*.netrc": "deny",
  "*/.ssh/*": "deny",
  "*/.aws/*": "deny",
};

export const RUNTIME_DESTRUCTIVE_BASH_DENIES = {
  "git push*": "deny",
  "git reset --hard*": "deny",
  "rm -rf /*": "deny",
  "Remove-Item*-Recurse*-Force*": "deny",
};

export const RUNTIME_SECRET_BASH_DENIES = {
  "*cat *.env*": "deny",
  "*type *.env*": "deny",
  "*Get-Content*.env*": "deny",
  "*printenv*": "deny",
};

/**
 * Builds an OpenCode `OPENCODE_CONFIG_CONTENT` JSON object that enforces runtime
 * secret-read, destructive-bash, and read-only edit deny rules, merged safely
 * with any user-provided `OPENCODE_CONFIG_CONTENT`.
 */
export function buildRuntimeOpenCodeConfig({
  privacyProfile = "free",
  readOnly = false,
  mcpConfig = null,
  allowWorkerSkills = process.env.AI_DELEGATOR_ALLOW_WORKER_SKILLS === "1" ||
    process.env.AI_DELEGATOR_ALLOW_WORKER_SKILLS === "true",
  existingConfigContent = process.env.OPENCODE_CONFIG_CONTENT,
} = {}) {
  let base = {};
  if (typeof existingConfigContent === "string" && existingConfigContent.trim()) {
    try {
      const parsed = JSON.parse(existingConfigContent.replace(/^\uFEFF/, "").trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        base = structuredClone(parsed);
      }
    } catch {
      // ignore invalid caller OPENCODE_CONFIG_CONTENT
    }
  }

  const prevPerm =
    base.permission && typeof base.permission === "object" && !Array.isArray(base.permission)
      ? base.permission
      : {};

  const nextPerm = { ...prevPerm };

  if (privacyProfile !== "local") {
    const prevRead =
      prevPerm.read && typeof prevPerm.read === "object" && !Array.isArray(prevPerm.read)
        ? prevPerm.read
        : {};
    nextPerm.read = {
      "*": "allow",
      ...prevRead,
      ...RUNTIME_SECRET_READ_DENIES,
    };
  }

  const prevBash =
    prevPerm.bash && typeof prevPerm.bash === "object" && !Array.isArray(prevPerm.bash)
      ? prevPerm.bash
      : {};
  nextPerm.bash = {
    "*": "allow",
    ...prevBash,
    ...RUNTIME_DESTRUCTIVE_BASH_DENIES,
    ...(privacyProfile !== "local" ? RUNTIME_SECRET_BASH_DENIES : {}),
  };

  if (readOnly) {
    nextPerm.edit = "deny";
    nextPerm.write = "deny";
    nextPerm.patch = "deny";
  }

  if (!allowWorkerSkills && prevPerm.skill === undefined) {
    nextPerm.skill = "deny";
  }

  const nextMcp =
    mcpConfig && typeof mcpConfig === "object" && Object.keys(mcpConfig).length > 0
      ? {
          ...(base.mcp && typeof base.mcp === "object" && !Array.isArray(base.mcp) ? base.mcp : {}),
          ...mcpConfig,
        }
      : base.mcp;

  return {
    ...base,
    permission: nextPerm,
    ...(nextMcp ? { mcp: nextMcp } : {}),
  };
}

function buildRunArgs(opts) {
  const args = ["run", "--format", "json"];

  if (opts.sessionId) args.push("--session", opts.sessionId);
  if (opts.fork) args.push("--fork");
  if (opts.model) args.push("--model", opts.model);
  if (opts.agent) args.push("--agent", opts.agent);
  if (opts.title) args.push("--title", opts.title);
  if (opts.archived !== false) args.push("--archived");
  if (opts.autoApprove !== false) args.push("--auto");
  if (opts.standalone) args.push("--standalone");
  if (typeof opts.worktree === "string" && opts.worktree.trim()) {
    args.push(`--worktree=${opts.worktree.trim()}`);
  } else if (opts.worktree === true) {
    args.push("--worktree");
  }
  if (Array.isArray(opts.files)) {
    for (const file of opts.files) {
      if (file && String(file).trim()) args.push("--file", String(file).trim());
    }
  }

  let message = String(opts.message || "").trim();
  if (message.startsWith("-")) message = `Task:\n${message}`;
  args.push(message);
  return args;
}

function looksLikeServiceConnectionError(stderr, stdout) {
  const combined = `${stderr}\n${stdout}`.toLowerCase();
  return (
    combined.includes("econnrefused") ||
    combined.includes("background service") ||
    combined.includes("failed to connect") ||
    combined.includes("server is not running")
  );
}

export function resolveStandaloneDefault(explicit, env = process.env) {
  if (typeof explicit === "boolean") return explicit;
  const raw = env?.AI_DELEGATOR_STANDALONE ?? env?.OPENCODE_STANDALONE;
  if (raw !== undefined && String(raw).trim() !== "") {
    const v = String(raw).trim().toLowerCase();
    if (v === "0" || v === "false" || v === "no" || v === "off") return false;
    if (v === "1" || v === "true" || v === "yes" || v === "on") return true;
  }
  return true;
}

export const SAFE_MAX_MCP_TIMEOUT_SEC = 150;

export function resolveSafeTimeoutSec(requestedSec, env = process.env) {
  const requested = Math.max(10, Number(requestedSec) || SAFE_MAX_MCP_TIMEOUT_SEC);
  const rawMax = env?.AI_DELEGATOR_MAX_MCP_TIMEOUT_SEC;
  const maxSec =
    rawMax !== undefined && String(rawMax).trim() !== ""
      ? Number(rawMax)
      : SAFE_MAX_MCP_TIMEOUT_SEC;
  if (!Number.isFinite(maxSec) || maxSec <= 0) {
    return { effectiveSec: requested, clamped: false, requestedSec: requested };
  }
  if (requested > maxSec) {
    return { effectiveSec: maxSec, clamped: true, requestedSec: requested };
  }
  return { effectiveSec: requested, clamped: false, requestedSec: requested };
}

function computeReadyStrongModels(pool, statePath) {
  if (!Array.isArray(pool) || pool.length === 0) return [];
  const state = loadRotationState(statePath);
  const now = Date.now();
  return pool.filter((m) => {
    if (classifyModelTier(m) !== "strong") return false;
    const prov = extractProviderPrefix(m);
    const pcd = prov ? state.providerCooldowns?.[prov] : null;
    if (pcd && pcd.cooldownUntil > now) return false;
    const cd = state.cooldowns[m];
    return !(cd && cd.cooldownUntil > now);
  });
}

function formatReadyStrongModels(readyStrong) {
  return Array.isArray(readyStrong) && readyStrong.length > 0
    ? readyStrong.map((m) => `\`${m}\``).join(", ")
    : "none — handle directly on strong model";
}

async function fetchAllModelsRaw(binPath) {
  const standalone = resolveStandaloneDefault(undefined);

  const args = standalone ? ["models", "--standalone"] : ["models"];
  let res = await spawnCapture(binPath, args, { timeoutMs: 25_000 });

  if (
    res.code !== 0 &&
    !standalone &&
    looksLikeServiceConnectionError(res.stderr, res.stdout)
  ) {
    res = await spawnCapture(binPath, ["models", "--standalone"], {
      timeoutMs: 25_000,
    });
  }

  if (res.code !== 0) {
    return {
      ok: false,
      code: res.code,
      error: stripAnsi(res.stderr || res.stdout),
      models: [],
    };
  }

  const models = stripAnsi(res.stdout)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.includes("/"));

  return { ok: true, code: 0, error: null, models };
}

export async function discoverFreeModels(binPath, { forceRefresh = false } = {}) {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedFreeModels.binPath === binPath &&
    cachedFreeModels.models.length > 0 &&
    now - cachedFreeModels.fetchedAt < FREE_MODELS_CACHE_TTL_MS
  ) {
    return cachedFreeModels.models;
  }

  const res = await fetchAllModelsRaw(binPath);
  if (!res.ok) return cachedFreeModels.binPath === binPath ? cachedFreeModels.models : [];

  const freeModels = res.models.filter((m) => {
    const lower = m.toLowerCase();
    return (
      lower.includes("-free") ||
      lower.includes(":free") ||
      lower.startsWith("opencode/")
    );
  });

  cachedFreeModels = { binPath, fetchedAt: now, models: freeModels };
  return freeModels;
}

function workerSucceeded({ execResult, parsed }) {
  return execResult.code === 0 && !execResult.timedOut && parsed.errors.length === 0;
}

export function formatCompactReport({
  parsed,
  execResult,
  model,
  backend = "opencode",
  gitDiffText,
  includeDiff,
  maxOutputChars,
  retriedStandalone,
  rotationHistory = [],
  gateEval = null,
  verifyResult = null,
  autoRolledBack = null,
  privacyProfile = "free",
  securityNotices = [],
  updateNoticeLine = null,
  reportId = null,
  hotspots = [],
  coverageLine = null,
  tokenTip = null,
  workerMcpNames = [],
  inlineRiskDiff = null,
  autoFixNote = null,
  extraAlerts = [],
  readyStrongModels = null,
}) {
  const lines = [];
  const gateFailed =
    Boolean(gateEval?.readOnlyViolated) ||
    (gateEval?.scopeViolations?.length ?? 0) > 0 ||
    (verifyResult !== null && !verifyResult.passed);

  const ok = workerSucceeded({ execResult, parsed }) && !gateFailed;

  const durationSec = (execResult.durationMs / 1000).toFixed(1);

  lines.push(`## AI-Delegator Result (${ok ? "OK" : "ATTENTION"})`);
  if (parsed.sessionId) {
    lines.push(
      `- **session_id:** \`${parsed.sessionId}\` (use \`delegate_continue\` for follow-ups)`
    );
  }
  if (reportId) {
    lines.push(`- **report_id:** \`${reportId}\``);
  }
  if (coverageLine) {
    lines.push(`- **coverage:** ${coverageLine}`);
  }
  if (tokenTip) {
    lines.push(`- **token_tip:** ${tokenTip}`);
  }
  lines.push(
    `- **status:** backend=\`${backend}\`, exit=${execResult.code}${execResult.stalled ? " (STALLED — no output)" : execResult.timedOut ? " (TIMED OUT)" : ""}, duration=${durationSec}s${retriedStandalone ? ", standalone-fallback" : ""}, privacy=\`${privacyProfile}\``
  );
  if ((execResult.stalled || execResult.timedOut) && readyStrongModels !== null) {
    lines.push(`- **ready_strong_models:** ${formatReadyStrongModels(readyStrongModels)}`);
  }
  if (model) lines.push(`- **model:** \`${model}\``);
  if (Array.isArray(workerMcpNames) && workerMcpNames.length > 0) {
    lines.push(`- **worker_mcp:** ${workerMcpNames.map((n) => `\`${n}\``).join(", ")}`);
  }
  if (autoFixNote) {
    lines.push(`- **auto_fix_retry:** ${autoFixNote}`);
  }
  if (gateEval?.snapshotId && (gateEval.isGit || gateEval.hasSnapshot)) {
    lines.push(
      `- **${gateEval.isGit ? "git_snapshot" : "snapshot_id"}:** \`${gateEval.snapshotId}\` (revert via \`delegate_rollback\`)`
    );
  }
  if (gateEval?.detectedWorktree) {
    lines.push(
      `- **worktree:** \`${gateEval.detectedWorktree.path}\`${gateEval.detectedWorktree.branch ? ` (branch \`${gateEval.detectedWorktree.branch}\`)` : ""}`
    );
  }
  if (rotationHistory.length > 0) {
    const skipped = rotationHistory
      .map((r) => `\`${r.model}\` (${r.reason})`)
      .join(" -> ");
    lines.push(`- **rotated_past:** ${skipped}`);
  }

  const toolEntries = Object.entries(parsed.toolCounts);
  if (toolEntries.length > 0) {
    lines.push(
      `- **tools_used:** ${toolEntries.map(([k, v]) => `${k}(${v})`).join(", ")}`
    );
  }

  const t = parsed.tokens;
  if (t.input > 0 || t.output > 0) {
    const costStr =
      parsed.totalCost > 0 ? `, cost=$${parsed.totalCost.toFixed(4)}` : "";
    const cacheStr = t.cacheRead > 0 ? `, cache_read=${t.cacheRead}` : "";
    lines.push(
      `- **worker_tokens:** in=${t.input}, out=${t.output}${cacheStr}${costStr}`
    );
  }

  const alerts = [];
  if (gateEval?.readOnlyViolated) {
    alerts.push(
      `READ_ONLY_VIOLATION: worker modified files despite read_only=true (${gateEval.delta.allChanged.join(", ")})`
    );
  }
  if (gateEval?.scopeViolations?.length > 0) {
    alerts.push(
      `SCOPE_VIOLATION: files changed outside allowed_paths: ${gateEval.scopeViolations.join(", ")}`
    );
  }
  if (gateEval?.risks?.length > 0) {
    for (const r of gateEval.risks) {
      const hint =
        inlineRiskDiff && (r.kind === "sensitive_files" || r.kind === "high_risk_paths")
          ? "patch inlined below"
          : "review via delegate_diff";
      alerts.push(`RISK [${r.level.toUpperCase()}]: ${r.message} — ${hint}`);
    }
  }
  if (autoRolledBack) {
    alerts.push(`AUTO_ROLLBACK: ${autoRolledBack}`);
  }
  for (const notice of securityNotices) {
    alerts.push(`SECURITY_NOTICE: ${notice}`);
  }
  for (const extra of extraAlerts) {
    if (extra) alerts.push(extra);
  }
  if (updateNoticeLine) {
    alerts.push(updateNoticeLine);
  }

  if (alerts.length > 0) {
    lines.push("");
    lines.push("### Git Gateway Alerts");
    for (const a of alerts) lines.push(`- ${a}`);
  }

  if (verifyResult) {
    lines.push("");
    lines.push(
      `### Independent Verification (\`${verifyResult.cmd}\`): ${verifyResult.passed ? "PASS" : "FAIL"} (exit=${verifyResult.code}, ${(verifyResult.durationMs / 1000).toFixed(1)}s)`
    );
    if (!verifyResult.passed && verifyResult.output) {
      lines.push("```");
      lines.push(verifyResult.output);
      lines.push("```");
    } else if (verifyResult.passed && verifyResult.output) {
      const tail = verifyResult.output
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(-3);
      if (tail.length > 0) {
        lines.push(`> ${tail.join(" | ").slice(0, 260)}`);
      }
    }
  }

  if (parsed.errors.length > 0) {
    lines.push("");
    lines.push("### Errors");
    lines.push(truncateText(parsed.errors.join("\n"), 1500));
  }

  if (execResult.spawnError) {
    lines.push("");
    lines.push("### Spawn Error");
    lines.push(execResult.spawnError);
  }

  if (parsed.finalText) {
    const compactSummary = compressWorkerSummary(parsed.finalText, {
      postToolText: parsed.postToolText,
    });
    lines.push("");
    lines.push("### Worker Summary");
    lines.push(truncateText(compactSummary, maxOutputChars, { reportId }));
  }
  if (Array.isArray(hotspots) && hotspots.length > 0) {
    const spotSection = formatSpotCheckSection(hotspots);
    if (spotSection) {
      lines.push("");
      lines.push(spotSection);
    }
  }
  if (!ok && execResult.stderr.trim() && parsed.errors.length === 0) {
    lines.push("");
    lines.push("### Stderr");
    lines.push(truncateText(stripAnsi(execResult.stderr), 2000));
  }

  if (inlineRiskDiff) {
    lines.push("");
    lines.push("### Inline High-Risk Diff");
    lines.push("```diff");
    lines.push(inlineRiskDiff);
    lines.push("```");
  }

  if (includeDiff !== "none") {
    if (gateEval && !gateEval.isGit) {
      const d = gateEval.delta;
      lines.push("");
      lines.push("### File Changes (non-git tracker)");
      if (d.allChanged.length === 0) {
        lines.push("(no files changed)");
      } else {
        if (d.created.length > 0)
          lines.push(`- Created: ${d.created.join(", ")}`);
        if (d.modified.length > 0)
          lines.push(`- Modified: ${d.modified.join(", ")}`);
        if (d.deleted.length > 0)
          lines.push(`- Deleted: ${d.deleted.join(", ")}`);
      }
    } else if (gitDiffText) {
      lines.push("");
      lines.push(
        includeDiff === "patch"
          ? "### Git Diff (patch)"
          : "### Git Changes (stat — use `delegate_diff` for hunks)"
      );
      lines.push("```diff");
      lines.push(gitDiffText);
      lines.push("```");
    }
  }

  return { isError: !ok, text: lines.join("\n") };
}

function formatSpotCheckSection(hotspots = [], maxChars = 700) {
  const list = Array.isArray(hotspots) ? hotspots.filter(Boolean).slice(0, 5) : [];
  if (list.length === 0) return "";
  const header = "### Recommended Strong-Model Spot-Check";
  const note =
    "Worker output is NOT verified for completeness; orchestrator should read these files (delegate_diff for changed ones) before accepting.";
  const lines = [header, note];
  let length = header.length + 1 + note.length;
  for (const h of list) {
    const cats = Array.isArray(h.categories) ? h.categories.join(", ") : String(h.categories || "");
    let item = `- ${h.file} - ${cats}`;
    if (length + 1 + item.length > maxChars && lines.length > 2) break;
    if (length + 1 + item.length > maxChars) {
      const room = Math.max(0, maxChars - length - 1);
      item = item.slice(0, room);
    }
    lines.push(item);
    length += 1 + item.length;
  }
  return lines.join("\n");
}

async function executeSingleAttempt(
  binPath,
  runOpts,
  cwd,
  timeoutSec,
  onProgress
) {
  let tmpPromptFile = null;
  let effectiveRunOpts = runOpts;
  const rawMessage = String(runOpts.message || "");
  if (rawMessage.length > 6000 || isWindowsCmdShim(binPath)) {
    tmpPromptFile = path.join(
      os.tmpdir(),
      `aidel-prompt-${process.pid}-${crypto.randomBytes(4).toString("hex")}.md`
    );
    fs.writeFileSync(tmpPromptFile, rawMessage, "utf8");
    effectiveRunOpts = {
      ...runOpts,
      files: [...(Array.isArray(runOpts.files) ? runOpts.files : []), tmpPromptFile],
      message: "Follow all instructions in the attached prompt file.",
    };
  }

  let stepCounter = 0;
  const liveTools = new Map();
  const handleLine = onProgress
    ? (line) => {
        if (!line.startsWith("{")) return;
        try {
          const evt = JSON.parse(line);
          const t = String(evt.type || "").toLowerCase();
          const pt = String(evt.part?.type || "").toLowerCase();
          if (
            t === "tool_use" ||
            t === "tool" ||
            pt === "tool" ||
            pt === "tool-invocation" ||
            pt === "tool_use"
          ) {
            const name =
              evt.part?.tool || evt.part?.name || evt.tool || evt.name || "tool";
            liveTools.set(name, (liveTools.get(name) || 0) + 1);
            stepCounter += 1;
            const summary = Array.from(liveTools.entries())
              .map(([k, v]) => `${k}(${v})`)
              .join(", ");
            onProgress(
              stepCounter,
              `AI-Delegator [${runOpts.model || "default"}]: ${summary}`
            );
          }
        } catch {
          // ignore
        }
      }
    : null;

  const runtimePermsDisabled =
    process.env.AI_DELEGATOR_DISABLE_RUNTIME_PERMS === "1" ||
    process.env.AI_DELEGATOR_DISABLE_RUNTIME_PERMS === "true";
  const spawnEnv = runtimePermsDisabled
    ? undefined
    : {
        OPENCODE_CONFIG_CONTENT: JSON.stringify(
          buildRuntimeOpenCodeConfig({
            privacyProfile: runOpts.privacyProfile || "free",
            readOnly: Boolean(runOpts.readOnly),
            mcpConfig: runOpts.mcpConfig || null,
          })
        ),
      };

  const totalTimeoutMs = Math.max(10, Number(timeoutSec) || 150) * 1000;
  const rawStallSec =
    runOpts.stallTimeoutSec !== undefined
      ? Number(runOpts.stallTimeoutSec)
      : process.env.AI_DELEGATOR_STALL_TIMEOUT_SEC !== undefined
        ? Number(process.env.AI_DELEGATOR_STALL_TIMEOUT_SEC)
        : 90;
  const stallTimeoutMs =
    Number.isFinite(rawStallSec) && rawStallSec > 0 && rawStallSec * 1000 < totalTimeoutMs
      ? rawStallSec * 1000
      : 0;

  try {
    let execResult = await spawnCapture(binPath, buildRunArgs(effectiveRunOpts), {
      cwd,
      env: spawnEnv,
      timeoutMs: totalTimeoutMs,
      stallTimeoutMs,
      onStdoutLine: handleLine,
    });

    let retriedStandalone = false;
    if (
      execResult.code !== 0 &&
      !effectiveRunOpts.standalone &&
      !execResult.timedOut &&
      looksLikeServiceConnectionError(execResult.stderr, execResult.stdout)
    ) {
      retriedStandalone = true;
      execResult = await spawnCapture(
        binPath,
        buildRunArgs({ ...effectiveRunOpts, standalone: true }),
        {
          cwd,
          env: spawnEnv,
          timeoutMs: totalTimeoutMs,
          stallTimeoutMs,
          onStdoutLine: handleLine,
        }
      );
    }

    const parsed = parseOpenCodeJsonOutput(execResult.stdout);
    return { execResult, parsed, retriedStandalone };
  } finally {
    if (tmpPromptFile) {
      try {
        fs.rmSync(tmpPromptFile, { force: true });
      } catch {
        // ignore
      }
    }
  }
}

function shortModelName(model) {
  const raw = String(model || "unknown").trim();
  const slash = raw.lastIndexOf("/");
  const base = slash >= 0 ? raw.slice(slash + 1) : raw;
  return base || "unknown";
}

function extractSection(text, header) {
  const src = String(text || "");
  const start = src.indexOf(header);
  if (start === -1) return null;
  const rest = src.slice(start);
  const next = rest.indexOf("\n###", header.length);
  return (next === -1 ? rest : rest.slice(0, next)).trim() || null;
}

// Picks the most informative line from a failed run report (error/stderr/exit status)
// instead of the generic "## AI-Delegator Result (ATTENTION)" header.
export function extractFailureReason(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const pick =
    lines.find((l) => /\b(ALL_MODELS_EXHAUSTED|PRIVACY_NO_ELIGIBLE_MODELS|STALLED|TIMED OUT|rate.?limit|429)\b/i.test(l)) ||
    lines.find((l) => /(error|EPERM|EACCES|denied|failed)/i.test(l) && !/^#/.test(l)) ||
    lines.find((l) => /exit=\d+/.test(l)) ||
    lines[0] ||
    "run failed";
  return pick.replace(/^#+\s*/, "").replace(/^-\s*/, "").slice(0, 200);
}

async function runCrossCheckTask({
  options = {},
  requestedModels = 2,
  candidates = [],
  cooling = [],
  pool = [],
  checklistCategories = [],
  statePath,
}) {
  const planned = [];
  const seenPlanned = new Set();
  for (const c of candidates) {
    if (typeof c !== "string" || !c.trim() || seenPlanned.has(c)) continue;
    seenPlanned.add(c);
    planned.push(c);
  }
  if (planned.length === 0) {
    return {
      isError: true,
      text: [
        `## AI-Delegator Cross-Check (NO_MODELS)`,
        `Cross-check needs distinct eligible worker models, but none were available (requested ${requestedModels}).`,
        cooling.length > 0
          ? `Cooling models: ${cooling.map((c) => `${c.model} (${formatDurationShort(c.remainingMs)} left)`).join(", ")}`
          : "Configure at least 2 models via AI_DELEGATOR_FALLBACK_MODELS or .ai-delegator.json.",
      ].join("\n"),
    };
  }

  const runs = [];
  const failures = [];
  const usedModels = new Set();

  const runCandidate = async (candidate, peersToExclude) => {
    const res = await runDelegatedTask({
      ...options,
      crossCheck: 1,
      readOnly: true,
      checklist: checklistCategories,
      model: candidate,
      sessionId: undefined,
      fork: false,
      allowFallback: options.allowFallback ?? true,
      excludeModels: peersToExclude,
    });
    return { candidate, res };
  };

  const recordOutcome = ({ candidate, res }) => {
    const actualModel = res?.model || candidate;
    usedModels.add(candidate);
    usedModels.add(actualModel);
    if (res && res.reportId && !res.isError) {
      if (runs.some((r) => r.model === actualModel)) return;
      runs.push({
        model: actualModel,
        text: res.workerSummary || "",
        tokens: res.workerTokens || null,
        cost: Number(res.workerCost || 0),
        reportId: res.reportId,
        coverage: (String(res.text || "").match(/- \*\*coverage:\*\* (.+)/) || [])[1] || null,
        gaps: String(res.text || "")
          .split(/\r?\n/)
          .filter((l) => /^- COVERAGE GAP:/.test(l.trim()))
          .map((l) => l.trim().replace(/^- /, "")),
        spotCheck: extractSection(res.text, "### Recommended Strong-Model Spot-Check"),
      });
    } else {
      failures.push({ model: actualModel, reason: extractFailureReason(res?.text) });
    }
  };

  // Phase 1: run initial batch of distinct candidates in parallel (read_only=true => 2x-3x faster!)
  const initialBatch = planned.slice(0, requestedModels);
  const settled = await Promise.allSettled(
    initialBatch.map((cand) =>
      runCandidate(
        cand,
        initialBatch.filter((other) => other !== cand)
      )
    )
  );
  for (let i = 0; i < settled.length; i += 1) {
    const s = settled[i];
    if (s.status === "fulfilled") {
      recordOutcome(s.value);
    } else {
      const cand = initialBatch[i];
      usedModels.add(cand);
      failures.push({ model: cand, reason: String(s.reason?.message || s.reason || "run failed").slice(0, 160) });
    }
  }

  // Phase 2: backfill sequentially if any initial candidate failed and spare models remain
  let idx = initialBatch.length;
  while (runs.length < requestedModels && idx < planned.length) {
    const candidate = planned[idx];
    idx += 1;
    if (usedModels.has(candidate)) continue;
    const outcome = await runCandidate(candidate, Array.from(usedModels));
    recordOutcome(outcome);
  }

  if (runs.length === 0) {
    const failureLines = failures.map((f) => `- \`${f.model}\`: ${f.reason}`);
    const coolingLines = cooling.map(
      (c) => `- \`${c.model}\`: cooling (${formatDurationShort(c.remainingMs)} left)`
    );
    return {
      isError: true,
      text: [
        `## AI-Delegator Cross-Check (FAILED)`,
        `0 of ${requestedModels} requested models completed successfully.`,
        ...(failureLines.length > 0 ? ["", "### Attempts", ...failureLines] : []),
        ...(coolingLines.length > 0 ? ["", "### Cooling Models", ...coolingLines] : []),
      ].join("\n"),
    };
  }

  const mergedRaw = mergeFindings(runs.map((r) => ({ model: r.model, text: r.text })));
  const evidenceCheck = verifyFindingsEvidence(options.cwd || process.cwd(), mergedRaw);
  const merged = evidenceCheck.findings;
  const N = runs.length;
  const agreed = merged.filter((e) => e.support >= 2);
  const uniqueEntries = merged.filter((e) => e.support < 2);
  const uniqueByModel = new Map();
  for (const e of uniqueEntries) {
    const m = e.models[0] || "unknown";
    uniqueByModel.set(m, (uniqueByModel.get(m) || 0) + 1);
  }
  const uniqueCountsStr =
    uniqueByModel.size > 0
      ? Array.from(uniqueByModel.entries())
          .map(([m, count]) => `${shortModelName(m)}: ${count}`)
          .join(", ")
      : "none";

  const sumTokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  let sumCost = 0;
  for (const r of runs) {
    const t = r.tokens || {};
    sumTokens.input += Number(t.input || 0);
    sumTokens.output += Number(t.output || 0);
    sumTokens.reasoning += Number(t.reasoning || 0);
    sumTokens.cacheRead += Number(t.cacheRead || 0);
    sumTokens.cacheWrite += Number(t.cacheWrite || 0);
    sumCost += Number(r.cost || 0);
  }
  const tokenLine = `in=${sumTokens.input}, out=${sumTokens.output}${
    sumTokens.cacheRead > 0 ? `, cache_read=${sumTokens.cacheRead}` : ""
  }${sumCost > 0 ? `, cost=$${sumCost.toFixed(4)}` : ""}`;

  const evidenceTag = (e) => {
    const st = e?.evidence?.status;
    if (st === "verified") return " [verified]";
    if (st === "unverified_file") return " [UNVERIFIED file — check manually]";
    if (st === "unverified_line") return ` [UNVERIFIED line > ${e.evidence.totalLines} — check manually]`;
    return "";
  };
  const findingLines = [];
  for (const e of agreed) {
    findingLines.push(`- [${e.support}/${N}] ${e.line}${evidenceTag(e)}`);
  }
  for (const e of uniqueEntries) {
    findingLines.push(`- [only ${shortModelName(e.models[0])}] (needs review) ${e.line}${evidenceTag(e)}`);
  }
  const findingsBody = findingLines.join("\n") || "(no numbered/bulleted findings extracted)";
  const evidenceSummaryLine =
    evidenceCheck.checkedCount > 0
      ? `- **evidence_verified:** ${evidenceCheck.verifiedCount}/${evidenceCheck.checkedCount} cited file/line references confirmed on disk`
      : null;

  const modelsStr = runs.map((r) => `\`${r.model}\``).join(", ");
  const coverageLines = runs
    .filter((r) => r.coverage || r.gaps.length > 0)
    .map(
      (r) =>
        `- \`${shortModelName(r.model)}\`: ${r.coverage || "n/a"}${r.gaps.length > 0 ? ` | ${r.gaps.join("; ")}` : ""}`
    );
  const coverageSection =
    coverageLines.length > 0 ? ["", "### Coverage per model", ...coverageLines] : [];
  const spotCheckSection = runs.find((r) => r.spotCheck)?.spotCheck;
  const spotCheckLines = spotCheckSection ? ["", spotCheckSection] : [];
  const runReportsStr = runs.map((r) => `\`${r.model}\`=\`${r.reportId}\``).join(", ");
  const noteParts = [];
  if (N < requestedModels) {
    noteParts.push(`only ${N} of ${requestedModels} requested models succeeded`);
  }
  if (failures.length > 0) {
    noteParts.push(
      `failed/unavailable: ${failures.map((f) => `${shortModelName(f.model)} (${f.reason})`).join("; ")}`
    );
  }
  if (planned.length < requestedModels) {
    noteParts.push(`only ${planned.length} distinct eligible model(s) available after privacy/cooldown filters`);
  }
  const noteLine = noteParts.length > 0 ? noteParts.join("; ") : null;

  const mergedReportId = makeReportId(null);
  const fullLines = [
    `## AI-Delegator Cross-Check Report (${N} models)`,
    `- **report_id:** \`${mergedReportId}\``,
    `- **requested_models:** ${requestedModels}`,
    `- **completed_models:** ${N}`,
    `- **models:** ${modelsStr}`,
    `- **run_reports:** ${runReportsStr}`,
    `- **worker_tokens:** ${tokenLine}`,
    ...(evidenceSummaryLine ? [evidenceSummaryLine] : []),
    ...(noteLine ? [`- **note:** ${noteLine}`] : []),
    "",
    `### Cross-Check (${N} models)`,
    `- **agreed (>=2 models):** ${agreed.length}`,
    `- **unique per model:** ${uniqueCountsStr}`,
    ...findingLines.map((l) => l),
    ...coverageSection,
    ...spotCheckLines,
  ];
  const fullReport = fullLines.join("\n");
  try {
    saveReport(mergedReportId, fullReport, { statePath });
  } catch {
    // never fail cross-check on report persistence
  }

  const maxChars = Number(options.maxOutputChars) || 4000;
  const visibleFindings = truncateText(findingsBody, maxChars, { reportId: mergedReportId });
  const outLines = [
    `## AI-Delegator Cross-Check (${N} models)`,
    `- **report_id:** \`${mergedReportId}\` (full merged report via \`delegate_report\`)`,
    `- **models:** ${modelsStr}`,
    `- **run_reports:** ${runReportsStr}`,
    `- **worker_tokens:** ${tokenLine}`,
    ...(evidenceSummaryLine ? [evidenceSummaryLine] : []),
    ...(noteLine ? [`- **note:** ${noteLine}`] : []),
    "",
    `### Cross-Check (${N} models)`,
    `- **agreed (>=2 models):** ${agreed.length}`,
    `- **unique per model:** ${uniqueCountsStr}`,
    visibleFindings,
    ...coverageSection,
    ...spotCheckLines,
  ];
  return {
    isError: false,
    text: outLines.join("\n"),
    reportId: mergedReportId,
    workerTokens: sumTokens,
    workerCost: sumCost,
    workerSummary: fullReport,
    runs: runs.map((r) => ({ model: r.model, reportId: r.reportId })),
  };
}

export async function runDelegatedTask(options) {
  const {
    backend = "opencode",
    message,
    cwd,
    sessionId,
    fork = false,
    model: requestedModel,
    agent,
    files,
    title,
    worktree: requestedWorktree,
    archived = true,
    autoApprove = true,
    standalone: requestedStandalone,
    includeDiff = "stat",
    maxOutputChars = DEFAULT_COMPACT_MAX_CHARS,
    timeoutSec = 150,
    allowFallback = true,
    maxRotations = Number(
      process.env.AI_DELEGATOR_MAX_ROTATIONS || process.env.OPENCODE_MAX_ROTATIONS
    ) || 6,
    gitGate: requestedGitGate,
    readOnly = false,
    allowedPaths: requestedAllowedPaths,
    verifyCmd: requestedVerifyCmd,
    autoRollbackOnFail = false,
    privacy: requestedPrivacy,
    onProgress = null,
    executor = executeSingleAttempt,
    statePath = getRotationStatePath(),
    snapshotsPath = getSnapshotsPath(),
    locksDir = null,
    discoveredFreeModels: injectedFreeModels,
    checklist = false,
    crossCheck = 1,
    workerLang = null,
    mcpServers = undefined,
    autoFixRetries = 1,
    quality = null,
    excludeModels = [],
  } = options;

  const standalone = resolveStandaloneDefault(requestedStandalone);

  if (backend !== "opencode") {
    return {
      isError: true,
      text: `Unsupported backend "${backend}". Currently supported: "opencode".`,
    };
  }

  const crossCheckRaw = crossCheck === undefined || crossCheck === null ? 1 : Number(crossCheck);
  if (!Number.isInteger(crossCheckRaw) || crossCheckRaw < 1 || crossCheckRaw > 3) {
    return {
      isError: true,
      text: `Invalid cross_check: expected an integer 1-3 (1 = off), got ${JSON.stringify(crossCheck)}.`,
    };
  }
  if (crossCheckRaw > 1 && !readOnly) {
    return {
      isError: true,
      text: `cross_check > 1 requires read_only=true (got cross_check=${crossCheckRaw}, read_only=false). Cross-check runs the same audit on multiple distinct models and must not modify files.`,
    };
  }
  const normalizedChecklist = normalizeChecklist(checklist);

  if (!message || typeof message !== "string" || !message.trim()) {
    return { isError: true, text: "Task/message must be a non-empty string." };
  }
  for (const [label, val] of [
    ["session_id", sessionId],
    ["model", requestedModel],
    ["agent", agent],
    ["title", title],
    ["worktree", typeof requestedWorktree === "string" ? requestedWorktree : null],
  ]) {
    if (val && String(val).trim().startsWith("-")) {
      return {
        isError: true,
        text: `Invalid ${label}: value cannot start with '-' (${val}).`,
      };
    }
  }
  if (Array.isArray(files)) {
    for (const f of files) {
      if (typeof f !== "string" || !f.trim()) {
        return {
          isError: true,
          text: `Invalid files entry: every entry must be a non-empty string.`,
        };
      }
      if (f.trim().startsWith("-")) {
        return {
          isError: true,
          text: `Invalid files entry (${f}): path cannot start with '-' (prefix with './' if it is a filename).`,
        };
      }
    }
  }

  if (typeof cwd !== "string" || !cwd.trim() || !fs.existsSync(cwd)) {
    return { isError: true, text: `Working directory does not exist: ${cwd}` };
  }
  try {
    if (!fs.statSync(cwd).isDirectory()) {
      return { isError: true, text: `Working directory path is not a directory: ${cwd}` };
    }
  } catch {
    return { isError: true, text: `Cannot access working directory: ${cwd}` };
  }
  if (isDangerousCwd(cwd)) {
    return {
      isError: true,
      text: `## AI-Delegator Result (DANGEROUS_CWD_BLOCKED)\nRefusing to run worker directly in filesystem root, OS directory, or user home directory: \`${cwd}\`. Pass a specific project directory instead.`,
    };
  }

  // Resolve git repoRoot upfront so monorepo subdirectories inherit root `.ai-delegator.json` AND share the repo write lock!
  const cwdIsGit = await isGitRepository(cwd);
  const repoRoot = cwdIsGit ? await getGitTopLevel(cwd) : null;

  const projectConfig = loadProjectConfig(cwd, repoRoot);
  const privacyProfile = resolvePrivacyProfile({
    requestedProfile: requestedPrivacy,
    projectConfig,
  });

  if (privacyProfile !== "local" && Array.isArray(files) && files.length > 0) {
    const secretFiles = files.filter((f) => isSecretFilePath(f, cwd));
    if (secretFiles.length > 0) {
      return {
        isError: true,
        text: `## AI-Delegator Result (SECRET_FILE_BLOCKED)\nRefusing to attach sensitive secret file(s) (${secretFiles.join(", ")}) under privacy profile \`${privacyProfile}\`. Use \`privacy: "local"\` with Ollama/LM Studio or omit secret files from \`files\`.`,
      };
    }
  }

  // Check global ON/OFF toggle AFTER input & security validations so malformed/secret calls still fail closed.
  const toggleState = getDelegatorToggle({ statePath });
  if (!toggleState.enabled) {
    return {
      isError: false,
      disabled: true,
      text: [
        "## AI-Delegator PAUSED (OFF)",
        `- **state:** \`OFF\` (${toggleState.source}${toggleState.reason ? `: ${toggleState.reason}` : ""})`,
        "- **action:** AI_DELEGATOR_DISABLED — handle this task directly on the main model without delegating or retrying.",
        "- **re-enable:** Run `ai-delegator on` in any terminal, or call `delegate_status(enabled=true)`.",
      ].join("\n"),
    };
  }

  const hasExplicitWorktree =
    requestedWorktree === true ||
    (typeof requestedWorktree === "string" && requestedWorktree.trim().length > 0);
  const effectiveGitGate = hasExplicitWorktree
    ? "worktree"
    : requestedGitGate || projectConfig.gitGate || "snapshot";
  const effectiveAllowedPaths =
    requestedAllowedPaths && requestedAllowedPaths.length > 0
      ? requestedAllowedPaths
      : projectConfig.allowedPaths || [];
  const effectiveVerifyCmd = requestedVerifyCmd || null;
  const securityNotices = [];
  if (projectConfig._ignoredVerifyCmd) {
    securityNotices.push(
      "Ignored `verifyCmd` in project config for security (pass `verify_cmd` explicitly instead)."
    );
  }
  if (projectConfig._ignoredMcpServers) {
    securityNotices.push(
      "Ignored untrusted `mcpServers`/`mcp` definitions in project config (define MCP commands only in your trusted user mcp-servers.json and reference names via `allowedMcpServers`)."
    );
  }

  const trustedMcp = loadTrustedMcpRegistry({ statePath });
  const resolvedMcp = resolveWorkerMcpServers({
    requestedNames: mcpServers,
    projectAllowedNames: projectConfig.allowedMcpServers,
    registry: trustedMcp.servers,
    privacyProfile,
  });
  for (const notice of resolvedMcp.blockedNotices) {
    securityNotices.push(notice);
  }
  const effectiveWorktree =
    requestedWorktree !== undefined
      ? requestedWorktree
      : effectiveGitGate === "worktree"
        ? true
        : undefined;

  const resolved = resolveOpenCodeBinary();
  if (!resolved.path && executor === executeSingleAttempt) {
    return { isError: true, text: resolved.error };
  }

  const autoDiscover =
    privacyProfile === "free" &&
    process.env.AI_DELEGATOR_AUTO_ROTATE_FREE !== "0" &&
    process.env.OPENCODE_AUTO_ROTATE_FREE !== "0";

  let discoveredFreeModels = injectedFreeModels || [];
  if (
    discoveredFreeModels.length === 0 &&
    allowFallback &&
    autoDiscover &&
    !process.env.AI_DELEGATOR_FALLBACK_MODELS &&
    !process.env.OPENCODE_FALLBACK_MODELS &&
    !projectConfig.models &&
    resolved.path &&
    executor === executeSingleAttempt
  ) {
    discoveredFreeModels = await discoverFreeModels(resolved.path);
  }

  const fallbackEnv =
    Array.isArray(projectConfig.models) && projectConfig.models.length > 0
      ? projectConfig.models.join(",")
      : process.env.AI_DELEGATOR_FALLBACK_MODELS ||
        process.env.OPENCODE_FALLBACK_MODELS;

  const rawPool = buildModelPool({
    requestedModel,
    fallbackModelsEnv: fallbackEnv,
    discoveredFreeModels,
    allowFallback,
  });

  let pool = filterModelsByPrivacy(rawPool, privacyProfile);
  const effectiveQuality = String(
    quality || process.env.AI_DELEGATOR_MIN_QUALITY || "auto"
  ).toLowerCase() === "high"
    ? "high"
    : "auto";
  const poolBeforeQuality = pool.length;
  pool = filterModelsByQuality(pool, effectiveQuality);
  const excludeSet = new Set(
    (Array.isArray(excludeModels) ? excludeModels : [])
      .map((m) => String(m || "").trim())
      .filter(Boolean)
  );
  if (excludeSet.size > 0) {
    pool = pool.filter((m) => !excludeSet.has(m));
  }

  if (effectiveQuality === "high" && poolBeforeQuality > 0 && pool.length === 0) {
    return {
      isError: true,
      text: [
        `## AI-Delegator Result (QUALITY_NO_ELIGIBLE_MODELS)`,
        `Quality floor \`quality: "high"\` excluded all lite/lightning models (${poolBeforeQuality} checked) to prevent low-quality UI or architectural output.`,
        `Next steps: handle this task directly on the strong orchestrator model, configure a strong worker model, or retry with \`quality: "auto"\`.`,
      ].join("\n"),
    };
  }

  if (privacyProfile !== "free" && pool.length === 0) {
    return {
      isError: true,
      text: [
        `## AI-Delegator Result (PRIVACY_NO_ELIGIBLE_MODELS)`,
        `Privacy profile \`${privacyProfile}\` blocked all configured models (${rawPool.length} checked) to prevent code from leaving allowed boundaries.`,
        privacyProfile === "local"
          ? `Configure a local model (e.g. \`ollama/qwen2.5-coder\`, \`lmstudio/...\`) via AI_DELEGATOR_FALLBACK_MODELS or \`.ai-delegator.json\`.`
          : `Configure a non-free private API model via \`opencode auth login\` and AI_DELEGATOR_FALLBACK_MODELS or \`.ai-delegator.json\`.`,
      ].join("\n"),
    };
  }

  const needsWriteLock = !readOnly && !effectiveWorktree;
  const lockTarget = repoRoot || cwd;
  const releaseLock = needsWriteLock
    ? acquireCwdWriteLock(lockTarget, { locksDir })
    : () => {};
  if (!releaseLock) {
    return {
      isError: true,
      text: `## AI-Delegator Result (CONCURRENT_WRITE_LOCK)\nAnother mutating delegated task is already running in \`${lockTarget}\`. Wait for it to finish, use \`read_only: true\`, or pass \`git_gate: "worktree"\` for isolated parallel edits.`,
    };
  }

  try {
    let candidates = [];
    let cooling = [];
    let openProviders = [];
    if (pool.length === 0) {
      candidates = [undefined];
    } else {
      const strategy = requestedModel
        ? "priority"
        : projectConfig.rotationStrategy || getRotationStrategy();
      const q = getCandidateQueue(pool, {
        strategy,
        statePath,
        advanceCursor: !requestedModel,
      });
      candidates = q.candidates;
      cooling = q.cooling;
      openProviders = q.openProviders || [];
    }

    if (candidates.length === 0) {
      const coolingLines = cooling.map(
        (c) =>
          `- \`${c.model}\`: ${
            c.providerCircuitOpen
              ? `provider \`${c.provider}\` circuit open (${formatDurationShort(c.remainingMs)} remaining)`
              : `cooldown ${formatDurationShort(c.remainingMs)} remaining (hits=${c.hits})`
          }`
      );
      const readyStrong = computeReadyStrongModels(pool, statePath);
      const circuitHeader =
        openProviders.length > 0
          ? "## AI-Delegator Result (ALL_MODELS_EXHAUSTED — PROVIDER_CIRCUIT_OPEN)"
          : "## AI-Delegator Result (ALL_MODELS_EXHAUSTED)";
      const circuitLines =
        openProviders.length > 0
          ? [
              `- **provider_circuit_open:** ${openProviders
                .map((p) => `\`${p.provider}\` (${formatDurationShort(p.remainingMs)} left)`)
                .join(", ")}`,
            ]
          : [];
      return {
        isError: true,
        text: [
          circuitHeader,
          `- **ready_strong_models:** ${formatReadyStrongModels(readyStrong)}`,
          ...circuitLines,
          "All eligible worker models are currently on rate-limit/quota cooldown.",
          "",
          "### Cooling Models",
          ...coolingLines,
          "",
          "Next steps: handle this task directly as the orchestrator, add another provider/model, or call `delegate_status(reset_cooldowns=true)`.",
        ].join("\n"),
      };
    }

    if (crossCheckRaw > 1) {
      return await runCrossCheckTask({
        options,
        requestedModels: crossCheckRaw,
        candidates,
        cooling,
        pool,
        privacyProfile,
        checklistCategories: normalizedChecklist.enabled
          ? normalizedChecklist.categories
          : [...DEFAULT_CHECKLIST_CATEGORIES],
        statePath,
      });
    }

    // Even if git_gate === "direct", still capture a lightweight pre-run check when read_only or allowed_paths is active!
    const needsPostCheck = readOnly || effectiveAllowedPaths.length > 0;
    const preGate =
      effectiveGitGate === "direct" && !needsPostCheck
        ? null
        : await capturePreRunGate(cwd, {
            mode:
              effectiveGitGate === "worktree"
                ? "worktree"
                : effectiveGitGate === "direct"
                  ? "check-only"
                  : "snapshot",
            storePath: snapshotsPath,
          });

    if (onProgress) {
      onProgress(
        0,
        `Starting AI-Delegator [${backend}] (privacy=${privacyProfile}, gate=${effectiveGitGate})...`
      );
    }

    const effectiveWorkerLang = resolveWorkerLang(workerLang);
    const tokenTip =
      effectiveWorkerLang === "en" && hasSignificantNonEnglishText(message)
        ? 'Pass `task` in concise English to save ~30-50% orchestrator tokens (reply to the user in their language; set `worker_lang: "auto"` to disable).'
        : null;

    const guardLines = [];
    if (effectiveWorkerLang === "en") {
      guardLines.push(buildEnglishWorkerDirective());
    }
    if (readOnly) {
      guardLines.push(
        "[READ-ONLY AUDIT — DO NOT MODIFY, CREATE, OR DELETE ANY FILES]"
      );
    }
    if (preGate?.isGit) {
      guardLines.push(
        "[GIT GATEWAY: Do not run git push, git reset --hard, or git commit unless explicitly requested.]"
      );
    }
    if (normalizedChecklist.enabled) {
      guardLines.push("");
      guardLines.push(buildChecklistPrompt(normalizedChecklist.categories));
    }
    const effectiveMessage =
      guardLines.length > 0 ? `${guardLines.join("\n")}\n${message}` : message;

    const rotationHistory = [];
    const safeMaxRotations =
      Number.isFinite(Number(maxRotations)) && Number(maxRotations) > 0
        ? Math.trunc(Number(maxRotations))
        : 6;
    const attemptsLimit = Math.max(1, Math.min(candidates.length, safeMaxRotations));
    const timeoutInfo = resolveSafeTimeoutSec(timeoutSec);
    const totalBudgetSec = timeoutInfo.effectiveSec;
    if (timeoutInfo.clamped) {
      securityNotices.push(
        `TIMEOUT_CLAMPED: requested timeout_sec=${timeoutInfo.requestedSec}s clamped to ${totalBudgetSec}s to stay safely inside MCP client 180s transport deadlines (set AI_DELEGATOR_MAX_MCP_TIMEOUT_SEC=0 to disable).`
      );
    }
    const totalStartMs = Date.now();
    let cumulativeAttemptMs = 0;
    const rawTimeoutCooldownSec = process.env.AI_DELEGATOR_TIMEOUT_COOLDOWN_SEC;
    const timeoutCooldownSec =
      rawTimeoutCooldownSec !== undefined ? Number(rawTimeoutCooldownSec) : 240;
    const rawCircuitThreshold = Number(process.env.AI_DELEGATOR_PROVIDER_CIRCUIT_THRESHOLD);
    const providerCircuitThreshold =
      Number.isFinite(rawCircuitThreshold) && rawCircuitThreshold >= 1
        ? Math.trunc(rawCircuitThreshold)
        : 2;
    const providerQuotaModels = new Map();
    const trippedProviders = new Set();
    let finalAttempt = null;
    let finalModel = candidates[0];
    let allRotatableFailures = pool.length > 0;
    let attemptsTried = 0;

    for (let i = 0; i < attemptsLimit; i += 1) {
      const candidateModel = candidates[i];
      const candidateProv = candidateModel ? extractProviderPrefix(candidateModel) : null;
      if (candidateProv && trippedProviders.has(candidateProv)) {
        rotationHistory.push({
          model: candidateModel,
          reason: `skipped — provider \`${candidateProv}\` circuit open`,
        });
        continue;
      }
      attemptsTried += 1;
      finalModel = candidateModel;
      const elapsedBeforeSec = Math.max(
        (Date.now() - totalStartMs) / 1000,
        cumulativeAttemptMs / 1000
      );
      const attemptTimeoutSec =
        attemptsTried === 1 ? totalBudgetSec : Math.max(20, Math.floor(totalBudgetSec - elapsedBeforeSec));

      const attempt = await executor(
        resolved.path,
        {
          message: effectiveMessage,
          sessionId,
          fork,
          model: candidateModel,
          agent,
          files,
          title,
          worktree: effectiveWorktree,
          archived,
          autoApprove,
          standalone,
          privacyProfile,
          readOnly,
          mcpConfig: resolvedMcp.mcpConfig,
        },
        cwd,
        attemptTimeoutSec,
        onProgress
      );
      finalAttempt = attempt;
      cumulativeAttemptMs += Number(attempt.execResult?.durationMs || 0);

      if (workerSucceeded(attempt)) {
        if (candidateModel) markModelSuccess(candidateModel, { statePath });
        allRotatableFailures = false;
        break;
      }

      const stderrClean = stripAnsi(attempt.execResult.stderr).trim();
      const errParts = [...attempt.parsed.errors];
      if (stderrClean) errParts.push(stderrClean);
      if (
        !attempt.parsed.parsedJson &&
        errParts.length === 0 &&
        attempt.parsed.finalText
      ) {
        errParts.push(attempt.parsed.finalText);
      }
      const combinedErr = errParts.join("\n");

      if (
        candidateModel &&
        allowFallback &&
        !attempt.execResult.timedOut &&
        isRotatableModelError(combinedErr)
      ) {
        const cd = markModelCooldown(candidateModel, combinedErr, { statePath });
        const remStr = formatDurationShort(cd.cooldownUntil - Date.now());
        let reason = `rate-limit/quota, cooldown ${remStr}`;
        if (candidateProv && isProviderWideQuotaError(combinedErr)) {
          if (!providerQuotaModels.has(candidateProv)) {
            providerQuotaModels.set(candidateProv, new Set());
          }
          providerQuotaModels.get(candidateProv).add(candidateModel);
          if (providerQuotaModels.get(candidateProv).size >= providerCircuitThreshold) {
            const pcd = markProviderCooldown(candidateProv, combinedErr, { statePath });
            trippedProviders.add(candidateProv);
            const pRem = pcd ? formatDurationShort(pcd.cooldownUntil - Date.now()) : remStr;
            reason = `provider-wide quota -> tripped \`${candidateProv}\` circuit (${pRem})`;
          }
        }
        rotationHistory.push({
          model: candidateModel,
          reason,
        });
        continue;
      }

      // Timeout / stall cooldown + safe auto-failover when worker made 0 file changes
      if (
        candidateModel &&
        allowFallback &&
        !sessionId &&
        attempt.execResult.timedOut &&
        Number.isFinite(timeoutCooldownSec) &&
        timeoutCooldownSec > 0
      ) {
        let zeroChanges = false;
        if (preGate) {
          const checkGate = await evaluatePostRunGate(preGate, {
            readOnly,
            allowedPaths: effectiveAllowedPaths,
          });
          zeroChanges =
            checkGate.delta.allChanged.length === 0 && !checkGate.delta.headMoved;
        } else {
          zeroChanges =
            Boolean(readOnly) ||
            Object.keys(attempt.parsed.toolCounts || {}).every(
              (k) => !/write|edit|patch|bash|shell/i.test(k)
            );
        }

        if (zeroChanges) {
          const tag = attempt.execResult.stalled
            ? "stalled — no output"
            : "timed out (0 changes)";
          const cd = markModelCooldown(candidateModel, tag, {
            statePath,
            defaultCooldownSec: timeoutCooldownSec,
          });
          const remStr = formatDurationShort(cd.cooldownUntil - Date.now());
          rotationHistory.push({
            model: candidateModel,
            reason: `${tag}, cooldown ${remStr}`,
          });
          const elapsedAfterSec = Math.max(
            (Date.now() - totalStartMs) / 1000,
            cumulativeAttemptMs / 1000
          );
          const remainingSec = totalBudgetSec - elapsedAfterSec;
          if (i + 1 === attemptsLimit || remainingSec >= 20) {
            continue;
          }
          allRotatableFailures = false;
          break;
        }
      }

      allRotatableFailures = false;
      break;
    }

    if (allRotatableFailures && rotationHistory.length === attemptsLimit) {
      let exhaustedRollbackNote = null;
      if (preGate && autoRollbackOnFail && preGate.mode === "snapshot") {
        const partialGate = await evaluatePostRunGate(preGate, {
          readOnly,
          allowedPaths: effectiveAllowedPaths,
        });
        if (partialGate.delta.allChanged.length > 0) {
          const rb = await rollbackGitSnapshot(cwd, preGate.snapshotId, {
            storePath: snapshotsPath,
            locksDir,
            skipLock: needsWriteLock,
          });
          exhaustedRollbackNote = rb.isError
            ? `AUTO_ROLLBACK failed: ${rb.text}`
            : `AUTO_ROLLBACK: reverted partial worker edits (${partialGate.delta.allChanged.join(", ")}) to snapshot ${preGate.snapshotId}`;
        }
      }
      const triedLines = rotationHistory.map(
        (r) => `- \`${r.model}\`: ${r.reason}`
      );
      const alreadyCoolingLines = cooling.map(
        (c) =>
          `- \`${c.model}\`: already cooling (${formatDurationShort(c.remainingMs)} left)`
      );
      const readyStrong = computeReadyStrongModels(pool, statePath);
      const trippedList = Array.from(trippedProviders);
      const exhaustedHeader =
        trippedList.length > 0
          ? "## AI-Delegator Result (ALL_MODELS_EXHAUSTED — PROVIDER_CIRCUIT_OPEN)"
          : "## AI-Delegator Result (ALL_MODELS_EXHAUSTED)";
      const trippedNote =
        trippedList.length > 0
          ? [
              `- **provider_circuit_open:** ${trippedList.map((p) => `\`${p}\``).join(", ")} (fast-failing subsequent calls until cooldown expires)`,
            ]
          : [];
      return {
        isError: true,
        text: [
          exhaustedHeader,
          `- **ready_strong_models:** ${formatReadyStrongModels(readyStrong)}`,
          ...trippedNote,
          `Tried ${attemptsTried} worker model(s)${attemptsTried < attemptsLimit ? ` (skipped ${attemptsLimit - attemptsTried} via provider circuit-breaker)` : ""}, all hit rate-limit/quota or unavailability errors.`,
          ...(exhaustedRollbackNote ? ["", `- ${exhaustedRollbackNote}`] : []),
          "",
          "### Attempted & Cooling Models",
          ...triedLines,
          ...alreadyCoolingLines,
          "",
          "Next steps: handle this task directly as the orchestrator or wait for cooldown reset.",
        ].join("\n"),
      };
    }

    let gateEval = preGate
      ? {
          ...(await evaluatePostRunGate(preGate, {
            readOnly,
            allowedPaths: effectiveAllowedPaths,
          })),
          hasSnapshot: preGate.mode === "snapshot",
        }
      : null;

    let inspectCwd = cwd;
    if (gateEval?.detectedWorktree) {
      inspectCwd = gateEval.evalCwd;
      if (preGate?.repoRoot) {
        const sub = path.relative(canonicalPath(preGate.repoRoot), canonicalPath(cwd));
        if (sub && !sub.startsWith("..")) {
          const wtSub = path.join(gateEval.evalCwd, sub);
          if (fs.existsSync(wtSub)) inspectCwd = wtSub;
        }
      }
    }

    let verifyResult = null;
    if (effectiveVerifyCmd) {
      if (onProgress) onProgress(99, `Running verify_cmd: ${effectiveVerifyCmd}`);
      verifyResult = await runVerifyCommand(effectiveVerifyCmd, inspectCwd);
    }

    // Internal auto-fix retry on verify_cmd failure (avoids burning an orchestrator turn on minor typos/test fixes)
    const safeAutoFixRetries = Number.isFinite(Number(autoFixRetries))
      ? Math.max(0, Math.min(2, Math.trunc(Number(autoFixRetries))))
      : 1;
    let autoFixNote = null;
    let autoFixSavedTurns = 0;
    const elapsedBeforeAutoFixSec = Math.max(
      (Date.now() - totalStartMs) / 1000,
      cumulativeAttemptMs / 1000
    );
    let remainingBudgetSec = Math.max(0, totalBudgetSec - elapsedBeforeAutoFixSec);
    let retriesDone = 0;
    while (
      effectiveVerifyCmd &&
      verifyResult &&
      !verifyResult.passed &&
      !readOnly &&
      !autoRollbackOnFail &&
      !finalAttempt.execResult.timedOut &&
      finalAttempt.parsed.sessionId &&
      retriesDone < safeAutoFixRetries &&
      remainingBudgetSec >= 20
    ) {
      retriesDone += 1;
      const fixMsg = [
        effectiveWorkerLang === "en" ? buildEnglishWorkerDirective() : "",
        `[AUTO-FIX RETRY ${retriesDone}/${safeAutoFixRetries}] Verification command \`${effectiveVerifyCmd}\` failed (exit=${verifyResult.code}). Fix the root cause without weakening tests and re-verify:`,
        "```",
        verifyResult.output || "(no output)",
        "```",
      ]
        .filter(Boolean)
        .join("\n");
      const retryAttempt = await executor(
        resolved.path,
        {
          message: fixMsg,
          sessionId: finalAttempt.parsed.sessionId,
          fork: false,
          model: finalModel,
          agent,
          files: [],
          title,
          worktree: undefined,
          archived,
          autoApprove,
          standalone,
          privacyProfile,
          readOnly: false,
          mcpConfig: resolvedMcp.mcpConfig,
        },
        inspectCwd,
        Math.max(20, Math.floor(remainingBudgetSec)),
        onProgress
      );
      remainingBudgetSec -= (retryAttempt.execResult.durationMs || 0) / 1000;
      const prevTokens = finalAttempt.parsed.tokens || {};
      const nextTokens = retryAttempt.parsed.tokens || {};
      const mergedTokens = {
        input: Number(prevTokens.input || 0) + Number(nextTokens.input || 0),
        output: Number(prevTokens.output || 0) + Number(nextTokens.output || 0),
        reasoning: Number(prevTokens.reasoning || 0) + Number(nextTokens.reasoning || 0),
        cacheRead: Number(prevTokens.cacheRead || 0) + Number(nextTokens.cacheRead || 0),
        cacheWrite: Number(prevTokens.cacheWrite || 0) + Number(nextTokens.cacheWrite || 0),
      };
      finalAttempt = {
        ...retryAttempt,
        execResult: {
          ...retryAttempt.execResult,
          durationMs:
            Number(finalAttempt.execResult.durationMs || 0) +
            Number(retryAttempt.execResult.durationMs || 0),
        },
        parsed: {
          ...retryAttempt.parsed,
          sessionId: retryAttempt.parsed.sessionId || finalAttempt.parsed.sessionId,
          tokens: mergedTokens,
          totalCost:
            Number(finalAttempt.parsed.totalCost || 0) +
            Number(retryAttempt.parsed.totalCost || 0),
        },
      };
      if (preGate) {
        gateEval = {
          ...(await evaluatePostRunGate(preGate, {
            readOnly,
            allowedPaths: effectiveAllowedPaths,
          })),
          hasSnapshot: preGate.mode === "snapshot",
        };
      }
      verifyResult = await runVerifyCommand(effectiveVerifyCmd, inspectCwd);
      if (verifyResult.passed) {
        autoFixSavedTurns += 1;
        autoFixNote = `${retriesDone}/${safeAutoFixRetries} (verify PASS — saved orchestrator fix turn)`;
        break;
      } else {
        autoFixNote = `${retriesDone}/${safeAutoFixRetries} (still FAIL)`;
      }
    }

    let autoRolledBack = null;
    const workerFailedWithEdits =
      !workerSucceeded(finalAttempt) &&
      (gateEval?.delta?.allChanged?.length ?? 0) > 0;
    const shouldAutoRollback =
      autoRollbackOnFail &&
      preGate?.mode === "snapshot" &&
      (gateEval?.readOnlyViolated ||
        (gateEval?.scopeViolations?.length ?? 0) > 0 ||
        (verifyResult !== null && !verifyResult.passed) ||
        workerFailedWithEdits);

    if (shouldAutoRollback) {
      const rb = await rollbackGitSnapshot(cwd, preGate.snapshotId, {
        storePath: snapshotsPath,
        locksDir,
        skipLock: needsWriteLock,
      });
      autoRolledBack = rb.isError
        ? `attempted rollback failed: ${rb.text}`
        : `reverted to snapshot ${preGate.snapshotId}`;
    }

    let gitDiffText = null;
    let inlineRiskDiff = null;
    if (includeDiff !== "none" && (!gateEval || gateEval.isGit)) {
      const diffRes = await getGitDiffSummary(inspectCwd, {
        mode: includeDiff === "patch" ? "patch" : "stat",
        maxChars: includeDiff === "patch" ? Math.min(maxOutputChars, 6000) : 2500,
      });
      if (diffRes.isGitRepo) gitDiffText = diffRes.text;

      // Auto-inline small RISK [HIGH] patches when include_diff="stat" to save an extra delegate_diff turn
      if (
        includeDiff === "stat" &&
        Array.isArray(gateEval?.highRiskFiles) &&
        gateEval.highRiskFiles.length > 0
      ) {
        const riskRes = await getGitDiffSummary(inspectCwd, {
          mode: "patch",
          paths: gateEval.highRiskFiles.slice(0, 4),
          maxChars: 2200,
        });
        if (
          riskRes.isGitRepo &&
          riskRes.text &&
          riskRes.text !== "(no working tree changes)" &&
          riskRes.text.length <= 2000 &&
          !riskRes.text.includes("... [truncated")
        ) {
          inlineRiskDiff = riskRes.text;
        }
      }
    }

    const cachedUpdate = getCachedUpdateNotice({ privacyProfile });
    const updateNoticeLine = cachedUpdate ? formatUpdateNoticeLine(cachedUpdate) : null;
    if (executor === executeSingleAttempt) {
      triggerBackgroundUpdateRefresh({ privacyProfile });
    }

    // A) FULL REPORT PERSISTENCE (always on, untruncated worker summary)
    const reportId = makeReportId(finalAttempt.parsed.sessionId);
    try {
      saveReport(reportId, finalAttempt.parsed.finalText ?? "", { statePath });
    } catch {
      // Persistence must never break delegation; report still surfaces report_id.
    }

    // B) STRONG-MODEL SPOT-CHECK HINTS (always on)
    let hotspots = [];
    try {
      const hotspotFiles = readOnly
        ? listSourceFiles(inspectCwd, { cap: 2000 })
        : gateEval?.delta?.allChanged || [];
      if (hotspotFiles.length > 0) {
        hotspots = detectReviewHotspots(inspectCwd, hotspotFiles);
      }
    } catch {
      hotspots = [];
    }

    // C) CHECKLIST + COVERAGE (opt-in)
    let coverageLine = null;
    const coverageAlerts = [];
    if (normalizedChecklist.enabled) {
      try {
        const scopeFiles = listSourceFiles(inspectCwd, {
          cap: 300,
          allowedPaths: effectiveAllowedPaths,
        });
        const coverage = parseCoverageBlock(finalAttempt.parsed.finalText || "");
        const readFilesFromEvents = Array.isArray(finalAttempt.parsed.readFiles)
          ? finalAttempt.parsed.readFiles
          : [];
        const gaps = computeCoverageGaps({
          coverage,
          scopeFiles,
          categories: normalizedChecklist.categories,
          readFiles: readFilesFromEvents,
          cwd: inspectCwd,
        });
        coverageLine = `files ${gaps.filesReadCount}/${gaps.scopeCount}, categories ${gaps.reportedCategories}/${gaps.totalCategories}`;
        if (gaps.missingBlock) {
          coverageAlerts.push("COVERAGE GAP: worker returned no COVERAGE block");
        } else {
          if (gaps.missingCategories.length > 0) {
            coverageAlerts.push(
              `COVERAGE GAP: categories not reported: ${gaps.missingCategories.join(", ")}`
            );
          }
          if (gaps.filesNotRead.length > 0) {
            const shown = gaps.filesNotRead.slice(0, 10);
            const more =
              gaps.filesNotRead.length > shown.length
                ? ` (+${gaps.filesNotRead.length - shown.length} more)`
                : "";
            coverageAlerts.push(
              `COVERAGE GAP: ${gaps.filesNotRead.length} files not read: ${shown.join(", ")}${more}`
            );
          }
        }
      } catch {
        coverageLine = null;
      }
    }

    // D) QUALITY PARITY GATE: detect lite-model fallback + deterministic WCAG/XSS/asset UI defects
    const qualityAlerts = [];
    if (finalModel && classifyModelTier(finalModel) === "lite") {
      qualityAlerts.push(
        `QUALITY [WARN]: Executed on lite/fast fallback model \`${finalModel}\` — strong-model review/polish recommended (pass \`quality: "high"\` to forbid lite fallbacks)`
      );
    }

    let uiAlerts = [];
    let syntaxAlerts = [];
    if (!readOnly && Array.isArray(gateEval?.delta?.allChanged) && gateEval.delta.allChanged.length > 0) {
      try {
        uiAlerts = detectUiQualityAlerts(inspectCwd, gateEval.delta.allChanged);
      } catch {
        uiAlerts = [];
      }
      try {
        syntaxAlerts = runAutoSyntaxCheck(inspectCwd, gateEval.delta.allChanged);
      } catch {
        syntaxAlerts = [];
      }
    }

    // Internal Quality Gate auto-fix retry for HIGH-severity syntax or WCAG/XSS/asset bugs
    const highUiAlerts = uiAlerts.filter((a) => a.severity === "high");
    const highGateDefects = [...syntaxAlerts, ...highUiAlerts];
    if (
      highGateDefects.length > 0 &&
      !readOnly &&
      !autoRollbackOnFail &&
      !finalAttempt.execResult.timedOut &&
      finalAttempt.parsed.sessionId &&
      retriesDone < safeAutoFixRetries &&
      remainingBudgetSec >= 20
    ) {
      retriesDone += 1;
      const gateFixMsg = [
        effectiveWorkerLang === "en" ? buildEnglishWorkerDirective() : "",
        `[AUTO-FIX UI QUALITY GATE ${retriesDone}/${safeAutoFixRetries}] Fix these deterministic syntax/UI/WCAG/security defects in the changed files without breaking tests:`,
        ...[...syntaxAlerts, ...uiAlerts].slice(0, 8).map((a) => `- [${a.severity.toUpperCase()}] ${a.message}`),
      ]
        .filter(Boolean)
        .join("\n");
      const uiRetryAttempt = await executor(
        resolved.path,
        {
          message: gateFixMsg,
          sessionId: finalAttempt.parsed.sessionId,
          fork: false,
          model: finalModel,
          agent,
          files: [],
          title,
          worktree: undefined,
          archived,
          autoApprove,
          standalone,
          privacyProfile,
          readOnly: false,
          mcpConfig: resolvedMcp.mcpConfig,
        },
        inspectCwd,
        Math.max(20, Math.floor(remainingBudgetSec)),
        onProgress
      );
      remainingBudgetSec -= (uiRetryAttempt.execResult.durationMs || 0) / 1000;
      const prevTokens = finalAttempt.parsed.tokens || {};
      const nextTokens = uiRetryAttempt.parsed.tokens || {};
      finalAttempt = {
        ...uiRetryAttempt,
        execResult: {
          ...uiRetryAttempt.execResult,
          durationMs:
            Number(finalAttempt.execResult.durationMs || 0) +
            Number(uiRetryAttempt.execResult.durationMs || 0),
        },
        parsed: {
          ...uiRetryAttempt.parsed,
          sessionId: uiRetryAttempt.parsed.sessionId || finalAttempt.parsed.sessionId,
          tokens: {
            input: Number(prevTokens.input || 0) + Number(nextTokens.input || 0),
            output: Number(prevTokens.output || 0) + Number(nextTokens.output || 0),
            reasoning: Number(prevTokens.reasoning || 0) + Number(nextTokens.reasoning || 0),
            cacheRead: Number(prevTokens.cacheRead || 0) + Number(nextTokens.cacheRead || 0),
            cacheWrite: Number(prevTokens.cacheWrite || 0) + Number(nextTokens.cacheWrite || 0),
          },
          totalCost:
            Number(finalAttempt.parsed.totalCost || 0) +
            Number(uiRetryAttempt.parsed.totalCost || 0),
        },
      };
      if (preGate) {
        gateEval = {
          ...(await evaluatePostRunGate(preGate, {
            readOnly,
            allowedPaths: effectiveAllowedPaths,
          })),
          hasSnapshot: preGate.mode === "snapshot",
        };
      }
      if (effectiveVerifyCmd) {
        verifyResult = await runVerifyCommand(effectiveVerifyCmd, inspectCwd);
      }
      try {
        uiAlerts = detectUiQualityAlerts(inspectCwd, gateEval?.delta?.allChanged || []);
      } catch {
        uiAlerts = [];
      }
      try {
        syntaxAlerts = runAutoSyntaxCheck(inspectCwd, gateEval?.delta?.allChanged || []);
      } catch {
        syntaxAlerts = [];
      }
      if (syntaxAlerts.length === 0 && uiAlerts.filter((a) => a.severity === "high").length === 0) {
        autoFixSavedTurns += 1;
        autoFixNote = autoFixNote
          ? `${autoFixNote}; UI gate PASS`
          : `${retriesDone}/${safeAutoFixRetries} (UI gate PASS — fixed syntax/WCAG/XSS defects automatically)`;
      }
    }

    const syntaxAlertLines = syntaxAlerts.slice(0, 6).map(
      (a) => `SYNTAX [HIGH]: ${a.message}`
    );
    const uiAlertLines = uiAlerts.slice(0, 6).map(
      (a) => `UI [${a.severity.toUpperCase()}]: ${a.message}`
    );
    if (uiAlerts.length > 6) {
      uiAlertLines.push(`UI [INFO]: +${uiAlerts.length - 6} more frontend quality alerts`);
    }

    const escalationAlerts = [];
    const stillBrokenAfterRetry =
      retriesDone > 0 &&
      ((verifyResult !== null && !verifyResult.passed) ||
        syntaxAlerts.length > 0 ||
        uiAlerts.some((a) => a.severity === "high"));
    if (stillBrokenAfterRetry) {
      escalationAlerts.push(
        "ESCALATE: Worker still failed after auto-fix retry — finish the remaining targeted fix directly on the strong model (inspect via delegate_diff) instead of looping."
      );
    }

    const readyStrongModels =
      finalAttempt.execResult.stalled || finalAttempt.execResult.timedOut
        ? computeReadyStrongModels(pool, statePath)
        : null;

    const formatted = formatCompactReport({
      parsed: finalAttempt.parsed,
      execResult: finalAttempt.execResult,
      model: finalModel,
      backend,
      gitDiffText,
      includeDiff,
      maxOutputChars,
      retriedStandalone: finalAttempt.retriedStandalone,
      rotationHistory,
      gateEval,
      verifyResult,
      autoRolledBack,
      privacyProfile,
      securityNotices,
      updateNoticeLine,
      reportId,
      hotspots,
      coverageLine,
      tokenTip,
      workerMcpNames: resolvedMcp.activeNames,
      inlineRiskDiff,
      autoFixNote,
      extraAlerts: [...coverageAlerts, ...qualityAlerts, ...syntaxAlertLines, ...uiAlertLines, ...escalationAlerts],
      readyStrongModels,
    });

    // Record lightweight persistent telemetry in <stateDir>/stats.json
    const rawLen = String(finalAttempt.parsed.finalText || "").length;
    const compactLen = compressWorkerSummary(finalAttempt.parsed.finalText || "", {
      postToolText: finalAttempt.parsed.postToolText,
    }).length;
    const savedChars = Math.max(0, rawLen - Math.min(compactLen, maxOutputChars));
    recordStats(
      {
        runs: 1,
        workerInputTokens: finalAttempt.parsed.tokens?.input || 0,
        workerOutputTokens: finalAttempt.parsed.tokens?.output || 0,
        workerCacheTokens: finalAttempt.parsed.tokens?.cacheRead || 0,
        compressedCharsSaved: savedChars,
        autoFixSavedTurns,
      },
      { statePath }
    );

    return {
      ...formatted,
      reportId,
      model: finalModel,
      workerTokens: finalAttempt.parsed.tokens || null,
      workerCost: finalAttempt.parsed.totalCost || 0,
      workerSummary: finalAttempt.parsed.finalText || "",
    };
  } finally {
    releaseLock();
  }
}

export async function listWorkerModels(filter) {
  const resolved = resolveOpenCodeBinary();
  if (!resolved.path) return { isError: true, text: resolved.error };

  const res = await fetchAllModelsRaw(resolved.path);
  if (!res.ok) {
    return {
      isError: true,
      text: `Failed to list worker models (exit ${res.code}):\n${truncateText(res.error, 1500)}`,
    };
  }

  let lines = res.models;
  const total = lines.length;
  if (filter && String(filter).trim()) {
    const q = String(filter).trim().toLowerCase();
    lines = lines.filter((l) => l.toLowerCase().includes(q));
  }

  const maxLines = 120;
  const truncated = lines.length > maxLines;
  const shown = truncated ? lines.slice(0, maxLines) : lines;

  const header = `AI-Delegator models (${shown.length} shown of ${total} total${
    filter ? `, filter="${filter}"` : ""
  }):`;

  return {
    isError: false,
    text:
      shown.length > 0
        ? `${header}\n${shown.join("\n")}${
            truncated
              ? `\n... (${lines.length - maxLines} more; pass a narrower \`filter\`)`
              : ""
          }`
        : `${header}\n(no matching models)`,
  };
}

export async function getDelegatorStatus({
  enabled = undefined,
  resetCooldowns = false,
  checkUpdates = false,
  verbose = false,
  statePath = getRotationStatePath(),
} = {}) {
  if (typeof enabled === "boolean") {
    setDelegatorToggle(enabled, {
      statePath,
      reason: enabled ? null : "Paused via delegate_status",
    });
  }
  const toggleState = getDelegatorToggle({ statePath });
  if (resetCooldowns) resetRotationCooldowns(statePath);

  const resolved = resolveOpenCodeBinary();
  const privacyProfile = resolvePrivacyProfile();
  const stateLabel = toggleState.enabled
    ? "`ON` (active — run `ai-delegator off` to pause)"
    : `\`OFF\` (paused${toggleState.reason ? `: ${toggleState.reason}` : ""} — run \`ai-delegator on\` or \`delegate_status(enabled=true)\` to resume)`;
  const lines = [
    `## AI-Delegator Status (v2.9.2 — Universal CLI Toggle, Visual QA & Zero-Loss)`,
    `- **state:** ${stateLabel}`,
    `- **platform:** ${process.platform} (${process.arch}) | **node:** ${process.version}`,
    `- **backend:** \`opencode\` | **binary:** ${resolved.path ? `\`${resolved.path}\` (${resolved.source})` : `NOT FOUND (${resolved.error})`}`,
    `- **privacy_profile:** \`${privacyProfile}\` | **rotation_strategy:** \`${getRotationStrategy()}\` | **worker_lang:** \`${resolveWorkerLang()}\``,
    `- **rotation_state_file:** \`${statePath}\``,
    `- **reports_dir:** \`${path.join(path.dirname(statePath), "reports")}\``,
    `- **git_snapshots_file:** \`${getSnapshotsPath()}\``,
  ];

  const trustedMcp = loadTrustedMcpRegistry({ statePath });
  const mcpNames = Object.keys(trustedMcp.servers);
  if (mcpNames.length > 0) {
    lines.push(`- **trusted_mcp_registry:** ${mcpNames.length} (${mcpNames.map((n) => `\`${n}\``).join(", ")})`);
  } else if (verbose) {
    lines.push(`- **trusted_mcp_registry:** none (\`${trustedMcp.filePath}\`)`);
  }

  const stats = loadStats({ statePath });
  if (stats.runs > 0 || stats.proxyCalls > 0) {
    const totalW = stats.workerInputTokens + stats.workerOutputTokens + stats.workerCacheTokens;
    const wFmt = totalW >= 1_000_000 ? `${(totalW / 1_000_000).toFixed(2)}M` : `${Math.round(totalW / 1000)}K`;
    const kb = (stats.compressedCharsSaved / 1024).toFixed(1);
    lines.push(
      `- **telemetry:** ${stats.runs} runs, ${wFmt} worker tokens offloaded, ${kb} KB compressed (${stats.proxyCalls} proxy calls), ${stats.autoFixSavedTurns} auto-fix turns saved`
    );
  }

  if (resetCooldowns) lines.push(`- **cooldowns_reset:** yes`);

  const updateInfo = await checkForGitHubUpdate({
    privacyProfile,
    forceRefresh: Boolean(checkUpdates),
  });
  if (updateInfo.status === "ok") {
    lines.push(
      `- **github_updates:** ${
        updateInfo.updateAvailable
          ? `UPDATE AVAILABLE (\`v${updateInfo.currentVersion}\` -> \`v${updateInfo.latestVersion}\`, ${updateInfo.releaseUrl})`
          : `up to date (\`v${updateInfo.currentVersion}\`, repo \`${updateInfo.repo}\`)`
      }`
    );
  } else if (updateInfo.status === "disabled") {
    lines.push(`- **github_updates:** disabled (privacy=\`${privacyProfile}\` or AI_DELEGATOR_NO_UPDATE_CHECK=1)`);
  } else if (updateInfo.status === "unconfigured") {
    lines.push(`- **github_updates:** local install (auto-enabled once cloned from GitHub or AI_DELEGATOR_GITHUB_REPO is set)`);
  } else {
    lines.push(`- **github_updates:** offline/unavailable (current \`v${updateInfo.currentVersion}\`)`);
  }

  let discoveredFreeModels = [];
  let opencodeVersionStr = null;
  if (resolved.path) {
    const ver = await spawnCapture(resolved.path, ["--version"], {
      timeoutMs: 10_000,
    });
    if (ver.code === 0 && ver.stdout.trim()) {
      opencodeVersionStr = stripAnsi(ver.stdout).trim();
      lines.push(`- **opencode_version:** \`${opencodeVersionStr}\``);
    }

    if (
      privacyProfile === "free" &&
      !process.env.AI_DELEGATOR_FALLBACK_MODELS &&
      !process.env.OPENCODE_FALLBACK_MODELS &&
      process.env.AI_DELEGATOR_AUTO_ROTATE_FREE !== "0" &&
      process.env.OPENCODE_AUTO_ROTATE_FREE !== "0"
    ) {
      discoveredFreeModels = await discoverFreeModels(resolved.path);
    }
  }

  if (updateInfo.updateAvailable) {
    lines.push("");
    lines.push("### Update Available");
    lines.push(
      `- ${formatUpdateNoticeLine({ ...updateInfo, installDir: PACKAGE_ROOT })}`
    );
  }

  const pool = filterModelsByPrivacy(
    buildModelPool({ discoveredFreeModels }),
    privacyProfile
  );
  const state = loadRotationState(statePath);
  const now = Date.now();
  const activeProvCircuits = Object.entries(state.providerCooldowns || {})
    .filter(([, pcd]) => pcd && pcd.cooldownUntil > now)
    .map(([prov, pcd]) => `\`${prov}\` (${formatDurationShort(pcd.cooldownUntil - now)})`);
  if (activeProvCircuits.length > 0) {
    lines.push(`- **provider_circuit_open:** ${activeProvCircuits.join(", ")}`);
  }

  if (pool.length > 0) {
    if (verbose) {
      lines.push("");
      lines.push(`### Model Rotation Pool (${pool.length} eligible)`);
      for (let i = 0; i < pool.length; i += 1) {
        const m = pool[i];
        const cd = state.cooldowns[m];
        const st = state.stats[m];
        const runs = st?.runs ? `, runs=${st.runs}` : "";
        if (cd && cd.cooldownUntil > now) {
          const rem = formatDurationShort(cd.cooldownUntil - now);
          lines.push(
            `${i + 1}. \`${m}\` — **COOLDOWN** (${rem} left, hits=${cd.hits || 1}${runs})`
          );
        } else {
          lines.push(`${i + 1}. \`${m}\` — **READY**${runs}`);
        }
      }
    } else {
      const coolingItems = [];
      let nextReady = null;
      for (const m of pool) {
        const cd = state.cooldowns[m];
        if (cd && cd.cooldownUntil > now) {
          coolingItems.push(`\`${m}\` (${formatDurationShort(cd.cooldownUntil - now)})`);
        } else if (!nextReady) {
          nextReady = m;
        }
      }
      const readyCount = pool.length - coolingItems.length;
      lines.push(
        `- **model_pool:** ${pool.length} eligible (${readyCount} READY, ${coolingItems.length} COOLDOWN)${
          nextReady ? `, next=\`${nextReady}\`` : ""
        } (pass \`verbose: true\` for full list)`
      );
      if (coolingItems.length > 0) {
        lines.push(`- **cooling:** ${coolingItems.join(", ")}`);
      }
    }
  }

  const modelItems = pool.map((m) => {
    const cd = state.cooldowns[m];
    const st = state.stats[m];
    const isCooling = Boolean(cd && cd.cooldownUntil > now);
    return {
      id: m,
      status: isCooling ? "COOLDOWN" : "READY",
      remaining: isCooling ? formatDurationShort(cd.cooldownUntil - now) : null,
      runs: Number(st?.runs || 0),
    };
  });

  return {
    isError: !resolved.path,
    text: lines.join("\n"),
    structuredContent: {
      version: "2.9.2",
      enabled: toggleState.enabled,
      source: toggleState.source,
      reason: toggleState.reason,
      updatedAt: toggleState.updatedAt,
      privacyProfile,
      rotationStrategy: getRotationStrategy(),
      opencodeVersion: opencodeVersionStr,
      telemetry: stats,
      models: modelItems,
      providerCooldowns: activeProvCircuits,
    },
  };
}

export { rollbackGitSnapshot };
