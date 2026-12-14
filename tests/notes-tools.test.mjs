import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { registerNotesTools } = require("../rune/opencode-notes/tools.js");
const { columnsOf, fieldsOf, initialNotes, inScope, nextOrder, normProject, noteColumn, noteParts, notePreview, noteTemplate, setNoteProp } = require("../rune/opencode-notes/model.js");

const initial = initialNotes();
assert.deepEqual(initial.folders, []);
assert.deepEqual(initial.sourceFolders, []);
assert.notEqual(initial.folders, initial.sourceFolders);
assert.equal(normProject("C:/work/app/"), "C:/work/app");
assert.equal(normProject("   "), null);
assert.equal(inScope({ project: null }, null), true);
assert.equal(inScope({ project: "C:/work/app" }, "C:/work/app"), true);
assert.equal(inScope({ project: "C:/work/app" }, null), false);
assert.equal(notePreview("```js\nx\n```\n# Title\nbody"), "Title body");
assert.equal(notePreview("**bold** and `code` and [link](https://x)"), "bold and code and link");
assert.equal(notePreview("- [x] done\n- [ ] todo"), "done todo");
assert.deepEqual(columnsOf({}).map((column) => column.id), ["todo", "doing", "done"]);
assert.equal(noteColumn({ status: "done" }, columnsOf({})), "done");
assert.equal(noteColumn({}, columnsOf({})), "todo");
assert.equal(nextOrder([{ status: "todo", order: 2 }], "todo"), 3);

function store(initial) {
    let value = initial;
    return { Get: () => value, Set: (next) => { value = next; }, Version: () => 0, Changed: { Connect() {} } };
}

let ids = 0;
const registered = {};
const files = { "C:\\repo\\NOTES.md": "# Readme\nhello" };
const ctx = {
    services: {
        System: { RandomId: () => "id" + ++ids },
        Workspace: {
            ReadFileAsync: async (path) => path in files ? { text: files[path] } : { error: "outside the workspace" },
        },
        Http: { FetchAsync: async ({ url }) => ({ ok: true, status: 200, text: "remote " + url, headers: {} }) },
        Process: { RunAsync: async () => ({ ok: false, error: "no process" }) },
    },
    AddMcpTool: (spec) => { registered[spec.name] = spec; return { Withdraw() {} }; },
};
const notes = store({ notes: [], sources: [] });
const toolsEnabled = store(true);
registerNotesTools(ctx, { notes, toolsEnabled });

const session = { directory: "C:/work/app" };
const call = (name, args = {}, context = session) => registered["notes_" + name].call(args, context);

assert.ok(registered.notes_list && registered.notes_get, "tools are registered");
assert.ok(registered.notes_semantic_search && registered.notes_index_status && registered.notes_reindex, "semantic tools are registered");

const projectNote = call("create", { title: "Project note", body: "alpha" });
assert.equal(projectNote.scope, "C:/work/app");
const sharedNote = call("create", { title: "Shared note", body: "beta", scope: "global" });
assert.equal(sharedNote.scope, "global");

assert.equal(call("list").notes.length, 2);
assert.deepEqual(call("list", { scope: "global" }).notes.map((n) => n.title), ["Shared note"]);
assert.deepEqual(call("list", { scope: "project" }).notes.map((n) => n.title), ["Project note"]);
assert.deepEqual(call("list", { query: "beta" }).notes.map((n) => n.title), ["Shared note"]);
assert.deepEqual(call("list", {}, { directory: "C:/other" }).notes.map((n) => n.title), ["Shared note"]);

const full = call("get", { note_id: sharedNote.note_id });
assert.equal(full.body, "beta");
assert.equal(full.scope, "global");
assert.ok(notes.Get().notes.find((item) => item.id === sharedNote.note_id).readAt > 0);

const before = call("get", { note_id: projectNote.note_id });
call("update", { note_id: projectNote.note_id, body: "alpha 2", expected_updated_at: before.updated_at });
assert.equal(call("get", { note_id: projectNote.note_id }).body, "alpha 2");
assert.throws(
    () => call("update", { note_id: projectNote.note_id, body: "stale", expected_updated_at: before.updated_at }),
    /changed/,
);
call("append", { note_id: projectNote.note_id, text: "line 2" });
assert.equal(call("get", { note_id: projectNote.note_id }).body, "alpha 2\nline 2");

const url = call("add_source", { title: "Docs", value: "https://example.com/docs" });
const file = call("add_source", { value: "C:\\repo\\NOTES.md" });
assert.equal(url.kind, "url");
assert.equal(file.kind, "path");
assert.equal(call("sources").sources.length, 2);
assert.equal(call("sources", { scope: "global" }).sources.length, 0);

const readUrl = await call("read_source", { source_id: url.source_id });
assert.equal(readUrl.content, "remote https://example.com/docs");
const readFile = await call("read_source", { source_id: file.source_id });
assert.equal(readFile.content, "# Readme\nhello");
assert.equal(readFile.truncated, false);
const outside = call("add_source", { value: "C:\\outside\\x.md" });
await assert.rejects(() => call("read_source", { source_id: outside.source_id }), /workspace/);

const data = notes.Get();
const note = data.notes.find((item) => item.id === projectNote.note_id);
note.sourceIds = [url.source_id, file.source_id];
notes.Set(data);
assert.equal(call("get", { note_id: note.id }).sources.length, 2);
call("remove_source", { source_id: url.source_id });
assert.equal(call("get", { note_id: note.id }).sources.length, 1);
assert.equal(call("get", { note_id: note.id }).sources[0].kind, "path");

call("update", { note_id: sharedNote.note_id, project_directory: "C:/work/app" });
assert.equal(call("get", { note_id: sharedNote.note_id }).scope, "C:/work/app");

assert.throws(() => call("create", { title: " " }), /Title/);
assert.throws(() => call("get", { note_id: "missing" }), /Unknown note/);
assert.equal(call("remove", { note_id: sharedNote.note_id }).removed, true);
assert.equal(call("list").notes.length, 1);
assert.equal(call("list").notes[0].is_task, false);

const card = call("create", { title: "Card", is_task: true });
assert.equal(call("get", { note_id: card.note_id }).is_task, true);
assert.equal(call("update", { note_id: card.note_id, is_task: false }).is_task, false);
assert.equal(call("update", { note_id: card.note_id, is_task: true }).is_task, true);
const cardBody = call("get", { note_id: card.note_id }).body;
assert.ok(cardBody.startsWith("**Assignee:**"));
assert.equal(noteParts(cardBody).content, "");
assert.equal(notePreview(cardBody), "");
assert.ok(noteTemplate().startsWith("**Assignee:**"));
const movedCard = call("move", { note_id: card.note_id, column_id: "doing" });
assert.equal(movedCard.position, 0);
assert.equal(call("get", { note_id: card.note_id }).status, "doing");
assert.throws(() => call("move", { note_id: card.note_id, column_id: "nope" }), /Unknown column/);
assert.deepEqual(fieldsOf({}).map((field) => field.key), ["assignee", "start", "due", "priority", "labels"]);
assert.equal(noteTemplate([{ label: "Owner" }]), "**Owner:**");
assert.equal(setNoteProp("**Assignee:** Alex\n\nBody", "assignee", "Assignee", "Bob"), "**Assignee:** Bob\n\nBody");
assert.equal(setNoteProp("**Assignee:**\n\nBody", "due", "Due", "2026-01-01"), "**Assignee:**\n**Due:** 2026-01-01\n\nBody");
assert.equal(setNoteProp("**Due:** 2026\n\nX", "due", "Due", ""), "**Due:**\n\nX");
assert.equal(setNoteProp("---\nassignee: Alex\n---\n\nBody", "assignee", "Assignee", "Bob"), "---\nassignee: Bob\n---\n\nBody");
assert.equal(setNoteProp("plain", "owner", "Owner", "Al"), "**Owner:** Al\nplain");
assert.deepEqual(noteParts("**Assignee:** Alex\n**Due:** 2026-01-01\n\n## D\ntext"), {
    props: { assignee: "Alex", due: "2026-01-01" }, content: "## D\ntext",
});
assert.equal(noteParts("plain").props, null);
assert.deepEqual(noteParts("---\nassignee: Alex\n---\n\nBody"), { props: { assignee: "Alex" }, content: "\nBody" });
assert.deepEqual(noteParts("**Owner:** Bob\n**Due:** 2026\n\nBody"), { props: { owner: "Bob", due: "2026" }, content: "Body" });
assert.equal(notePreview("**Owner:** Bob\n\nText"), "Text");

assert.deepEqual(call("folders").folders, []);
const parentFolder = call("folder_create", { title: "Work" });
const childFolder = call("folder_create", { title: "Sub", parent_id: parentFolder.folder_id });
assert.equal(call("folders").folders.length, 2);
assert.throws(() => call("folder_create", { title: "Bad", parent_id: "missing" }), /Unknown parent/);
assert.equal(call("folder_update", { folder_id: childFolder.folder_id, title: "Sub 2" }).title, "Sub 2");
assert.throws(() => call("folder_update", { folder_id: parentFolder.folder_id, parent_id: childFolder.folder_id }), /inside itself/);
assert.equal(call("update", { note_id: card.note_id, folder_id: childFolder.folder_id }).folder_id, childFolder.folder_id);
assert.equal(call("get", { note_id: card.note_id }).folder_id, childFolder.folder_id);

const sourceFolder = call("folder_create", { kind: "source", title: "Docs" });
assert.equal(call("folders", { kind: "source" }).folders.length, 1);
assert.equal(call("folders").folders.length, 2);
const source = call("add_source", {
    title: "API", value: "https://example.org/api", kind: "url", folder_id: sourceFolder.folder_id,
});
assert.equal(source.folder_id, sourceFolder.folder_id);
const updatedSource = call("source_update", {
    source_id: source.source_id, title: "API 2", value: "https://example.org/v2", folder_id: "",
});
assert.equal(updatedSource.title, "API 2");
assert.equal(updatedSource.folder_id, null);
assert.equal(call("sources").sources.find((item) => item.id === source.source_id).value, "https://example.org/v2");
assert.throws(() => call("source_update", { source_id: source.source_id, folder_id: childFolder.folder_id }), /Unknown folder/);
const keepFolders = call("folders").folders.length;
const keepColumns = call("columns").columns.length;
const dropSource = call("add_source", { value: "https://example.org/drop" });
call("remove_source", { source_id: dropSource.source_id });
assert.equal(call("folders").folders.length, keepFolders);
assert.equal(call("columns").columns.length, keepColumns);

assert.equal(call("folder_remove", { folder_id: childFolder.folder_id }).parent_id, parentFolder.folder_id);
assert.equal(call("get", { note_id: card.note_id }).folder_id, parentFolder.folder_id);

const review = call("column_create", { title: "Review", color: "accent" });
assert.equal(call("columns").columns.length, 4);
const updatedColumn = call("column_update", { column_id: review.column_id, title: "QA", position: 1 });
assert.equal(updatedColumn.title, "QA");
assert.equal(updatedColumn.position, 1);
call("move", { note_id: card.note_id, column_id: review.column_id });
assert.throws(() => call("column_remove", { column_id: review.column_id }), /move_to/);
assert.equal(call("column_remove", { column_id: review.column_id, move_to: "todo" }).moved, 1);
assert.equal(call("get", { note_id: card.note_id }).status, "todo");

const owner = call("field_create", { label: "Owner" });
assert.throws(() => call("field_create", { label: "Owner" }), /already exists/);
call("field_update", { field_key: owner.key, type: "select", options: ["Al", "Bob"] });
assert.equal(call("fields").fields.find((field) => field.key === "owner").type, "select");
call("set_property", { note_id: card.note_id, field_key: "owner", value: "Al" });
assert.ok(call("get", { note_id: card.note_id }).body.includes("**Owner:** Al"));
assert.throws(() => call("set_property", { note_id: card.note_id, field_key: "missing", value: "x" }), /Unknown field/);
assert.equal(call("field_remove", { field_key: "owner" }).removed, true);

call("update", { note_id: card.note_id, source_ids: [source.source_id] });
assert.deepEqual(call("get", { note_id: card.note_id }).sources.map((item) => item.id), [source.source_id]);
assert.throws(() => call("update", { note_id: card.note_id, source_ids: ["missing"] }), /Unknown source/);

toolsEnabled.Set(false);
assert.throws(() => call("list"), /disabled/);

console.log("notes tools: ok");
