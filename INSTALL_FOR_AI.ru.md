# Инструкция по установке и обновлению AI-Delegator для ИИ-агентов

🇷🇺 **Русский** | 🇬🇧 **[English](INSTALL_FOR_AI.md)**

Этот файл предназначен для **ИИ-агентов** (Antigravity, Cursor, Windsurf, Cline, VS Code Copilot и др.) и для пользователей, которые хотят установить или обновить **AI-Delegator** одним сообщением своему ИИ.

---

## Для пользователя: просто скопируй и отправь своему ИИ

> **Установка:**
> «Установи плагин AI-Delegator из репозитория `https://github.com/flenk41/ai-delegator`, следуя инструкции в `INSTALL_FOR_AI.ru.md`.»

> **Обновление (когда ИИ сообщил об `UPDATE_AVAILABLE`):**
> «Обнови плагин AI-Delegator до последней версии с GitHub по инструкции из `INSTALL_FOR_AI.ru.md`.»

---

## Инструкция для ИИ-агента (выполняй строго по шагам)

### Шаг 1. Проверь окружение
Выполни проверку версии Node.js (нужен **Node.js >= 18**) и наличие **OpenCode CLI**:
```bash
node -v
```
- Если `node` не установлен или версия `< 18`, остановись и попроси пользователя установить Node.js 18+ (https://nodejs.org/).
- Установщик `bin/install.mjs` автоматически находит `opencode` / `opencode-cli` в `PATH` и стандартных папках OpenCode Desktop. Если OpenCode не найден, предупреди пользователя, что для работы воркера нужно установить OpenCode (https://opencode.ai/).

### Шаг 2. Клонируй репозиторий в ПОСТОЯННУЮ директорию
**ВАЖНО:** Не клонируй в `/tmp` или временную папку — MCP-конфиги клиентов будут ссылаться на `bin/ai-delegator.mjs` внутри этой директории!

- **macOS / Linux:**
  ```bash
  git clone https://github.com/flenk41/ai-delegator.git "$HOME/.ai-delegator"
  ```
- **Windows (PowerShell):**
  ```powershell
  git clone https://github.com/flenk41/ai-delegator.git "$env:USERPROFILE\.ai-delegator"
  ```

*(Если директория уже существует и это git-репозиторий AI-Delegator, перейди сразу к разделу «Обновление» ниже.)*

### Шаг 3. Запусти кросс-клиентский установщик
Внешние зависимости не требуются — `npm install` не нужен:

```bash
node "$HOME/.ai-delegator/bin/install.mjs" --target all
```
*(Windows PowerShell: `node "$env:USERPROFILE\.ai-delegator\bin\install.mjs" --target all`)*

Полезные флаги установщика (используй, если пользователь попросил конкретную настройку):
- `--target <list>` — выбрать нужные клиенты: `antigravity`, `cursor`, `claude-code`, `claude-desktop`, `opencode-permissions`, `portable`, `all` (по умолчанию `all`).
- `--preset <free|budget-pro|local>` — готовый пресет воркеров (`budget-pro` для быстрых недорогих API-моделей, `local` для 100% локальных Ollama/LM Studio, `free` для бесплатного пула по умолчанию).
- `--wrap-mcp <all|server1,server2>` / `--unwrap-mcp <all|server1>` — обернуть (или развернуть обратно) тяжёлые внешние stdio MCP-серверы (Blender, БД, GitHub) через Zero-Loss токен-прокси (−70–85% контекста).
- `--privacy <free|private|local>` — профиль приватности (`local` ограничивает пул только Ollama/LM Studio и отключает проверку обновлений).
- `--rotation-strategy <priority|round-robin>` — стратегия ротации моделей.
- `--opencode-bin <path>` — явный путь к бинарнику `opencode` / `opencode-cli`.
- `--no-opencode-permissions` — не добавлять правила защиты `.env` в `~/.config/opencode/opencode.json`.
- `--no-claude-md` — не добавлять блок правил в `~/.claude/CLAUDE.md`.
- `--dry-run` — показать действия без записи файлов.

> **Что делает установщик:**
> - **Antigravity:** создаёт плагин в `~/.gemini/config/plugins/ai-delegator/`. Никогда не редактируй `~/.gemini/config/config.json` вручную!
> - **Cursor:** аккуратно добавляет `ai-delegator` в `~/.cursor/mcp.json` (сохраняя остальные серверы) и правило `~/.cursor/rules/ai-delegator.mdc`.
> - **Claude Code / Claude Desktop:** безопасно добавляет `ai-delegator` в их MCP-конфиги.
> - **OpenCode:** идемпотентно мержит deny-правила для `.env`/ключей/`git push` в `~/.config/opencode/opencode.json` (сохраняя существующие настройки и плагины пользователя).
> - **Portable:** генерирует готовые конфиги для VS Code Copilot, Windsurf, Cline и проектных шаблонов в `generated-configs/`.

### Шаг 4. Прогони автотесты для проверки
```bash
cd "$HOME/.ai-delegator" && npm test
```
Убедись, что все тесты прошли (`fail 0`).

### Шаг 5. Сообщи пользователю о завершении
1. Скажи, какие клиенты настроены и найден ли `opencode`.
2. Попроси пользователя **перезапустить MCP-клиент** (в Antigravity: открыть Plugins Manager и включить **AI-Delegator**).
3. Предложи проверить работу вызовом `delegate_status`.

---

## Как обновить AI-Delegator (когда сработало `UPDATE_AVAILABLE`)

В AI-Delegator v2.5+ встроена неблокирующая проверка обновлений на GitHub (кэш 12 часов; автоматически отключена при `privacy: "local"` или `AI_DELEGATOR_NO_UPDATE_CHECK=1`).
Когда в выводе `delegate_status` или `delegate_task` появляется `UPDATE_AVAILABLE`:

1. **Никогда не обновляй плагин молча без согласия пользователя.** Сообщи ему текущую и новую версию (со ссылкой на релиз) и спроси, обновить ли сейчас.
2. После подтверждения пользователя выполни в папке установки (`<INSTALL_DIR>`, указан в сообщении `UPDATE_AVAILABLE`):
   ```bash
   git -C "<INSTALL_DIR>" pull --ff-only
   node "<INSTALL_DIR>/bin/install.mjs" --target all
   npm --prefix "<INSTALL_DIR>" test
   ```
3. Попроси пользователя перезапустить клиент (или в Antigravity выключить и снова включить плагин **AI-Delegator**), чтобы подхватить новую версию MCP-сервера.
