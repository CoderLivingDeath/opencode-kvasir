import { afterAll, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const model = createRequire(import.meta.url)("../../rune/opencode-kvasir/model.js");
import * as S from "../src/storage";

const temps: string[] = [];
function temp(prefix = "notes-storage-") {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    temps.push(dir);
    return dir;
}
const opened: any[] = [];
function open(params: any) {
    const result = S.openVault(params);
    opened.push(result.vaultId);
    return result;
}
function cleanup() {
    for (const id of opened.splice(0)) {
        try { S.closeVault({ vaultId: id }); } catch {}
    }
    for (const dir of temps.splice(0)) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
}
const localData = process.env.LOCALAPPDATA;
process.env.LOCALAPPDATA = temp();
afterAll(() => {
    if (localData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = localData;
    cleanup();
});

test("vault writes require ownership, even for an old lock", async () => {
    const vault = temp();
    let writes = 0;
    const write = () => S.withVaultLock(vault, () => ++writes);
    const mkdir = fs.mkdirSync;
    const mock = spyOn(fs, "mkdirSync").mockImplementation((p, opts) => {
        if (String(p).endsWith(".lock")) throw Object.assign(new Error("denied"), { code: "EACCES" });
        return mkdir(p, opts);
    });
    try {
        await expect(write()).rejects.toThrow("denied");
    } finally { mock.mockRestore(); }
    const lock = path.join(vault, ".rune-vault", ".lock");
    fs.mkdirSync(lock);
    fs.utimesSync(lock, 1, 1);
    const pending = write();
    await new Promise(resolve => setTimeout(resolve, 75));
    expect(writes).toBe(0);
    fs.rmdirSync(lock);
    expect(await pending).toBe(1);
});

test("two clients reuse project bindings and stale settings cannot undo a rebind", async () => {
    const base = temp();
    const params = { vaultPath: path.join(base, "Vault"), indexPath: path.join(base, "Index") };
    const { vaultId } = open(params);
    const project = { name: "App", createFolder: true };
    const { projectId } = await S.projectSave({ vaultId, project });
    const first = path.join(base, "app");
    const second = path.join(base, "other");
    const projectBindings = { [projectId]: first };
    S.closeVault({ vaultId });
    open({ ...params, projectBindings });
    S.closeVault({ vaultId });
    const server = open({ ...params, projectBindings: {} });
    expect(server.data.projectList[0].path).toBe(first);
    const reused = await S.projectSave({ vaultId, project, bindingPath: first });
    expect(reused.projectId).toBe(projectId);
    expect(reused.projects).toHaveLength(1);
    await S.updateBindings({ vaultId, projectBindings: { [projectId]: second } });
    S.closeVault({ vaultId });
    expect(open({ ...params, projectBindings }).data.projectList[0].path).toBe(second);
});


test("checkStorage validates roots, conflicts, and never creates folders", () => {
    const base = temp();
    const vault = path.join(base, "Vault Кириллица с пробелами");
    fs.mkdirSync(vault, { recursive: true });
    fs.writeFileSync(path.join(vault, "A.md"), "hello", "utf8");
    const tasks = path.join(base, "Tasks отдельно");
    const index = path.join(base, "Index");
    const ok = S.checkStorage({ vaultPath: vault, tasksPath: tasks, indexPath: index });
    expect(ok.ok).toBe(true);
    expect(ok.paths.vaultPath.toLowerCase()).toBe(vault.toLowerCase());
    expect(ok.paths.tasksPath.toLowerCase()).toBe(tasks.toLowerCase());
    expect(ok.detected.notes).toBe(1);
    expect(fs.existsSync(tasks)).toBe(false);
    expect(fs.existsSync(index)).toBe(false);

    const nested = S.checkStorage({ vaultPath: vault, tasksPath: path.join(vault, "other"), indexPath: index });
    expect(nested.ok).toBe(false);
    expect(nested.state).toBe("conflict");
    expect(nested.errors.some((e: any) => e.code === "NESTED_ROOT")).toBe(true);

    const same = S.checkStorage({ vaultPath: vault, tasksPath: vault, indexPath: index });
    expect(same.ok).toBe(false);
    expect(same.errors.some((e: any) => e.code === "SAME_ROOT")).toBe(true);

    const indexInside = S.checkStorage({ vaultPath: vault, tasksPath: tasks, indexPath: path.join(vault, "idx") });
    expect(indexInside.ok).toBe(false);
    expect(indexInside.errors.some((e: any) => e.code === "NESTED_ROOT")).toBe(true);

    const vaultInsideIndex = S.checkStorage({ vaultPath: path.join(index, "v"), tasksPath: tasks, indexPath: index });
    expect(vaultInsideIndex.ok).toBe(false);

    const relative = S.checkStorage({ vaultPath: "relative/path", tasksPath: null, indexPath: index });
    expect(relative.ok).toBe(false);
    expect(relative.errors.some((e: any) => e.code === "NOT_ABSOLUTE")).toBe(true);

    if (process.platform === "win32") {
        const root = S.checkStorage({ vaultPath: "C:\\", tasksPath: null, indexPath: index });
        expect(root.ok).toBe(false);
        expect(root.errors.some((e: any) => e.code === "ROOT_NOT_ALLOWED")).toBe(true);
    }

    const insideRune = S.checkStorage({ vaultPath: vault, tasksPath: path.join(vault, ".rune"), indexPath: index });
    expect(insideRune.ok).toBe(true);
    expect(insideRune.paths.tasksRelative).toBe(true);
    expect(insideRune.paths.tasksSetting).toBe(null);

    const newVault = path.join(base, "New Vault");
    const fresh = S.checkStorage({ vaultPath: newVault, tasksPath: null, indexPath: index });
    expect(fresh.ok).toBe(true);
    expect(fs.existsSync(newVault)).toBe(false);

    expect(() => S.safeResolve(vault, "../outside.md")).toThrow();
    expect(() => S.safeResolve(vault, "folder/../../outside.md")).toThrow();
    expect(S.safeResolve(vault, "folder/file.md").toLowerCase().startsWith(vault.toLowerCase())).toBe(true);
});

test("open existing vault without rewriting markdown; identities, aliases, ignored folders, duplicates", () => {
    const base = temp();
    const vault = path.join(base, "Vault");
    const tasks = path.join(base, "Tasks");
    const index = path.join(base, "Index");
    fs.mkdirSync(path.join(vault, "UI", "Nested"), { recursive: true });
    fs.mkdirSync(path.join(vault, ".obsidian"), { recursive: true });
    fs.mkdirSync(path.join(vault, ".git"), { recursive: true });
    fs.mkdirSync(path.join(vault, ".trash"), { recursive: true });
    fs.writeFileSync(path.join(vault, ".obsidian", "app.json"), "{}", "utf8");
    fs.writeFileSync(path.join(vault, ".git", "ignored.md"), "git", "utf8");
    fs.writeFileSync(path.join(vault, ".trash", "deleted.md"), "trash", "utf8");
    fs.writeFileSync(path.join(vault, "temp.tmp.md"), "tmp", "utf8");
    fs.writeFileSync(path.join(vault, "backup.bak"), "bak", "utf8");
    const bomContent = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from("---\r\n# keep this comment\r\ntags:\r\n  - development\r\naliases:\r\n  - Dock\r\n---\r\n\r\n# Архитектура\r\n\r\nСм. [[UI/Панель|Интерфейс]].\r\n", "utf8"),
    ]);
    const arch = path.join(vault, "Архитектура с пробелами.md");
    const panel = path.join(vault, "UI", "Панель.md");
    fs.writeFileSync(arch, bomContent);
    fs.writeFileSync(panel, "Без YAML\r\nстрока 2\r\n", "utf8");
    const beforeArch = fs.readFileSync(arch);
    const beforePanel = fs.readFileSync(panel);
    const result = open({ vaultPath: vault, tasksPath: tasks, indexPath: index, create: true, projectBindings: {} });
    expect(result.vaultId).toBeTruthy();
    expect(fs.existsSync(path.join(vault, ".rune-vault", "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(vault, ".rune-vault", "identities.json"))).toBe(true);
    expect(fs.existsSync(path.join(tasks, "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(tasks, "board.json"))).toBe(true);
    expect(Buffer.compare(beforeArch, fs.readFileSync(arch))).toBe(0);
    expect(Buffer.compare(beforePanel, fs.readFileSync(panel))).toBe(0);
    const notes = result.data.notes;
    expect(notes.length).toBe(2);
    const archNote = notes.find((n: any) => n.title === "Архитектура с пробелами");
    const panelNote = notes.find((n: any) => n.title === "Панель");
    expect(archNote.aliases).toEqual(["Dock"]);
    expect(archNote.tags).toEqual(["development"]);
    expect(archNote.body).toBe("\r\n# Архитектура\r\n\r\nСм. [[UI/Панель|Интерфейс]].\r\n");
    expect(archNote.folderId).toBe(null);
    expect(panelNote.folderId).toBe("UI");
    expect(panelNote.path).toBe("UI/Панель.md");
    expect(result.data.folders.some((f: any) => f.id === "UI/Nested")).toBe(true);
    // ignored entries are not notes
    expect(notes.some((n: any) => n.title.includes("ignored") || n.title.includes("deleted") || n.title.includes("temp"))).toBe(false);
    // Reopening keeps stable ids and does not rewrite markdown
    S.closeVault({ vaultId: result.vaultId });
    opened.pop();
    const again = open({ vaultPath: vault, tasksPath: tasks, indexPath: index, create: true });
    const archAgain = again.data.notes.find((n: any) => n.title === "Архитектура с пробелами");
    expect(archAgain.id).toBe(archNote.id);
    expect(Buffer.compare(beforeArch, fs.readFileSync(arch))).toBe(0);

    // Duplicate rune_id files are not merged and are reported.
    const dupVault = path.join(base, "DupVault");
    fs.mkdirSync(dupVault, { recursive: true });
    fs.writeFileSync(path.join(dupVault, "one.md"), "---\nrune_id: same-id\n---\none", "utf8");
    fs.writeFileSync(path.join(dupVault, "two.md"), "---\nrune_id: same-id\n---\ntwo", "utf8");
    const dup = open({ vaultPath: dupVault, tasksPath: path.join(base, "DupTasks"), indexPath: index, create: true });
    expect(dup.data.notes.length).toBe(2);
    expect(new Set(dup.data.notes.map((n: any) => n.id)).size).toBe(2);
    expect(dup.meta.duplicates.length).toBe(1);
    expect(dup.data.notes.find((n: any) => n.title === "one").body).toBe("one");
    expect(dup.data.notes.find((n: any) => n.title === "two").body).toBe("two");
});

test("note save: sanitized names, version conflict, atomic write, YAML/BOM/EOL preservation, malformed YAML", async () => {
    const base = temp();
    const vault = path.join(base, "Vault");
    const tasks = path.join(base, "Tasks");
    const index = path.join(base, "Index");
    const openResult = open({ vaultPath: vault, tasksPath: tasks, indexPath: index, create: true });
    const vid = openResult.vaultId;
    const created = await S.noteSave({ vaultId: vid, create: true, title: 'CON: bad/name?*', body: "hello\nworld" });
    expect(created.title).not.toMatch(/[<>:"/\\|?*]/);
    expect(created.title).not.toBe("CON");
    const file = path.join(vault, created.path);
    const raw = fs.readFileSync(file, "utf8");
    expect(raw).toContain('rune_id: "' + created.note_id + '"');
    expect(created.body).toBe("hello\nworld");

    const stale = await S.noteSave({ vaultId: vid, id: created.note_id, body: "other", baseHash: "stale" }).catch((e: any) => e);
    expect(stale).toBeInstanceOf(Error);
    expect(stale.code).toBe("VERSION_CONFLICT");
    expect(stale.details.current.body).toBe("hello\nworld");
    expect(fs.readFileSync(file, "utf8")).toBe(raw);

    const updated = await S.noteSave({ vaultId: vid, id: created.note_id, body: "updated text", baseHash: created.content_hash });
    expect(updated.body).toBe("updated text");
    expect(updated.updated_at).toBeGreaterThan(created.updated_at);

    // BOM + CRLF + comments preserved
    const preservePath = path.join(vault, "Preserve.md");
    const preserveBytes = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from("---\r\n# comment\r\nrune_id: preserve-id\r\ntags:\r\n  - a\r\n---\r\nold\r\nbody\r\n", "utf8"),
    ]);
    fs.writeFileSync(preservePath, preserveBytes);
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    const savedPreserve = await S.noteSave({ vaultId: vid, id: "preserve-id", body: "new\nline" });
    expect(savedPreserve.body).toBe("new\r\nline");
    const preserveAfter = fs.readFileSync(preservePath);
    expect(preserveAfter[0]).toBe(0xef);
    expect(preserveAfter[1]).toBe(0xbb);
    expect(preserveAfter[2]).toBe(0xbf);
    const textAfter = preserveAfter.toString("utf8");
    expect(textAfter).toContain("# comment\r\nrune_id: preserve-id");
    expect(textAfter).toContain("new\r\nline");

    // Damaged YAML is editable raw and header is not silently discarded
    const brokenPath = path.join(vault, "Broken.md");
    fs.writeFileSync(brokenPath, "---\ntags: [broken\nno closing delimiter\n[body", "utf8");
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    const brokenNote = S.getData(S.sessionFor({ vaultId: vid })).notes.find((n: any) => n.title === "Broken");
    expect(brokenNote).toBeTruthy();
    expect(brokenNote.body).toContain("tags: [broken");
    const savedBroken = await S.noteSave({ vaultId: vid, id: brokenNote.id, body: "---\ntags: [broken\nno closing delimiter\n[body\nedited" });
    expect(fs.readFileSync(brokenPath, "utf8")).toContain("tags: [broken");
    expect(savedBroken.body).toContain("edited");

    // Read-only vault keeps the original
    S.closeVault({ vaultId: vid });
    opened.pop();
    const ro = open({ vaultPath: vault, tasksPath: tasks, indexPath: index, create: true, readOnly: true });
    const beforeRo = fs.readFileSync(preservePath);
    const roError = await S.noteSave({ vaultId: ro.vaultId, id: "preserve-id", body: "blocked" }).catch((e: any) => e);
    expect(roError.code).toBe("READ_ONLY");
    expect(Buffer.compare(beforeRo, fs.readFileSync(preservePath))).toBe(0);
});

test("rename resolution, Markdown link updates, dryRun and path safety", async () => {
    const base = temp();
    const vault = path.join(base, "Vault");
    const tasks = path.join(base, "Tasks");
    const index = path.join(base, "Index");
    const openResult = open({ vaultPath: vault, tasksPath: tasks, indexPath: index, create: true });
    const vid = openResult.vaultId;
    const b = await S.noteSave({ vaultId: vid, create: true, title: "B", body: "B body" });
    const a = await S.noteSave({ vaultId: vid, create: true, title: "A", body: "[[B|bee]] and `[[B]]`\n```\n[[B]]\n```\n" });
    const c = await S.noteSave({ vaultId: vid, create: true, title: "C", body: "[[B]]" });
    const s1 = await S.noteSave({ vaultId: vid, create: true, title: "Same", body: "s1", folderId: "f1" });
    const s2 = await S.noteSave({ vaultId: vid, create: true, title: "Same", body: "s2", folderId: "f2" });
    const amb = await S.noteSave({ vaultId: vid, create: true, title: "Amb", body: "[[Same]]" });
    const dry = await S.noteMove({ vaultId: vid, id: b.note_id, title: "Renamed", dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.affectedLinks.length).toBe(2);
    expect(dry.requiresConfirmation).toBe(true);
    const moved = await S.noteMove({ vaultId: vid, id: b.note_id, title: "Renamed" });
    expect(moved.moved).toBe(true);
    expect(moved.updatedLinks.length).toBe(2);
    const data = S.getData(S.sessionFor({ vaultId: vid }));
    const aAfter = data.notes.find((n: any) => n.id === a.note_id);
    const cAfter = data.notes.find((n: any) => n.id === c.note_id);
    expect(aAfter.body).toContain("[[Renamed|bee]]");
    expect(aAfter.body).toContain("`[[B]]`");
    expect(aAfter.body).toContain("```\n[[B]]\n```");
    expect(cAfter.body).toContain("[[Renamed]]");
    // ambiguous link is not changed
    const renSame = await S.noteMove({ vaultId: vid, id: s1.note_id, title: "SameOne" });
    expect(renSame.ambiguousLinks.length >= 0).toBe(true);
    const ambAfter = S.getData(S.sessionFor({ vaultId: vid })).notes.find((n: any) => n.id === amb.note_id);
    expect(ambAfter.body).toContain("[[Same]]");
    const esc = await S.noteMove({ vaultId: vid, id: s2.note_id, folderId: "../outside" }).catch((e: any) => e);
    expect(esc.code).toBe("OUTSIDE_ROOT");
    const badTask = await S.taskSave({ vaultId: vid, id: "../evil", title: "x" }).catch((e: any) => e);
    expect(badTask.code).toBe("INVALID_ID");
});

test("tasks: one card per file, link/unlink dedupe, scope, trash and restore", async () => {
    const base = temp();
    const vault = path.join(base, "Vault");
    const tasks = path.join(base, "Tasks");
    const index = path.join(base, "Index");
    const openResult = open({ vaultPath: vault, tasksPath: tasks, indexPath: index, create: true });
    const vid = openResult.vaultId;
    const projA = await S.projectSave({ vaultId: vid, project: { name: "App A", createFolder: true }, bindingPath: "C:\\proj\\a" });
    const projB = await S.projectSave({ vaultId: vid, project: { name: "App B", createFolder: true }, bindingPath: "C:\\proj\\b" });
    const task1 = await S.taskSave({ vaultId: vid, title: "Task 1", projectId: projA.projectId, fields: { priority: "high" } });
    const task2 = await S.taskSave({ vaultId: vid, title: "Task 2", projectId: projA.projectId });
    const task1File = path.join(tasks, "tasks", task1.task_id + ".json");
    const task2File = path.join(tasks, "tasks", task2.task_id + ".json");
    expect(fs.existsSync(task1File)).toBe(true);
    const task2Before = fs.readFileSync(task2File, "utf8");
    const task1StatBefore = fs.statSync(task1File).mtimeMs;
    await Bun.sleep(15);
    await S.taskSave({ vaultId: vid, id: task1.task_id, status: "doing", order: 12, fields: { due: "2026-12-20" } });
    expect(fs.readFileSync(task2File, "utf8")).toBe(task2Before);
    expect(fs.readFileSync(task1File, "utf8")).not.toBe("");
    const card = JSON.parse(fs.readFileSync(task1File, "utf8"));
    expect(card).toMatchObject({ version: 1, id: task1.task_id, title: "Task 1", status: "doing", order: 12, fields: { priority: "high", due: "2026-12-20" } });
    // only one file changed (single card write)
    const filesBefore = fs.readdirSync(path.join(tasks, "tasks")).map((name) => [name, fs.statSync(path.join(tasks, "tasks", name)).mtimeMs]);
    await S.taskSave({ vaultId: vid, id: task1.task_id, fields: { priority: "low" } });
    const filesAfter = fs.readdirSync(path.join(tasks, "tasks")).map((name) => [name, fs.statSync(path.join(tasks, "tasks", name)).mtimeMs]);
    expect(filesAfter.find(([n]) => n === task2.task_id + ".json")![1]).toBe(filesBefore.find(([n]) => n === task2.task_id + ".json")![1]);

    const noteA = await S.noteSave({ vaultId: vid, create: true, title: "Note A", body: "alpha", projectId: projA.projectId });
    const noteB = await S.noteSave({ vaultId: vid, create: true, title: "Note B", body: "beta", projectId: projB.projectId });
    const cross = await S.taskLink({ vaultId: vid, taskId: task1.task_id, noteId: noteB.note_id }).catch((e: any) => e);
    expect(cross.code).toBe("CROSS_SCOPE");
    const linked = await S.taskLink({ vaultId: vid, taskId: task1.task_id, noteId: noteA.note_id });
    expect(linked.task_id).toBe(task1.task_id);
    const dedupe = await S.taskLink({ vaultId: vid, taskId: task2.task_id, noteId: noteA.note_id });
    expect(dedupe.existing).toBe(true);
    expect(dedupe.task_id).toBe(task1.task_id);
    const createdFromTask = await S.taskLink({ vaultId: vid, taskId: task2.task_id, createNote: true, title: "Task 2 note", body: "created" });
    expect(createdFromTask.note_id).toBeTruthy();
    expect(fs.existsSync(path.join(vault, "Projects", "App A", "Task 2 note.md"))).toBe(true);
    const unlinked = await S.taskLink({ vaultId: vid, taskId: task2.task_id, unlink: true });
    expect(unlinked.note_id).toBe(null);
    expect(fs.existsSync(path.join(vault, "Projects", "App A", "Task 2 note.md"))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(tasks, "tasks", task2.task_id + ".json"), "utf8")).noteId).toBe(null);

    // Trash note: only .md moves, card remains and unlinks.
    const trashedNote = await S.storageTrash({ vaultId: vid, kind: "note", id: noteA.note_id });
    expect(trashedNote.kind).toBe("note");
    expect(fs.existsSync(path.join(vault, noteA.path))).toBe(false);
    const task1After = JSON.parse(fs.readFileSync(task1File, "utf8"));
    expect(task1After.noteId).toBe(null);
    expect(fs.existsSync(task1File)).toBe(true);
    const restoredNote = await S.storageRestore({ vaultId: vid, trashId: trashedNote.trash_id });
    expect(restoredNote.restored).toBe(true);
    expect(fs.existsSync(path.join(vault, noteA.path))).toBe(true);

    // Trash task: only card moves, note stays.
    const trashedTask = await S.storageTrash({ vaultId: vid, kind: "task", id: task1.task_id });
    expect(trashedTask.kind).toBe("task");
    expect(fs.existsSync(task1File)).toBe(false);
    expect(fs.existsSync(path.join(vault, noteA.path))).toBe(true);
    const restoredTask = await S.storageRestore({ vaultId: vid, trashId: trashedTask.trash_id });
    expect(restoredTask.restored).toBe(true);
    expect(fs.existsSync(task1File)).toBe(true);
});

test("corrupt cards, corrupt board, missing tasks and unavailable vault do not wipe data", async () => {
    const base = temp();
    const vault = path.join(base, "Vault");
    const tasks = path.join(base, "Tasks");
    const index = path.join(base, "Index");
    const openResult = open({ vaultPath: vault, tasksPath: tasks, indexPath: index, create: true });
    const vid = openResult.vaultId;
    const note = await S.noteSave({ vaultId: vid, create: true, title: "Good note", body: "safe" });
    const task = await S.taskSave({ vaultId: vid, title: "Good task" });
    fs.writeFileSync(path.join(tasks, "tasks", "broken.json"), "{not json", "utf8");
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    let data = S.getData(S.sessionFor({ vaultId: vid }));
    expect(data.notes.some((n: any) => n.id === note.note_id)).toBe(true);
    expect(data.notes.some((n: any) => n.taskId === task.task_id)).toBe(true);
    expect(data.meta.broken.some((b: any) => b.path === "tasks/broken.json")).toBe(true);
    const corruptSave = await S.taskSave({ vaultId: vid, id: "broken", title: "x" }).catch((e: any) => e);
    expect(corruptSave.code).toBe("CORRUPT_CARD");
    expect(fs.readFileSync(path.join(tasks, "tasks", "broken.json"), "utf8")).toBe("{not json");

    // Corrupt board: notes/read work, board writes blocked.
    fs.writeFileSync(path.join(tasks, "board.json"), "{bad board", "utf8");
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    data = S.getData(S.sessionFor({ vaultId: vid }));
    expect(data.notes.some((n: any) => n.id === note.note_id)).toBe(true);
    const boardErr = await S.boardSave({ vaultId: vid, board: { columns: [] } }).catch((e: any) => e);
    expect(["CORRUPT_BOARD", "INVALID_COLUMNS"].includes(boardErr.code)).toBe(true);
    const boardErr2 = await S.boardSave({ vaultId: vid, board: { columns: [{ id: "x", title: "X", color: "accent" }] } }).catch((e: any) => e);
    expect(boardErr2.code).toBe("CORRUPT_BOARD");
    await S.noteSave({ vaultId: vid, id: note.note_id, body: "still editable" });

    // Restore board, then simulate missing tasks folder.
    fs.writeFileSync(path.join(tasks, "board.json"), JSON.stringify(S.defaultBoard(), null, 2), "utf8");
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    const tasksDir = path.join(tasks, "tasks");
    const movedDir = path.join(base, "tasks-moved");
    fs.renameSync(tasksDir, movedDir);
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    data = S.getData(S.sessionFor({ vaultId: vid }));
    expect(data.notes.some((n: any) => n.taskId === task.task_id)).toBe(true);
    const taskWrite = await S.taskSave({ vaultId: vid, id: task.task_id, title: "blocked" }).catch((e: any) => e);
    expect(taskWrite.code).toBe("TASKS_UNAVAILABLE");
    const noteWhileTasksLost = await S.noteSave({ vaultId: vid, id: note.note_id, body: "notes still work" });
    expect(noteWhileTasksLost.body).toBe("notes still work");
    fs.renameSync(movedDir, tasksDir);
    S.rescanSession(S.sessionFor({ vaultId: vid }));

    // Simulate unavailable vault folder: data remains in memory, writes blocked, then recovers.
    const vaultMoved = path.join(base, "Vault-moved");
    const vaultSession = S.sessionFor({ vaultId: vid });
    for (const watcher of vaultSession.watchers.splice(0)) { try { watcher.close(); } catch {} }
    if (vaultSession.pollTimer) { clearInterval(vaultSession.pollTimer); vaultSession.pollTimer = null; }
    fs.renameSync(vault, vaultMoved);
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    data = S.getData(S.sessionFor({ vaultId: vid }));
    expect(data.notes.some((n: any) => n.id === note.note_id)).toBe(true);
    expect(S.storageStatus({ vaultId: vid }).status).toBe("unavailable");
    const blocked = await S.noteSave({ vaultId: vid, id: note.note_id, body: "blocked" }).catch((e: any) => e);
    expect(blocked.code).toBe("VAULT_UNAVAILABLE");
    fs.renameSync(vaultMoved, vault);
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    expect(S.storageStatus({ vaultId: vid }).status).not.toBe("unavailable");
    const afterRecovery = await S.noteSave({ vaultId: vid, id: note.note_id, body: "recovered" });
    expect(afterRecovery.body).toBe("recovered");
});

test("external edit, rename and delete are reconciled with stable identities and lost links", async () => {
    const base = temp();
    const vault = path.join(base, "Vault");
    const tasks = path.join(base, "Tasks");
    const index = path.join(base, "Index");
    const openResult = open({ vaultPath: vault, tasksPath: tasks, indexPath: index, create: true });
    const vid = openResult.vaultId;
    const note = await S.noteSave({ vaultId: vid, create: true, title: "Foreign", body: "original" });
    const noteFile = path.join(vault, note.path);
    // Strip rune_id frontmatter to simulate a foreign file managed only by identities.json.
    fs.writeFileSync(noteFile, "original", "utf8");
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    let data = S.getData(S.sessionFor({ vaultId: vid }));
    expect(data.notes.find((n: any) => n.title === "Foreign").id).toBe(note.note_id);
    const task = await S.taskSave({ vaultId: vid, title: "Linked", noteId: note.note_id });

    const renamedFile = path.join(vault, "Renamed.md");
    fs.renameSync(noteFile, renamedFile);
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    data = S.getData(S.sessionFor({ vaultId: vid }));
    const renamed = data.notes.find((n: any) => n.title === "Renamed");
    expect(renamed).toBeTruthy();
    expect(renamed.id).toBe(note.note_id);
    const renamedTask = data.notes.find((n: any) => n.taskId === task.task_id);
    expect(renamedTask.noteId).toBe(note.note_id);

    // External edit visible in snapshot and changes delta
    const revBefore = S.storageStatus({ vaultId: vid }).revision;
    fs.writeFileSync(renamedFile, "edited externally", "utf8");
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    data = S.getData(S.sessionFor({ vaultId: vid }));
    expect(data.notes.find((n: any) => n.id === note.note_id).body).toBe("edited externally");
    const changes = S.storageChanges({ vaultId: vid, since: revBefore });
    expect(changes.reset).toBe(false);
    expect(changes.changes.notes.some((n: any) => n.id === note.note_id)).toBe(true);

    // External delete: note disappears, linked card stays and reports missing link
    const revBeforeDelete = S.storageStatus({ vaultId: vid }).revision;
    fs.unlinkSync(renamedFile);
    S.rescanSession(S.sessionFor({ vaultId: vid }));
    data = S.getData(S.sessionFor({ vaultId: vid }));
    expect(data.notes.some((n: any) => n.id === note.note_id && n.isNote && !n.isTask)).toBe(false);
    const orphan = data.notes.find((n: any) => n.taskId === task.task_id);
    expect(orphan).toBeTruthy();
    expect(orphan.missingNoteId).toBe(note.note_id);
    expect(data.meta.missingNotes.some((m: any) => m.taskId === task.task_id && m.noteId === note.note_id)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(tasks, "tasks", task.task_id + ".json"), "utf8")).noteId).toBe(note.note_id);
    const delta = S.storageChanges({ vaultId: vid, since: revBeforeDelete });
    expect(delta.reset).toBe(false);
});

test("local draft journal saves, lists and clears drafts without touching the vault", () => {
    const base = temp();
    const draftsFile = path.join(base, "drafts.json");
    const prev = process.env.NOTES_DRAFTS_FILE;
    process.env.NOTES_DRAFTS_FILE = draftsFile;
    try {
        const saved = S.draftSave({ vaultId: "vault-1", noteId: "note-1", title: "Draft", body: "unsaved text", baseHash: "abc", savedAt: 100 });
        expect(saved.saved).toBe(true);
        expect(fs.existsSync(draftsFile)).toBe(true);
        const list = S.draftList({ vaultId: "vault-1" });
        expect(list.drafts.length).toBe(1);
        expect(list.drafts[0]).toMatchObject({ noteId: "note-1", title: "Draft", body: "unsaved text", baseHash: "abc" });
        expect(S.draftList({ vaultId: "vault-2" }).drafts.length).toBe(0);
        S.draftClear({ vaultId: "vault-1", noteId: "note-1" });
        expect(S.draftList({ vaultId: "vault-1" }).drafts.length).toBe(0);
    } finally {
        if (prev === undefined) delete process.env.NOTES_DRAFTS_FILE; else process.env.NOTES_DRAFTS_FILE = prev;
    }
});

test("board defaults stay in sync between client and server", () => {
    expect(S.defaultBoard().columns).toEqual(model.defaultColumns());
    expect(S.defaultFields()).toEqual(model.defaultFields());
});
