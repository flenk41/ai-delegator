# AI-Delegator — Benchmarks & Test Results (`v2.6.2 – v2.9.0`)

🇬🇧 **English** | 🇷🇺 **[Русский](BENCHMARKS.ru.md)**

Real A/B measurements comparing **Without plugin** (strong model reads & edits everything directly) vs **With AI-Delegator** (strong model acts as architect/reviewer while free OpenCode workers execute for **\$0.00** behind the Git Safety Gateway).

---

## 1. Live Full-Stack Website «RhythmFlow / Ритм» + Headless Edge `bin/ui-qa.mjs` (`v2.9.0`)

![AI-Delegator v2.9.0 — Live Site A/B + Headless UI-QA Benchmark](assets/bench_v29_site_uiqa_en.png)

Brand-new Russian full-stack Habit Tracker (Node.js ESM, 0 npm deps, REST API, glowing SVG ring, 28-day SVG heatmap, 7-day SVG bar chart, dark/light themes, `node:test`). In the delegated run, **100% of app code** was authored and polished by `opencode/iceman-free` (\$0.00), verified in real headless Edge (`1440×900` & `390×844`) via `bin/ui-qa.mjs`, followed by 1 surgical Art-Director `delegate_continue` polish pass:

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

---

## 2. Enterprise `250K`-Token Repo A/B (`v2.9.0`, `32/32` Hidden Grader PASS)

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

*Honesty note:* both `v2.9.0` runs executed on the slow free model (`opencode/iceman-free`, \$0.00) while 7 other free OpenCode models hit upstream daily quotas — saving tokens across **every** strong-model metric simultaneously at the trade-off of longer wait time (switch to `--preset budget-pro` or `--preset local` for high speed).

---

## 3. Real 3D Hero Asset in Blender 5.3 (`v2.7.1`, Cycles RTX 3050 OPTIX, `80 spp`)

![AI-Delegator v2.7.1 — Blender 5.3 3D Asset A/B Benchmark](assets/bench_blender_3d_model_en.png)

Both runs built the exact same procedural game-ready 3D prop (**"Abyssal Relic Lantern"**, `0.65 m` tall, 100% procedural PBR materials, `.blend` + `.glb` + two `1280×960` Cycles OPTIX renders at 80 spp, `AgX`, both passing `verify_model.py`). In the delegated run, **100% of the Python modeling/shader code** was written & polished by `opencode/iceman-free` (\$0.00, 9 calls) while the strong model acted strictly as Art Director via visual render inspection:

| Metric | Without Plugin (`direct`) | With AI-Delegator `v2.7.1` (`iceman-free`) | Delta |
| :--- | ---: | ---: | ---: |
| **Expensive output tokens (strong model)** | 84,876 | **58,173** | **−31.5%** (−26,703) |
| **Fresh tokens (`in + out`, strong model)** | 225,346 | **212,592** | **−5.7%** (−12,754) |
| **Total strong-model tokens (incl. cache)** | 1,984,848 | **1,431,977** | **−27.9%** (−552,871) |
| **Free worker tokens (`$0.00`, 9 calls)** | 0 | 127,169 fresh + 938,496 cache (1.07M total) | **\$0.00** |
| **Active build + render time** | **830 s (13.8 min)** | 1,307 s (21.8 min) | +57% (+8.0 min) |
| **Evaluated geometry & verifier** | 33 objs / 53,461 verts / PASS | 127 objs / 20,480 verts / PASS | Full visual parity |

---

## 4. Scale Benchmark: `100K → 500K → 1M` Token Multi-File Repos (`v2.6.2`)

![AI-Delegator v2.6.2 — 100K, 500K & 1M Scale Benchmark](assets/bench_scale_100k_500k_1m_en.png)

Identical git repositories of **102K tokens** (`16` services, `4` silent bugs), **508K tokens** (`64` services, `6` silent bugs), and **998K tokens** (`120` services, `8` silent bugs). All **6/6** runs passed the independent hidden grader (**0 remaining bugs** across all 200 services):

| Repo Tier | Direct Fresh (`in+out`) | AI-Delegator Fresh | Fresh Delta | Output Delta | Total incl. Cache | Time (Direct → Delegated) | Tool Calls |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **100K (16 svcs, 4 bugs)** | 60,841 | **37,810** | **−37.9%** | **−53.5%** (`14,614 → 6,801`) | 432K → 129K (**−70.1%**) | 124 s → **110 s** (−14 s) | 23 → **8** |
| **500K (64 svcs, 6 bugs)** | 56,144 | **41,485** | **−26.1%** | **−58.1%** (`13,958 → 5,842`) | 418K → 160K (**−61.7%**) | 130 s → **115 s** (−15 s) | 27 → **9** |
| **1M (120 svcs, 8 bugs)** | 81,250 | **43,490** | **−46.5%** | **−58.7%** (`14,734 → 6,081`) | 468K → 170K (**−63.7%**) | 124 s → **123 s** (−1 s) | 33 → **9** |
| **Total (100K + 500K + 1M)** | **198,235** | **122,785** | **−38.1%** | **−56.8%** (`43,306 → 18,724`) | **1.32M → 459K (−65.2%)** | **378 s → 348 s (−30 s)** | **83 → 26 (−68.7%)** |

*Free OpenCode worker (`opencode/deepseek-v4.1-flash-free`, \$0.00) handled 153,040 fresh tokens (1.25M incl. cache) across all 3 repos with 0 timeouts.*

---

## 5. Real MCP Blender (`--proxy`): 6-Step Live Session (`v2.6.2`)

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

---

## 6. Two Earlier Live Full-Stack Websites (`v2.6.2`, `16/16` Live Checks PASS)

![AI-Delegator v2.6.2 — Live Websites A/B Benchmark](assets/bench_live_websites_en.png)

Both Node.js ESM apps (0 external npm deps, REST API + Russian UI + `node:test`) — **Zerno Coffee Shop** and **PulseBoard Kanban** — passed **16/16** independent live HTTP/API/UI checks (`8/8` each):

| Live Website | Direct Output / Fresh / Time | AI-Delegator Output / Fresh / Time | Output Delta | Live Checks & Tests |
| :--- | ---: | ---: | ---: | :--- |
| **1. Zerno Coffee Shop** | 19,583 / 61,909 / 117 s | **7,059** / 66,255 / 521 s | **−64.0%** | 8/8 PASS · 9/9 vs 5/5 tests |
| **2. PulseBoard Kanban (`v2.6.2`)** | 28,011 / 80,913 / 174 s | **14,298** / **79,295 (−2.0%)** / 714 s | **−49.0%** | 8/8 PASS · 9/9 vs **39/39** tests |
| **Combined (2 live sites)** | **47,594 / 142,822 / 291 s** | **21,357 / 145,550 / 1,235 s** | **−55.1%** | **16/16 live checks PASS** |

---

## 7. Automated Test & Security Suite (`npm test` — `77/77` PASS)

AI-Delegator underwent **8 iterative adversarial audit rounds** and ships with **77 automated tests**:

- **Core, MCP & Model Rotation (`test/core.test.mjs`, `test/rotation.test.mjs`):** JSON-RPC 2.0 stdio protocol, JSONL parsing, cross-client installer, `priority` & `round-robin` rotation, `retry-after`, false `429` guard, persistent cooldowns, stall watchdog, and timeout failover.
- **Git Safety Gateway & Security Hardening (`test/git-gateway.test.mjs`, `test/round4..8-hardening.test.mjs`, `test/v24-upgrades.test.mjs`, `test/updater.test.mjs`):** binary-safe surgical rollback (git + non-git up to 50,000 files), blob backups with GC, staged index preservation, Cyrillic/space paths, `git mv`, unborn HEAD, `headMoved` rollback, RCE `verifyCmd` block, monotonic fail-closed privacy, fail-closed `allowed_paths`, TOCTOU lockfile guard, BatBadBut defense, and privacy-safe GitHub update checks.
- **Quality, Proxy, Headless UI-QA & Skills (`test/v26..29*.test.mjs`):** full report persistence & `delegate_report`, hotspot spot-checks, coverage checklists, parallel multi-model `cross_check`, `worker_lang: "en"`, L1/L2 compression, universal MCP `--proxy` & `--wrap-mcp`, mini-RTK CLI compaction, `PROVIDER_CIRCUIT_OPEN` breaker, `<=150s` MCP timeout guard, automatic syntax & static WCAG/XSS gate, **`bin/ui-qa.mjs` real headless Edge/Chrome CDP QA**, **`verifyFindingsEvidence` (`path:line` disk grounding)**, and **Agent Skills / Claude Marketplace manifests**.

---

## 8. Honest Trade-Offs

| Scenario | Recommendation |
| :--- | :--- |
| Multi-file feature (3+ files), refactor, test suite, fix loop, 5+ file audit | **Delegate via `delegate_task`** (saves 30–80%+ orchestrator tokens) |
| Heavy external MCP servers (Blender, databases, API docs) | **Use `--wrap-mcp all`** (saves 70–85% context with 0% quality drop) |
| 1–10 line edit in an open file or quick Q&A | **Do directly** (faster, zero delegation overhead) |
| Need instant response (<10 s) or fast builds | Use **`--preset budget-pro`** or **`--preset local`** (free cloud models are slow under load) |
| Proprietary / NDA codebase | Use **`privacy: "local"`** (Ollama / LM Studio) — blocks cloud models & disables update checks |
