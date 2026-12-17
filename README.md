# Kvasir для OpenCode Rune

Заметки, задачи, источники, граф и Canvas в одном плагине Rune. Всё хранится в обычном Obsidian Vault: Markdown-файлы, JSON-карточки задач и `board.json`. Поисковый индекс LanceDB можно пересобрать из файлов в любой момент.

Репозиторий: [CoderLivingDeath/opencode-kvasir](https://github.com/CoderLivingDeath/opencode-kvasir)

Плагин работает только с Vault. При переходе на 0.3 закрой Obsidian и отключи старый плагин. Сделай копию Vault, затем переименуй его папку в `Kvasir` внутри `Documents` или задай путь к существующему Vault в Settings → Kvasir → Storage. Проверь папку задач, повторно настрой OpenRouter при необходимости и выполни Sync.

## Установка

Для работы с Vault нужен Bun. Скачай `opencode-kvasir-0.3.0.tgz` из [релиза GitHub](https://github.com/CoderLivingDeath/opencode-kvasir/releases/tag/v0.3.0) и запусти из папки загрузки (Node.js 18+):

```powershell
npx --package=./opencode-kvasir-0.3.0.tgz opencode-kvasir
```

Установщик копирует плагин и сайдкар. При обновлении он сохраняет резервную копию установленного плагина с тем же ID.

Для Windows также доступна установка последнего релиза через PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/CoderLivingDeath/opencode-kvasir/master/install.ps1 | iex"
```

Перезапусти Rune и включи **Kvasir** в Settings → Extensions → Plugins.

### Серверная часть OpenCode

Пакет также содержит серверный плагин OpenCode (`server/index.mjs`): инструменты `kvasir.*` работают в серверных сессиях без окна Rune. Распакуй исходники релиза в отдельную папку и укажи её в `opencode.json`:

```json
{
  "plugins": ["C:/repos/opencode-kvasir"]
}
```

Vault по умолчанию — `~/Documents/Kvasir`; переопределяется переменной `NOTES_VAULT` или опцией `{ "package": "opencode-kvasir", "options": { "vaultPath": "D:/Notes" } }`.

## Что внутри

- **Notes** — дерево папок, редактор Markdown, свойства, источники.
- **Sources** — файлы и URL с описаниями и ручной индексацией.
- **Board** — Kanban, Table, Calendar и Roadmap из задач текущей области.
- **Canvas** — фигуры, стикеры, стрелки, Mind Flow, слои и встроенный Kanban.
- **Graph** — связи из wiki-ссылок и Markdown-ссылок.
- **DB** — состояние LanceDB и переиндексация.

Кнопка с чашей в верхней панели открывает и закрывает Kvasir. Команды: **Kvasir: Open**, **Kvasir: Screenshot window**, `/kvasir`, `/screenshot`.

## Canvas

- `S` — фигуры, `A` — стрелка, `N` — стикер, `T` — текст, `P` — перо.
- `V` — курсор, `H` — рука, `F` — вписать всё, `Ctrl+Z` — отмена.
- Двойной клик по объекту или линии — редактирование текста.
- Тяни за маркеры для размера, за круг — для поворота.
- Alt + перетаскивание — копия, Shift — несколько объектов, ПКМ — меню.
- У стрелки можно менять маршрут, наконечники, толщину, пунктир и цвет.
- Тяни любой участок стрелки, чтобы добавить вершину. Двойной клик по вершине убирает её.
- Подпись можно тащить вдоль линии; она останется на том же месте маршрута.
- «Вставить фигуру» разрывает стрелку на две и вставляет фигуру между ними.
- Kanban на холсте — это тот же Kanban, без отдельной копии задач.

## Навыки агента

Скопируй папки из `skills/` в `~/.config/opencode/skills/`. В OpenCode появятся четыре навыка:

- `opencode-kvasir-notes` — заметки, папки и привязка источников.
- `opencode-kvasir-board` — задачи, поля, колонки и Canvas.
- `opencode-kvasir-db` — проверка индекса и индексация источников.
- `opencode-kvasir-search` — поиск по тексту и смыслу, проверка найденных фактов.

## Инструменты агента

В Rune — `kvasir_list`, `kvasir_get` и другие `kvasir_*`. В терминале — `kvasir.list`, `kvasir.get` и другие команды `kvasir`. Привязки проектов общие для обоих клиентов на этом компьютере.

| Группа | Что делает |
| --- | --- |
| `kvasir_list`, `kvasir_get` | Список и полный Markdown заметки. |
| `kvasir_create`, `kvasir_update`, `kvasir_append`, `kvasir_remove` | Создание, правка, дополнение и удаление. |
| `kvasir_move`, `kvasir_set_property` | Колонка Kanban и свойства задачи. |
| `kvasir_folders*`, `kvasir_columns*`, `kvasir_fields*` | Папки, колонки и поля. |
| `kvasir_sources`, `kvasir_add_source`, `kvasir_read_source`, `kvasir_source_update`, `kvasir_remove_source` | Источники URL и файлов. |
| `kvasir_source_index*` | Ручные фрагменты источника. |
| `kvasir_semantic_search`, `kvasir_index_status`, `kvasir_reindex` | Поиск и индекс LanceDB. |
| `kvasir_canvas_get`, `kvasir_canvas_text`, `kvasir_canvas_links` | Чтение объектов, текста и связей Canvas. |
| `kvasir_canvas_edit` | Пакет `create` / `update` / `remove` с проверкой `expected_revision`. |
| `kvasir_screenshot` | PNG окна Rune в `%TEMP%\opencode\Rune`. |

Действия агента подсвечиваются на 8 секунд. Изменение Canvas отменяется через `Ctrl+Z`.

## Vault

```text
<Vault>/
  Global/
  Projects/<project>/
  Attachments/
  .rune-vault/          служебные данные и корзина
  .rune/                если задачи лежат внутри Vault
    board.json
    tasks/<task-id>.json
```

- Заголовок заметки — имя `.md` без расширения.
- Задачи и заметки живут отдельно; связь хранится в JSON-карточке.
- Колонки, поля и холсты лежат в `board.json`.
- `.obsidian`, `.rune`, `.rune-vault` и корзина в дерево не попадают.
- Внешние правки из Obsidian подхватываются при сканировании.
- Перед записью проверяется хеш файла; при конфликте ничего не затирается молча.

## Эмбеддинги

В **Settings → Kvasir → Embeddings** по умолчанию выбран **Local** (EmbeddingGemma 300M).
Для **OpenRouter** используется только `qwen/qwen3-embedding-8b`. Нажми **Enter API key…**, введи API-ключ и нажми **Apply changes**. Rune проверит ключ на тестовой строке и сохранит его в системном хранилище секретов.

OpenRouter получает текст заметок и задач, индексируемые фрагменты источников и поисковые запросы. Запросы могут быть платными. Индексы обеих моделей хранятся отдельно на этом компьютере. Чтобы вернуться к локальной модели, выбери **Local** и примени изменения.

В **DB** выбери проект или Global. **Sync** обновляет изменённые записи, **Verify** сверяет индекс v2 с Vault, **Rebuild** пересобирает его с повторным использованием векторов, **Regenerate** вычисляет все векторы заново. Для перехода с v1 на v2 подтверди создание отдельного индекса. После редактирования запускай **Sync** вручную.

В YAML-свойствах заметки `index: false` исключает её из индексации, а `sensitive: true` или `embedding: local` исключают её из облачной индексации. Для локального поиска по таким заметкам выбери Local и запусти Sync.

Серверный плагин в терминале настраивается отдельно: `KVASIR_EMBED_PROVIDER=openrouter` и `OPENROUTER_API_KEY` в окружении сервера. Без явного выбора провайдера поиск локальный.

## Сайдкар

Сайдкар — отдельный Bun-процесс в `sidecar/`. Он считает эмбеддинги и держит LanceDB.

```powershell
cd sidecar
bun install
```

Переменные: `NOTES_SIDECAR_DIR`, `NOTES_BUN`, `NOTES_EMBED_DB`, `NOTES_EMBED_TABLE`, `NOTES_MODEL_CACHE`, `NOTES_EMBED_DTYPE`, `NOTES_EMBED_FAKE`, `NOTES_DRAFTS_FILE`.

## Проверки

```powershell
node tests/canvas.test.mjs
node tests/kvasir-tools.test.mjs
node tests/server.test.mjs
cd sidecar
bun test
```

Тесты используют временные папки и `NOTES_EMBED_FAKE=1`.

## Обновление

Снова запусти установщик из релиза. Настройки, Vault и задачи не трогаются.
