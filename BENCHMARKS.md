# AI-Delegator — Benchmarks, Test Runs & Charts

🇬🇧 **English** | 🇷🇺 **[Русский](BENCHMARKS.ru.md)**

Real comparative measurements: **Without plugin** (strong model reads & edits files directly) vs **With AI-Delegator** (strong model stays architect/reviewer while free OpenCode workers execute for **\$0.00** behind the Git Safety Gateway).

---

## 0. `v2.9.0` Live Benchmarks: `250K` Enterprise Repo & Live Website + Headless Browser UI-QA

### E. Enterprise `250K`-Token Repo A/B (`v2.9.0`, `32/32` hidden grader PASS)

![AI-Delegator v2.9.0 — 250K-Token Repo A/B Benchmark](assets/bench_v29_250k_en.png)

Identical 32-microservice Node.js ESM repositories (**253,749** est. tokens, `23,990` lines, `35` files, `5` silent bugs: 2× float money drift in `svc_004_shipping`/`svc_030_catalog`, cross-tenant IDOR in `svc_011_refunds`, path traversal in `svc_017_pricing`, non-atomic stock race in `svc_024_loyalty`). Both builds passed **32/32** independent hidden grader checks (**0 remaining bugs**):

| Metric | Without Plugin (`direct`) | With AI-Delegator `v2.9.0` (`iceman-free`) | Delta |
| :--- | ---: | ---: | ---: |
| **Total strong-model tokens (incl. cache)** | 893,161 | **404,307** | **−54.7%** (−488,854) |
| **Fresh strong-model tokens (`in + out`)** | 103,462 | **76,654** | **−25.9%** (−26,808) |
| **Fresh strong-model input (code reading)** | 85,098 | **61,530** | **−27.7%** (−23,568) |
| **Expensive output tokens (strong model)** | 18,364 | **15,124** | **−17.6%** (−3,240) |
| **Orchestrator tool calls** | 30 | **16** | **−46.7%** |
| **Free worker tokens (`$0.00`, 3 calls)** | 0 | 153,848 fresh + 1,267,712 cache (**1.42M total**) | **\$0.00** |
| **Wall-clock time (slow free worker trade-off)** | **208 s (3.5 min)** | 681 s (11.4 min) | +227% (+7.9 min) |
| **Independent hidden grader** | **32 / 32 PASS** | **32 / 32 PASS** | Parity + Gateway caught & reverted 27 unintended service edits |

### F. Live Full-Stack Website «RhythmFlow / Ритм» + Real Headless Edge `bin/ui-qa.mjs` (`v2.9.0`)

![AI-Delegator v2.9.0 — Live Site A/B + Headless UI-QA Benchmark](assets/bench_v29_site_uiqa_en.png)

Brand-new Russian full-stack Habit Tracker (Node.js ESM, 0 npm deps, REST API, glowing SVG ring, 28-day SVG heatmap, 7-day SVG bar chart, dark/light themes, `node:test`). In the delegated run, **100% of app code** was authored and polished by `opencode/iceman-free` (\$0.00) while `bin/ui-qa.mjs` verified real headless Edge (`1440×900` & `390×844`) and the Art-Director ran 1 surgical `delegate_continue` polish pass:

| Metric | Without Plugin (`direct`) | With AI-Delegator `v2.9.0` (`iceman-free`) | Delta |
| :--- | ---: | ---: | ---: |
| **Expensive output tokens (strong model)** | 58,315 | **33,249** | **−43.0%** (−25,066) |
| **Fresh strong-model tokens (`in + out`)** | 159,453 | **112,312** | **−29.6%** (−47,141) |
| **Fresh strong-model input** | 101,138 | **79,063** | **−21.8%** (−22,075) |
| **Total strong-model tokens (incl. cache)** | 941,746 | **742,428** | **−21.2%** (−199,318) |
| **Orchestrator tool calls** | 37 | **22** | **−40.5%** |
| **Free worker tokens (`$0.00`, 6 calls)** | 0 | 134,794 fresh + 1,129,984 cache (**1.26M total**) | **\$0.00** |
| **Wall-clock time (slow free worker trade-off)** | **407 s (6.8 min)** | 1,107 s (18.5 min) | +172% (+11.7 min) |
| **Unit tests & headless `bin/ui-qa.mjs`** | 12/12 PASS · **0 defects** | 9/9 PASS · **0 defects** (`0px` desktop/mobile overflow) | **Flagship UI parity** |

*Honesty note:* both `v2.9.0` benchmarks ran against the slow free tier (`opencode/iceman-free`, \$0.00) while 7 other free OpenCode models hit upstream daily limits — proving token savings across **every** strong-model metric simultaneously at the explicit trade-off of longer wall-clock time (use `--preset budget-pro` or `--preset local` for fast responses).

---

## 0.1 `v2.6.2 → v2.7.1` Full Benchmark Suite: `100K / 500K / 1M` Scale, Real Blender MCP, Websites & 3D Asset

### A. Scale Benchmark: `100K → 500K → 1M` Token Multi-File Repos (`Time vs Tokens`)

![AI-Delegator v2.6.2 — 100K, 500K & 1M Scale Benchmark](assets/bench_scale_100k_500k_1m_en.png)

Identical git repositories of **102K tokens** (`16` services, `4` silent bugs), **508K tokens** (`64` services, `6` silent bugs), and **998K tokens** (`120` services, `8` silent bugs: float money rounding, cross-tenant IDOR, export path traversal, non-atomic stock reservation). All **6/6** runs passed the independent hidden grader (**0 remaining bugs** across all 200 services):

| Repo Tier | Direct Fresh (`in+out`) | AI-Delegator Fresh | Fresh Delta | Output Delta | Total incl. Cache | Time (Direct → Delegated) | Tool Calls |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **100K (16 svcs, 4 bugs)** | 60,841 | **37,810** | **−37.9%** | **−53.5%** (`14,614 → 6,801`) | 432K → 129K (**−70.1%**) | 124 s → **110 s** (−14 s) | 23 → **8** |
| **500K (64 svcs, 6 bugs)** | 56,144 | **41,485** | **−26.1%** | **−58.1%** (`13,958 → 5,842`) | 418K → 160K (**−61.7%**) | 130 s → **115 s** (−15 s) | 27 → **9** |
| **1M (120 svcs, 8 bugs)** | 81,250 | **43,490** | **−46.5%** | **−58.7%** (`14,734 → 6,081`) | 468K → 170K (**−63.7%**) | 124 s → **123 s** (−1 s) | 33 → **9** |
| **Total (100K + 500K + 1M)** | **198,235** | **122,785** | **−38.1%** | **−56.8%** (`43,306 → 18,724`) | **1.32M → 459K (−65.2%)** | **378 s → 348 s (−30 s)** | **83 → 26 (−68.7%)** |

*Free OpenCode worker (`opencode/deepseek-v4.1-flash-free`, \$0.00) handled 153,040 fresh tokens (1.25M incl. cache) across all 3 repos with 0 timeouts.*

### B. Real MCP Blender (`--proxy`): 6-Step Live Session (`Time vs Tokens`)

![AI-Delegator v2.6.2 — Real Blender MCP Proxy Benchmark](assets/bench_blender_mcp_en.png)

Live stdio comparison on `blender_offline.py` (`--max-chars 2500`, 0 errors, full raw outputs persisted to `reports/` for `proxy_read_output`):

| Step | Direct Cum. Tokens (Chars) | `--proxy` Cum. Tokens (Chars) | Direct Cum. Time | `--proxy` Cum. Time |
| :--- | ---: | ---: | ---: | ---: |
| 0. `tools/list` (`9` → `10` tools) | 2,412 (`9,647`) | **1,440 (`5,761`, −40.3%)** | 1.16 s | 1.26 s |
| 1. `get_python_api_docs("bpy.types.Mesh")` | 7,565 (`30,261`) | **2,094 (`8,374`)** | 1.17 s | 1.27 s |
| 2. `get_python_api_docs("bpy.types.Object")` | 7,628 (`30,513`) | **2,157 (`8,626`)** | 1.30 s | 1.39 s |
| 3. `search_api_docs("mesh modifier")` | 15,343 (`61,372`) | **2,810 (`11,239`)** | 4.58 s | 4.78 s |
| 4. `search_manual_docs("geometry nodes")` | 17,915 (`71,658`) | **3,463 (`13,851`)** | 8.78 s | 9.30 s |
| 5. `get_python_api_docs("bpy.types.Material")` | 21,662 (`86,648`) | **4,116 (`16,464`)** | 8.79 s | 9.31 s |
| 6. `search_api_docs("bmesh")` | **28,452 (`113,808`)** | **4,769 (`19,077`, −83.2%)** | **9.94 s** | **10.37 s (+0.43 s)** |

### C. Two Live Full-Stack Websites Built From Scratch (`Time vs Output Tokens`)

![AI-Delegator v2.6.2 — Live Websites A/B Benchmark](assets/bench_live_websites_en.png)

Both Node.js ESM apps (0 external npm deps, REST API + interactive Russian UI + `node:test`) — **Zerno Coffee Shop** and **PulseBoard Kanban** — passed **16/16** independent live HTTP/API/UI checks (`8/8` each):

| Live Website | Direct Output / Fresh / Time | AI-Delegator Output / Fresh / Time | Output Delta | Live Checks & Tests |
| :--- | ---: | ---: | ---: | :--- |
| **1. Zerno Coffee Shop** | 19,583 / 61,909 / 117 s | **7,059** / 66,255 / 521 s | **−64.0%** | 8/8 PASS · 9/9 vs 5/5 tests |
| **2. PulseBoard Kanban (`v2.6.2`)** | 28,011 / 80,913 / 174 s | **14,298** / **79,295 (−2.0%)** / 714 s | **−49.0%** | 8/8 PASS · 9/9 vs **39/39** tests |
| **Combined (2 live sites)** | **47,594 / 142,822 / 291 s** | **21,357 / 145,550 / 1,235 s** | **−55.1%** | **16/16 live checks PASS** |

*Honesty note:* on PulseBoard, 3 top free OpenCode models hit upstream rate limits and `v2.6.2` automatically rotated to `opencode/nemotron-3.5-lightning-free` (1.03M worker tokens at \$0.00, 39/39 tests PASS) — proving the Stall Watchdog & failover even under heavy free-tier congestion, at the trade-off of longer wall time.

### D. Real 3D Hero Asset in Blender 5.3 (`v2.7.1`, Cycles GPU RTX 3050 OPTIX, `80 spp`)

![AI-Delegator v2.7.1 — Blender 5.3 3D Asset A/B Benchmark](assets/bench_blender_3d_model_en.png)

Both runs built the exact same procedural game-ready 3D prop (**"Abyssal Relic Lantern"**, `0.65 m` tall, 100% procedural PBR materials, `.blend` + `.glb` + two `1280×960` Cycles OPTIX renders at 80 spp, `AgX`, both passing `verify_model.py`). In the delegated run, **100% of the Python modeling/shader code** was written & polished by the free worker `opencode/iceman-free` (\$0.00, 9 calls) while the strong model acted strictly as Art Director via visual render inspection:

| Metric | Without Plugin (`direct`) | With AI-Delegator `v2.7.1` (`iceman-free`) | Delta |
| :--- | ---: | ---: | ---: |
| **Expensive output tokens (strong model)** | 84,876 | **58,173** | **−31.5%** (−26,703) |
| **Fresh tokens (`in + out`, strong model)** | 225,346 | **212,592** | **−5.7%** (−12,754) |
| **Total strong-model tokens (incl. cache)** | 1,984,848 | **1,431,977** | **−27.9%** (−552,871) |
| **Free worker tokens (`$0.00`, 9 calls)** | 0 | 127,169 fresh + 938,496 cache (1.07M total) | **\$0.00** |
| **Active build + render time** | **830 s (13.8 min)** | 1,307 s (21.8 min) | +57% (+8.0 min) |
| **Evaluated geometry & verifier** | 33 objs / 53,461 verts / PASS | 127 objs / 20,480 verts / PASS | Full visual parity |

---

## 0.1 v2.6.1 Side-by-Side Breakdown (Zerno Progression & Initial Blender Run)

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

## 4. Automated Test & Security Suite (`npm test` — 74/74 PASS)

AI-Delegator underwent **8 iterative adversarial audit rounds** and ships with 74 automated unit, integration, browser QA, and security hardening tests:

- **Core & MCP (`test/core.test.mjs`):** JSON-RPC 2.0 stdio protocol, JSONL parser, OpenCode binary & npm `.cmd` direct resolution, cross-client installer & migration.
- **Model Rotation (`test/rotation.test.mjs`):** `priority` & `round-robin`, `retry-after` parsing, false `429` prose guard, `ALL_MODELS_EXHAUSTED`, persistent cooldowns.
- **Git Safety Gateway & Hardening (`test/git-gateway.test.mjs`, `test/round4..8-hardening.test.mjs`):** binary-safe surgical rollback, staged index preservation, Cyrillic/space paths, `git mv`, unborn HEAD, `headMoved` commit rollback, crash-recovery rollback, RCE `verifyCmd` block, monotonic & fail-closed privacy, fail-closed `allowed_paths`, cross-repo rollback block, TOCTOU lockfile guard, BatBadBut (CVE-2024-27980) & flag-injection defense.
- **v2.4 / v2.5 (`test/v24-upgrades.test.mjs`, `test/updater.test.mjs`):** content-addressed blob backups (>4 MB) with GC, non-git snapshot/rollback & 50,000-file tracker, runtime `OPENCODE_CONFIG_CONTENT` + `opencode.json` hardening, privacy-safe GitHub update checker (`UPDATE_AVAILABLE`).
- **v2.6 / v2.6.2 (`test/v26-review.test.mjs`, `test/v26-mcp-proxy-passthrough.test.mjs`, `test/rotation.test.mjs`):** full report persistence & `delegate_report`, hotspot spot-checks (excluding static `.css`/`.html`/`.md`/`.svg`), coverage checklists, parallel multi-model `cross_check`, `worker_lang: "en"`, L1/L2 context compression, minified schemas + `minimal` toolset, universal MCP `--proxy` (E2E stdio), trusted OpenCode MCP passthrough, turn-savers, `auto_fix_retries`, default `permission.skill: deny`, persistent `stats.json` telemetry, and zero-output stall watchdog + timeout failover.
- **v2.7 / v2.8 / v2.9 (`test/v27-quality-parity.test.mjs`, `test/v28-top-quality.test.mjs`, `test/v29-visual-qa-skills.test.mjs`):** model quality tiers (`quality: "high"`), WCAG 2.1 contrast & `[hidden]` & XSS static UI gate, `--wrap-mcp` / `--unwrap-mcp` Zero-Loss wrapper, mini-RTK `compactCliOutput`, `PROVIDER_CIRCUIT_OPEN` breaker, `<=150s` MCP timeout guard, automatic syntax gate + `ESCALATE:`, `--preset budget-pro|local`, **`bin/ui-qa.mjs` real headless Edge/Chrome CDP QA**, **`verifyFindingsEvidence` (`path:line` disk grounding)**, and **Agent Skills / Claude Marketplace manifests**.

---

## 5. Honest Trade-Offs

| Scenario | Recommendation |
| :--- | :--- |
| Multi-file feature (3+ files), refactor, test suite, fix loop, 5+ file audit | **Delegate via `delegate_task`** (saves 65–95% orchestrator tokens) |
| 1–10 line edit in an open file or quick Q&A | **Do directly** (faster, zero delegation overhead) |
| Need instant response (<10s) and token quota doesn't matter | **Do directly** (free cloud worker takes ~20–100s) |
| Proprietary / NDA codebase | Use **`privacy: "local"`** (Ollama / LM Studio) — blocks cloud models & disables update network checks |
