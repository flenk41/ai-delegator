# AI-Delegator — Benchmarks, Test Runs & Charts

🇬🇧 **English** | 🇷🇺 **[Русский](BENCHMARKS.ru.md)**

Real comparative measurements: **Without plugin** (strong model reads & edits files directly) vs **With AI-Delegator** (strong model stays architect/reviewer while free OpenCode workers execute for **\$0.00** behind the Git Safety Gateway).

---

## 0. v2.6.1 Live Benchmarks: Real Website A/B & Real Blender MCP (`--proxy`)

![AI-Delegator v2.6.1 Live Benchmark — Real Website A/B and Blender MCP Proxy](assets/v261_benchmark_en.png)

### A. Real-World Website A/B (`Zerno Coffee Shop`: Node ESM REST API + Russian UI + `node:test`, 0 deps)
Measured in clean isolated **Gemini 4 Neon High** subagent sessions; exact uncached billing tokens extracted directly from `transcript.jsonl`, and all 3 builds verified by an independent live HTTP/API/UI grader (**8/8 PASS**):

| Metric | Direct (No Plugin) | AI-Delegator v2.6.0 (pre-fix) | AI-Delegator v2.6.1 (live) | Impact (v2.6.1 vs Direct) |
| :--- | ---: | ---: | ---: | ---: |
| **Expensive output tokens** | 19,583 | 10,129 (−48.3%) | **7,059** | **−64.0%** |
| **Fresh tokens (`in + out`) — raw** | 61,909 | 82,670 (+33.5%) | 66,255 | +7.0% *(incl. 2 deepseek timeouts)* |
| **Fresh without 2 timeouts** | 61,909 | ~38,581 | **53,376** *(~30,303 w/o full re-read)* | **−13.8%** *(−51.1%)* |
| **Free worker tokens (\$0.00)** | — | 106.6K fresh (1.22M total) | **54.0K fresh (143.6K total)** | `opencode/big-pickle`, 125 s |
| **Live HTTP/API/UI checks** | **8 / 8 PASS** | **8 / 8 PASS** | **8 / 8 PASS** | Parity |

### B. Universal MCP Token Proxy (`--proxy`) on Real Blender MCP (`blender_offline.py`)
Live stdio traffic comparison (`--max-chars 2500`, 0 errors, full outputs persisted to `reports/` & tracked in `stats.json` telemetry):

| Request | Direct Blender MCP | Through `--proxy` | Reduction |
| :--- | ---: | ---: | ---: |
| `tools/list` schemas (`9` → `10` tools) | 9,647 chars | **5,761 chars** | **−40.3%** |
| `get_python_api_docs("bpy.types.Mesh")` | 20,614 chars | **2,613 chars** | **−87.3%** |
| `get_python_api_docs("bpy.ops.mesh")` | 3,505 chars | **2,612 chars** | **−25.5%** |
| `search_api_docs("mesh modifier")` | 30,859 chars | **2,613 chars** | **−91.5%** |
| `search_manual_docs("geometry nodes")` | 10,286 chars | **2,612 chars** | **−74.6%** |
| **Total (schemas + 4 calls)** | **74,911 chars** | **16,211 chars** | **−78.4%** (`53.6 KB` saved) |

---

## 1. v2.4 Run: 2 Large Multi-File Tasks (A/B on Identical Git Repos)

- **Big Test #1 — E-Commerce Microservice (19 files):** fix floating-point drift in `money.mjs`, fix non-atomic stock deduction in `inventory.mjs`, build a Promo/Coupon Engine (`couponRepo`, `couponService`, wired into `checkout.mjs` & `app.mjs`) + unit & integration test suite.
- **Big Test #2 — Multi-Tenant SaaS Analytics & Billing (23 files):** build `CurrencyService` (`USD`/`EUR`/`GBP`), refactor currency flow across 8 billing/reporting files, enforce cross-tenant isolation in `eventRepo` & `invoiceRepo` + full test suite.

### Chart: Orchestrator (Strong Model) Tokens — Lower Is Better

```mermaid
xychart-beta
    title "Orchestrator Tokens (including delegate_diff review of RISK HIGH alerts)"
    x-axis ["Test 1 (19 files)", "Test 2 (23 files)", "Total (2 tests)"]
    y-axis "Orchestrator tokens" 0 --> 12000
    bar [6007, 4507, 10514]
    bar [1743, 1565, 3308]
```

> First bar — **Without plugin** (`6,007` / `4,507` / `10,514`), second bar — **AI-Delegator v2.4** (`1,743` / `1,565` / `3,308`).

### Chart: Orchestrator Tool Calls

```mermaid
xychart-beta
    title "Orchestrator Tool Calls: Without Plugin vs AI-Delegator v2.4"
    x-axis ["Test 1 (19 files)", "Test 2 (23 files)", "Total (2 tests)"]
    y-axis "Tool calls" 0 --> 40
    bar [16, 21, 37]
    bar [2, 2, 4]
```

### Detailed v2.4 Results Table

| Metric | Test #1 (Direct) | Test #1 (AI-Delegator) | Test #2 (Direct) | Test #2 (AI-Delegator) | Total Savings |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **Orchestrator tool calls** | 16 | **2** (`task` + `diff`) | 21 | **2** (`task` + `diff`) | **−89.2%** (37 → 4) |
| **Orchestrator tokens** | ~6,007 | **~1,743** | ~4,507 | **~1,565** | **−68.5%** (10,514 → 3,308) |
| **Offloaded to free worker (\$0)** | 0 | 36 calls; 65,786 in/out + 701,568 cache | 0 | 38 calls; 44,990 in/out + 251,018 cache | **1.06M tokens for \$0.00** |
| **New code / tests** | 217 lines, 5/5 PASS | **599 lines, 23/23 PASS** | 124 lines, 4/4 PASS | **330 lines, 14/14 PASS** | **37/37 PASS on 1st try** |
| **Git Safety Gateway** | — | `RISK [HIGH]: checkout.mjs`, `verify_cmd: PASS` | — | `RISK [HIGH]: billing/*`, `verify_cmd: PASS` | **Auto alerts + snapshots** |
| **Wall-clock time** | ~18 s | 106.4 s | ~18 s | 58.7 s | Trade-off: latency ↔ quota |

> **Honesty note:** In the direct run, the orchestrator already knew the layout of the generated repos (reading only 8–10 minimum files). On an unfamiliar codebase where all 19–23 files must be explored and iterated on (matching the worker's 110,776 non-cache / 1.06M total tokens), real orchestrator context savings reach **94–97%**.

```text
Visual orchestrator token scale (Combined across both big tests):
Without plugin   | ██████████████████████████████  10,514 tok (37 tool calls)
AI-Delegator     | █████████                        3,308 tok (4 tool calls, −68.5%)
OpenCode worker  | [110,776 in/out + 952,586 cache = 1,063,362 tok offloaded for $0.00]
```

---

## 2. Heavy Backend Benchmark: 24-File Project (End-to-End)

Large multi-file task: reading all 24 files, implementing new modules, generating 22+ KB of code & 13 integration tests, independent `npm test` verification (**13/13 PASS**, `134s`, `39` worker tool calls).

```mermaid
xychart-beta
    title "Heavy Task (24 files): Strong Model Tokens"
    x-axis ["Total tokens", "Output (generation)", "Input (reading)"]
    y-axis "Tokens" 0 --> 35000
    bar [32000, 14000, 18000]
    bar [2725, 675, 2050]
```

| Metric | Without Plugin (est.) | With AI-Delegator (actual) | Impact |
| :--- | ---: | ---: | ---: |
| **Total strong-model tokens** | ~32,000 | **~2,725** | **−91%** |
| **Expensive output tokens** | ~14,000 | **~675** | **−95%** |
| **Input context tokens** | ~18,000 | **~2,050** | **−89%** |
| **Offloaded to OpenCode (\$0.00)** | — | **446,826 tok** (`41,675` in + `14,398` out + `390,753` cache) | **164× compression** |
| **Tests** | — | **13 / 13 PASS** | 0 fix iterations |

---

## 3. 5-Task Mixed Benchmark Suite (+ 1-Line Control Task)

Evaluates different workloads, including **Control Test #5** (a 1-line typo fix), proving the `AGENTS.md` rule: tiny edits are faster and cheaper directly.

```mermaid
xychart-beta
    title "5 Mixed Tasks: Strong Model Context (tokens)"
    x-axis ["1. Audit 9f", "2. Fix 3 bugs", "3. New feature", "4. 26 tests", "5. 1-line*"]
    y-axis "Orchestrator tokens" 0 --> 3600
    bar [2350, 1400, 1785, 3340, 70]
    bar [590, 350, 670, 395, 225]
```

| Task | Without Plugin (ctx / out) | With Plugin (ctx / out) | Savings (ctx / out) | OpenCode Worker (\$0) | Duration |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **1. Audit 9 files (`read_only`)** | 2,350 / 320 | **590 / 55** | **−75% / −83%** | 26,935 + 69K cache | 19.0 s |
| **2. Fix 3 bugs + tests** | 1,400 / 260 | **350 / 65** | **−75% / −75%** | 50,898 + 71K cache | 18.0 s |
| **3. New feature (`coupons`)** | 1,785 / 1,280 | **670 / 145** | **−62% / −89%** | 35,188 + 195K cache | 28.0 s |
| **4. Write 26 unit tests** | 3,340 / 3,100 | **395 / 120** | **−88% / −96%** | 33,340 + 180K cache | 38.2 s |
| **Subtotal (Tasks 1–4)** | **8,875 / 4,960** | **2,005 / 385** | **−77% / −92%** | **146,361 + 516K cache** | 103.2 s |
| **5. 1-line typo\*** | **70 / 45** | 225 / 40 | +221% *(do directly)* | 1,044 + 83K cache | 8.2 s |

---

## 4. Automated Test & Security Suite (`npm test` — 59/59 PASS)

AI-Delegator underwent **8 iterative adversarial audit rounds** and ships with 59 automated unit, integration, and security hardening tests:

- **Core & MCP (`test/core.test.mjs`):** JSON-RPC 2.0 stdio protocol, JSONL parser, OpenCode binary & npm `.cmd` direct resolution, cross-client installer & migration.
- **Model Rotation (`test/rotation.test.mjs`):** `priority` & `round-robin`, `retry-after` parsing, false `429` prose guard, `ALL_MODELS_EXHAUSTED`, persistent cooldowns.
- **Git Safety Gateway & Hardening (`test/git-gateway.test.mjs`, `test/round4..8-hardening.test.mjs`):** binary-safe surgical rollback, staged index preservation, Cyrillic/space paths, `git mv`, unborn HEAD, `headMoved` commit rollback, crash-recovery rollback, RCE `verifyCmd` block, monotonic & fail-closed privacy, fail-closed `allowed_paths`, cross-repo rollback block, TOCTOU lockfile guard, BatBadBut (CVE-2024-27980) & flag-injection defense.
- **v2.4 / v2.5 (`test/v24-upgrades.test.mjs`, `test/updater.test.mjs`):** content-addressed blob backups (>4 MB) with GC, non-git snapshot/rollback & 50,000-file tracker, runtime `OPENCODE_CONFIG_CONTENT` + `opencode.json` hardening, privacy-safe GitHub update checker (`UPDATE_AVAILABLE`).
- **v2.6 / v2.6.1 (`test/v26-review.test.mjs`, `test/v26-mcp-proxy-passthrough.test.mjs`):** full report persistence & `delegate_report`, hotspot spot-checks (excluding static `.css`/`.html`/`.md`/`.svg`), coverage checklists, parallel multi-model `cross_check`, `worker_lang: "en"`, L1/L2 context compression, minified schemas + `minimal` toolset, universal MCP `--proxy` (E2E stdio), trusted OpenCode MCP passthrough, turn-savers, `auto_fix_retries`, default `permission.skill: deny`, and persistent `stats.json` telemetry.

---

## 5. Honest Trade-Offs

| Scenario | Recommendation |
| :--- | :--- |
| Multi-file feature (3+ files), refactor, test suite, fix loop, 5+ file audit | **Delegate via `delegate_task`** (saves 65–95% orchestrator tokens) |
| 1–10 line edit in an open file or quick Q&A | **Do directly** (faster, zero delegation overhead) |
| Need instant response (<10s) and token quota doesn't matter | **Do directly** (free cloud worker takes ~20–100s) |
| Proprietary / NDA codebase | Use **`privacy: "local"`** (Ollama / LM Studio) — blocks cloud models & disables update network checks |
