# Kvasir для OpenCode Rune

Заметки, задачи, источники, граф и Canvas в одном плагине Rune. Всё хранится в обычном Obsidian Vault: Markdown-файлы, JSON-карточки задач и `board.json`. Поисковый индекс LanceDB можно пересобрать из файлов в любой момент.

Репозиторий: [CoderLivingDeath/opencode-kvasir](https://github.com/CoderLivingDeath/opencode-kvasir)

Плагин работает только с Vault. Внутренний ID остался `opencode-notes`, чтобы не потерять старые настройки и привязки.

## Установка

Windows PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/CoderLivingDeath/opencode-kvasir/master/install.ps1 | iex"
```

Скрипт ставит последний релиз, делает резервную копию плагина и, если найден Bun, готовит сайдкар. Потом перезапусти Rune и включи **Kvasir** в Settings → Extensions → Plugins.

Вручную: скопируй содержимое `rune/opencode-notes/` в:

- Windows: `%APPDATA%\rune-opencode\plugins\opencode-notes\`
- macOS: `~/Library/Application Support/rune-opencode/plugins/opencode-notes/`
- Linux: `${XDG_DATA_HOME:-$HOME/.local/share}/rune-opencode/plugins/opencode-notes/`

## Первый запуск

Открой **Settings → Kvasir → Storage**:

1. Выбери папку Vault. Это обычная папка с Markdown.
2. Задачи можно держать внутри Vault в `.rune` или в отдельной папке.
3. Индекс LanceDB — по умолчанию или в своей папке.
4. Нажми **Check**, затем **Apply**.

Сайдкар и семантический поиск требуют [Bun](https://bun.sh). Без Bun плагин работает, но поиск по смыслу отключён.

## Что внутри

- **Notes** — дерево папок, редактор Markdown, свойства, источники.
- **Sources** — файлы и URL с описаниями и ручной индексацией.
- **Board** — Kanban, Table и Roadmap из задач текущей области.
- **Canvas** — фигуры, стикеры, стрелки, Mind Flow, слои и встроенный Kanban.
- **Graph** — связи из wiki-ссылок и Markdown-ссылок.
- **DB** — состояние LanceDB и переиндексация.

Кнопка с чашей в верхней панели открывает и закрывает Kvasir. Команды: **Kvasir: Open notes**, **Kvasir: Screenshot window**, `/notes`, `/screenshot`.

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

## Инструменты агента

Все инструменты начинаются с `notes_` и работают в области проекта или Global.

| Группа | Что делает |
| --- | --- |
| `notes_list`, `notes_get` | Список и полный Markdown заметки. |
| `notes_create`, `notes_update`, `notes_append`, `notes_remove` | Создание, правка, дополнение и удаление. |
| `notes_move`, `notes_set_property` | Колонка Kanban и свойства задачи. |
| `notes_folders*`, `notes_columns*`, `notes_fields*` | Папки, колонки и поля. |
| `notes_sources`, `notes_add_source`, `notes_read_source`, `notes_source_update`, `notes_remove_source` | Источники URL и файлов. |
| `notes_source_index*` | Ручные фрагменты источника. |
| `notes_semantic_search`, `notes_index_status`, `notes_reindex` | Поиск и индекс LanceDB. |
| `notes_canvas_get`, `notes_canvas_text`, `notes_canvas_links` | Чтение объектов, текста и связей Canvas. |
| `notes_canvas_edit` | Пакет `create` / `update` / `remove` с проверкой `expected_revision`. |
| `notes_screenshot` | PNG окна Rune в `%TEMP%\opencode\Rune`. |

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
node tests/notes-tools.test.mjs
cd sidecar
bun test
```

Тесты используют временные папки и `NOTES_EMBED_FAKE=1`.

## Обновление

Снова запусти `install.ps1` или обнови папку плагина из релиза. Настройки, Vault и задачи не трогаются.
