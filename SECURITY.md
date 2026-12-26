# Security Policy / Политика безопасности

🇬🇧 **English** | 🇷🇺 **[Русский ниже](#политика-безопасности-ru)**

## Supported Versions

Only the latest minor release receives security fixes:

| Version | Supported |
| :--- | :---: |
| `2.9.x` | :white_check_mark: |
| `<= 2.8.x` | :x: |

## Reporting a Vulnerability

**Please do NOT open a public GitHub issue for security vulnerabilities.**

Report security issues privately using either channel:

1. **GitHub Private Vulnerability Reporting (Recommended):**
   [Report a vulnerability on GitHub](https://github.com/flenk41/ai-delegator/security/advisories/new)
2. **Telegram:**
   Reach out via [@NeT CORP (`https://t.me/NETCORPS`)](https://t.me/NETCORPS)

Please include:
- Affected version (`delegate_status` output or commit hash)
- Steps to reproduce or a minimal proof of concept
- Expected impact (e.g., command injection, path traversal, privacy bypass, prompt injection)

We aim to acknowledge reports within **48 hours** and provide a fix or mitigation plan as quickly as possible.

## Security Model & Safeguards

Because AI-Delegator bridges AI models, MCP servers, and local repositories, it enforces strict defense-in-depth:

- **Zero external runtime dependencies:** eliminates third-party npm supply-chain risk.
- **Hardened Git Safety Gateway (`src/git-gate.mjs`):** pre-run snapshots, surgical rollback, fail-closed `allowed_paths`, cross-repo rollback blocking, and untrusted `.ai-delegator.json` `verifyCmd` / `mcpServers` RCE blocking.
- **Monotonic fail-closed privacy (`src/privacy.mjs`):** `local > private > free`; in `local` mode all cloud models, remote MCPs, and GitHub update checks are strictly blocked.
- **No silent auto-updates:** `src/updater.mjs` only checks release metadata (never downloads or executes code automatically).
- **Strict manual PR review:** every external PR is audited line-by-line by the project author for prompt injections, obfuscation, and unauthorized rule edits (see [CONTRIBUTING.md](CONTRIBUTING.md)).

---

## Политика безопасности (RU)

### Поддерживаемые версии
Обновления безопасности выпускаются только для актуальной ветки **`2.9.x`**.

### Как сообщить об уязвимости
**Пожалуйста, НЕ публикуйте найденные уязвимости в открытых Issues.** Сообщите о проблеме приватно:

1. **Через GitHub Security Advisories (предпочтительно):**
   [Открыть приватный отчёт об уязвимости](https://github.com/flenk41/ai-delegator/security/advisories/new)
2. **Через Telegram:**
   [@NeT CORP (`https://t.me/NETCORPS`)](https://t.me/NETCORPS)

По возможности укажите версию `AI-Delegator`, ОС, шаги воспроизведения и ожидаемый риск (RCE, обход `allowed_paths` / приватности, prompt-инъекция и т. д.). Первичный ответ — в течение **48 часов**.
