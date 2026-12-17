import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const require = createRequire(import.meta.url);
const icons = fs.readdirSync(new URL("../rune/opencode-kvasir/icons/", import.meta.url));
assert.ok(icons.filter(name => name.endsWith(".svg")).length <= 64, "Rune loads at most 64 icons per plugin");
const { registerKvasirTools } = require("../rune/opencode-kvasir/tools.js");
const { kanbanNumbers, cardFields, kanbanWidth, cardIndexAt, columnsOf, fieldsOf, initialNotes, initialStorageSettings, inScope, nextOrder, normProject, noteColumn, noteParts, notePreview, noteTemplate, projectFolders, setNoteProp } = require("../rune/opencode-kvasir/model.js");

const { parseGraph, repel, attractGroups, graphClusters, graphPosition, graphPositions, graphNodeRadius } = require("../rune/opencode-kvasir/graph.js");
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
const { collectLinks, linkifyNotes } = require("../rune/opencode-kvasir/graph.js");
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
const directLinks = collectLinks(linkDocs, { ...linkDocs[0], body: "[a](notes:a2) [b](kvasir:b1)" }, "*");
assert.deepEqual(directLinks.outgoing.map(link => link.id).sort(), ["a2", "b1"]);
const linkedText = linkifyNotes(linkDocs[0].body, linkDocs, linkDocs[0], "*");
assert.ok(linkedText.includes("(kvasir:a2)"));
assert.ok(linkedText.includes("(kvasir:b1)"));
assert.ok(linkedText.includes("(kvasir:b2#part)"));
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
const groupedNodes = [
    { group: "a", x: -10, y: 0, vx: 0, vy: 0 },
    { group: "a", x: 10, y: 0, vx: 0, vy: 0 },
    { group: "b", x: 100, y: 0, vx: 0, vy: 0 },
    { x: 0, y: 0, vx: 0, vy: 0 },
    { group: "c", x: 100, y: 0, vx: 0, vy: 0, fixed: true },
    { group: "c", x: 0, y: 0, vx: 0, vy: 0 },
];
attractGroups(groupedNodes, 0.1, 1);
assert.equal(groupedNodes[0].vx, 1);
assert.equal(groupedNodes[1].vx, -1);
assert.equal(groupedNodes[2].vx, 0);
assert.equal(groupedNodes[3].vx, 0);
assert.equal(groupedNodes[4].vx, 0);
assert.equal(groupedNodes[5].vx, 5);
const linked = (pairs, manual) => {
    const edges = pairs.split(" ").map(([from, to]) => ({ from, to }));
    const nodeInfo = new Map(edges.flatMap(e => [e.from, e.to]).map(id => [id, { missing: id === "?" }]));
    return graphClusters({ nodeInfo, edges }, manual);
};
const communities = linked("ab bc ac cd de ef df");
assert.equal(communities.group.get("a"), communities.group.get("c"));
assert.equal(communities.group.get("d"), communities.group.get("f"));
assert.notEqual(communities.group.get("c"), communities.group.get("d"));
assert.deepEqual(linked("fd fe ed dc ca cb ba a?"), communities);
for (const [a, b] of ["ab", "bc", "ac", "cd", "de", "ef", "df"]) {
    assert.notEqual(communities.colors.get(a), communities.colors.get(b));
}
const fixedColors = new Map([
    ["r", { id: "red", color: "#ff0000" }], ["b", { id: "blue", color: "#0000ff" }],
    ["x", { id: "red", color: "#ff0000" }], ["y", { id: "blue", color: "#0000ff" }],
]);
const redHub = linked("ar ab rx", fixedColors).colors;
const blueHub = linked("ar ab by", fixedColors).colors;
assert.equal(redHub.get("r"), "#ff0000");
assert.equal(blueHub.get("b"), "#0000ff");
assert.ok(parseInt(redHub.get("a").slice(1, 3), 16) > parseInt(blueHub.get("a").slice(1, 3), 16));
assert.ok(parseInt(redHub.get("a").slice(5), 16) < parseInt(blueHub.get("a").slice(5), 16));
assert.equal(graphClusters(graph).colors.has("missing:missing"), false);
assert.deepEqual(graphPosition({ a: { x: 12.5, y: -8 } }, "a"), { x: 12.5, y: -8 });
assert.equal(graphPosition({ a: { x: "12", y: -8 } }, "a"), null);
assert.deepEqual(graphPositions([
    { id: "a", x: 1, y: 2 }, { id: "b", x: Infinity, y: 3 },
]), { a: { x: 1, y: 2 } });
assert.equal(graphNodeRadius(0, 7, 1.6), 7);
assert.equal(graphNodeRadius(4, 7, 1.6), 13);
assert.equal(graphNodeRadius(20, 7, 1.6), 24);
assert.equal(graphNodeRadius(20, 7, 1.6, 1, true), 5);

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
const dates = require("../rune/opencode-kvasir/board-dates.js");
const { dateValue, iso } = dates;
assert.equal(dates.weekNumber(dateValue("2027-01-01")), 53);
assert.equal(dates.weekNumber(dateValue("2027-01-04")), 1);
const scroll = { left: 100, time: 0.18 };
assert.equal(dates.scrollFrame(scroll, 0.09), 75);
scroll.left += 20;
scroll.time = 0.18;
const remaining = dates.scrollFrame(scroll, 0.03) + dates.scrollFrame(scroll, 0.21);
assert.ok(Math.abs(remaining - 45) < 1e-8);
assert.equal(scroll.left, 0);
const weekHeight = day => iso(day) === "2026-12-28" ? 240 : 140;
const [nextMonday, remainder] = dates.scrollWeeks(dateValue("2026-12-21"), 400, weekHeight);
assert.equal(iso(nextMonday), "2027-01-04");
assert.equal(remainder, 20);
const [backMonday, backOffset] = dates.scrollWeeks(nextMonday, remainder - 400, weekHeight);
assert.equal(iso(backMonday), "2026-12-21");
assert.equal(backOffset, 0);
const december = dates.monthGrid(new Date(2026, 11, 16));
assert.equal(iso(december[0][0]), "2026-11-30");
assert.equal(iso(december.at(-1).at(-1)), "2027-01-03");
assert.equal(dates.monthGrid(new Date(2026, 2, 1)).length, 6);
assert.equal(dateValue("2026-02-29"), null);
assert.equal(iso(dates.parseCalendarDate(" 29.02.2028 ")), "2028-02-29");
assert.equal(iso(dates.parseCalendarDate("1.5.2027")), "2027-05-01");
assert.equal(iso(dates.parseCalendarDate("2026-12-25")), "2026-12-25");
assert.equal(dates.parseCalendarDate("31.04.2026"), null);
assert.equal(dates.parseCalendarDate("2026-12-25abc"), null);
assert.equal(iso(dateValue("2028-02-29T10:15")), "2028-02-29");
const rangePicker = { range: true, time: "08:30", until: "12:45" };
dates.chooseDay(rangePicker, dateValue("2027-01-02"));
assert.equal(dates.pickerValue(rangePicker), null);
dates.chooseDay(rangePicker, dateValue("2026-12-30"));
assert.equal(dates.pickerValue(rangePicker), "2026-12-30T08:30..2027-01-02T12:45");
assert.equal(dates.pickerValue({ ...rangePicker, start: rangePicker.end, time: "14:00" }), null);
const nextWeek = dates.shortcuts(dateValue("2026-12-31"), true)[3];
assert.deepEqual([nextWeek.start, nextWeek.end].map(iso), ["2027-01-04", "2027-01-10"]);
const span = dates.taskSpan({ start: "2026-12-12", due: "2026-12-10" });
assert.equal(dates.occursOn(dateValue("2026-12-11"), ...span), true);
assert.equal(dates.occursOn(dateValue("2026-12-13"), ...span), false);
assert.equal(dates.occursOn(dateValue("2026-12-19"), ...span, "weekly"), true);
assert.equal(dates.occursOn(dateValue("2027-02-28"), ...dates.taskSpan({ due: "2027-01-31" }), "monthly"), true);
assert.equal(dates.occursOn(dateValue("2027-02-28"), ...dates.taskSpan({})), false);

const numberStore = memoryStore({});
const board = {
    projectList: [{ id: "p", name: "ABC Shop" }, { id: "q", name: "Demo Task List" }],
    notes: [
        { id: "linked", taskId: "b", isTask: true, projectId: "p", createdAt: 2 },
        { id: "a", isTask: true, projectId: "p", createdAt: 1 },
        { id: "c", isTask: true, projectId: "q" },
        { id: "d", isTask: true },
    ],
};
const numbers = () => kanbanNumbers(board, "vault", numberStore);
assert.deepEqual([...numbers().values()], ["ABC-2", "ABC-1", "DTL-1", "GLB-1"]);
board.notes.splice(1, 1);
board.notes.unshift({ id: "z", isTask: true, projectId: "p" });
assert.equal(numbers().get("z"), "ABC-3");
board.projectList[0].name = "Мой проект";
assert.equal(numbers().get("b"), "МП-2");
assert.equal(kanbanNumbers(board, "other", numberStore).get("z"), "МП-1");
assert.equal(kanbanWidth({}), 320);
assert.equal(kanbanWidth({ width: 184 }), 184);
const badges = cardFields(fieldsOf({}), {
    start: "2026-12-07", due: "2026-12-11", priority: "high", assignee: "Лена", labels: "Task",
});
assert.equal(badges.assignee.value, "Лена");
assert.equal(badges.priority.value, "high");
assert.deepEqual(badges.rows.map(row => row.map(b => b.value)), [["2026-12-07 – 2026-12-11", "Task"]]);
assert.deepEqual(cardFields([{ key: "due", show: false }], { due: "hidden" }).rows, []);
assert.equal(cardFields(fieldsOf({}), { start: "today", due: "today" }).rows[0][0].value, "today");
assert.equal(noteColumn({ status: "done" }, columnsOf({})), "done");
assert.equal(noteColumn({}, columnsOf({})), "todo");
assert.equal(nextOrder([{ isTask: true, status: "todo", order: 2 }, { status: "todo", order: 20 }], "todo"), 3);

function store(initial) {
    let value = initial;
    return { Get: () => value, Set: (next) => { value = next; }, Version: () => 0, Changed: { Connect() {} } };
}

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
// Vault mode integration: the same tools work through the file-backed storage layer.
process.env.NOTES_EMBED_FAKE = "1";
const vaultBase = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "notes-vault-test-")));
process.env.LOCALAPPDATA = vaultBase;
process.env.NOTES_EMBED_DB = path.join(vaultBase, "index-cache");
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
const files = { "/emoji.txt": "а".repeat(99) + "😀" + "б".repeat(120) };
const vaultRegistered = {};
let vaultIds = 0;
const vaultCtx = {
    services: {
        System: { RandomId: () => "sv" + ++vaultIds },
        Workspace: {
            ReadFileAsync: async (file) => file in files ? { text: files[file] } : { error: "outside the workspace" },
            ReadFileLimitedAsync: async (file, maxChars) => file in files ? { text: files[file].slice(0, maxChars) } : { error: "outside the workspace" },
        },
        Http: {
            FetchAsync: async ({ url }) => ({ ok: true, status: 200, text: "remote " + url, headers: {} }),
            FetchLimitedAsync: async ({ url, maxChars }) => ({ ok: true, status: 200, text: ("remote " + url).slice(0, maxChars) }),
        },
        Process: mockProcess(),
    },
    AddMcpTool: (spec) => { vaultRegistered[spec.name] = spec; return { Withdraw() {} }; },
};
const vaultToolsEnabled = memoryStore(true);
const vaultSettings = memoryStore(initialStorageSettings());
const { createNotesEmbeddings } = require("../rune/opencode-kvasir/embeddings.js");
const { createNotesStorage } = require("../rune/opencode-kvasir/storage.js");
const vaultStorage = createNotesStorage(vaultCtx, { toolsEnabled: vaultToolsEnabled, storageSettings: vaultSettings });
const vaultEmbeddings = createNotesEmbeddings(vaultCtx, vaultStorage.notes);
vaultStorage.attachEmbeddings(vaultEmbeddings);
registerKvasirTools(vaultCtx, {
    notes: vaultStorage.notes, toolsEnabled: vaultToolsEnabled, storageSettings: vaultSettings,
    embeddings: vaultEmbeddings, storage: vaultStorage,
    onTool: (name, result, error) => events.push([name, result?.results?.length, !!error]),
});
const events = [];
const vaultCall = (name, args = {}, context = { directory: "C:/work/app" }) => vaultRegistered["kvasir_" + name].call(args, context);
try {
    await assert.rejects(async () => vaultCall("list"), /Vault/);
    for (const fail of [true, false]) {
        let finish;
        let startupSyncs = 0;
        const client = { onEvent() {}, onDisconnect() {}, request: () => new Promise(resolve => { finish = resolve; }) };
        const storage = createNotesStorage(vaultCtx, {
            storageSettings: memoryStore({ vaultPath }), embeddings: { client, sync: async () => { startupSyncs++; } },
        });
        const startup = storage.start();
        const ready = storage.ready();
        finish(fail ? null : { vaultId: "test", paths: {}, data: { notes: [] }, readOnly: true });
        await startup;
        assert.equal(startupSyncs, 0, "opening a Vault never starts embedding work");
        if (fail) await assert.rejects(ready);
        else { await ready; assert.equal(storage.statusInfo().readOnly, true); }
    }
    // Credentials travel only through the keychain and the sidecar's private input.
    {
        const settings = memoryStore({ ...initialStorageSettings(), vaultPath, vaultId: "test" });
        const manifest = fs.readFileSync(new URL("../rune/opencode-kvasir/plugin.toml", import.meta.url), "utf8");
        assert.match(manifest, /^capabilities\s*=\s*\[[^\]]*"secrets"/m);
        let saved, opened;
        const secrets = {
            GetAsync: async () => saved,
            SetAsync: async (_, key) => { saved = key; return true; },
        };
        const client = {
            onEvent() {}, onDisconnect() {},
            async request(method, params) {
                if (method === "embeddings.check") {
                    if (params.apiKey !== "test-key") throw new Error("Invalid key");
                    return {};
                }
                if (method === "storage.open") opened = params;
                else assert.equal(params.apiKey, undefined);
                return { ok: true, vaultId: "test", paths: { vaultPath, tasksRelative: true }, data: { notes: [] } };
            },
        };
        const storage = createNotesStorage({ services: { Secrets: secrets } }, {
            storageSettings: settings, embeddings: { client, sync: async () => {}, resync: async () => {} },
        });
        const remote = { vaultPath, embeddingProvider: "openrouter" };
        await assert.rejects(storage.applyStorage(remote), /API key/);
        await assert.rejects(storage.applyStorage(remote, { openRouterKey: "wrong" }), /Invalid key/);
        assert.equal(saved, undefined);
        assert.equal(settings.Get().embeddingProvider, "local");
        await storage.applyStorage(remote, { openRouterKey: "test-key" });
        assert.equal(settings.Get().embeddingProvider, "openrouter");
        assert.ok(!JSON.stringify(settings.Get()).includes("test-key"));
        opened = null;
        await storage.applyStorage(remote);
        assert.equal(opened.apiKey, "test-key");
        opened = null;
        await storage.start();
        assert.equal(opened.apiKey, "test-key");
        await storage.applyStorage({ vaultPath, embeddingProvider: "local" });
        assert.equal(opened.apiKey, undefined);
        assert.equal(opened.embeddingProvider, "local");
    }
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
    const nested = await vaultCall("folder_create", { title: "Nested", parent_id: projectRoot });
    assert.ok((await vaultCall("folders", { kind: "note" })).folders.some((folder) => folder.id === nested.folder_id));
    const nestedChild = await vaultCall("folder_create", { title: "Child", parent_id: nested.folder_id });
    const movedFolder = await vaultCall("folder_update", { folder_id: nestedChild.folder_id, title: "Renamed child", parent_id: projectRoot });
    assert.equal(movedFolder.title, "Renamed child");
    assert.equal(movedFolder.parent_id, projectRoot);
    assert.notEqual(movedFolder.folder_id, nestedChild.folder_id);
    assert.equal((await vaultCall("folder_remove", { folder_id: movedFolder.folder_id })).removed, true);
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
    const reviewField = await vaultCall("field_create", { label: "Review state", key: "review", type: "select", options: ["ready"], colors: { ready: "#123456" } });
    assert.equal((await vaultCall("fields")).fields.some((field) => field.key === reviewField.key), true);
    const changedField = await vaultCall("field_update", { field_key: reviewField.key, label: "Review", options: ["ready", "done"], show: false });
    assert.equal(changedField.label, "Review");
    await vaultCall("set_property", { note_id: card.task_id, field_key: reviewField.key, value: "ready" });
    assert.equal((await vaultCall("get", { note_id: card.task_id })).fields.review, "ready");
    assert.equal((await vaultCall("field_remove", { field_key: reviewField.key })).removed, true);
    assert.equal((await vaultCall("fields")).fields.some((field) => field.key === reviewField.key), false);
    const columnsBefore = (await vaultCall("columns")).columns;
    const reviewColumn = await vaultCall("column_create", { title: "Review" });
    const changedColumn = await vaultCall("column_update", { column_id: reviewColumn.column_id, title: "Reviewing", color: "accent", position: 1 });
    assert.equal(changedColumn.title, "Reviewing");
    assert.equal(changedColumn.position, 1);
    await vaultCall("move", { note_id: card.task_id, column_id: reviewColumn.column_id, position: 0 });
    await assert.rejects(() => vaultCall("column_remove", { column_id: reviewColumn.column_id }), /pass move_to/);
    const removedColumn = await vaultCall("column_remove", { column_id: reviewColumn.column_id, move_to: "todo" });
    assert.equal(removedColumn.moved, 1);
    assert.equal((await vaultCall("columns")).columns.length, columnsBefore.length);
    await vaultCall("column_remove", { column_id: "doing" });
    await vaultCall("column_remove", { column_id: "done" });
    await assert.rejects(() => vaultCall("column_remove", { column_id: "todo" }), /last column/);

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
    assert.equal((await vaultCall("reindex")).indexing, true);
    await vaultEmbeddings.reindex();
    const status = await vaultCall("index_status");
    assert.ok(status.rows > 0);
    assert.ok(status.dbDir.toLowerCase().includes(String(vaultStorage.settings().vaultId).toLowerCase()));
    const page = await vaultEmbeddings.overview({ scope_key: projectNote.scope });
    const chunk = page.chunks.find((row) => row.note_id === projectNote.note_id);
    assert.ok(chunk);
    assert.equal(vaultStorage.recentChunks().size, 0, "paging and kvasir_get are not chunk reads");
    const found = await vaultCall("semantic_search", { query: "alpha", project_directory: "C:/work/app" });
    assert.ok(found.results.some((row) => row.note_id === projectNote.note_id));
    assert.deepEqual(events.at(-1), ["semantic_search", found.results.length, false]);
    assert.equal(vaultStorage.recentChunks().get(chunk.chunk_id).updated_at, chunk.updated_at);
    assert.equal(vaultStorage.recentChunks().size, found.results.length);
    const foundCard = await vaultCall("semantic_search", { query: "SoloTitleOnlyCard", scope: "global", is_task: true });
    assert.ok(foundCard.results.some((row) => row.note_id === soloCard.task_id));
    assert.ok(vaultStorage.get().notes.find((n) => n.id === soloCard.task_id).readAt > 0);
    assert.ok(vaultStorage.get().notes.find((n) => n.id === projectNote.note_id).readAt > 0);

    const paged = await vaultCall("add_source", { title: "Emoji", value: "/emoji.txt", scope: "global" });
    const firstPage = await vaultCall("read_source", { source_id: paged.source_id, max_chars: 100 });
    assert.equal(firstPage.content, "а".repeat(99));
    assert.equal(firstPage.next_offset, 99);
    const secondPage = await vaultCall("read_source", { source_id: paged.source_id, offset: firstPage.next_offset, max_chars: 100 });
    assert.ok(secondPage.content.startsWith("😀"));
    const outside = await vaultCall("add_source", { title: "Outside", value: "/outside.txt", scope: "global" });
    await assert.rejects(() => vaultCall("read_source", { source_id: outside.source_id }), /saved passages/);
    const scopedStatus = await vaultCall("index_status", { scope: "project", project_directory: "C:/work/app" });
    assert.equal(scopedStatus.scope, "C:/work/app");
    const sourceFolder = await vaultCall("folder_create", { kind: "source", title: "Research" });
    assert.ok((await vaultCall("folders", { kind: "source" })).folders.some((folder) => folder.id === sourceFolder.folder_id));
    assert.equal((await vaultCall("folder_update", { kind: "source", folder_id: sourceFolder.folder_id, title: "References" })).title, "References");
    const { source_id } = await vaultCall("add_source", { title: "Guide", value: "https://example.org/manual", folder_id: sourceFolder.folder_id });
    assert.equal((await vaultCall("sources", { query: "Guide" })).sources[0].folder_id, sourceFolder.folder_id);
    await vaultCall("update", { note_id: projectNote.note_id, source_ids: [source_id] });
    assert.deepEqual((await vaultCall("get", { note_id: projectNote.note_id })).sources.map((source) => source.id), [source_id]);
    await vaultCall("source_update", { source_id, title: "Updated guide", description: "Краткое описание" });
    assert.equal((await vaultCall("read_source", { source_id })).description, "Краткое описание");
    await assert.rejects(() => vaultCall("source_index", { source_id, chunks: [" "] }), /non-empty/);
    const passages = ["ManualAlpha guide", "ManualBeta details"];
    assert.equal((await vaultCall("source_index", { source_id, chunks: passages })).total, 2);
    const beforeAppend = vaultStorage.get().sources.find((item) => item.id === source_id);
    assert.equal((await vaultCall("source_index", { source_id, chunks: [passages[1], "ManualGamma"], append: true })).total, 3);
    await assert.rejects(() => vaultStorage.setSourceIndex(beforeAppend, []), /индекс изменился/);
    const savedIndex = await vaultCall("source_index_get", { source_id });
    assert.deepEqual(savedIndex.chunks.map((row) => row.text), [...passages, "ManualGamma"]);
    assert.equal((await vaultCall("index_status")).sources, 0, "manual passages are stored separately until an explicit DB sync");
    await vaultEmbeddings.sync();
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
    await vaultEmbeddings.sync();
    assert.equal((await vaultCall("index_status")).sources, 0);
    assert.equal((await vaultCall("sources", { query: "Краткое" })).sources[0].id, source_id);
    await vaultCall("source_index", { source_id, chunks: ["One"] });
    await vaultCall("source_update", { source_id, value: "https://example.org/new" });
    assert.equal((await vaultCall("source_index_get", { source_id })).total, 0);
    assert.equal((await vaultCall("folder_remove", { kind: "source", folder_id: sourceFolder.folder_id })).removed, true);
    assert.equal((await vaultCall("sources", { query: "Updated guide" })).sources[0].folder_id, null);
    const removedSource = await vaultCall("remove_source", { source_id });
    assert.equal(removedSource.removed, true);
    assert.equal((await vaultCall("sources", { query: "Updated guide" })).sources.length, 0);
    assert.equal((await vaultCall("get", { note_id: projectNote.note_id })).sources.some((source) => source.id === source_id), false);
    const preservedFile = path.join(vaultBase, "source-preserved.txt");
    fs.writeFileSync(preservedFile, "keep");
    const pathSource = await vaultCall("add_source", { title: "Preserved file", value: preservedFile, scope: "global" });
    await vaultCall("remove_source", { source_id: pathSource.source_id });
    assert.equal(fs.readFileSync(preservedFile, "utf8"), "keep");
    assert.equal(files["/emoji.txt"].length, 221);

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

} finally {
    try { vaultEmbeddings.dispose(); } catch {}
    setTimeout(() => { try { fs.rmSync(vaultBase, { recursive: true, force: true }); } catch {} }, 200);
}
console.log("vault notes tools: ok");
