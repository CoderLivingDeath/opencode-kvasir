# Notes for OpenCode Rune

Панель заметок с двумя уровнями хранения (глобально и по проекту) и список источников данных — URL и путей к файлам/папкам. Агент видит всё через инструменты `notes_*` и ничего не попадает в промпт само.

## Установка

Скопировать папку `rune/opencode-notes/` в каталог плагинов Rune:

| OS | Куда |
| --- | --- |
| Windows | `%APPDATA%\rune-opencode\plugins\opencode-notes\` |
| macOS | `~/Library/Application Support/rune-opencode/plugins/opencode-notes/` |
| Linux | `${XDG_DATA_HOME:-$HOME/.local/share}/rune-opencode/plugins/opencode-notes/` |

Перезапустить Rune (или сохранить файлы при запущенном Rune) и включить **Notes** в Settings → Extensions → Plugins.

## Использование

- Вкладка **Notes** в панели сессии: список заметок, поиск, переключатель **Notes / Board / Sources**.
- **Board** — канбан из заметок текущей области: карточка = заметка, клик открывает её панелью справа поверх доски (разметка не сдвигается, ширина меняется перетаскиванием левой ручки; Close или Escape закрывают), перетаскивание между колонками меняет статус. Колонки редактируются через «⋯» (переименовать, цвет, влево/вправо, удалить), **New column** добавляет новую. Переключатель **Kanban / Table** в Board: таблица с сортировкой по заголовкам и колонками Title, Status, Assignee, Due, Priority, Labels, Updated.
- **Board** содержит Layout **Kanban / Table / Roadmap** (как GitHub Projects): Table — плоская сетка с группой по Status (сворачивается), «···» у колонки (сортировка, fit, hide), **+ Add field**; Roadmap — месяц/неделя, бары по Start/Due, линия Today. Свойства задачи — Markdown-шапка заметки; поля и типы (**text / select / bool / date / date range**) настраиваются в **Fields** справа.
- Заметки и источники создаются в выбранной области: **Global** или папка проекта (берётся из открытых сессий и уже существующих записей).
- Тело заметки — Markdown, сохраняется автоматически. Источники привязываются к заметке чекбоксами.
- Команда в палитре: **Notes: Open notes**, слэш-команда `/notes`.
- Когда агент читает заметку (`notes_get`), она на 8 секунд помечается в списке акцентной рамкой с бегущим бликом; выделение не меняется.

## Инструменты агента

| Инструмент | Что делает |
| --- | --- |
| `notes_list` | Заметки по области и поиску (краткие сводки) |
| `notes_get` | Полный Markdown и привязанные источники |
| `notes_create` | Создать заметку (по умолчанию в проекте сессии) |
| `notes_update` | Заменить поля, папку или привязанные источники; проверка `expected_updated_at` |
| `notes_append` | Дописать текст в конец |
| `notes_move` | Переместить задачу в колонку Kanban |
| `notes_remove` | Удалить заметку |
| `notes_set_property` | Задать свойство задачи по ключу поля |
| `notes_folders` | Список папок заметок или источников |
| `notes_folder_create` | Создать папку или подпапку |
| `notes_folder_update` | Переименовать или переместить папку |
| `notes_folder_remove` | Удалить папку, сохранив содержимое у родителя |
| `notes_sources` | Список источников |
| `notes_read_source` | Прочитать текст источника: URL или файл с диска |
| `notes_add_source` | Зарегистрировать URL или путь |
| `notes_source_update` | Изменить источник: title, kind, value, scope, folder |
| `notes_remove_source` | Убрать источник (из заметок тоже) |
| `notes_columns` | Список колонок Kanban |
| `notes_column_create` | Создать колонку |
| `notes_column_update` | Переименовать, перекрасить или переставить колонку |
| `notes_column_remove` | Удалить колонку, переместив её задачи |
| `notes_fields` | Список полей задач |
| `notes_field_create` | Создать пользовательское поле |
| `notes_field_update` | Изменить поле: label, type, options, show, colors |
| `notes_field_remove` | Удалить пользовательское поле |
| `notes_semantic_search` | Семантический поиск по заметкам через локальный LanceDB-индекс (гибрид vector + FTS) |
| `notes_index_status` | Статус локального индекса: модель, размерность, строки, заметки |
| `notes_reindex` | Пересобрать индекс эмбеддингов для всех заметок |

По умолчанию инструменты видят глобальные заметки плюс заметки папки вызывающей сессии. Отключаются в Settings → Notes.

## Семантический поиск (LanceDB)

Эмбеддинги и поиск живут в отдельном **Bun/TS-сайдкаре** `sidecar/` (без Python). Плагин запускает его через `Process.Spawn` и общается NDJSON-RPC по stdin/stdout.

- Модель: `onnx-community/embeddinggemma-300m-ONNX` (768 измерений, `q8`, мультиязычная, локально через `@huggingface/transformers`).
- Хранилище: LanceDB в `%LOCALAPPDATA%\opencode-notes\lancedb` (таблица `note_chunks_v1`), кэш модели в `%LOCALAPPDATA%\opencode-notes\models`.
- Поиск гибридный: векторный LanceDB + FTS по `chunk_text`, слияние RRF, дедуп по 2 чанка на заметку.
- Синхронизация инкрементальная по SHA-256 хэшу заметки: меняются только изменённые/удалённые заметки; перед поиском выполняется автоматический `sync`.

Установка сайдкара:

```powershell
cd sidecar
bun install
```

По умолчанию плагин ищет сайдкар в `C:\repos\opencode-notes\sidecar` и Bun в `C:\Users\NAEug\AppData\Roaming\npm\node_modules\bun\bin\bun.exe`; переопределить можно переменными окружения `NOTES_SIDECAR_DIR` и `NOTES_BUN`. Первый запуск скачает модель (~300 МБ) в кэш.

Переменные сайдкара: `NOTES_EMBED_DB` (папка LanceDB), `NOTES_EMBED_TABLE` (имя таблицы), `NOTES_MODEL_CACHE`, `NOTES_EMBED_DTYPE` (`q8`/`q4`/`fp32`), `NOTES_EMBED_FAKE=1` (тестовый bag-of-words эмбеддер).

Тесты сайдкара: `cd sidecar && bun test`.

## Данные

Заметки и источники лежат в общем хранилище Rune (SQLite) под именами `notes` и `agent-tools`, общие для всех окон и проектов.

## Обновление

Скопировать изменённые `init.js`, `model.js`, `tools.js`, `embeddings.js` в папку плагина. Rune подхватит их при сохранении; при старом интерфейсе — перезапустить Rune из трея.
