---
name: ai-delegate-ui
description: UI Design Craft Contract and Visual Art-Director Loop for building web interfaces with AI-Delegator. Load ONLY for frontend, HTML/CSS/JS, dashboard, or interactive web UI tasks to enforce flagship layout, contrast, responsive geometry, and real headless browser QA (bin/ui-qa.mjs).
---

# AI-Delegator UI Design Craft & Visual Art-Director Loop

Load this skill whenever building or upgrading a web UI/dashboard with `AI-Delegator` so worker output matches flagship strong-model visual craft.

## 1. Break-Even Routing Rule
- **Small greenfield UI prototypes (`<8` files, no existing repo):** build directly on the strong model unless explicitly benchmarking delegation.
- **Full-stack apps / multi-file web projects:** use **Hybrid Split** (delegate `src/` backend + REST API + `test/` test suite via `delegate_task`, while specifying or authoring the visual design system) OR delegate with the full **UI Craft Contract** below + `quality: "high"` + real browser QA (`bin/ui-qa.mjs`).

## 2. Mandatory UI Craft Contract (Include in Worker Brief)
1. **Layout & First-Fold Ergonomics:** On desktop (`1440×900`), fit the primary hero/workspace and key stats cleanly above the fold using a balanced 2-column or Bento grid (no narrow single-column scroll wall). On mobile (`390×844`), stack cleanly with **0px horizontal overflow**.
2. **Design Token Palette (`:root` + Theme Switch):** Define explicit dark & light CSS custom properties (`--bg`, `--surface`, `--surface-2`, `--border`, `--text`, `--text-muted`, `--accent`, `--accent-on-solid`). Never inherit dark body text onto dark cards (minimum WCAG contrast `>= 4.5:1` for text, `>= 3.0:1` for large labels).
3. **Mandatory CSS Guardrails:**
   - Always declare `[hidden] { display: none !important; }` at top of stylesheet so SVG icons, modals, and conditional panels never double-render.
   - Always sanitize user input (`escapeHtml` / `textContent`, never raw `${item.title}` inside `innerHTML`).
   - Map all internal enum codes (`todo`, `in_progress`, `done`) to clean user-facing labels in the requested UI language.
4. **Interactive Craft:** Crisp hover/focus-visible states, smooth transitions, clean empty states, tabular numerals (`font-variant-numeric: tabular-nums`) on counters/timers, and zero external CDN crashes if offline.

## 3. Real Headless Browser QA in `verify_cmd` (`bin/ui-qa.mjs`)
Always run `ai-delegator`'s zero-dependency headless browser verifier in `verify_cmd`:
```bash
node <ai-delegator-dir>/bin/ui-qa.mjs --start "node src/server.mjs" --url http://127.0.0.1:3040 --out-dir .qa-shots
```
This automatically verifies on both `1440×900` and `390×844`:
- 0 console errors & 0 uncaught JS exceptions
- 0 HTTP 4xx/5xx failures
- 0 horizontal overflow
- Real computed WCAG contrast & live `[hidden]` DOM checks
- Captures `.qa-shots/qa_desktop.png` and `.qa-shots/qa_mobile.png`

## 4. Visual Art-Director Inspection (Non-Negotiable)
Inspect `.qa-shots/qa_desktop.png` and `.qa-shots/qa_mobile.png` using `read_file`. If spacing, hierarchy, alignment, contrast, or polish falls short of flagship quality, send **1–2 surgical `delegate_continue` polish passes** (or directly refine the final CSS lines) and re-inspect before shipping.
