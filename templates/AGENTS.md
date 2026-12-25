# AI-Delegator Policy (Git Gateway + Token Saver)

Use `ai-delegator` (`delegate_task`, `delegate_continue`, `delegate_diff`, `delegate_rollback`, `delegate_report`, `delegate_models`, `delegate_status`) so you stay the **architect/reviewer** and offload heavy execution to worker CLIs (OpenCode).

- **Delegate:** 3+ file features/refactors, backend/APIs, boilerplate, test suites/fix loops, 5+ file codebase audits (`read_only: true`).
- **Do directly (or Hybrid Split for greenfield UI):** 1–10 line edits in open files, architecture discussions, or **creative visual UI/CSS design** — on greenfield web apps, delegate `src/` backend + REST API + `test/` test suite via `delegate_task` (`$0`), while authoring or polishing the visual design system (`styles.css` / layout) on the strong model (or delegate with an explicit `:root` Design Token Contract + `quality: "high"` + visual check).
- **Maximize safety & savings:**
  1. Don't pre-read large files before delegating — pass goal, hints, `allowed_paths`, and `verify_cmd` (runs independently) to `delegate_task`. Always write `task`/`message` in **concise technical English** (even if the user writes in Russian or another language) and keep answering the user in their language (`worker_lang: "en"` is on by default to cut Cyrillic/non-ASCII token overhead by ~30–50%; pass `worker_lang: "auto"` only when needed).
  2. Keep `include_diff: "stat"`; call `delegate_diff` on any files flagged in **Git Gateway Alerts** (auth/security/migrations/large deletions/HEAD moved).
  3. Quality Parity & Anti-Miss Review v2.7: pass `quality: "high"` on UI/architecture tasks to block lite/lightning fallback models; act on any `UI [HIGH]` (WCAG contrast/XSS/broken assets), `QUALITY [WARN]` (lite-model fallback), **Recommended Strong-Model Spot-Check**, or `COVERAGE GAP` before accepting; use `checklist: true` and `cross_check: 2, checklist: true` (`read_only: true`) for important audits; fetch full summaries via `delegate_report(report_id=...)`.
  4. Reuse `session_id` with `delegate_continue` for fixes, or revert bad runs via `delegate_rollback`.
  5. Rate limits and 45s silent stalls rotate automatically; if `ALL_MODELS_EXHAUSTED`, `QUALITY_NO_ELIGIBLE_MODELS`, or `PRIVACY_NO_ELIGIBLE_MODELS`, handle directly and inform the user briefly.
  6. If `UPDATE_AVAILABLE` appears in `delegate_status` or `delegate_task`, briefly tell the user that a newer version of AI-Delegator is available on GitHub and offer to update it.
