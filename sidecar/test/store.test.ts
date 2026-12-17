import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "notes-embed-"));
process.env.NOTES_EMBED_FAKE = "1";
process.env.NOTES_EMBED_DB = path.join(tempDir, "lancedb");
process.env.NOTES_EMBED_TABLE = "test_chunks";

const { overview, reindexNotes, searchNotes, status, syncNotes, setIndexConfig, closeIndexConnections } = await import("../src/store");
const { chunkNote, hashNote } = await import("../src/chunk");

const project = "C:\\repos\\template";
const baseNotes = [
    {
        id: "n1",
        title: "Mermaid: процесс заметки",
        body: "## Граф работы с заметкой\n\nflowchart TD\n  A[Заметка] --> B{На доске?}",
        project,
        isTask: false,
        updatedAt: 10,
    },
    {
        id: "n2",
        title: "SSH: конфиги и подключение",
        body: "## Где лежит\n\nКонфиг ssh в ~/.ssh/config, ключи в ~/.ssh.",
        project: null,
        isTask: false,
        updatedAt: 20,
    },
    {
        id: "n3",
        title: "Задача: проверить канбан",
        body: "**Assignee:** Oleg\n\nПеренести карточку в In progress и проверить drag and drop.",
        project,
        folderId: "folder-1",
        isTask: true,
        status: "todo",
        updatedAt: 30,
    },
];

afterAll(() => {
    try {
        fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
});

test("chunking and hashing", () => {
    const chunks = chunkNote({ id: "x", title: "T", body: "one\n\ntwo" });
    expect(chunks.length).toBe(1);
    expect(chunks[0].text).toContain("one");
    expect(chunkNote({ id: "x", body: "   " }).length).toBe(0);
    const long = chunkNote({ id: "x", body: ("word ".repeat(800)).trim() });
    expect(long.length).toBeGreaterThan(1);
    expect(long.every((chunk) => chunk.text.length <= 1800)).toBe(true);
    const body = "a".repeat(1800) + "b".repeat(1700);
    const pieces = chunkNote({ id: "x", body });
    expect(pieces.map(({ text }, i) => i ? text.slice(200) : text).join("")).toBe(body);
    expect(hashNote({ id: "x", title: "A", body: "B" })).not.toBe(hashNote({ id: "x", title: "A", body: "C" }));
});

test("sync, search and incremental updates", async () => {
    const first = await syncNotes(baseNotes);
    expect(first.chunks).toBeGreaterThanOrEqual(3);
    expect(first.added).toBe(3);
    expect(first.updated).toBe(0);
    expect(first.totalRows).toBe(first.chunks);
    expect(first.databases.length).toBe(2);

    const st = await status();
    expect(st.hasTable).toBe(true);
    expect(st.rows).toBe(first.chunks);
    expect(st.notes).toBe(3);
    expect(st.sizeBytes).toBeGreaterThan(0);
    expect(st.databases.length).toBe(2);
    const projectDb = first.databases.find((item: any) => item.scope === project);
    const globalDb = first.databases.find((item: any) => item.scope === "global");
    expect(projectDb.dir).not.toBe(globalDb.dir);

    const view = await overview({ limit: 10, scope_key: project });
    expect(view.total).toBe(projectDb.rows);
    expect(view.chunks.length).toBe(projectDb.rows);
    expect(view.chunks.every((chunk: any) => chunk.scope === project)).toBe(true);
    expect(view.chunks[0].text).toBeTruthy();
    expect(view.chunks[0].vector).toBeUndefined();
    expect(view.sizeBytes).toBe(projectDb.sizeBytes);
    const globalView = await overview({ limit: 10, scope_key: "global" });
    expect(globalView.chunks.length).toBe(globalDb.rows);
    expect(globalView.chunks.every((chunk: any) => chunk.scope === "global")).toBe(true);

    const same = await syncNotes(baseNotes);
    expect(same.added).toBe(0);
    expect(same.updated).toBe(0);
    expect(same.chunks).toBe(0);
    expect(same.unchanged).toBe(3);

    const search = await searchNotes({ query: "mermaid граф заметки", k: 5, scope_keys: [project] });
    expect(search.results.length).toBeGreaterThan(0);
    expect(search.results[0].note_id).toBe("n1");

    const globalOnly = await searchNotes({ query: "ssh конфиг ключи", k: 5, scope_keys: ["global"] });
    expect(globalOnly.results.length).toBeGreaterThan(0);
    expect(globalOnly.results.every((row: any) => row.scope === "global")).toBe(true);
    expect(globalOnly.results[0].note_id).toBe("n2");

    const folderOnly = await searchNotes({ query: "канбан drag", k: 5, scope_keys: [project], folder_id: "folder-1" });
    expect(folderOnly.results.length).toBeGreaterThan(0);
    expect(folderOnly.results.every((row: any) => row.folder_id === "folder-1")).toBe(true);

    const taskOnly = await searchNotes({ query: "канбан drag", k: 5, scope_keys: [project], is_task: true });
    expect(taskOnly.results.length).toBeGreaterThan(0);
    expect(taskOnly.results.every((row: any) => row.is_task === true)).toBe(true);

    const changed = baseNotes.map((note) => note.id === "n3" ? { ...note, body: "Новое описание: проверить roadmap и gantt." } : note);
    const update = await syncNotes(changed);
    expect(update.updated).toBe(1);
    expect(update.added).toBe(0);
    expect(update.unchanged).toBe(2);
    const newSearch = await searchNotes({ query: "roadmap gantt", k: 5, scope_keys: [project] });
    expect(newSearch.results[0].note_id).toBe("n3");

    const removed = await syncNotes(changed.filter((note) => note.id !== "n2"));
    expect(removed.removed).toBe(1);
    const afterRemove = await searchNotes({ query: "ssh конфиг", k: 5, scope_keys: ["global"] });
    expect(afterRemove.results.length).toBe(0);

    const rebuilt = await reindexNotes(changed.filter((note) => note.id !== "n2"));
    expect(rebuilt.chunks).toBeGreaterThanOrEqual(2);
    expect(rebuilt.totalRows).toBe(rebuilt.chunks);
}, 30000);

test("delta sync preserves unrelated notes and overview pages rows", async () => {
    const project = "C:\\repos\\delta";
    const docs = [
        { id: "d1", title: "Alpha", body: "alpha unique oldword", project, isTask: false, updatedAt: 1 },
        { id: "d2", title: "Beta", body: "beta shared content", project, isTask: false, updatedAt: 2 },
        { id: "d3", title: "Gamma", body: "gamma untouched content", project, isTask: false, updatedAt: 3 },
    ];
    await syncNotes(docs, false, { delta: true });
    const full = await overview({ scope_key: project, limit: 10 });
    expect(full.total).toBeGreaterThanOrEqual(3);
    const page = await overview({ scope_key: project, limit: 1, offset: 1 });
    expect(page.total).toBe(full.total);
    expect(page.chunks.length).toBe(1);
    expect(page.offset).toBe(1);
    const next = await overview({ scope_key: project, limit: 1, offset: 2 });
    expect(next.chunks[0].chunk_id).not.toBe(page.chunks[0].chunk_id);
    const focused = await overview({ scope_key: project, chunk_id: next.chunks[0].chunk_id, limit: 1 });
    expect(focused.chunks).toEqual(next.chunks);
    expect((await overview({ scope_key: project, chunk_id: "missing'chunk" })).chunks).toEqual([]);
    const changed = { ...docs[1], body: "beta replaced freshword", updatedAt: 20 };
    const delta = await syncNotes([changed], false, { delta: true, removed: [{ id: "d1", project }] });
    expect(delta.removed).toBe(1);
    expect(delta.updated).toBe(1);
    expect((await searchNotes({ query: "oldword", k: 5, scope_keys: [project] })).results.some((row) => row.note_id === "d1")).toBe(false);
    expect((await searchNotes({ query: "freshword", k: 5, scope_keys: [project] })).results[0].note_id).toBe("d2");
    expect((await searchNotes({ query: "untouched", k: 5, scope_keys: [project] })).results.length).toBeGreaterThan(0);
    const moved = { ...changed, status: "done", updatedAt: 21, folderId: "new", isTask: true };
    const meta = await syncNotes([moved], false, { delta: true });
    expect(meta.chunks).toBe(0);
    expect(meta.updated).toBe(1);
    const hits = await searchNotes({ query: "freshword", scope_keys: [project], folder_id: "new", is_task: true });
    expect(hits.results[0]).toMatchObject({ note_id: "d2", updated_at: 21, status: "done" });
}, 30000);
test("vault index isolation and rebuild after deleting index folder", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "notes-index-vault-"));
    try {
        setIndexConfig({ rootDir: root, vaultId: "vault-a" });
        const project = "C:\\vault-scope";
        const docs = [
            { id: "v1", title: "Vault A note", body: "isolated alpha content", project, isTask: false, updatedAt: 1 },
            { id: "v2", title: "Vault A task", body: "isolated task only card", project: null, isTask: true, status: "todo", updatedAt: 2 },
        ];
        await syncNotes(docs);
        let st = await status();
        expect(st.dbDir.toLowerCase()).toContain(path.join(root, "vault-a").toLowerCase());
        expect(st.notes).toBe(2);
        expect(st.tasks).toBe(1);
        const hitA = await searchNotes({ query: "isolated alpha", scope_keys: [project] });
        expect(hitA.results.some((row: any) => row.note_id === "v1")).toBe(true);
        setIndexConfig({ rootDir: root, vaultId: "vault-b" });
        await closeIndexConnections();
        st = await status();
        expect(st.dbDir.toLowerCase()).toContain(path.join(root, "vault-b").toLowerCase());
        expect(st.notes).toBe(0);
        await syncNotes([{ id: "vb", title: "Other vault", body: "beta content", project, isTask: false, updatedAt: 3 }]);
        const hitB = await searchNotes({ query: "beta content", scope_keys: [project] });
        expect(hitB.results.map((row: any) => row.note_id)).toEqual(["vb"]);
        await closeIndexConnections();
        fs.rmSync(path.join(root, "vault-b"), { recursive: true, force: true });
        const missing = await searchNotes({ query: "beta content", scope_keys: [project] });
        expect(missing.results.length).toBe(0);
        expect((missing as any).indexMissing).toBe(true);
        const rebuilt = await reindexNotes([{ id: "vb", title: "Other vault", body: "beta content", project, isTask: false, updatedAt: 3 }]);
        expect(rebuilt.added).toBe(1);
        const hitAfter = await searchNotes({ query: "beta content", scope_keys: [project] });
        expect(hitAfter.results[0].note_id).toBe("vb");
    } finally {
        setIndexConfig(null);
        await closeIndexConnections();
        try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
    }
}, 30000);

test("status for one scope and text fallback when embedding is slow", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "notes-index-scope-"));
    try {
        setIndexConfig({ rootDir: root, vaultId: "scope-check" });
        const project = "C:\\scope-check";
        await syncNotes([
            { id: "g", title: "Global", body: "alpha text", project: null, updatedAt: 1 },
            { id: "p", title: "Project", body: "beta text", project, updatedAt: 1 },
        ]);
        const all = await status();
        expect(all.notes).toBe(2);
        const one = await status({ scope_key: project });
        expect(one.notes).toBe(1);
        expect(one.rows).toBe(1);
        expect((await searchNotes({ query: "beta text", scope_keys: [project] })).results[0].note_id).toBe("p");
        process.env.NOTES_EMBED_FAKE_DELAY_MS = "250";
        process.env.NOTES_SEARCH_EMBED_TIMEOUT_MS = "40";
        const started = Date.now();
        const textOnly = await searchNotes({ query: "beta text", scope_keys: [project] });
        const elapsed = Date.now() - started;
        expect(textOnly.results.some((row: any) => row.note_id === "p" || row.note_id === "g")).toBe(true);
        expect(textOnly.partial).toBe(true);
        expect(elapsed).toBeLessThan(200);
    } finally {
        delete process.env.NOTES_EMBED_FAKE_DELAY_MS;
        delete process.env.NOTES_SEARCH_EMBED_TIMEOUT_MS;
        setIndexConfig(null);
        await closeIndexConnections();
        try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
    }
}, 30000);
