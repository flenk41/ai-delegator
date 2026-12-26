# AI-Delegator Policy (Git Gateway + Token Saver)

Use `ai-delegator` (`delegate_task`, `delegate_continue`, `delegate_diff`, `delegate_rollback`, `delegate_report`, `delegate_models`, `delegate_status`) so you stay the **architect/reviewer** and offload heavy execution to worker CLIs (OpenCode).

- **Zero-Loss First (0% quality drop):** wrap heavy external MCP servers (Blender, DB, GitHub, Playwright) with `--wrap-mcp` (`--proxy`, −70–85% context while keeping the strong model in control); `verify_cmd` automatically compacts noisy test/CLI logs.
- **Delegate:** existing codebases (3+ file features, refactors, bugfixes, 5+ file `read_only: true` audits), backend/APIs, boilerplate, test suites/fix loops, and modular 3D/code generation paired with verification.
- **Do directly (Break-Even Auto-Routing):** 1–10 line edits in open files, architecture discussions, and **small greenfield UI-first prototypes (<8 files, no existing repo)**. For larger full-stack apps use **Hybrid Split**; for critical code/UI authored by the strong model, run **Independent Critic Mode** (`read_only: true, cross_check: 2, checklist: true`) to raise quality *above* a single model.
- **Visual Art-Director Loop (UI & 3D):** when delegating frontend UI or 3D Blender scripts, build modularly with a fast preview/render, inspect the screenshot/render visually on the strong model, and run 1–2 surgical `delegate_continue` polish passes.
- **Maximize safety & savings:**
  1. Don't pre-read large files before delegating — pass concise technical English `task`/`message` (`worker_lang: "en"` default cuts non-ASCII overhead ~30–50%), `allowed_paths`, and `verify_cmd` (`timeout_sec <= 150`). Always reply to the user in their language.
  2. Keep `include_diff: "stat"`; call `delegate_diff` on any files flagged in **Git Gateway Alerts** (auth/security/migrations/large deletions/HEAD moved).
  3. Top-Quality Gate v2.8: pass `quality: "high"` on UI/architecture/3D tasks to block lite fallback models; act on `SYNTAX [HIGH]`, `UI [HIGH]`/`UI [MEDIUM]` (WCAG contrast, CSS `[hidden]`, XSS, broken assets), `QUALITY [WARN]`, **Recommended Strong-Model Spot-Check**, or `COVERAGE GAP`; fetch full logs via `delegate_report(report_id=...)`.
  4. Reuse `session_id` with `delegate_continue` for fixes, or revert via `delegate_rollback`. If `ESCALATE:` appears after auto-fix retry, finish the remaining targeted fix directly instead of looping.
  5. Rate limits and 90s silent stalls rotate automatically (`standalone` mode default prevents daemon zombie writes). If `PROVIDER_CIRCUIT_OPEN` or `ready_strong_models: none` appears, immediately handle directly instead of calling `delegate_status` (consider `--preset budget-pro` or `local` to avoid free-tier quota limits).
  6. If `AI_DELEGATOR_DISABLED` appears (user ran `ai-delegator off`), immediately handle tasks directly without delegating or retrying; users can toggle anytime via `ai-delegator on|off|toggle|status` or `delegate_status(enabled=true|false)`.
  7. If `UPDATE_AVAILABLE` appears in `delegate_status` or `delegate_task`, briefly tell the user that a newer version of AI-Delegator is available on GitHub and offer to update it.
