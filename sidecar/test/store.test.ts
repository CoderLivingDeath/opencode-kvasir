import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "notes-embed-"));
process.env.NOTES_EMBED_FAKE = "1";
process.env.NOTES_EMBED_DB = path.join(tempDir, "lancedb");
process.env.NOTES_EMBED_TABLE = "test_chunks";

const { overview, reindexNotes, searchNotes, status, syncNotes } = await import("../src/store");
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
