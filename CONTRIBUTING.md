# Contributing & Security Review Policy / Правила контрибьюции и проверки

🇬🇧 **English** | 🇷🇺 **[Русский ниже](#правила-контрибьюции-и-проверки-ru)**

---

## English (EN)

### Forks & Pull Requests
- You are welcome to **fork** this repository, experiment, and submit your improvements, bug fixes, or new worker backends via a **Pull Request (PR)**.
- Please keep PRs focused, clean, and accompanied by tests (`npm test` must pass with `0 fail`).

### Strict Manual Review by the Author (Prompt-Injection & Supply-Chain Safety)
Because AI-Delegator interacts directly with AI agents, MCP clients, rules (`AGENTS.md`, `SKILL.md`, `.mdc`), and local repositories:

- **ALL commits and Pull Requests from external contributors are reviewed and accepted personally by the project author.** No automated merging is permitted.
- **Every single line of every PR is manually audited for hidden instructions (prompt injections), obfuscated payloads, unauthorized rule/prompt changes, data exfiltration, or backdoors** — especially inside Markdown rules, templates, prompts, installer scripts, and MCP handlers.
- PRs containing hidden instructions, obfuscated code, unverified external network calls, or unexplained changes to security boundaries (`src/git-gate.mjs`, `src/privacy.mjs`, `src/updater.mjs`, `templates/`) will be **immediately rejected**.

### How to Submit a Pull Request
1. Fork the repository on GitHub.
2. Create a feature/fix branch from `main`.
3. Make your changes and add/update unit tests in `test/`.
4. Run `npm test` and confirm all tests pass.
5. Open a Pull Request clearly describing what changed and why.

---

## Правила контрибьюции и проверки (RU)

### Форки и Pull Request
- Вы можете свободно **форкать** этот репозиторий, вносить свои доработки, фиксы багов или поддержку новых воркеров и отправлять изменения через **Pull Request (PR)**.
- Пожалуйста, делайте PR понятными, компактными и с тестами (`npm test` должен проходить без ошибок).

### Обязательная ручная проверка автором (защита от скрытых инструкций)
Поскольку AI-Delegator работает напрямую с ИИ-агентами, MCP-клиентами, системными правилами (`AGENTS.md`, `SKILL.md`, `.mdc`) и локальными репозиториями:

- **ВСЕ коммиты и Pull Request от других пользователей принимает лично автор проекта.** Автоматический мерж отключён.
- **Каждая строка каждого коммита тщательно проверяется вручную на наличие скрытых инструкций (prompt injection), обфускации, несанкционированных правок правил/промптов, утечки данных и бэкдоров** — особенно в шаблонах, Markdown-файлах, скриптах установки и MCP-обработчиках.
- PR со скрытыми инструкциями, обфусцированным кодом, несогласованными сетевыми запросами или необоснованным ослаблением защит (`src/git-gate.mjs`, `src/privacy.mjs`, `src/updater.mjs`, `templates/`) будут **немедленно отклонены**.

### Как предложить правки
1. Сделайте **Fork** репозитория на GitHub.
2. Создайте ветку от `main` под свою задачу.
3. Внесите правки и добавьте тесты в `test/`.
4. Запустите `npm test` и убедитесь, что все тесты проходят.
5. Откройте **Pull Request** с понятным описанием изменений.
