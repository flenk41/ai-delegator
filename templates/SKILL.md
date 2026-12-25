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
- **`timeout_sec`**: defaults to `150` (safely inside 180s MCP client timeouts). Split massive tasks into focused chunks so workers finish cleanly without tripping client timeouts or holding write locks.
- **`quality`**: `"auto"` (default, warns on lite-model fallback) or `"high"` (blocks lite/lightning models so weak models never touch creative UI or complex architecture).
- **Break-Even Auto-Routing & Quality Parity**: handle tiny 1–10 line edits and small greenfield UI-first prototypes from scratch (`<8` files, no existing repo to explore) directly on the strong model; delegate existing codebases, backend/APIs, refactors, tests, audits, and heavy external MCPs. For larger full-stack apps, use **Hybrid Split** (delegate `src/` backend, REST API, and `test/` test suite via `delegate_task`, while the strong orchestrator authors or polishes the visual CSS/layout) and act on `UI [HIGH]`/`UI [MEDIUM]` (WCAG contrast, CSS `[hidden]` overrides, XSS, missing assets).
- **`standalone`**: enabled by default (`AI_DELEGATOR_STANDALONE=0` to opt out) so aborted/stalled runs cannot leave background daemon zombie writes. Check `ready_strong_models` in stall/exhaustion output before calling `delegate_status`.
- **`checklist: true`** (or a string[] of custom categories) to request a `COVERAGE:` block and emit `COVERAGE GAP` alerts for unread files/unreported categories.
- **`cross_check: 2`** (valid only with `read_only: true`) to run the same audit on distinct models and merge findings; pair with `checklist: true` for important audits (e.g. `cross_check: 2, checklist: true`).

## Step 3: Review & Iterate Economically
1. Inspect **Git Gateway Alerts** (sensitive files, deletions, scope violations, `GIT_HEAD_MOVED`, `COVERAGE GAP`, `QUALITY [WARN]`, `UI [HIGH]`) and **Independent Verification**.
2. On the **Recommended Strong-Model Spot-Check** list or any **COVERAGE GAP**, the orchestrator reviews the listed files directly (`delegate_diff` for changed ones) before accepting worker output.
3. Full worker summaries are always saved; use `delegate_report(report_id=..., offset=..., max_chars=..., grep=...)` instead of re-running the worker when you need untruncated detail.
4. Call `delegate_diff(cwd, paths=[...], mode="patch")` only on critical/flagged files.
5. Send targeted fixes via `delegate_continue(session_id=..., cwd=..., message=...)`, or surgically revert via `delegate_rollback(cwd, snapshot_id=...)`.
6. If `UPDATE_AVAILABLE` appears in tool output, briefly let the user know that a newer AI-Delegator release is on GitHub and offer to run the update command.
