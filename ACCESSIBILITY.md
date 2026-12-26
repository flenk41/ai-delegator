# Accessibility Statement / Заявление о доступности

🇬🇧 **English** | 🇷🇺 **[Русский ниже](#заявление-о-доступности-ru)**

## Our Commitment

**AI-Delegator** aims to be accessible both as a developer tool and in the web interfaces it helps build and audit.

## Accessibility in AI-Delegator

- **Plain-text, screen-reader-friendly CLI & MCP output:** all CLI installers (`bin/install.mjs`), MCP tool responses (`bin/ai-delegator.mjs`), and QA reports (`bin/ui-qa.mjs`) emit structured plain text / Markdown without relying solely on color or cursor animation.
- **Built-in WCAG 2.1 UI verification (`bin/ui-qa.mjs` & `src/review.mjs`):**
  - Automatically checks generated/edited web UIs for **WCAG 2.1 text contrast** (computed foreground/background ratios in a real headless browser and static CSS analysis).
  - Flags CSS rules that break native HTML `hidden` semantics, missing/broken images, horizontal overflow on mobile (`390×844`) and desktop (`1440×900`), and accessibility/craft issues via `skills/ai-delegate-ui/SKILL.md`.
- **Bilingual documentation:** key guides (`README`, `BENCHMARKS`, `INSTALL_FOR_AI`, `CONTRIBUTING`, `SECURITY`) are provided in both English and Russian with descriptive alt text on benchmark charts.

## Supported Environments

- **Operating Systems:** Windows, macOS, Linux
- **Runtime:** Node.js >= 18 (`Node.js >= 22` for zero-dependency built-in WebSocket CDP in `bin/ui-qa.mjs`)
- **Clients:** Antigravity, Cursor, Claude Code, Claude Desktop, Windsurf, VS Code (Copilot), Cline, Roo Code, and standard MCP stdio clients

## Known Limitations

- Visual screenshot inspection in the Art-Director loop (`qa_desktop.png` / `qa_mobile.png`) supplements — and does not replace — full manual keyboard and screen-reader testing (NVDA, VoiceOver, JAWS) of web applications you build.

## Reporting Accessibility Barriers

If you encounter any accessibility barrier in AI-Delegator's CLI, documentation, or generated configs, please let us know:

- **GitHub Issues:** [Open an issue on `flenk41/ai-delegator`](https://github.com/flenk41/ai-delegator/issues)
- **Telegram:** [@NeT CORP (`https://t.me/NETCORPS`)](https://t.me/NETCORPS)

---

## Заявление о доступности (RU)

- **Дружелюбность к скринридерам:** все CLI-утилиты (`bin/install.mjs`, `bin/ui-qa.mjs`) и ответы MCP-сервера выводят структурированный обычный текст / Markdown без критичной привязки только к цвету или анимациям.
- **Встроенный контроль доступности WCAG 2.1:** `bin/ui-qa.mjs` и статический UI-гейт автоматически проверяют контрастность текста (WCAG 2.1), корректность HTML-атрибута `hidden`, мобильную вёрстку (`390×844`) и битые изображения.
- **Сообщить о проблеме доступности:** через [GitHub Issues](https://github.com/flenk41/ai-delegator/issues) или Telegram-канал [@NeT CORP (`https://t.me/NETCORPS`)](https://t.me/NETCORPS).
