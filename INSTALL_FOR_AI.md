# AI-Delegator Installation & Update Guide for AI Agents

🇬🇧 **English** | 🇷🇺 **[Русский](INSTALL_FOR_AI.ru.md)**

This guide is designed for **AI coding agents** (Antigravity, Cursor, Windsurf, Cline, VS Code Copilot, etc.) and for users who want to install or update **AI-Delegator** with a single message to their AI.

---

## For Users: Copy & Paste to Your AI

> **Install:**
> *"Install the AI-Delegator plugin from `https://github.com/flenk41/ai-delegator` following the instructions in `INSTALL_FOR_AI.md`."*

> **Update (when your AI reports `UPDATE_AVAILABLE`):**
> *"Update the AI-Delegator plugin to the latest GitHub version following `INSTALL_FOR_AI.md`."*

---

## Step-by-Step Instructions for the AI Agent

### Step 1. Verify Prerequisites
Check Node.js version (**Node.js >= 18** required) and whether **OpenCode** is installed:
```bash
node -v
```
- If `node` is missing or `< 18`, stop and ask the user to install Node.js 18+ (https://nodejs.org/).
- `bin/install.mjs` automatically locates `opencode` / `opencode-cli` in `PATH` and standard OpenCode Desktop install paths. If not found, inform the user they need OpenCode (https://opencode.ai/) for worker execution.

### Step 2. Clone into a PERMANENT Directory
**IMPORTANT:** Do NOT clone into `/tmp` or a temporary directory — client MCP configs point directly to `bin/ai-delegator.mjs` inside this folder!

- **macOS / Linux:**
  ```bash
  git clone https://github.com/flenk41/ai-delegator.git "$HOME/.ai-delegator"
  ```
- **Windows (PowerShell):**
  ```powershell
  git clone https://github.com/flenk41/ai-delegator.git "$env:USERPROFILE\.ai-delegator"
  ```

*(If the directory already exists and is an AI-Delegator git clone, skip to the Update section below.)*

### Step 3. Run the Cross-Client Installer
No `npm install` is needed (zero external dependencies):

```bash
node "$HOME/.ai-delegator/bin/install.mjs" --target all
```
*(Windows PowerShell: `node "$env:USERPROFILE\.ai-delegator\bin\install.mjs" --target all`)*

Useful installer flags (use when requested by the user):
- `--target <list>` — choose specific targets: `antigravity`, `cursor`, `claude-code`, `claude-desktop`, `opencode-permissions`, `portable`, `all` (default: `all`).
- `--preset <free|budget-pro|local>` — apply a ready-made worker preset (`budget-pro` for fast low-cost API models, `local` for offline Ollama/LM Studio, `free` for default free-tier pool).
- `--wrap-mcp <all|server1,server2>` / `--unwrap-mcp <all|server1>` — wrap or restore heavy external stdio MCP servers (Blender, Postgres, GitHub, etc.) with the Zero-Loss token proxy (−70–85% context).
- `--privacy <free|private|local>` — privacy profile (`local` restricts to Ollama/LM Studio and disables update checks).
- `--rotation-strategy <priority|round-robin>` — model rotation strategy.
- `--opencode-bin <path>` — explicit path to `opencode` / `opencode-cli`.
- `--no-opencode-permissions` — skip hardening `~/.config/opencode/opencode.json`.
- `--no-claude-md` — skip updating `~/.claude/CLAUDE.md`.
- `--dry-run` — preview writes without modifying files.

> **What the installer configures:**
> - **Antigravity:** creates plugin bundle in `~/.gemini/config/plugins/ai-delegator/`. Never manually edit `~/.gemini/config/config.json`.
> - **Cursor:** merges `ai-delegator` into `~/.cursor/mcp.json` (preserving existing servers) and adds `~/.cursor/rules/ai-delegator.mdc`.
> - **Claude Code / Claude Desktop:** merges `ai-delegator` cleanly into their MCP config files.
> - **OpenCode:** idempotently merges secret-read & destructive-shell deny rules into `~/.config/opencode/opencode.json` (preserving user settings/plugins).
> - **Portable:** generates ready-to-use configs for VS Code Copilot, Windsurf, Cline, and project templates in `generated-configs/`.

### Step 4. Run Automated Tests
```bash
cd "$HOME/.ai-delegator" && npm test
```
Verify all tests pass (`fail 0`).

### Step 5. Report Back to the User
1. Confirm which clients were configured and whether `opencode` was detected.
2. Ask the user to **restart their MCP client** (in Antigravity: enable **AI-Delegator** in the Plugins Manager).
3. Suggest verifying via `delegate_status`.

---

## How to Update AI-Delegator (When `UPDATE_AVAILABLE` Appears)

AI-Delegator v2.5+ includes a non-blocking GitHub update check (12-hour cache; disabled under `privacy: "local"` or `AI_DELEGATOR_NO_UPDATE_CHECK=1`).
When `UPDATE_AVAILABLE` appears in `delegate_status` or `delegate_task`:

1. **Never auto-update without user consent.** Inform the user of the current & new version (with release link) and ask if they want to update now.
2. After user confirmation, run in `<INSTALL_DIR>` (shown in the `UPDATE_AVAILABLE` message):
   ```bash
   git -C "<INSTALL_DIR>" pull --ff-only
   node "<INSTALL_DIR>/bin/install.mjs" --target all
   npm --prefix "<INSTALL_DIR>" test
   ```
3. Ask the user to restart their client (or toggle **AI-Delegator** off/on in Antigravity) to reload the updated MCP server.
