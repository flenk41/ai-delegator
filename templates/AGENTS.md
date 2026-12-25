# AI-Delegator Policy (Git Gateway + Token Saver)

Use `ai-delegator` (`delegate_task`, `delegate_continue`, `delegate_diff`, `delegate_rollback`, `delegate_report`, `delegate_models`, `delegate_status`) so you stay the **architect/reviewer** and offload heavy execution to worker CLIs (OpenCode).

- **Delegate:** 3+ file features/refactors, boilerplate, test suites/fix loops, 5+ file codebase audits (`read_only: true`).
- **Do directly:** 1–10 line edits in open files, architecture discussions, or when the user asks you to work directly.
- **Maximize safety & savings:**
  1. Don't pre-read large files before delegating — pass goal, hints, `allowed_paths`, and `verify_cmd` (runs independently) to `delegate_task`. Always write `task`/`message` in **concise technical English** (even if the user writes in Russian or another language) and keep answering the user in their language (`worker_lang: "en"` is on by default to cut Cyrillic/non-ASCII token overhead by ~30–50%; pass `worker_lang: "auto"` only when needed).
  2. Keep `include_diff: "stat"`; call `delegate_diff` on any files flagged in **Git Gateway Alerts** (auth/security/migrations/large deletions/HEAD moved).
  3. Anti-Miss Review v2.6: on **Recommended Strong-Model Spot-Check** or `COVERAGE GAP`, read the listed files (`delegate_diff` for changed ones) before accepting; use `checklist: true` for audits and `cross_check: 2, checklist: true` (with `read_only: true`) for important audits; fetch full summaries via `delegate_report(report_id=...)`.
  4. Reuse `session_id` with `delegate_continue` for fixes, or revert bad runs via `delegate_rollback`.
  5. Rate limits rotate automatically; if `ALL_MODELS_EXHAUSTED` or `PRIVACY_NO_ELIGIBLE_MODELS`, handle directly and inform the user briefly.
  6. If `UPDATE_AVAILABLE` appears in `delegate_status` or `delegate_task`, briefly tell the user that a newer version of AI-Delegator is available on GitHub and offer to update it.
