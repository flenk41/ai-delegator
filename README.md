<p align="center">
  <img width="1024" height="1024" alt="752c609d-755d-49ab-a864-2f3a3fe356e9" src="https://github.com/user-attachments/assets/234bab32-a9ea-4e45-ad0b-66ea02f066cd" />
</p>

<p align="center">
  <a href="https://t.me/NETCORPS">My Telegram Channel: @NeT CORP</a>
</p>


<img width="875" height="565" alt="image" src="https://github.com/user-attachments/assets/d8ae0d3a-667a-443f-8b96-025fa84ed199" />

# AI-Delegator v2.6 (Anti-Miss Review) — Hardened Gateway + Blob Snapshots + Auto-Update Check

🇬🇧 **English** | 🇷🇺 **[Русский](README.ru.md)**

Universal, zero-dependency **MCP server + cross-client plugin** (Node.js ESM) that lets strong AI models (Gemini, GPT, etc.) stay in the **architect & reviewer** role while offloading token-heavy work (reading dozens of files, multi-file implementation, test suites, codebase audits) to a worker CLI (**OpenCode**) behind a **Hardened Git Safety Gateway**.

Works across **Antigravity**, **Cursor**, **Claude Code**, **Claude Desktop**, **Windsurf**, **VS Code (Copilot)**, **Cline**, **Roo Code**, and any MCP-compatible client.

> **Real benchmark results:** **−68% to −95% orchestrator tokens** and **−89% tool calls** on large tasks (19–24 files) at **\$0.00** worker cost — full runs, tables, and charts in **[BENCHMARKS.md](BENCHMARKS.md)** (🇷🇺 [BENCHMARKS.ru.md](BENCHMARKS.ru.md)).

---

## Install in 1 Message to Your AI

Send this message to your AI agent (Antigravity, Cursor, Windsurf, VS Code Copilot, etc.):

> *"Install the AI-Delegator plugin from `https://github.com/<owner>/ai-delegator` following the instructions in `INSTALL_FOR_AI.md`."*

Full machine-readable guide for AI agents (install + update): **[INSTALL_FOR_AI.md](INSTALL_FOR_AI.md)** (🇷🇺 [INSTALL_FOR_AI.ru.md](INSTALL_FOR_AI.ru.md)).

### Manual Installation (2 commands, no `npm install` needed)

Requirements: **Node.js >= 18** and **OpenCode** (Desktop or CLI).

```bash
git clone https://github.com/<owner>/ai-delegator.git ~/.ai-delegator
node ~/.ai-delegator/bin/install.mjs --target all
```

*(Windows PowerShell: `git clone https://github.com/<owner>/ai-delegator.git "$env:USERPROFILE\.ai-delegator"; node "$env:USERPROFILE\.ai-delegator\bin\install.mjs" --target all`)*

After installation, restart your MCP client (in Antigravity, enable **AI-Delegator** in the Plugins Manager).

---

## Key Capabilities

- **Token Compression:** Parses worker JSONL streams and returns only `session_id`, tool counts, worker token stats, concise summary, and `git diff --stat`.
- **Hardened Safety Gateway (`src/git-gate.mjs`):**
  - Git-native delta tracker (`git status --porcelain -z -uall` + `-c core.quotepath=false`) — handles Cyrillic/non-ASCII filenames, spaces, `git mv`, worker commits (`headMoved`), and brand-new `git init` repos (unborn HEAD).
  - Binary-safe surgical **`delegate_rollback`** — preserves your staged index and uncommitted edits, stores large pre-dirty files (>256 KB, up to 100 MB default, configurable via `AI_DELEGATOR_MAX_BACKUP_MB`) in a content-addressed blob store with automatic GC, and works in **both git repositories and non-git directories** (tracker scales up to **50,000 files**).
  - Independent **`verify_cmd`** (cannot be spoofed by worker; `verifyCmd` inside untrusted `.ai-delegator.json` is blocked to prevent RCE) + **`auto_rollback_on_fail`** (reverts failed, timed-out, or interrupted edits).
  - Fail-closed `allowed_paths`, `read_only`, `worktree`, high-risk path alerts (`auth`, `billing`, `checkout`, `migrations`, `.env`, `package.json`, workflows), `large_deletions`, `GIT_HEAD_MOVED`, and cross-process write locking.
- **Automatic Model Rotation (`src/rotation.mjs`):**
  - Cross-client cooldown persistence (`priority` or `round-robin`), automatic failover on `429`/quota limits without false positives from prose text.
- **Privacy & Runtime OpenCode Hardening (`src/privacy.mjs`, `src/opencode.mjs`):**
  - Strictly monotonic, fail-closed privacy (`local > private > free`) with monorepo root `.ai-delegator.json` inheritance.
  - Auto-injects `OPENCODE_CONFIG_CONTENT` on every run and merges safe deny rules into `~/.config/opencode/opencode.json` (denies reading `.env`/keys/`credentials.json`, denies `git push`/`git reset --hard`/`rm -rf /`, and denies `edit`/`write`/`patch` during `read_only: true`).
- **GitHub Update Notifications (`src/updater.mjs`):**
  - Non-blocking GitHub update check (auto-detects `origin` after `git clone` or `AI_DELEGATOR_GITHUB_REPO`, 12-hour cache).
  - When a new version is published, `UPDATE_AVAILABLE` is surfaced in `delegate_status` / `delegate_task` so your AI notifies you and offers to update.
  - Never auto-downloads or auto-executes code; completely disabled under `privacy: "local"` or `AI_DELEGATOR_NO_UPDATE_CHECK=1`.
- **Anti-Miss Review v2.6 (`src/review.mjs`, `src/reports.mjs`):**
  - **Full report persistence (always on):** untruncated worker summaries are saved to `<state dir>/reports/<report_id>.md` (newest 50 kept). Compact output shows `report_id`; truncated summaries point to `delegate_report(report_id="...")`.
  - **Strong-model spot-check hints (always on):** scans changed files (or all git-tracked source files for `read_only` audits) for money/auth/crypto/exec/fs/sql hotspots and recommends the top 5 files to review directly.
  - **Coverage checklist (opt-in `checklist: true` or custom `string[]`):** asks the worker for a `COVERAGE:` block (`FILES_READ` + `CATEGORY <name>: CHECKED - ...`) and alerts on `COVERAGE GAP` for unread in-scope files or unreported categories.
  - **Multi-model cross-check (opt-in `cross_check: 2..3`, requires `read_only: true`):** runs the same audit sequentially on distinct models, merges numbered/bulleted findings with `[k/N]` agreement and `[only <model>] (needs review)` tags, saves a merged report, and sums worker tokens. Combine with `checklist: true` for important audits.

---

## MCP Tools

| Tool | Purpose |
| :--- | :--- |
| `delegate_task` | Delegate implementation, refactoring, tests, or audits through the Safety Gateway |
| `delegate_continue` | Continue an existing worker session by `session_id` for targeted follow-up fixes |
| `delegate_diff` | Inspect token-budgeted `git diff` (`stat`, `patch`, `untracked`) for selected files |
| `delegate_rollback` | Surgical binary-safe rollback to snapshot (git repos and non-git directories) |
| `delegate_models` | List available worker models with optional substring filter |
| `delegate_status` | Show backend, binary, privacy profile, rotation pool, cooldowns, and GitHub updates (`check_updates: true`) |
| `delegate_report` | Read a saved full worker/cross-check report by `report_id` (`offset`, `max_chars` 500–20000, optional case-insensitive `grep`) |

### `delegate_task` Anti-Miss Options
- **`checklist`** (`boolean | string[]`, default `false`): `true` uses the default categories (`injection`, `auth-session`, `crypto-secrets`, `money-arithmetic`, `concurrency-async`, `authorization-idor`, `input-validation-redos`, `error-handling-info-leak`, `file-path-traversal`, `business-logic`); pass a `string[]` for custom categories. Appends coverage instructions to the worker prompt and emits `coverage` + `COVERAGE GAP` alerts.
- **`cross_check`** (`integer` 1–3, default `1` = off): valid only with `read_only: true`. `cross_check: 2` or `3` runs the same task on distinct eligible models (respecting privacy/cooldowns/rotation) and returns a `### Cross-Check (N models)` section plus a saved merged report. Use `cross_check: 2` with `checklist: true` for important audits.

---

## Example `.ai-delegator.json` (Per-Project Policy)

```json
{
  "privacy": "local",
  "gitGate": "snapshot",
  "allowedPaths": ["src/", "test/"],
  "models": ["ollama/qwen2.5-coder:14b"]
}
```

## Contributing, Forks & Security Review

- **Forks & Pull Requests are welcome!** Feel free to fork this repository and submit improvements, fixes, or new features via a **Pull Request**.
- **Strict manual review by the author:** **ALL commits and Pull Requests from external contributors are accepted personally by the project author and carefully inspected line-by-line for hidden instructions (prompt injections), obfuscated code, unauthorized rule changes, or backdoors.**
- See **[CONTRIBUTING.md](CONTRIBUTING.md)** for full contribution rules.

## Tests & Benchmarks

```bash
npm test
```

Full benchmark data and graphs: **[BENCHMARKS.md](BENCHMARKS.md)** (🇷🇺 [BENCHMARKS.ru.md](BENCHMARKS.ru.md)).

## License

**Modified MIT License (No Anthropic)** — free for everyone to use, modify, fork, and distribute under MIT terms, **excluding Anthropic, PBC and its affiliates**. See **[LICENSE](LICENSE)** for full terms.
