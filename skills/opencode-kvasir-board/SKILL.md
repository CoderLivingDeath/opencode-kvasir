---
name: opencode-kvasir-board
description: Задачи Kvasir Board, Kanban, Table, Roadmap и Canvas. Используй для работы с карточками, статусами, сроками, полями, колонками, схемами и стрелками.
---

# Board и Canvas в Kvasir

В примерах указаны короткие имена. Проверь сигнатуру через `search`. Используй `tools.kvasir.list` и другие `tools.kvasir.*`. Для подсветки в открытом Rune используй `tools.rune.kvasir_list` и другие `tools.rune.kvasir_*`. Выбери один способ на операцию. После ошибки связи проверь результат чтением перед повторной записью.

## Карточки

- Начни с `list({scope:"project",is_task:true})`. Для общих задач укажи `scope:"global"`. Без `is_task:true` самостоятельные карточки не видны. Для другого проекта передай `project_directory`.
- Прочитай `get({note_id:card.task_id})`. У связанной пары различай `task_id` карточки и `note_id` Markdown. В списке у самостоятельной карточки `note_id` может быть `null`.
- Создай карточку через `create({title:"Проверить сборку",is_task:true})`. Добавь `is_note:true`, если нужна связанная заметка. Сначала проверь существующие карточки, чтобы избежать дублей.
- Для «перенеси в работу» получи `columns()`, сопоставь название с `id`, затем вызови `move({note_id:card.task_id,column_id:column.id})`. `position:0` ставит карточку первой. Проверь `status` через `get`.
- Для срока, исполнителя или приоритета прочитай `fields()`. В `set_property` передай `note_id`, `field_key` из `key` и строку `value` подходящего формата. Проверь `fields` карточки. Изменения видны в Kanban, Table и Roadmap.
- `field_create`, `field_update`, `field_remove` меняют общие определения полей. `column_create`, `column_update`, `column_remove` меняют доску. Для удаления занятой колонки нужен `move_to` с ID другой колонки.

## Canvas

1. Выбери холст через `canvas_get({scope:"project"})` или `scope:"global"`. Для другого проекта передай точный путь из `scope` записи. Прочитай страницы через `next_offset`, сохрани `revision`.
2. Найди объект через `canvas_text({query})`, проверь стрелки через `canvas_links({object_id})`. Используй ту же область во всех вызовах.
3. Отправь `canvas_edit` с `expected_revision` и нужными массивами `create`, `update`, `remove`. Новым объектам дай уникальные ID. У стрелок `from` и `to` ссылаются на ID объектов; у объекта `task` поле `taskId` содержит ID карточки. При удалении узла явно обработай его стрелки.
4. При конфликте перечитай холст и пересобери правку. Проверь объекты через `canvas_get`. Удаление объекта Canvas сохраняет задачу на Board.
