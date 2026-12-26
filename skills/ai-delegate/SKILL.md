---
name: ai-delegate
description: Delegate coding, refactoring, test writing, and broad codebase audits via AI-Delegator MCP (OpenCode CLI + Git Safety Gateway) to minimize orchestrator token spend. Use when offloading multi-file edits, test loops, or large repo exploration to a cheaper/faster worker model.
---

# Delegating Work via AI-Delegator (`ai-delegator`)

Use this workflow whenever a task is execution-heavy (many file reads, multi-file edits, test/lint loops, or large repo audits) so you stay the **architect + reviewer** while the worker CLI handles the token-heavy legwork behind the Git Safety Gateway.

## Step 1: Zero-Loss First & Readiness
- Wrap heavy external MCP servers (Blender, Postgres, GitHub, Playwright) with `node bin/install.mjs --wrap-mcp all` for **−70–85% context** with **0% quality loss**.
- Call `delegate_status` to check binary detection, active privacy profile (`free` / `private` / `local`), provider circuit-breakers, and model pool.

## Step 2: Delegate Safely
Call `delegate_task`:
- **`cwd`**: absolute project path (never filesystem root or home dir).
- **`task`**: goal, relevant paths/symbols, constraints, and verification expectations in **concise technical English** (reply to the user in their language; `worker_lang: "en"` is default).
- **`verify_cmd`**: exact test/build/QA command (e.g. `npm test`) — executed independently with automatic mini-RTK log compaction.
- **`quality`**: `"high"` on architecture/UI/3D tasks to block lite/lightning models; `"auto"` for quick utilities.
- **`timeout_sec`**: defaults to `150` (clamped safely to `<= 150s` to stay inside 180s MCP deadlines).
- **`read_only: true`**, **`allowed_paths`**, **`worktree: true`**, **`auto_rollback_on_fail: true`**, **`checklist: true`**, **`cross_check: 2`** as needed.

## Step 3: Review & Escalate Economically
1. Act on **Git Gateway Alerts** (`SYNTAX [HIGH]`, `UI [HIGH]`/`UI [MEDIUM]`, `RISK [HIGH]`, `COVERAGE GAP`, `QUALITY [WARN]`).
2. Review **Recommended Strong-Model Spot-Check** files (`delegate_diff`) before accepting.
3. If `AI_DELEGATOR_DISABLED`, `ESCALATE:`, `PROVIDER_CIRCUIT_OPEN`, or `ready_strong_models: none` appears, handle the task directly on the strong model instead of looping (users can toggle ON/OFF anytime via `ai-delegator on|off|toggle|status` or `delegate_status(enabled=true|false)`).
4. For frontend/UI builds, also load the `ai-delegate-ui` skill; for high-stakes reviews, use `ai-critic`.
