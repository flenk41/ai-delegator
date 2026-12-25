# AI-Delegator v2.9.0 — Zero-Loss MCP-прокси + Headless Browser UI QA + Верификация критика + Git Safety Gateway

<p align="center">
  <img width="1024" height="1024" alt="752c609d-755d-49ab-a864-2f3a3fe356e9" src="https://github.com/user-attachments/assets/88d86679-19c2-4fa5-a32f-724c27ae193d" />
</p>

<p align="center">
  <a href="https://t.me/NETCORPS">My Telegram Channel: @NeT CORP</a>
</p>

<img width="1318" height="874" alt="image" src="https://github.com/user-attachments/assets/467a5314-1a29-4c54-bb1c-22b439e02fe3" />



🇷🇺 **Русский** | 🇬🇧 **[English](README.md)**

Универсальный **MCP-сервер + кросс-клиентский плагин** без внешних зависимостей (Node.js ESM), который позволяет сильной AI-модели оставаться **архитектором и ревьюером**, а тяжёлую работу (чтение десятков файлов, многофайловую реализацию, тесты, аудит) делегировать воркеру (**OpenCode CLI**) через **Hardened Git Safety Gateway**.

Работает в **Antigravity**, **Cursor**, **Claude Code**, **Claude Desktop**, **Windsurf**, **VS Code (Copilot)**, **Cline**, **Roo Code** и любом другом MCP-клиенте.

> **Реальные замеры `v2.6.2 → v2.9.0`:** **−38,1% свежих токенов оркестратора и на 30 с быстрее** на кодовых базах `100K / 500K / 1M` (**−56,8%** output, **−65,2%** с кэшем), **−54,7% всего и −25,9% свежих** на `250K` репозитории из 32 сервисов (`32/32` скрытый грейдер PASS), **−43,0% output и −29,6% свежих** на новом живом сайте с проверкой в реальном headless Edge через **`bin/ui-qa.mjs`** (`0` дефектов, паритет качества UI), и **−83,2% токенов контекста** на реальном **Blender MCP (`--proxy`)** при `+0,43 с` — подробные таблицы в **[BENCHMARKS.ru.md](BENCHMARKS.ru.md)** (🇬🇧 [BENCHMARKS.md](BENCHMARKS.md)).

---

## Реальные замеры (`v2.6.2 → v2.9.0` — Время vs Токены)

### 1. Живой сайт + встроенный Headless Browser UI-QA (`v2.9.0`, `0` дефектов, паритет UI)

![AI-Delegator v2.9.0 — Живой сайт + Headless UI-QA](assets/bench_v29_site_uiqa_ru.png)

### 2. Репозиторий на `250K` токенов (`v2.9.0`, `32/32` скрытый автогрейдер PASS)

![AI-Delegator v2.9.0 — Замер на 250K репозитории](assets/bench_v29_250k_ru.png)

### 3. Масштабирование: кодовые базы `100K → 500K → 1M` токенов (`6/6` скрытый грейдер PASS)

![AI-Delegator v2.6.2 — Замер масштабирования 100K, 500K и 1M токенов](assets/bench_scale_100k_500k_1m_ru.png)

### 4. Реальный MCP Blender (`--proxy`): 6-шаговая сессия (`−83,2%` контекста, `+0,43 с`)

![AI-Delegator v2.6.2 — Замер универсального прокси на Blender MCP](assets/bench_blender_mcp_ru.png)

### 5. Живая 3D-модель в Blender 5.3 (`v2.7.1`, Cycles RTX 3050 OPTIX, `80 spp`)

![AI-Delegator v2.7.1 — Замер на живой 3D-модели в Blender 5.3](assets/bench_blender_3d_model_ru.png)

### 6. Предыдущая серия живых сайтов (`v2.6.2`, `16/16` live-проверок PASS)

![AI-Delegator v2.6.2 — Замер на 2 живых сайтах](assets/bench_live_websites_ru.png)

---

## Установка за 1 сообщение вашему ИИ

Просто отправьте своему ИИ-агенту (Antigravity, Cursor, Windsurf, VS Code Copilot и др.):

> *«Установи плагин AI-Delegator из `https://github.com/<owner>/ai-delegator`, следуя инструкции в `INSTALL_FOR_AI.ru.md`.»*

Полная пошаговая инструкция для ИИ-агентов (установка + обновление): **[INSTALL_FOR_AI.ru.md](INSTALL_FOR_AI.ru.md)** (🇬🇧 [INSTALL_FOR_AI.md](INSTALL_FOR_AI.md)).

### Ручная установка (2 команды, `npm install` не нужен)

Требования: **Node.js >= 18** и установленный **OpenCode** (Desktop или CLI).

```bash
git clone https://github.com/<owner>/ai-delegator.git ~/.ai-delegator
node ~/.ai-delegator/bin/install.mjs --target all
```

*(Windows PowerShell: `git clone https://github.com/flenk41/ai-delegator.git "$env:USERPROFILE\.ai-delegator"; node "$env:USERPROFILE\.ai-delegator\bin\install.mjs" --target all`)*

### Открытые Agent Skills и Claude Code Marketplace (`v2.9.0`)

```bash
# Установка модульных скиллов (ai-delegate, ai-delegate-ui, ai-critic)
npx skills add flenk41/ai-delegator

# Или внутри Claude Code:
/plugin marketplace add flenk41/ai-delegator
```

После установки перезапустите клиент (в Antigravity включите **AI-Delegator** в Plugins Manager).

---

## Ключевые возможности

- **Сжатие токенов:** парсит JSONL-стрим воркера и возвращает оркестратору только `session_id`, счётчики инструментов, статистику токенов воркера, краткое резюме и `git diff --stat`.
- **Hardened Safety Gateway (`src/git-gate.mjs`):**
  - Git-native трекер (`git status --porcelain -z -uall` + `-c core.quotepath=false`) — без проблем с кириллицей, пробелами, `git mv`, коммитами воркера (`headMoved`) и пустыми `git init`-репозиториями (unborn HEAD).
  - Бинарно-безопасный хирургический **`delegate_rollback`** — сохраняет ваш staged-индекс и незакоммиченные правки, хранит большие pre-dirty файлы (>256 КБ, по умолчанию до 100 МБ, настраивается через `AI_DELEGATOR_MAX_BACKUP_MB`) в контент-адресуемом blob-хранилище с авто-GC, и работает **как в git-репозиториях, так и в обычных не-git папках** (трекер до **50 000 файлов**).
  - Независимая проверка **`verify_cmd`** (воркер не может её подделать; `verifyCmd` из недоверенного `.ai-delegator.json` заблокирован от RCE) + **`auto_rollback_on_fail`** (откатывает провальные, таймаутные и прерванные правки).
  - Fail-closed `allowed_paths`, `read_only`, `worktree`, алерты на чувствительные пути (`auth`/`billing`/`checkout`/`migrations`/`.env`/`package.json`/workflows), `large_deletions`, `GIT_HEAD_MOVED`, межпроцессный lockfile.
- **Авто-ротация моделей и Stall Watchdog (`src/rotation.mjs`, `src/opencode.mjs`):**
  - Общий межклиентский кэш cooldown (`priority` или `round-robin`), автоматический обход `429`/лимитов без ложных срабатываний на текст ответа.
  - **Живой Browser UI-QA, верификация критика и Agent Skills v2.9.0 (`bin/ui-qa.mjs`, `src/review.mjs`, `skills/`):**
    - **Headless Browser UI-QA без зависимостей (`bin/ui-qa.mjs` / `ai-delegator-ui-qa`):** управляет локальным Edge/Chrome по CDP через встроенный `WebSocket` в Node (0 npm-зависимостей) на Desktop (`1440×900`) и Mobile (`390×844`) — ловит ошибки консоли, неперехваченные JS-исключения, HTTP 4xx/5xx, горизонтальный overflow, реальный вычисленный контраст WCAG, баги CSS `[hidden]` в живом DOM и сохраняет `.qa-shots/qa_desktop.png` + `qa_mobile.png` для визуального контроля Арт-Директора. Подключается прямо в `verify_cmd`!
    - **Верификация доказательств в `cross_check` (`verifyFindingsEvidence`):** при мультимодельном ревью (`cross_check: 2..3`) автоматически сверяет все ссылки `path:line` с реальными файлами на диске, помечая находки `[verified]` или `[UNVERIFIED]` и выводя счётчик `evidence_verified: X/Y` — отсекая галлюцинации ревьюеров.
    - **Открытые Agent Skills (Progressive Disclosure):** разбивает инструкции на подгружаемые по требованию скиллы (`skills/ai-delegate`, `skills/ai-delegate-ui`, `skills/ai-critic`) + `.claude-plugin/{plugin,marketplace}.json` — тяжёлый UI-контракт грузится *только* на фронтенд-задачах, экономя фоновые токены на бэкенде.
  - **Top-Quality & Zero-Loss Engine v2.8 (`src/rotation.mjs`, `src/review.mjs`, `src/opencode.mjs`, `bin/install.mjs`):**
    - **Режим нулевой потери качества (`--wrap-mcp` / `--unwrap-mcp` + mini-RTK сжатие CLI):** одной командой оборачивает тяжёлые внешние stdio MCP-серверы (`node bin/install.mjs --wrap-mcp all`, например Blender, Postgres, GitHub) → **−70–85% контекста при 0% потери качества сильной модели**; `verify_cmd` автоматически вырезает шум прошедших тестов и CRLF-варнинги, сохраняя 100% ошибок и diff.
    - **Провайдерский Circuit-Breaker + защита от MCP-обрывов:** если 2 модели одного провайдера ушли в общую квоту (`Free usage limit reached` / `insufficient_quota`), срабатывает провайдерский circuit-breaker (`PROVIDER_CIRCUIT_OPEN`), и следующие вызовы мгновенно откатываются за **<0,05 с**; `timeout_sec` безопасно ограничивается (`<= 150 с`, `AI_DELEGATOR_MAX_MCP_TIMEOUT_SEC=0` для отключения), чтобы MCP-клиент не обрывал вызов с `context deadline exceeded`.
    - **Авто-проверка синтаксиса + умная эскалация:** автоматически проверяет `node --check` / `JSON.parse` / `py_compile` на изменённых `.js`/`.mjs`/`.cjs`/`.json`/`.py` даже без `verify_cmd`, чинит синтаксис/WCAG/XSS через `auto_fix_retries` и выдаёт `ESCALATE:`, если воркер застрял — чтобы сильная модель доделала точечно, не ходя по кругу.
    - **Пресеты качественных воркеров (`--preset free | budget-pro | local`):** уход от ненадёжных `*-free` квот в 1 флаг — `--preset budget-pro` настраивает быстрые дешёвые API-воркеры (DeepSeek / Qwen / Gemini Flash / Haiku, `privacy: "private"`), а `--preset local` — 100% локальные модели Ollama / LM Studio.
    - **Визуальный цикл Арт-Директора и Независимый Критик (`ai-critic` MCP-промпт):** закрепляет осмотр скриншота/рендера + 1–2 хирургические правки `delegate_continue` для UI/3D (подтверждённый **AAA-паритет 9,4/10** на Blender 5.3) и добавляет промпт `ai-critic` (`read_only: true, cross_check: 2, checklist: true`), поднимающий итоговое качество *выше* одной сильной модели.
  - **Quality Parity Engine v2.7 (`src/rotation.mjs`, `src/review.mjs`, `src/opencode.mjs`):**
    - **Тиры качества моделей (`quality: "auto" | "high"`):** сильные модели (`deepseek`, `mimo`, `big-pickle`, `nemotron-3.5-super`) всегда ранжируются строго выше lite/lightning-моделей. Параметр `quality: "high"` запрещает падать на слабые модели (`QUALITY_NO_ELIGIBLE_MODELS`), а в `"auto"` выводится предупреждение `QUALITY [WARN]`, если сработал lite-фоллбэк.
    - **Встроенный UI/WCAG Quality Gate (`detectUiQualityAlerts`, 0 зависимостей):** автоматически проверяет изменённые `.css`/`.html`/`.js`/`.jsx`/`.tsx` на **провалы контраста WCAG 2.1 (`< 3.0:1`)** (включая наследование `body`-цвета на тёмных карточках), **перекрытие HTML-атрибута `hidden` правилами CSS `display`**, неопределённые CSS-переменные, неэкранированный XSS в `innerHTML`, сырые enum-статусы на кнопках и битые пути ассетов — с автоматическим внутренним фиксом через `auto_fix_retries`.
  - **Детектор зависания 90 с + `--standalone` по умолчанию + авто-переключение:** `--standalone` включён по умолчанию (`AI_DELEGATOR_STANDALONE=0` для отключения), исключая «зомби-перезаписи» файлов от фонового демона OpenCode; если воркер молчит 90 секунд (`AI_DELEGATOR_STALL_TIMEOUT_SEC`, `0` — выкл.) и не изменил ни одного файла, плагин досрочно обрывает зависший запрос, отправляет модель в cooldown (`4m`, `AI_DELEGATOR_TIMEOUT_COOLDOWN_SEC`), переключается на следующую здоровую модель и сразу выводит `ready_strong_models`.
- **Приватность и runtime-защита OpenCode (`src/privacy.mjs`, `src/opencode.mjs`):**
  - Строго монотонная и fail-closed приватность (`local > private > free`) с наследованием корневого `.ai-delegator.json` в монорепозиториях.
  - Автоматическая инъекция `OPENCODE_CONFIG_CONTENT` при каждом запуске + безопасный мерж в `~/.config/opencode/opencode.json` (запрет чтения `.env`/ключей/`credentials.json`, запрет `git push`/`git reset --hard`/`rm -rf /`, а при `read_only: true` — запрет `edit`/`write`/`patch` на уровне движка OpenCode).
- **Проверка обновлений на GitHub (`src/updater.mjs`):**
  - Неблокирующая проверка новых версий на GitHub (автоопределение `origin` после `git clone` или `AI_DELEGATOR_GITHUB_REPO`, кэш 12 часов).
  - Когда выходит новая версия, в `delegate_status` / `delegate_task` появляется `UPDATE_AVAILABLE`, и ИИ вежливо предупреждает пользователя и предлагает обновиться.
  - Никогда не скачивает и не запускает код автоматически; полностью отключается в `privacy: "local"` или при `AI_DELEGATOR_NO_UPDATE_CHECK=1`.
- **Anti-Miss Review v2.6 (`src/review.mjs`, `src/reports.mjs`):**
  - **Полное сохранение отчётов (всегда включено):** нетронутые (без обрезки) резюме воркера сохраняются в `<state dir>/reports/<report_id>.md` (хранятся 50 последних). В компактном выводе показывается `report_id`; при обрезке выводится подсказка `delegate_report(report_id="...")`.
  - **Подсказки spot-check для сильной модели (всегда включено):** сканирует изменённые файлы кода (исключая статику `.css`/`.html`/`.md`/`.svg`, чтобы не провоцировать ложную перечитку верстки) на категории money/auth/crypto/exec/fs/sql и рекомендует топ-5 файлов для прямой проверки.
  - **Чек-лист покрытия (опционально `checklist: true` или свой `string[]`):** просит воркера вернуть блок `COVERAGE:` (`FILES_READ` + `CATEGORY <name>: CHECKED - ...`) и выдаёт алерты `COVERAGE GAP` для непрочитанных файлов или непроверенных категорий.
  - **Параллельная кросс-проверка несколькими моделями (опционально `cross_check: 2..3`, только при `read_only: true`):** запускает аудит **параллельно** (`Promise.allSettled`) на разных моделях, объединяет находки с тегами `[k/N]` и `[only <model>] (needs review)`, сохраняет объединённый отчёт и суммирует токены воркеров. Для важных аудитов используйте вместе с `checklist: true`.
  - **Англоязычный воркер для экономии токенов (`worker_lang: "en"`, включено по умолчанию):** оркестратор общается с пользователем на русском (или любом языке пользователя), но передаёт `task`/`message` воркеру на сжатом техническом английском, а воркер думает и возвращает резюме строго на сжатом английском (не меняя язык UI-строк, доков и комментариев внутри файлов кода). 0 мс задержки, 0 внешних API, полная совместимость с `privacy: "local"` (отключается через `worker_lang: "auto"` или `AI_DELEGATOR_WORKER_LANG=auto`).
  - **Иерархическое сжатие + минификация схем + экономия ходов:** вырезает промежуточную болтовню OpenCode из L1-резюме (`2500` симв., полный текст всегда в `reports/<report_id>.md`); сжимает схемы `tools/list` ~на 40% (`AI_DELEGATOR_TOOLSET=minimal` оставляет 3 инструмента); печатает 3 строки хвоста `verify_cmd` при `PASS`, инлайнит малые `RISK [HIGH]` патчи (`<= 2000` симв.), возвращает содержимое untracked-файлов в `delegate_diff`, делает 1 внутреннюю попытку авто-починки `auto_fix_retries` при падении `verify_cmd`, отключает по умолчанию сторонний инструмент `skill` у OpenCode (`AI_DELEGATOR_ALLOW_WORKER_SKILLS=1` для включения) и ведёт персистентную телеметрию экономии `stats.json` в `delegate_status`.
  - **Универсальный MCP Token Proxy (`--proxy`):** оборачивает *любой* сторонний stdio MCP-сервер (`node bin/ai-delegator.mjs --proxy -- <cmd> [args...]`, например Blender, Sculta, Chrome DevTools) — безопасно минифицирует схемы `tools/list` (**−40,3%** на реальном Blender MCP), фильтрует лишние инструменты (`--allow`/`--deny`), пропускает картинки 1-в-1 и сжимает длинные текстовые ответы (**−84,0%** на справке Blender) по схеме **head + tail** (сохраняя traceback!) с полным сохранением на диск для `proxy_read_output(report_id, grep)`.
  - **Безопасный проброс MCP в воркер OpenCode (`mcp_servers`):** доверенные MCP-серверы описываются только в пользовательском `<state dir>/mcp-servers.json` (или `AI_DELEGATOR_MCP_SERVERS`), в `.ai-delegator.json` проекта можно указать только белый список имён `allowedMcpServers`, а в `delegate_task` передать `mcp_servers: ["blender"]` — воркер сам прогонит тяжёлые циклы отладки в Blender/MCP за \$0. Команды `mcpServers` из недоверенных репо-конфигов строго игнорируются (защита от RCE), а удалённые MCP блокируются при `privacy: "local"`.

---

## MCP-инструменты

| Инструмент | Назначение |
| :--- | :--- |
| `delegate_task` | Делегировать разработку, рефакторинг, тесты или аудит через Safety Gateway |
| `delegate_continue` | Продолжить сессию воркера по `session_id` для точечных правок |
| `delegate_diff` | Получить экономный `git diff` (`stat`, `patch`, `untracked`) по выбранным файлам |
| `delegate_rollback` | Хирургический откат к снапшоту (git и не-git папки, бинарно-безопасный) |
| `delegate_models` | Список доступных моделей воркера с фильтром |
| `delegate_status` | Статус бэкенда, приватности, пула моделей, cooldown и обновлений на GitHub (`check_updates: true`) |
| `delegate_report` | Чтение сохранённого полного отчёта по `report_id` (`offset`, `max_chars` 500–20000, опциональный `grep` без учёта регистра) |

### Опции Anti-Miss для `delegate_task`
- **`checklist`** (`boolean | string[]`, по умолчанию `false`): `true` — категории по умолчанию (`injection`, `auth-session`, `crypto-secrets`, `money-arithmetic`, `concurrency-async`, `authorization-idor`, `input-validation-redos`, `error-handling-info-leak`, `file-path-traversal`, `business-logic`); можно передать свой `string[]`. Добавляет в промпт воркера требования покрытия и выдаёт `coverage` + алерты `COVERAGE GAP`.
- **`cross_check`** (`integer` 1–3, по умолчанию `1` = выкл): допустимо только с `read_only: true`. `cross_check: 2` или `3` запускает тот же аудит на разных подходящих моделях (с учётом privacy/cooldown/ротации) и возвращает секцию `### Cross-Check (N models)` + сохранённый объединённый отчёт. Для важных аудитов используйте `cross_check: 2` вместе с `checklist: true`.

---

## Пример `.ai-delegator.json` (настройки на уровне проекта)

```json
{
  "privacy": "local",
  "gitGate": "snapshot",
  "allowedPaths": ["src/", "test/"],
  "models": ["ollama/qwen2.5-coder:14b"]
}
```

## Контрибьюция, форки и проверка безопасности

- **Форки и Pull Request приветствуются!** Вы можете форкать этот репозиторий, вносить свои доработки и отправлять их через **Pull Request**.
- **Строгая ручная проверка автором:** **ВСЕ коммиты и Pull Request от других пользователей принимает лично автор проекта и тщательно проверяет каждую строку на наличие скрытых инструкций (prompt injection), обфускации, несанкционированных правок правил и бэкдоров.**
- Подробные правила: **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Тесты и бенчмарки

```bash
npm test
```

Подробные замеры и графики: **[BENCHMARKS.ru.md](BENCHMARKS.ru.md)** (🇬🇧 [BENCHMARKS.md](BENCHMARKS.md)).

## Лицензия

**Modified MIT License (No Anthropic)** — свободное использование, модификация, форки и распространение на условиях MIT **для всех, кроме Anthropic, PBC и её аффилированных структур**. Полный текст в **[LICENSE](LICENSE)**.
