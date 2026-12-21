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
- **`task`**: goal, relevant paths/symbols, constraints, and verification expectations.
- **`verify_cmd`**: exact test/build command (e.g. `npm test`) — executed independently after the worker finishes.
- **`read_only: true`** for codebase audits; **`allowed_paths`** to restrict edit scope; **`worktree: true`** for isolated experimental branches; **`auto_rollback_on_fail: true`** to auto-revert failed/timed-out edits.
- **`include_diff`**: keep `"stat"` (default) to save tokens.

## Step 3: Review & Iterate Economically
1. Inspect **Git Gateway Alerts** (sensitive files, deletions, scope violations, `GIT_HEAD_MOVED`) and **Independent Verification**.
2. Call `delegate_diff(cwd, paths=[...], mode="patch")` only on critical/flagged files.
3. Send targeted fixes via `delegate_continue(session_id=..., cwd=..., message=...)`, or surgically revert via `delegate_rollback(cwd, snapshot_id=...)`.
4. If `UPDATE_AVAILABLE` appears in tool output, briefly let the user know that a newer AI-Delegator release is on GitHub and offer to run the update command.
