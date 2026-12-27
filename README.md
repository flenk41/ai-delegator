<p align="center">
  <img width="1024" height="1024" alt="752c609d-755d-49ab-a864-2f3a3fe356e9" src="https://github.com/user-attachments/assets/234bab32-a9ea-4e45-ad0b-66ea02f066cd" />
</p>

<p align="center">
  <a href="https://t.me/NETCORPS">My Telegram Channel: @NeT CORP</a>
</p>


<img width="875" height="565" alt="image" src="https://github.com/user-attachments/assets/d8ae0d3a-667a-443f-8b96-025fa84ed199" />

# AI-Delegator v2.9.2 — Save 30–83% of Your AI Tokens Without Losing Quality

🇬🇧 **English** | 🇷🇺 **[Русский](README.ru.md)** &nbsp; [![CI](https://github.com/flenk41/ai-delegator/actions/workflows/ci.yml/badge.svg)](https://github.com/flenk41/ai-delegator/actions/workflows/ci.yml) [![ai-delegator MCP server](https://glama.ai/mcp/servers/flenk41/ai-delegator/badges/score.svg)](https://glama.ai/mcp/servers/flenk41/ai-delegator)

**AI-Delegator** is a free, zero-dependency plugin and MCP server that lets your expensive flagship AI (Gemini, GPT, Claude, etc.) focus on **architecture and final review**, while offloading heavy routine work — reading dozens of files, multi-file coding, writing tests, and fixing bugs — to free or budget worker models (**OpenCode CLI** or local **Ollama / LM Studio**) behind a safe **Git rollback shield**.

Works out of the box with **Antigravity**, **Cursor**, **Claude Code**, **Claude Desktop**, **Windsurf**, **VS Code (Copilot)**, **Cline**, **Roo Code**, and any MCP client.

---

## How It Works (in 3 Steps)

1. **You talk to your main AI normally** (in English, Russian, or any language).
2. **AI-Delegator offloads the heavy lifting:** when a task touches multiple files or a big codebase, your main AI delegates it to a worker model. AI-Delegator automatically snapshots your project, runs real tests and headless Chrome/Edge UI checks, and blocks bad edits.
3. **Your main AI reviews only the clean summary:** instead of burning tens of thousands of tokens reading raw files and noisy logs, it gets a compact diff, test status, and real browser screenshots — then replies to you in your language.

---

## Real Benchmarks (`v2.6.2 – v2.9.0`)

Every benchmark below compares **the same strong model working alone** vs **working through AI-Delegator** with free OpenCode workers (**\$0.00**):

| Real Task | Version | Strong-Model Token Savings | Quality / Verification | Speed Trade-Off |
| :--- | :---: | :--- | :--- | :--- |
| **Live Full-Stack Website** *(RhythmFlow)* | `v2.9.0` | **−43.0%** output · **−29.6%** fresh | `0` headless Edge UI defects, flagship parity | Slower on free tier (`+11.7 min`) |
| **`250K`-Token Enterprise Repo** *(32 services)* | `v2.9.0` | **−54.7%** total · **−25.9%** fresh | **32 / 32** hidden grader PASS (`0` bugs left) | Slower on free tier (`+7.9 min`) |
| **`100K → 500K → 1M` Scale Repos** *(200 services)* | `v2.6.2` | **−65.2%** total · **−56.8%** output | **6 / 6** hidden grader PASS (`0` bugs left) | **30 s faster** total |
| **Blender MCP Proxy (`--proxy`)** | `v2.6.2` | **−83.2%** context tokens | **0% quality loss** (same strong model!) | `+0.43 s` across 6 calls |
| **3D Hero Asset in Blender 5.3** *(Cycles RTX)* | `v2.7.1` | **−31.5%** output · **−27.9%** total | `verify_model.py` PASS, visual parity | `+8.0 min` on free tier |

Full tables and test details: **[BENCHMARKS.md](BENCHMARKS.md)** (🇷🇺 [BENCHMARKS.ru.md](BENCHMARKS.ru.md)).

### 1. Live Website A/B + Built-In Headless Browser UI-QA (`v2.9.0`)

![AI-Delegator v2.9.0 — Live Site A/B + Headless UI-QA Benchmark](assets/bench_v29_site_uiqa_en.png)

### 2. Enterprise `250K`-Token Repo A/B (`v2.9.0`, `32/32` Hidden Grader PASS)

![AI-Delegator v2.9.0 — 250K-Token Repo A/B Benchmark](assets/bench_v29_250k_en.png)

### 3. Scale Benchmark: `100K → 500K → 1M` Token Repos (`v2.6.2`, `6/6` PASS)

![AI-Delegator v2.6.2 — 100K, 500K & 1M Token Scale Benchmark](assets/bench_scale_100k_500k_1m_en.png)

### 4. Real Blender MCP (`--proxy`): `−83.2%` Context Tokens at `+0.43 s` (`v2.6.2`)

![AI-Delegator v2.6.2 — Real Blender MCP Proxy Benchmark](assets/bench_blender_mcp_en.png)

### 5. Real 3D Asset in Blender 5.3 (`v2.7.1`, Cycles RTX 3050 OPTIX)

![AI-Delegator v2.7.1 — Blender 5.3 3D Asset A/B Benchmark](assets/bench_blender_3d_model_en.png)

---

## Quick Start

### Option 1: Install in 1 Message to Your AI (Easiest)

Send this to your AI agent (Antigravity, Cursor, Windsurf, VS Code Copilot, Claude Code, etc.):

> *"Install the AI-Delegator plugin from `https://github.com/flenk41/ai-delegator` following the instructions in `INSTALL_FOR_AI.md`."*

Full guide for AI agents (install + update): **[INSTALL_FOR_AI.md](INSTALL_FOR_AI.md)** (🇷🇺 [INSTALL_FOR_AI.ru.md](INSTALL_FOR_AI.ru.md)).

### Option 2: Manual Install (2 Commands, No `npm install`)

Requirements: **Node.js 18+** and **OpenCode** (Desktop or CLI).

**macOS / Linux:**
```bash
git clone https://github.com/flenk41/ai-delegator.git ~/.ai-delegator
node ~/.ai-delegator/bin/install.mjs --target all
```

**Windows (PowerShell):**
```powershell
git clone https://github.com/flenk41/ai-delegator.git "$env:USERPROFILE\.ai-delegator"
node "$env:USERPROFILE\.ai-delegator\bin\install.mjs" --target all
```

### Option 3: Agent Skills & Claude Code Marketplace (`v2.9.0`)

```bash
# Install modular on-demand skills (ai-delegate, ai-delegate-ui, ai-critic)
npx skills add flenk41/ai-delegator

# Or inside Claude Code:
/plugin marketplace add flenk41/ai-delegator
```

After installation, restart your IDE / AI client (in Antigravity, enable **AI-Delegator** in the Plugins Manager).

### Useful Setup Presets (1 Command)

| Want to... | Command |
| :--- | :--- |
| **Save 70–85% tokens on Blender / DB / GitHub MCPs** *(zero quality drop)* | `node ~/.ai-delegator/bin/install.mjs --wrap-mcp all` |
| **Switch from slow free quotas to fast budget API workers** *(DeepSeek, Qwen, Flash)* | `node ~/.ai-delegator/bin/install.mjs --preset budget-pro` |
| **Run 100% offline on your own GPU** *(Ollama / LM Studio, NDA-safe)* | `node ~/.ai-delegator/bin/install.mjs --preset local` |

---

## Why Developers Use AI-Delegator

### 1. Massive Token Savings Everywhere
- **Smart delegation:** workers read files, edit code, and loop on tests — your main AI sees only a short summary and `git diff --stat`.
- **Zero-Loss MCP Proxy (`--wrap-mcp`):** wrap any noisy MCP server (Blender, Postgres, GitHub, Playwright) to shrink tool schemas and giant outputs by **70–85%** while keeping the full raw text saved on disk if your AI ever needs a specific line.
- **English-worker optimization:** even if you chat in Russian or another language, workers receive concise English instructions automatically (saving ~30–50% extra tokens while keeping your app's UI/docs in your requested language).
- **Modular Agent Skills:** UI design rules load *only* on frontend tasks — zero wasted tokens on backend work.

### 2. Built-In Safety Net (Never Lose Your Work)
- **Git Safety Gateway:** takes a snapshot before every worker run, works in both git repos and plain folders (up to 50,000 files), preserves your staged changes, and handles Cyrillic/spaces/binary files safely.
- **1-click surgical rollback (`delegate_rollback`):** instantly undo a bad run without touching your own uncommitted edits, or enable `auto_rollback_on_fail` to revert automatically when tests fail.
- **Independent verification:** `verify_cmd` is executed by AI-Delegator itself — a worker can never fake passing tests.
- **Strict privacy & security:** supports `local` (100% offline, blocks all cloud models & update checks), `private`, and `free` profiles; blocks reading `.env`/keys and dangerous shell commands (`git push`, `rm -rf`).

### 3. Quality You Can Actually Trust
- **Real Headless Browser UI-QA (`bin/ui-qa.mjs`):** zero-dependency CLI that opens your site in local Chrome/Edge at Desktop (`1440×900`) and Mobile (`390×844`), checks console/network errors, horizontal overflow, real rendered WCAG contrast, and CSS `[hidden]` bugs, and captures PNG screenshots for your main AI to inspect visually.
- **Automatic Code & UI Guard:** automatically checks syntax (`JS`/`JSON`/`Python`), WCAG contrast, XSS risks, and sensitive paths (`auth`, `billing`, `migrations`), auto-fixing issues or escalating cleanly to your main AI if a worker gets stuck.
- **Independent Multi-Model Critic (`cross_check`):** run 2–3 different models in parallel to audit critical code, merge agreements, and **automatically verify every cited `file:line` against real files on disk** so reviewers can't hallucinate bugs.

### 4. Hands-Free Reliability
- **Automatic failover:** if a worker hits a rate limit (`429`), freezes for 90 seconds, or exhausts a provider's free quota, AI-Delegator switches models automatically — or fast-fails cleanly via a provider circuit-breaker so you never wait on dead endpoints.
- **Non-blocking update notices:** tells you inside `delegate_status` when a new version is out on GitHub (never auto-downloads code; disabled in `local` mode).

---

## When to Use It (and Honest Trade-Offs)

| Situation | Best Choice |
| :--- | :--- |
| Multi-file feature (3+ files), refactor, test suite, codebase audit (5+ files) | **Use AI-Delegator** — saves 30–80%+ of your strong model's quota |
| Heavy external MCP servers (Blender, databases, API docs) | **Use `--wrap-mcp all`** — saves 70–85% context with **0% quality loss** |
| Tiny 1–10 line edit in an open file, or quick Q&A | **Do it directly** — faster with zero overhead |
| Need maximum speed (don't want to wait on slow free models) | Use **`--preset budget-pro`** or **`--preset local`** (free cloud models are \$0.00, but slower during peak hours) |

---

## MCP Tools

| Tool | What It Does |
| :--- | :--- |
| `delegate_task` | Send coding, refactoring, tests, or read-only audits (`checklist`, `cross_check`) through the Safety Gateway |
| `delegate_continue` | Continue an existing worker session (`session_id`) for quick polish or fixes |
| `delegate_diff` | View token-budgeted diffs (`stat`, `patch`, `untracked`) for changed files |
| `delegate_rollback` | Safely roll back a worker run while keeping your own edits intact |
| `delegate_report` | Read or `grep` the full saved worker/critic report if a summary was shortened |
| `delegate_models` | List available worker models |
| `delegate_status` | Check health, toggle ON/OFF (`enabled`), privacy mode, model pool, token savings stats, and open the interactive MCP App Control Panel |

### Instant ON/OFF Toggle (Any CLI / IDE — Zero Restart)

Toggle AI-Delegator across **Cursor, Claude Code, Antigravity, VS Code, Windsurf, and Cline** simultaneously from any terminal or inside chat:

```bash
ai-delegator off       # Pause delegation & MCP proxy compression (main AI works directly)
ai-delegator on        # Resume immediately
ai-delegator toggle    # Flip ON <-> OFF
ai-delegator status    # Check current state (--json supported)
ai-delegator hud           # Native-glued ON/OFF HUD over Antigravity, Codex, Cursor, Claude & CLIs (Windows)
ai-delegator hud autostart # Start HUD silently on Windows login (`hud stop` / `hud no-autostart` to disable)
```

Or without global PATH: `node ~/.ai-delegator/bin/ai-delegator.mjs toggle` (or set `AI_DELEGATOR_ENABLED=0` for a single shell). In **Antigravity** and MCP Apps-compatible clients, `delegate_status` also renders an interactive **Control Panel** (`ui://ai-delegator/control-panel.html`) in the side pane and sidebar with a live ON/OFF switch, model pool health, and token telemetry.

### Optional Per-Project Config (`.ai-delegator.json`)

Drop this in any project root to lock privacy, allowed folders, or specific local models:

```json
{
  "privacy": "local",
  "gitGate": "snapshot",
  "allowedPaths": ["src/", "test/"],
  "models": ["ollama/qwen2.5-coder:14b"]
}
```

---

## Contributing, Forks & Security Review

- **Forks & Pull Requests are welcome!** Feel free to fork this repository and submit improvements, fixes, or new features via a **Pull Request**.
- **Strict manual review by the author:** **ALL commits and Pull Requests from external contributors are accepted personally by the project author and carefully inspected line-by-line for hidden instructions (prompt injections), obfuscated code, unauthorized rule changes, or backdoors.**
- See **[CONTRIBUTING.md](CONTRIBUTING.md)** for full contribution rules.

## Tests & Benchmarks

```bash
npm test
```

AI-Delegator ships with **82 automated tests** (`82/82 PASS`) covering MCP protocol, universal CLI/MCP toggle, floating HUD & Control Panel app, model rotation, Git Safety Gateway security hardening, headless browser UI-QA, and critic evidence verification.

Full benchmark data and tables: **[BENCHMARKS.md](BENCHMARKS.md)** (🇷🇺 [BENCHMARKS.ru.md](BENCHMARKS.ru.md)).

## License

**Modified MIT License (No Anthropic)** — free for everyone to use, modify, fork, and distribute under MIT terms, **excluding Anthropic, PBC and its affiliates**. See **[LICENSE](LICENSE)** for full terms.
