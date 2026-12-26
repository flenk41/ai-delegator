import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getRotationStatePath, getStateDir } from "./rotation.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HUD_PS1_PATH = path.resolve(__dirname, "..", "bin", "hud.ps1");

const FALSE_VALUES = new Set(["0", "false", "off", "no", "disabled", "paused"]);
const TRUE_VALUES = new Set(["1", "true", "on", "yes", "enabled", "active"]);

export function getToggleStatePath(statePath = getRotationStatePath(), env = process.env) {
  const explicit = env?.AI_DELEGATOR_TOGGLE_FILE;
  if (explicit && String(explicit).trim()) {
    return path.resolve(String(explicit).trim());
  }
  return path.join(getStateDir(statePath), "toggle.json");
}

function readToggleFile(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return {
            enabled: parsed.enabled !== false,
            updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
            reason: typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim() : null,
            source: "file",
            filePath,
          };
        }
      }
    }
  } catch {
    // Corrupted or unreadable toggle file defaults safely to enabled=true
  }
  return {
    enabled: true,
    updatedAt: null,
    reason: null,
    source: "default",
    filePath,
  };
}

export function getDelegatorToggle({
  statePath = getRotationStatePath(),
  env = process.env,
} = {}) {
  const filePath = getToggleStatePath(statePath, env);
  const rawEnv = env?.AI_DELEGATOR_ENABLED;
  if (rawEnv !== undefined && rawEnv !== null && String(rawEnv).trim() !== "") {
    const norm = String(rawEnv).trim().toLowerCase();
    if (FALSE_VALUES.has(norm)) {
      return {
        enabled: false,
        updatedAt: null,
        reason: "Disabled via AI_DELEGATOR_ENABLED",
        source: "env:AI_DELEGATOR_ENABLED",
        filePath,
      };
    }
    if (TRUE_VALUES.has(norm)) {
      return {
        enabled: true,
        updatedAt: null,
        reason: null,
        source: "env:AI_DELEGATOR_ENABLED",
        filePath,
      };
    }
  }
  return readToggleFile(filePath);
}

export function setDelegatorToggle(
  enabled,
  { statePath = getRotationStatePath(), env = process.env, reason = null } = {}
) {
  const filePath = getToggleStatePath(statePath, env);
  const cleanReason =
    reason !== null && reason !== undefined && String(reason).trim()
      ? String(reason).trim().slice(0, 200)
      : null;
  const record = {
    enabled: Boolean(enabled),
    updatedAt: new Date().toISOString(),
    reason: cleanReason,
  };
  const payload = `${JSON.stringify(record, null, 2)}\n`;
  let tmpPath = null;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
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
  } catch (err) {
    if (tmpPath) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
    throw err;
  }
  return {
    ...record,
    source: "file",
    filePath,
  };
}

export function toggleDelegator({
  statePath = getRotationStatePath(),
  env = process.env,
  reason = null,
} = {}) {
  const filePath = getToggleStatePath(statePath, env);
  const currentDisk = readToggleFile(filePath);
  const nextEnabled = !currentDisk.enabled;
  return setDelegatorToggle(nextEnabled, {
    statePath,
    env,
    reason: reason ?? (nextEnabled ? null : "Toggled off via CLI"),
  });
}

export function formatToggleCliHelp(version = "2.9.2") {
  return [
    `AI-Delegator v${version} — Universal CLI & MCP Server`,
    "",
    "Usage:",
    "  ai-delegator                         Start MCP stdio server (used by Cursor, Claude Code, Antigravity, VS Code)",
    "  ai-delegator on  | enable            Enable AI-Delegator across all IDEs & CLIs (instant, no restart)",
    "  ai-delegator off | disable [reason]  Pause AI-Delegator across all IDEs & CLIs (main AI works directly)",
    "  ai-delegator toggle                  Switch ON <-> OFF across all IDEs & CLIs",
    "  ai-delegator status [--json]         Show current ON/OFF state and toggle file path",
    "  ai-delegator hud [stop]              Open (or close) floating Always-on-Top ON/OFF pill (Windows)",
    "  ai-delegator --proxy [opts] -- cmd   Start Zero-Loss MCP token-compression proxy for an upstream MCP server",
    "  ai-delegator --version | --help      Show version or this help",
    "",
    "Flags:",
    "  --json                               Print machine-readable JSON output for on/off/toggle/status",
    "",
    "Env override:",
    "  AI_DELEGATOR_ENABLED=0|1             Force OFF or ON for the current shell/client session",
  ].join("\n");
}

export function runToggleCli(
  argv = [],
  {
    statePath = getRotationStatePath(),
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    version = "2.9.2",
  } = {}
) {
  const rawArgs = Array.isArray(argv) ? argv.map(String) : [];
  if (rawArgs.length === 0) {
    return { handled: false, exitCode: 0 };
  }

  const jsonMode = rawArgs.includes("--json");
  const positional = rawArgs.filter((a) => a !== "--json");
  const cmd = (positional[0] || "").trim().toLowerCase();
  const rest = positional.slice(1).join(" ").trim() || null;

  const printState = (st, envOverride = null) => {
    if (jsonMode) {
      stdout.write(`${JSON.stringify({ ...st, ...(envOverride ? { envOverride } : {}) })}\n`);
      return;
    }
    const badge = st.enabled ? "ON (active)" : "OFF (paused)";
    const detail = st.enabled
      ? "delegation & MCP proxy compression active across Cursor, Claude Code, Antigravity, VS Code"
      : "delegation & MCP proxy compression paused across all IDEs/CLIs (main AI works directly; run 'ai-delegator on' to resume)";
    stdout.write(`[AI-Delegator] ${badge} — ${detail}\n`);
    if (st.reason) stdout.write(`  reason: ${st.reason}\n`);
    if (st.updatedAt) stdout.write(`  updated: ${st.updatedAt}\n`);
    stdout.write(`  state_file: ${st.filePath}\n`);
    if (envOverride) {
      stdout.write(`  note: AI_DELEGATOR_ENABLED=${envOverride} is set in this shell and overrides the file state.\n`);
    }
  };

  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    stdout.write(`${formatToggleCliHelp(version)}\n`);
    return { handled: true, exitCode: 0 };
  }

  if (cmd === "version" || cmd === "--version" || cmd === "-v") {
    stdout.write(jsonMode ? `${JSON.stringify({ name: "ai-delegator", version })}\n` : `ai-delegator v${version}\n`);
    return { handled: true, exitCode: 0 };
  }

  const envVal = env?.AI_DELEGATOR_ENABLED ? String(env.AI_DELEGATOR_ENABLED).trim() : null;

  if (cmd === "on" || cmd === "--on" || cmd === "enable" || cmd === "--enable" || cmd === "resume") {
    const st = setDelegatorToggle(true, { statePath, env, reason: rest });
    printState(st, envVal);
    return { handled: true, exitCode: 0, state: st };
  }

  if (cmd === "off" || cmd === "--off" || cmd === "disable" || cmd === "--disable" || cmd === "pause") {
    const st = setDelegatorToggle(false, { statePath, env, reason: rest || "Paused via CLI" });
    printState(st, envVal);
    return { handled: true, exitCode: 0, state: st };
  }

  if (cmd === "toggle" || cmd === "--toggle") {
    const st = toggleDelegator({ statePath, env, reason: rest });
    printState(st, envVal);
    return { handled: true, exitCode: 0, state: st };
  }

  if (cmd === "status" || cmd === "--status") {
    const st = getDelegatorToggle({ statePath, env });
    printState(st, envVal && st.source === "env:AI_DELEGATOR_ENABLED" ? envVal : null);
    return { handled: true, exitCode: 0, state: st };
  }

  if (cmd === "hud" || cmd === "--hud" || cmd === "widget" || cmd === "pill") {
    if (process.platform !== "win32") {
      stderr.write(
        "Floating HUD pill is currently supported on Windows (WPF). On macOS/Linux use 'ai-delegator toggle', 'ai-delegator on/off', or the MCP App Control Panel.\n"
      );
      return { handled: true, exitCode: 1 };
    }
    if (!fs.existsSync(HUD_PS1_PATH)) {
      stderr.write(`HUD script not found: ${HUD_PS1_PATH}\n`);
      return { handled: true, exitCode: 1 };
    }
    const stopRequested = positional.slice(1).some((a) => /^(?:--stop|stop|close|off|kill)$/i.test(a));
    const toggleFile = getToggleStatePath(statePath, env);
    const pidFile = path.join(path.dirname(toggleFile), "hud.pid");

    if (stopRequested) {
      let stopped = false;
      try {
        if (fs.existsSync(pidFile)) {
          const rawPid = fs.readFileSync(pidFile, "utf8").trim();
          if (/^\d+$/.test(rawPid)) {
            try {
              process.kill(Number(rawPid));
              stopped = true;
            } catch {
              // already exited
            }
          }
          fs.rmSync(pidFile, { force: true });
        }
      } catch {
        // ignore
      }
      if (jsonMode) {
        stdout.write(`${JSON.stringify({ hud: "stopped", wasRunning: stopped, toggleFile })}\n`);
      } else {
        stdout.write(stopped ? "[AI-Delegator] Floating HUD closed.\n" : "[AI-Delegator] Floating HUD was not running.\n");
      }
      return { handled: true, exitCode: 0 };
    }

    const launchRes = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-WindowStyle",
        "Hidden",
        "-Command",
        "Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-STA','-WindowStyle','Hidden','-File',$env:AIDEL_HUD_PS1,'-ToggleFile',$env:AIDEL_HUD_TOGGLE)",
      ],
      {
        env: { ...env, AIDEL_HUD_PS1: HUD_PS1_PATH, AIDEL_HUD_TOGGLE: toggleFile },
        windowsHide: true,
        encoding: "utf8",
      }
    );
    if (launchRes.status !== 0) {
      stderr.write(`Failed to launch floating HUD: ${launchRes.stderr || launchRes.error?.message || "unknown error"}\n`);
      return { handled: true, exitCode: 1 };
    }
    if (jsonMode) {
      stdout.write(`${JSON.stringify({ hud: "started", toggleFile })}\n`);
    } else {
      stdout.write(
        "[AI-Delegator] Floating HUD pill launched (Always-on-Top). Click to toggle ON/OFF, drag anywhere above Codex/Cursor/Antigravity, right-click for snap/close.\n"
      );
    }
    return { handled: true, exitCode: 0 };
  }

  stderr.write(`Unknown ai-delegator command: "${positional[0]}"\n\n${formatToggleCliHelp(version)}\n`);
  return { handled: true, exitCode: 2 };
}
