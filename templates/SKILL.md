---
name: ai-delegate
description: Delegate coding, refactoring, test writing, and broad codebase audits via AI-Delegator MCP (OpenCode CLI + Git Safety Gateway) to minimize orchestrator token spend. Use when offloading multi-file edits, test loops, or large repo exploration to a cheaper/faster worker model.
---

# Delegating Work via AI-Delegator (`ai-delegator`)

Use this workflow whenever a task is execution-heavy (many file reads, multi-file edits, test/lint loops, or large repo audits) so you stay the **architect + reviewer** while the worker CLI handles the token-heavy legwork behind the Git Safety Gateway.

## Step 1: Check Readiness
- Call `delegate_status` to check binary detection, active privacy profile (`free` / `private` / `local`), and model rotation pool/cooldowns.
- Call `delegate_models(filter=...)` to inspect available worker models.

## Step 2: Delegate Safely
Call `delegate_task`:
- **`cwd`**: absolute project path (never filesystem root or home dir).
- **`task`**: goal, relevant paths/symbols, constraints, and verification expectations. **Always formulate `task` / `message` in concise technical English** (translating non-English user requests on the fly) while continuing to reply to the user in their language — English uses ~1.5–2× fewer tokens than Cyrillic/non-ASCII.
- **`worker_lang`**: defaults to `"en"` (enforces terse English worker reasoning & summary without translating requested UI strings/docs in edited files; set `"auto"` or `AI_DELEGATOR_WORKER_LANG=auto` to disable).
- **`verify_cmd`**: exact test/build command (e.g. `npm test`) — executed independently after the worker finishes.
- **`read_only: true`** for codebase audits; **`allowed_paths`** to restrict edit scope; **`worktree: true`** for isolated experimental branches; **`auto_rollback_on_fail: true`** to auto-revert failed/timed-out edits.
- **`include_diff`**: keep `"stat"` (default) to save tokens.
- **`timeout_sec`**: defaults to `150` (clamped safely to `<= 150s` by default so MCP clients with 180s deadlines never drop calls with `context deadline exceeded`; set `AI_DELEGATOR_MAX_MCP_TIMEOUT_SEC=0` to disable). Split massive tasks into focused chunks.
- **`quality`**: `"auto"` (default, warns on lite-model fallback) or `"high"` (blocks lite/lightning models so weak models never touch creative UI, 3D, or complex architecture).
- **Zero-Loss Mode & Worker Presets**: wrap heavy external MCP servers (`node bin/install.mjs --wrap-mcp all`) for −70–85% context reduction with 0% quality loss; use `--preset budget-pro` (DeepSeek/Qwen/Flash APIs) or `--preset local` (Ollama/LM Studio) for high-reliability workers without free-tier quota limits.
- **Break-Even Auto-Routing & Visual Art-Director Loop**: handle tiny 1–10 line edits and small greenfield UI prototypes (`<8` files) directly; delegate existing codebases, backend/APIs, refactors, tests, audits, and modular 3D/code generation. For UI/3D delegation, always inspect a fast screenshot/render visually on the strong model and send 1–2 targeted `delegate_continue` polish rounds.
- **Independent Critic Mode (`ai-critic`)**: after the strong model writes critical code or UI, call `delegate_task(read_only: true, cross_check: 2, checklist: true, quality: "high")` to hunt bugs & security edge cases independently — pushing final quality *above* a single strong model.
- **Automatic Syntax Gate, Provider Circuit-Breaker & Escalation**: changed `.js`/`.mjs`/`.cjs`/`.json`/`.py` files are automatically syntax-checked (`SYNTAX [HIGH]` auto-retried); if `PROVIDER_CIRCUIT_OPEN`, `ready_strong_models: none`, or `ESCALATE:` appears, immediately finish directly on the strong model.
- **`standalone`**: enabled by default (`AI_DELEGATOR_STANDALONE=0` to opt out) so aborted/stalled runs cannot leave background daemon zombie writes.
- **`checklist: true`** (or a string[] of custom categories) to request a `COVERAGE:` block and emit `COVERAGE GAP` alerts for unread files/unreported categories.
- **`cross_check: 2`** (valid only with `read_only: true`) to run the same audit on distinct models and merge findings; pair with `checklist: true` for important audits (e.g. `cross_check: 2, checklist: true`).

## Step 3: Review & Iterate Economically
1. Inspect **Git Gateway Alerts** (sensitive files, deletions, scope violations, `GIT_HEAD_MOVED`, `COVERAGE GAP`, `QUALITY [WARN]`, `UI [HIGH]`) and **Independent Verification**.
2. On the **Recommended Strong-Model Spot-Check** list or any **COVERAGE GAP**, the orchestrator reviews the listed files directly (`delegate_diff` for changed ones) before accepting worker output.
3. Full worker summaries are always saved; use `delegate_report(report_id=..., offset=..., max_chars=..., grep=...)` instead of re-running the worker when you need untruncated detail.
4. Call `delegate_diff(cwd, paths=[...], mode="patch")` only on critical/flagged files.
5. Send targeted fixes via `delegate_continue(session_id=..., cwd=..., message=...)`, or surgically revert via `delegate_rollback(cwd, snapshot_id=...)`.
6. If `UPDATE_AVAILABLE` appears in tool output, briefly let the user know that a newer AI-Delegator release is on GitHub and offer to run the update command.
