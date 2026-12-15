import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const require = createRequire(import.meta.url);
const { registerNotesTools } = require("../rune/opencode-notes/tools.js");
const { cardIndexAt, columnsOf, fieldsOf, initialNotes, inScope, nextOrder, normProject, noteColumn, noteParts, notePreview, noteTemplate, projectFolders, setNoteProp } = require("../rune/opencode-notes/model.js");

const { parseGraph, repel } = require("../rune/opencode-notes/graph.js");
const docs = [
    { id: "a", title: "Alpha", body: "[[Beta]] [[Beta]] notes:%zz [[Missing]]" },
    { id: "b", title: "Beta", body: "[[Alpha]]" },
    { id: "c", title: "Missing", project: "other" },
];
const graph = parseGraph(docs, null, true, "b");
assert.equal(graph.edges.length, 2);
assert.equal(graph.degrees.get("a"), 2);
assert.deepEqual([...graph.localNodes], ["b", "a"]);
docs[0].body += " plain text";
assert.equal(parseGraph(docs, null, true, "b").signature, graph.signature);

// Resolve wiki links by path, name, alias, anchors and relative Markdown links; ignore code blocks and ambiguity.
const resolveDocs = [
    { id: "arch", title: "Архитектура", path: "Notes/Архитектура.md", body: "leaf", aliases: ["Arch"] },
    { id: "panel", title: "Панель", path: "UI/Панель.md", body: "[[Архитектура#Раздел|Arch]] [[Arch]] [[UI/Панель]] [md](../Notes/Архитектура.md#x)\n```\n[[Архитектура]]\n```\n`[[Панель]]`", aliases: ["Dock"] },
    { id: "same1", title: "Same", path: "A/Same.md", body: "" },
    { id: "same2", title: "Same", path: "B/Same.md", body: "" },
    { id: "amb", title: "Amb", path: "Amb.md", body: "[[Same]]" },
];
const resolvedGraph = parseGraph(resolveDocs, null, false, null);
assert.ok(resolvedGraph.edges.some((edge) => edge.from === "panel" && edge.to === "arch"));
assert.ok(!resolvedGraph.edges.some((edge) => edge.from === "amb"));
assert.ok(resolvedGraph.ambiguous.get("same").length === 2);
const selfEdge = resolvedGraph.edges.some((edge) => edge.from === "panel" && edge.to === "panel");
assert.equal(selfEdge, false);
const resolvedWithoutCode = parseGraph([{ ...resolveDocs[1], body: "```\n[[Архитектура]]\n```" }, resolveDocs[0]], null, false, null);
assert.equal(resolvedWithoutCode.edges.length, 0);

// Titles sanitized for Windows filenames still resolve, links work across scopes, and backlinks are collected.
const { collectLinks, linkifyNotes } = require("../rune/opencode-notes/graph.js");
const linkDocs = [
    { id: "a1", title: "Тест длинная задача", path: "Projects/app/Тест длинная задача.md", body: "См. [[Тест: изображения]] и [[Альфа|Alpha]]\n```\n[[Не ссылка]]\n```\n[md](../other/Другая.md#part)" },
    { id: "a2", title: "Тест изображения", path: "Projects/app/Тест изображения.md", body: "Обратно [[Тест: длинная задача]]" },
    { id: "b1", title: "Альфа", project: "other", path: "Projects/other/Альфа.md", body: "" },
    { id: "b2", title: "Другая", project: "other", path: "Projects/other/Другая.md", body: "" },
];
const sanitizedGraph = parseGraph(linkDocs, null, true, null);
assert.ok(sanitizedGraph.edges.some((edge) => [edge.from, edge.to].sort().join("|") === ["a1", "a2"].join("|")));
const crossScope = collectLinks(linkDocs, linkDocs[0], "*");
assert.deepEqual(crossScope.outgoing.map((l) => l.id).sort(), ["a2", "b1", "b2"].sort());
assert.equal(crossScope.outgoing.find((l) => l.id === "b2").anchor, "part");
assert.equal(collectLinks(linkDocs, linkDocs[1], "*").backlinks[0].id, "a1");
const linkedText = linkifyNotes(linkDocs[0].body, linkDocs, linkDocs[0], "*");
assert.ok(linkedText.includes("(notes:a2)"));
assert.ok(linkedText.includes("(notes:b1)"));
assert.ok(linkedText.includes("(notes:b2#part)"));
assert.ok(linkedText.includes("```\n[[Не ссылка]]\n```"));
// Unresolved/ambiguous links are left as-is; attachments are not turned into note links.
const ambiguousDocs = [...linkDocs, { id: "s1", title: "Same", path: "A/Same.md", body: "" }, { id: "s2", title: "Same", path: "B/Same.md", body: "" }, { id: "amb", title: "Amb", path: "Amb.md", body: "[[Same]] ![[pic.png]] [[Missing]]" }];
assert.equal(linkifyNotes(ambiguousDocs.at(-1).body, ambiguousDocs, ambiguousDocs.at(-1), "*"), ambiguousDocs.at(-1).body);
for (const count of [2, 512]) {
    const nodes = Array.from({ length: count }, (_, i) => ({
        id: String(i), x: i * 10, y: 0, vx: 0, vy: 0, fixed: i === 0,
    }));
    repel(nodes, 100, 1);
    assert.equal(nodes[0].vx, 0);
    assert.ok(nodes.at(-1).vx > 0);
    assert.ok(nodes.every((n) => Number.isFinite(n.vx) && n.vy === 0));
}

const lane = [{ y: 0, height: 34 }, { y: 40, height: 112 }, { y: 158, height: 34 }];
assert.equal(cardIndexAt([], 0), 0);
assert.equal(cardIndexAt(lane, 16), 0);
assert.equal(cardIndexAt(lane, 17), 1);
assert.equal(cardIndexAt(lane, 95), 1);
assert.equal(cardIndexAt(lane, 96), 2);
assert.equal(cardIndexAt(lane, 200), 3);

const initial = initialNotes();
assert.deepEqual(initial.folders, []);
assert.deepEqual(initial.sourceFolders, []);
assert.notEqual(initial.folders, initial.sourceFolders);
assert.equal(normProject("C:/work/app/"), "C:/work/app");
assert.equal(normProject("   "), null);
assert.equal(inScope({ project: null }, null), true);
assert.equal(inScope({ project: "C:/work/app" }, "C:/work/app"), true);
assert.equal(inScope({ project: "C:/work/app" }, null), false);
const roots = [
    { id: "a", root: "Projects/app", path: "C:/work/app" },
    { id: "b", root: "Projects/app2", path: "C:/work/app2" },
];
const tree = ["Global", "Global/docs", "Projects", "Projects/app", "Projects/app/empty", "Projects/app2"]
    .map((id) => ({ id, parentId: id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : null }));
const projectTree = projectFolders(tree, roots, "c:\\work\\APP");
assert.deepEqual(projectTree.map((folder) => folder.id), ["Global", "Global/docs", "Projects/app", "Projects/app/empty"]);
assert.equal(projectTree[2].parentId, null);
assert.equal(tree[3].parentId, "Projects");
assert.deepEqual(projectFolders(tree, roots, null), tree.slice(0, 2));
assert.equal(notePreview("```js\nx\n```\n# Title\nbody"), "Title body");
assert.equal(notePreview("**bold** and `code` and [link](https://x)"), "bold and code and link");
assert.equal(notePreview("- [x] done\n- [ ] todo"), "done todo");
assert.deepEqual(columnsOf({}).map((column) => column.id), ["todo", "doing", "done"]);
assert.equal(noteColumn({ status: "done" }, columnsOf({})), "done");
assert.equal(noteColumn({}, columnsOf({})), "todo");
assert.equal(nextOrder([{ isTask: true, status: "todo", order: 2 }, { status: "todo", order: 20 }], "todo"), 3);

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
        Process: { RunAsync: async () => ({ ok: true, stdout: "must not be returned" }) },
    },
    AddMcpTool: (spec) => { registered[spec.name] = spec; return { Withdraw() {} }; },
};
const notes = store({ notes: [], sources: [] });
const toolsEnabled = store(true);
const events = [];
registerNotesTools(ctx, { notes, toolsEnabled, onTool: (name, result, error) => events.push([name, result?.title, !!error]) });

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
assert.deepEqual(events.at(-1), ["get", "Shared note", false]);
assert.throws(() => call("get", { note_id: "absent" }));
assert.deepEqual(events.at(-1), ["get", undefined, true]);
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
assert.equal(call("source_update", { source_id: url.source_id, description: "Публичная справка" }).description, "Публичная справка");
assert.equal(call("sources", { query: "справка" }).sources[0].id, url.source_id);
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
assert.equal(call("list").notes.some((item) => item.id === card.note_id), false);
assert.deepEqual(call("list", { is_task: true }).notes.map((item) => item.id), [card.note_id]);
assert.throws(() => call("move", { note_id: projectNote.note_id, column_id: "todo" }), /Not a task/);
call("update", { note_id: card.note_id, is_note: true });
assert.equal(call("list").notes.some((item) => item.id === card.note_id), true);
call("update", { note_id: card.note_id, is_note: false });
assert.equal(call("get", { note_id: card.note_id }).is_note, false);
assert.equal(call("update", { note_id: card.note_id, is_task: false }).is_task, false);
assert.equal(call("list", { is_task: true }).notes.length, 0);
assert.equal(call("update", { note_id: card.note_id, is_task: true }).is_task, true);
assert.equal(call("get", { note_id: card.note_id }).is_note, true);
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

async function canvasChecks(invoke) {
    const initial = await invoke("canvas_get");
    assert.equal(initial.key, "scope:C:/work/app");
    const edit = (revision, changes) => invoke("canvas_edit", { expected_revision: revision, ...changes });
    const created = await edit(initial.revision, { create: [
        { id: "a", type: "rect", shape: "diamond", x: 10, y: 20, text: "Вопрос" },
        { id: "b", type: "sticky", x: 310, y: 30, text: "Ответ", hidden: true },
        { id: "ab", type: "arrow", from: "a", to: "b", text: "Да", style: "curve", bends: [{ x: 220, y: 45 }] },
    ] });
    const rev = created.revision;
    assert.deepEqual(created.changed, ["a", "b", "ab"]);
    assert.equal((await invoke("canvas_get", { scope: "global", ids: ["a"] })).total, 0);
    const page = await invoke("canvas_get", { offset: 1, limit: 1 });
    assert.equal(page.items[0].id, "b");
    assert.equal(page.next_offset, 2);
    const links = await invoke("canvas_links", { object_id: "a", direction: "out" });
    assert.equal(links.items[0].to_text, "Ответ");
    assert.equal((await invoke("canvas_links", { object_id: "b", direction: "out" })).total, 0);
    await assert.rejects(edit(initial.revision, { remove: ["ab"] }), /changed/);
    await assert.rejects(edit(rev, { update: [{ id: "a", text: "lost" }, { id: "ab", from: "missing" }] }), /endpoint/);
    await assert.rejects(edit(rev, { remove: ["b"] }), /endpoint/);
    await assert.rejects(edit(rev, { update: [{ id: "ab", bends: [{ x: "x", y: 1 }] }] }), /Invalid/);
    await assert.rejects(edit(rev, { update: [{ id: "a", shape: "invalid" }] }), /Invalid/);
    assert.equal((await invoke("canvas_text", { query: "вОпР" })).items[0].text, "Вопрос");
    const result = await edit(rev, { update: [
        { id: "a", x: 40, locked: true, fill: "#123456" },
        { id: "ab", text: "Нет", toPoint: { x: 400, y: 350 }, bends: [] },
    ] });
    assert.equal(result.revision, rev + 1);
    const next = await invoke("canvas_get");
    assert.equal(next.items[0].shape, "diamond");
    assert.equal(next.items[0].x, 40);
    assert.equal(next.items[1].hidden, true);
    assert.equal(next.items[2].to, undefined);
    assert.equal(next.items[2].text, "Нет");
    await assert.rejects(edit(next.revision, { remove: ["a", "ab"] }), /Locked/);
    await edit(next.revision, { update: [{ id: "a", locked: false }] });
    const cleared = await edit(next.revision + 1, { remove: ["a", "ab", "b"] });
    assert.equal(cleared.removed.length, 3);
    assert.equal((await invoke("canvas_get")).total, 0);
}
await canvasChecks(call);

const originalProcess = ctx.services.Process;
ctx.services.Process = { RunAsync: async () => ({ ok: true, stdout: '{"path":"Rune.png","width":800,"height":600}\r\n' }) };
assert.deepEqual(await call("screenshot"), { path: "Rune.png", width: 800, height: 600 });
ctx.services.Process.RunAsync = async () => ({ ok: false, stderr: "Rune window minimized" });
await assert.rejects(call("screenshot"), /minimized/);
ctx.services.Process = originalProcess;

toolsEnabled.Set(false);
assert.throws(() => call("list"), /disabled/);
assert.throws(() => call("screenshot"), /disabled/);

console.log("notes tools: ok");

// Vault mode integration: the same tools work through the file-backed storage layer.
process.env.NOTES_EMBED_FAKE = "1";
const vaultBase = fs.mkdtempSync(path.join(os.tmpdir(), "notes-vault-test-"));
process.env.NOTES_EMBED_DB = path.join(vaultBase, "legacy-index");
const vaultPath = path.join(vaultBase, "Vault кириллица");
const tasksPath = path.join(vaultBase, "Tasks отдельно");
const indexPath = path.join(vaultBase, "Index");
function mockProcess() {
    return {
        Spawn(spec) {
            const child = spawn(spec.program, spec.args || [], { cwd: spec.cwd, stdio: ["pipe", "pipe", "pipe"] });
            const outputHandlers = [];
            const exitHandlers = [];
            let running = true;
            child.stdout.on("data", (data) => { for (const handler of [...outputHandlers]) handler("stdout", data.toString()); });
            child.stderr.on("data", (data) => { for (const handler of [...outputHandlers]) handler("stderr", data.toString()); });
            child.on("exit", (code) => { running = false; for (const handler of [...exitHandlers]) handler({ code: code ?? 0 }); });
            return {
                Running: () => running,
                Write: (text) => { try { child.stdin.write(text); return true; } catch { return false; } },
                Kill: () => child.kill(),
                WaitAsync: () => new Promise((resolve) => child.on("exit", (code) => resolve({ code }))),
                Output: { Connect: (handler) => outputHandlers.push(handler) },
                Exited: { Connect: (handler) => exitHandlers.push(handler) },
            };
        },
    };
}
function memoryStore(initial) {
    let value = initial;
    const listeners = new Set();
    let version = 0;
    return {
        Get: () => value,
        Set: (next) => { value = next; version++; for (const listener of [...listeners]) listener(); },
        Version: () => version,
        Changed: { Connect: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } },
    };
}
const vaultRegistered = {};
let vaultIds = 0;
const vaultCtx = {
    services: {
        System: { RandomId: () => "sv" + ++vaultIds },
        Workspace: { ReadFileAsync: async (file) => file in files ? { text: files[file] } : { error: "outside the workspace" } },
        Http: { FetchAsync: async ({ url }) => ({ ok: true, status: 200, text: "remote " + url, headers: {} }) },
        Process: mockProcess(),
    },
    AddMcpTool: (spec) => { vaultRegistered[spec.name] = spec; return { Withdraw() {} }; },
};
const legacyVaultStore = memoryStore({ ...initialNotes() });
const vaultToolsEnabled = memoryStore(true);
const vaultSettings = memoryStore({ version: 1, mode: "legacy" });
const { createNotesEmbeddings } = require("../rune/opencode-notes/embeddings.js");
const { createNotesStorage } = require("../rune/opencode-notes/storage.js");
const vaultStorage = createNotesStorage(vaultCtx, { notes: legacyVaultStore, toolsEnabled: vaultToolsEnabled, storageSettings: vaultSettings });
const vaultEmbeddings = createNotesEmbeddings(vaultCtx, vaultStorage.notes);
vaultStorage.attachEmbeddings(vaultEmbeddings);
registerNotesTools(vaultCtx, {
    notes: vaultStorage.notes, toolsEnabled: vaultToolsEnabled, storageSettings: vaultSettings,
    embeddings: vaultEmbeddings, storage: vaultStorage,
    onTool: (name, result, error) => events.push([name, result?.results?.length, !!error]),
});
const vaultCall = (name, args = {}, context = { directory: "C:/work/app" }) => vaultRegistered["notes_" + name].call(args, context);
try {
    const check = await vaultStorage.checkStorage({ vaultPath, tasksPath, indexPath });
    assert.equal(check.ok, true);
    assert.equal(check.detected.notes, 0);
    assert.equal(fs.existsSync(vaultPath), false);
    const applied = await vaultStorage.applyStorage({ vaultPath, tasksPath, indexPath }, { create: true });
    assert.equal(applied.settings.mode, "vault");
    assert.equal(vaultStorage.isVault(), true);
    assert.equal(vaultStorage.isVault(), true);
    assert.equal(fs.existsSync(path.join(tasksPath, "manifest.json")), true);

    const sticky = { id: "s1", type: "sticky", text: "Idea", x: -50, y: 30, w: 180, h: 140 };
    await vaultStorage.saveCanvas("scope:global", 0, [sticky]);
    await vaultStorage.saveCanvas("scope:C:/work/app", 0, []);
    await assert.rejects(() => vaultStorage.saveCanvas("scope:global", 0, []), /CANVAS_CHANGED|уже изменён/);
    await assert.rejects(() => vaultStorage.saveCanvas("scope:global", 1, [sticky, sticky]), /INVALID_CANVAS|Invalid canvas/);
    await vaultStorage.rescan();
    assert.deepEqual(vaultStorage.get().canvases["scope:global"].items, [sticky]);
    assert.equal(vaultStorage.get().canvases["scope:C:/work/app"].revision, 1);
    const canvasItems = [
        sticky, { ...sticky, id: "s2", x: 330, angle: 30, locked: true },
        { ...sticky, id: "styled", marks: [{ start: 1, end: 3, highlight: "#B9E9C8" }], fill: "#AFD9FF" },
        { id: "path", type: "arrow", from: "s1", to: "s2", style: "elbow", bends: [{ x: 35, y: 23 }, { x: 183, y: 31 }], text: "A", labelAt: 0.32 },
        { id: "old", type: "arrow", from: "s1", to: "s2" },
        { id: "edge", type: "arrow", from: "s1", fromSide: "e", to: "s2", toSide: "auto", style: "curve", bend: { x: 200, y: 40 } },
        { id: "free", type: "arrow", fromPoint: { x: 50, y: 100 }, toPoint: { x: 200, y: 300 }, dashed: true },
    ];
    await vaultStorage.saveCanvas("scope:global", 1, canvasItems);
    await vaultStorage.rescan();
    assert.deepEqual(vaultStorage.get().canvases["scope:global"].items, canvasItems);

    await canvasChecks(vaultCall);
    await vaultStorage.rescan();
    assert.deepEqual((await vaultCall("canvas_get", { scope: "global" })).items, canvasItems);

    const projectNote = await vaultCall("create", { title: "Project note", body: "alpha [[Link]]", project_directory: "C:/work/app" });
    assert.equal(projectNote.scope, "C:/work/app");
    assert.equal(projectNote.is_task, false);
    const globalNote = await vaultCall("create", { title: "Shared note", body: "beta", scope: "global" });
    assert.equal(globalNote.scope, "global");
    await vaultStorage.rescan();
    const projectRoot = vaultStorage.get().projectList[0].root;
    for (const folder_id of ["Global", "Projects", projectRoot]) {
        assert.ok(vaultStorage.get().folders.find((folder) => folder.id === folder_id)?.protected, folder_id);
        await assert.rejects(() => vaultCall("folder_remove", { folder_id }), /PROTECTED_FOLDER|системную папку/);
        await assert.rejects(() => vaultCall("folder_update", { folder_id, title: "Renamed" }), /PROTECTED_FOLDER|системную папку/);
    }
    await assert.rejects(() => vaultCall("folder_remove", { folder_id: "./Global/" }), /PROTECTED_FOLDER|системную папку/);
    const nested = await vaultCall("folder_create", { title: "Global", parent_id: projectRoot });
    assert.equal((await vaultCall("folder_remove", { folder_id: nested.folder_id })).removed, true);
    assert.ok(vaultStorage.get().notes.find((n) => n.id === projectNote.note_id).highlightAt > 0);
    assert.deepEqual((await vaultCall("list")).notes.map((n) => n.title).sort(), ["Project note", "Shared note"].sort());
    assert.deepEqual((await vaultCall("list", { scope: "global" })).notes.map((n) => n.title), ["Shared note"]);
    assert.equal((await vaultCall("get", { note_id: globalNote.note_id })).body, "beta");
    assert.equal((await vaultCall("update", { note_id: globalNote.note_id, body: "beta 2" })).body, "beta 2");
    await assert.rejects(() => vaultCall("update", { note_id: globalNote.note_id, body: "stale", expected_updated_at: 1 }), /changed/);
    await vaultCall("append", { note_id: globalNote.note_id, text: "line 2" });
    assert.equal((await vaultCall("get", { note_id: globalNote.note_id })).body, "beta 2\nline 2");

    const card = await vaultCall("create", { title: "Card", is_task: true, project_directory: "C:/work/app" });
    assert.equal(card.is_task, true);
    assert.equal(card.is_note, false);
    assert.ok(card.task_id);
    assert.equal((await vaultCall("list", { is_task: true })).notes.some((n) => n.task_id === card.task_id), true);
    assert.equal((await vaultCall("list")).notes.some((n) => n.task_id === card.task_id), false);
    const movedCard = await vaultCall("move", { note_id: card.task_id, column_id: "doing", position: 0 });
    assert.equal(movedCard.position, 0);
    assert.equal((await vaultCall("get", { note_id: card.task_id })).status, "doing");
    await vaultCall("set_property", { note_id: card.task_id, field_key: "priority", value: "high" });
    assert.equal((await vaultCall("get", { note_id: card.task_id })).fields.priority, "high");

    const pair = await vaultStorage.setTaskOnBoard(globalNote.note_id);
    assert.equal(pair.isTask, true);
    assert.equal(pair.isNote, true);
    const pairCard = (await vaultCall("list", { scope: "global", is_task: true })).notes[0];
    assert.ok(pairCard.task_id);
    assert.equal(pairCard.note_id, globalNote.note_id);
    const gotPair = await vaultCall("get", { note_id: globalNote.note_id });
    assert.equal(gotPair.note_id, globalNote.note_id);
    assert.equal(gotPair.task_id, pairCard.task_id);
    assert.equal(gotPair.is_task, true);
    assert.equal(gotPair.is_note, true);
    // Repeated task-on-board does not duplicate the card
    const again = await vaultStorage.setTaskOnBoard(globalNote.note_id);
    assert.equal(again.taskId, pairCard.task_id);
    assert.equal(fs.readdirSync(path.join(tasksPath, "tasks")).length, 2);

    // Only one card file changes when one card changes; markdown untouched
    const configCardFile = path.join(tasksPath, "tasks", card.task_id + ".json");
    const otherCardFile = path.join(tasksPath, "tasks", pairCard.task_id + ".json");
    const otherBefore = fs.readFileSync(otherCardFile, "utf8");
    const noteFilesBefore = fs.readdirSync(path.join(vaultPath, "Global"));
    await vaultCall("set_property", { note_id: card.task_id, field_key: "due", value: "2026-12-20" });
    assert.equal(fs.readFileSync(otherCardFile, "utf8"), otherBefore);
    assert.deepEqual(fs.readdirSync(path.join(vaultPath, "Global")).sort(), noteFilesBefore.sort());
    assert.equal(JSON.parse(fs.readFileSync(configCardFile, "utf8")).fields.due, "2026-12-20");

    // Remove note -> trash .md, keep card unlinked
    await vaultCall("remove", { note_id: globalNote.note_id });
    assert.equal(fs.existsSync(path.join(vaultPath, "Global", "Shared note.md")), false);
    assert.ok(vaultStorage.get().notes.some((n) => n.id === globalNote.note_id && n.deletedAt > 0));
    assert.equal(fs.existsSync(otherCardFile), true);
    assert.equal(JSON.parse(fs.readFileSync(otherCardFile, "utf8")).noteId, null);

    // Card-only task with just a title is searchable too
    const soloCard = await vaultCall("create", { title: "SoloTitleOnlyCard", is_task: true, scope: "global" });
    assert.ok(soloCard.task_id);

    // Search and index isolation
    await vaultEmbeddings.reindex();
    const status = await vaultCall("index_status");
    assert.ok(status.rows > 0);
    assert.ok(status.dbDir.toLowerCase().includes(String(vaultStorage.settings().vaultId).toLowerCase()));
    const page = await vaultEmbeddings.overview({ scope_key: projectNote.scope });
    const chunk = page.chunks.find((row) => row.note_id === projectNote.note_id);
    assert.ok(chunk);
    assert.equal(vaultStorage.recentChunks().size, 0, "paging and notes_get are not chunk reads");
    const found = await vaultCall("semantic_search", { query: "alpha", project_directory: "C:/work/app" });
    assert.ok(found.results.some((row) => row.note_id === projectNote.note_id));
    assert.deepEqual(events.at(-1), ["semantic_search", found.results.length, false]);
    assert.equal(vaultStorage.recentChunks().get(chunk.chunk_id).updated_at, chunk.updated_at);
    assert.equal(vaultStorage.recentChunks().size, found.results.length);
    const foundCard = await vaultCall("semantic_search", { query: "SoloTitleOnlyCard", scope: "global", is_task: true });
    assert.ok(foundCard.results.some((row) => row.note_id === soloCard.task_id));
    assert.ok(vaultStorage.get().notes.find((n) => n.id === soloCard.task_id).readAt > 0);
    assert.ok(vaultStorage.get().notes.find((n) => n.id === projectNote.note_id).readAt > 0);

    const { source_id } = await vaultCall("add_source", { title: "Guide", value: "https://example.org/manual" });
    await vaultCall("source_update", { source_id, description: "Краткое описание" });
    assert.equal((await vaultCall("read_source", { source_id })).description, "Краткое описание");
    await assert.rejects(() => vaultCall("source_index", { source_id, chunks: [" "] }), /non-empty/);
    const passages = ["ManualAlpha guide", "ManualBeta details"];
    assert.equal((await vaultCall("source_index", { source_id, chunks: passages })).total, 2);
    const beforeAppend = vaultStorage.get().sources.find((item) => item.id === source_id);
    assert.equal((await vaultCall("source_index", { source_id, chunks: [passages[1], "ManualGamma"], append: true })).total, 3);
    await assert.rejects(() => vaultStorage.setSourceIndex(beforeAppend, []), /индекс изменился/);
    const savedIndex = await vaultCall("source_index_get", { source_id });
    assert.deepEqual(savedIndex.chunks.map((row) => row.text), [...passages, "ManualGamma"]);
    const direct = await vaultEmbeddings.overview({ scope_key: projectNote.scope, chunk_id: savedIndex.chunks[1].chunk_id });
    assert.equal(direct.chunks[0].source_id, source_id);
    assert.equal(direct.chunks[0].text, passages[1]);
    assert.equal((await vaultCall("source_update", { source_id, description: "Краткое описание 2" })).description, "Краткое описание 2");
    await vaultStorage.rescan();
    assert.equal((await vaultCall("source_index_get", { source_id })).total, 3);
    assert.ok(vaultStorage.recentChunks().has(savedIndex.chunks[0].chunk_id));
    await vaultEmbeddings.reindex();
    const manual = await vaultCall("semantic_search", { query: "ManualAlpha", scope: "project", k: 20 });
    assert.ok(manual.results.some((row) => row.source_id === source_id && row.text === passages[0]));
    assert.equal((await vaultCall("index_status")).sources, 1);
    assert.equal((await vaultCall("index_status")).notes, status.notes);
    await vaultCall("source_index_clear", { source_id });
    assert.equal((await vaultCall("index_status")).sources, 0);
    assert.equal((await vaultCall("sources", { query: "Краткое" })).sources[0].id, source_id);
    await vaultCall("source_index", { source_id, chunks: ["One"] });
    await vaultCall("source_update", { source_id, value: "https://example.org/new" });
    assert.equal((await vaultCall("source_index_get", { source_id })).total, 0);

    // Changing only the index folder rebuilds there and leaves vault/tasks untouched
    const vaultFilesBefore = fs.readdirSync(path.join(vaultPath, "Projects"), { recursive: true }).sort();
    const newIndex = path.join(vaultBase, "Index 2");
    await vaultStorage.applyStorage({ vaultPath, tasksPath, indexPath: newIndex }, { create: true });
    assert.equal(vaultStorage.settings().indexPath.toLowerCase(), newIndex.toLowerCase());
    assert.deepEqual(fs.readdirSync(path.join(vaultPath, "Projects"), { recursive: true }).sort(), vaultFilesBefore);
    await vaultEmbeddings.reindex();
    assert.ok((await vaultCall("index_status")).dbDir.toLowerCase().startsWith(newIndex.toLowerCase()));

    // External change appears via rescan and does not trigger duplicate/rewrite loops
    const projectFilePath = path.join(vaultPath, "Projects", "app", "Project note.md");
    const raw = fs.readFileSync(projectFilePath, "utf8");
    fs.writeFileSync(projectFilePath, raw.replace("alpha [[Link]]", "from obsidian [[Link]]"), "utf8");
    await vaultStorage.rescan();
    assert.equal((await vaultCall("get", { note_id: projectNote.note_id })).body, "from obsidian [[Link]]");
    assert.ok(fs.readFileSync(projectFilePath, "utf8").includes("from obsidian"));

    // Switch back to legacy keeps old Store and leaves files in place
    await vaultStorage.switchToLegacy();
    assert.equal(vaultStorage.isVault(), false);
    assert.equal(vaultStorage.recentChunks().size, 0);
    legacyVaultStore.Set({ ...initialNotes(), notes: [{ id: "multi", title: "Multi" }] });
    vaultStorage.markChunksRead([0, 2].map((chunk_index) => ({ note_id: "multi", chunk_index })));
    assert.deepEqual([...vaultStorage.recentChunks().keys()], ["multi:0", "multi:2"]);
    assert.ok(legacyVaultStore.Get().notes[0].readAt > 0);
    assert.equal(fs.existsSync(projectFilePath), true);
} finally {
    try { vaultEmbeddings.dispose(); } catch {}
    setTimeout(() => { try { fs.rmSync(vaultBase, { recursive: true, force: true }); } catch {} }, 200);
}
console.log("vault notes tools: ok");
