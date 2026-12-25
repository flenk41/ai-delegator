---
name: ai-critic
description: Independent Critic Mode for AI-Delegator — after the strong model writes critical code, security logic, or UI, run parallel read-only multi-model cross-check with path:line evidence verification to raise final quality above a single strong model.
---

# Independent Critic Mode (`ai-critic`)

Use this skill after authoring critical code, security-sensitive logic, financial math, or complex UI on the strong model to push final quality **above** what a single model catches alone.

## Workflow
1. Call `delegate_task` with:
   - `read_only: true`
   - `cross_check: 2` (runs 2 distinct worker models in parallel)
   - `checklist: true` (or custom security/logic categories)
   - `quality: "high"` (blocks lite models)
   - `task`: concisely ask both independent reviewers to hunt bugs, race conditions, security flaws, edge cases, and regressions, citing exact **`path:line`** evidence for every finding.
2. `AI-Delegator v2.9+` automatically verifies every cited `path:line` on disk (`[verified]` vs `[UNVERIFIED]`) and merges consensus findings (`[2/2]` vs `[only <model>]`).
3. Inspect `[2/2]` agreed findings, `[verified]` unique findings, and **Recommended Strong-Model Spot-Check** files directly before applying surgical fixes.
