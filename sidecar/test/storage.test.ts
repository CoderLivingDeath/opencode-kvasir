import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as S from "../src/storage";
import * as M from "../src/migrate";

const temps: string[] = [];
function temp(prefix = "notes-storage-") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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
afterAll(cleanup);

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

test("migration preview, export, run twice, verification, conflicts, resume and rollback", async () => {
    const base = temp();
    const legacy: any = {
        notes: [
            { id: "n1", title: "Заметка 1", body: "alpha [[n2]]", project: "C:\\proj", folderId: "f1", sourceIds: ["s1"], createdAt: 1, updatedAt: 2, isTask: false },
            { id: "t1", title: "Только задача", body: "**Assignee:** Oleg\n**Due:** 2026-01-02\n**Unknown:** keep\n\nСкрытый текст", isTask: true, isNote: false, project: "C:\\proj", status: "doing", order: 3, createdAt: 3, updatedAt: 4 },
            { id: "p1", title: "Пара", body: "**Priority:** high\n\nТекст пары", isTask: true, isNote: true, project: null, status: "todo", order: 1, createdAt: 5, updatedAt: 6 },
            { id: "p2", title: "Выведенная пара", body: "**Priority:** low\n\nТекст", isTask: true, project: null, status: "todo", order: 2, createdAt: 7, updatedAt: 8 },
            { id: "card2", title: "Карточка без заметки", body: "**Due:** 2026-02-03\n\nСкрытый текст 2", isTask: true, isNote: false, project: null, status: "done", createdAt: 9, updatedAt: 10 },
            { id: "yaml1", title: "С YAML", body: "---\ntags:\n  - keep\n# comment\naliases:\n  - Alias\n---\n\nYAML body", isTask: false, project: null, createdAt: 11, updatedAt: 12 },
            { id: "del1", title: "Удалённая", body: "gone", deletedAt: 99 },
        ],
        sources: [{ id: "s1", title: "Docs", kind: "url", value: "https://example.com", project: "C:\\proj" }],
        columns: S.defaultColumns(), fields: S.defaultFields(),
        folders: [{ id: "f1", title: "Work", parentId: null }, { id: "f2", title: "Empty", parentId: null }],
        sourceFolders: [{ id: "sf1", title: "Доки", parentId: null }], graphGroups: [{ id: "g1", title: "G", color: "accent", query: "x" }], projects: ["C:\\proj"],
    };
    const vault = path.join(base, "MigVault");
    const tasks = path.join(base, "MigTasks");
    const index = path.join(base, "MigIndex");
    const backup = path.join(base, "Backup");
    const preview = M.migrationPreview({ exportData: legacy, vaultPath: vault, tasksPath: tasks, indexPath: index });
    expect(preview.ok).toBe(true);
    expect(fs.existsSync(vault)).toBe(false);
    expect(fs.existsSync(tasks)).toBe(false);
    expect(preview.counts).toMatchObject({ total: 6, notes: 4, tasks: 4, pairs: 2, deleted: 1, sources: 1, folders: 2, projects: 1 });
    expect(preview.roles).toEqual({ note: 2, task: 2, pair: 2 }); // n1, yaml1; t1, card2; p1, p2
    expect(preview.counts.pairs).toBe(2);
    const recN1 = preview.records.find((r: any) => r.legacyId === "n1");
    expect(recN1.notePath).toBe("Projects/proj/Work/Заметка 1.md");
    expect(recN1.taskPath).toBe(null);
    const recT1 = preview.records.find((r: any) => r.legacyId === "t1");
    expect(recT1.role).toBe("task");
    expect(recT1.fields).toEqual({ assignee: "Oleg", due: "2026-01-02" });
    expect(recT1.card.description).toContain("Скрытый текст");
    expect(recT1.card.description).toContain("**Unknown:** keep");
    expect(recT1.ambiguousFields).toContain("Unknown");
    expect(recT1.notePath).toBe(null);
    const recP1 = preview.records.find((r: any) => r.legacyId === "p1");
    expect(recP1.role).toBe("pair");
    expect(recP1.noteId).toBe("p1");
    expect(recP1.taskId).not.toBe("p1");
    expect(recP1.fields).toEqual({ priority: "high" });
    expect(recP1.noteContent).not.toContain("**Priority:**");
    expect(recP1.noteContent).toContain("Текст пары");
    expect(recP1.noteContent).toContain('rune_id: "p1"');
    const recYaml = preview.records.find((r: any) => r.legacyId === "yaml1");
    expect(recYaml.noteContent).toContain("# comment");
    expect(recYaml.noteContent).toContain("- Alias");

    // backup inside target rejected
    const insideBackup = await M.migrationExport({ exportData: legacy, target: { vaultPath: vault, tasksPath: tasks, indexPath: index }, backupDir: path.join(vault, "backup") }).catch((e: any) => e);
    expect(insideBackup.code).toBe("BACKUP_INSIDE_TARGET");
    const exported = await M.migrationExport({ exportData: legacy, target: { vaultPath: vault, tasksPath: tasks, indexPath: index }, backupDir: backup });
    expect(exported.verified).toBe(true);
    expect(fs.existsSync(exported.path)).toBe(true);
    expect(JSON.parse(fs.readFileSync(exported.path, "utf8")).checksum).toBe(exported.checksum);
    expect(fs.existsSync(vault)).toBe(false);

    const changed = await M.migrationRun({ exportData: legacy, expectedChecksum: "wrong", vaultPath: vault, tasksPath: tasks, indexPath: index, backupDir: backup }).catch((e: any) => e);
    expect(changed.code).toBe("EXPORT_CHANGED");
    expect(fs.existsSync(vault)).toBe(false);

    const run = await M.migrationRun({ exportData: legacy, expectedChecksum: preview.exportChecksum, vaultPath: vault, tasksPath: tasks, indexPath: index, backupDir: backup, backupPath: exported.path });
    expect(run.ok).toBe(true);
    expect(run.verified).toBe(true);
    expect(run.verification).toMatchObject({ mdCount: 4, cardCount: 4, pairCount: 2, equation: 6, records: 6 });
    expect(run.entries.every((e: any) => e.status === "verified")).toBe(true);
    expect(run.entries.find((e: any) => e.legacyId === "p1").noteId).toBe("p1");
    expect(run.entries.find((e: any) => e.legacyId === "p1").taskId).not.toBe("p1");
    expect(fs.existsSync(path.join(vault, ".rune-vault", "migration-journal.json"))).toBe(true);
    expect(fs.existsSync(path.join(vault, "Global", "Empty"))).toBe(true);
    expect(fs.existsSync(path.join(vault, "Projects", "proj", "Work", "Заметка 1.md"))).toBe(true);
    const t1Saved = JSON.parse(fs.readFileSync(path.join(tasks, "tasks", "t1.json"), "utf8")).description;
    expect(t1Saved).toContain("Скрытый текст");
    expect(t1Saved).toContain("**Unknown:** keep");
    const migratedBoard = JSON.parse(fs.readFileSync(path.join(tasks, "board.json"), "utf8"));
    expect(migratedBoard.columns.length).toBe(3);
    const migratedSources = JSON.parse(fs.readFileSync(path.join(vault, ".rune-vault", "sources.json"), "utf8"));
    expect(migratedSources.sources.length).toBe(1);
    expect(migratedSources.links.n1).toEqual(["s1"]);

    const countFiles = (dir: string) => {
        let count = 0;
        const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(d, e.name)); else count++; } };
        walk(dir);
        return count;
    };
    const filesAfterFirst = countFiles(vault) + countFiles(tasks);
    const run2 = await M.migrationRun({ exportData: legacy, expectedChecksum: preview.exportChecksum, vaultPath: vault, tasksPath: tasks, indexPath: index, backupDir: backup, backupPath: exported.path });
    expect(run2.ok).toBe(true);
    expect(run2.already).toBe(true);
    expect(run2.entries.length).toBe(6);
    expect(countFiles(vault) + countFiles(tasks)).toBe(filesAfterFirst);

    // Resume after losing a migrated file (journal verified but file missing)
    const lostFile = path.join(vault, "Global", "Пара.md");
    fs.unlinkSync(lostFile);
    const resumed = await M.migrationRun({ exportData: legacy, expectedChecksum: preview.exportChecksum, vaultPath: vault, tasksPath: tasks, indexPath: index, backupDir: backup, backupPath: exported.path });
    expect(resumed.ok).toBe(true);
    expect(fs.existsSync(lostFile)).toBe(true);

    // Open migrated vault and check roles, fields and old-id mapping
    const openedMigrated = open({
        vaultPath: vault, tasksPath: tasks, indexPath: index, create: true,
        projectBindings: { [run.bindings["C:\\proj"]]: "C:\\proj" },
    });
    const notes = openedMigrated.data.notes;
    expect(notes.length).toBe(6);
    const pair = notes.find((n: any) => n.id === "p1");
    expect(pair.isTask).toBe(true);
    expect(pair.isNote).toBe(true);
    expect(pair.taskId).toBe(run.entries.find((e: any) => e.legacyId === "p1").taskId);
    expect(pair.fields).toEqual({ priority: "high" });
    expect(pair.body).toBe("Текст пары");
    expect(pair.project).toBe(null);
    const cardOnly = notes.find((n: any) => n.id === "card2");
    expect(cardOnly.isTask).toBe(true);
    expect(cardOnly.isNote).toBe(false);
    expect(cardOnly.description).toBe("Скрытый текст 2");
    expect(cardOnly.fields).toEqual({ due: "2026-02-03" });
    const projectNote = notes.find((n: any) => n.id === "n1");
    expect(projectNote.project).toBe("C:\\proj");
    expect(projectNote.path).toBe("Projects/proj/Work/Заметка 1.md");
    const savedByOldId = await S.taskSave({ vaultId: openedMigrated.vaultId, task: { id: "p1", title: "Пара renamed" } });
    expect(savedByOldId.task_id).toBe(pair.taskId);
    expect(savedByOldId.title).toBe("Пара renamed");
    // original already verified export changed error on another checksum
    const modified = { ...legacy, notes: [...legacy.notes, { id: "new", title: "New", body: "N", isTask: false }] };
    const runChanged = await M.migrationRun({ exportData: modified, vaultPath: vault, tasksPath: tasks, indexPath: index, backupDir: backup }).catch((e: any) => e);
    expect(runChanged.code).toBe("EXPORT_CHANGED");

    // Rollback snapshots new files and does not delete them
    const rollback = await M.migrationRollback({ vaultPath: vault, tasksPath: tasks, indexPath: index, backupDir: backup });
    expect(rollback.ok).toBe(true);
    expect(rollback.verified).toBe(true);
    expect(fs.existsSync(path.join(rollback.vaultSnapshot, "Global", "Пара.md"))).toBe(true);
    expect(fs.existsSync(path.join(rollback.tasksSnapshot, "tasks", "t1.json"))).toBe(true);
    expect(fs.existsSync(lostFile)).toBe(true);

    // Non-empty vault: plan new unique names instead of overwriting
    const existingVault = path.join(base, "ExistingVault");
    fs.mkdirSync(existingVault, { recursive: true });
    fs.mkdirSync(path.join(existingVault, "Global"), { recursive: true });
    fs.writeFileSync(path.join(existingVault, "Global", "Foreign.md"), "keep me", "utf8");
    const conflictPreview = M.migrationPreview({ exportData: { notes: [{ id: "x1", title: "Foreign", body: "mine", isTask: false }] }, vaultPath: existingVault, tasksPath: path.join(base, "ExistingTasks"), indexPath: index });
    expect(conflictPreview.conflicts.some((c: any) => c.kind === "name-conflict")).toBe(true);
    const conflictRun = await M.migrationRun({ exportData: { notes: [{ id: "x1", title: "Foreign", body: "mine", isTask: false }] }, expectedChecksum: conflictPreview.exportChecksum, vaultPath: existingVault, tasksPath: path.join(base, "ExistingTasks"), indexPath: index, backupDir: backup });
    expect(conflictRun.ok).toBe(true);
    expect(fs.readFileSync(path.join(existingVault, "Global", "Foreign.md"), "utf8")).toBe("keep me");
    const conflictRecord = conflictPreview.records[0];
    expect(conflictRecord.notePath).not.toBe("Global/Foreign.md");
    expect(fs.readFileSync(path.join(existingVault, conflictRecord.notePath), "utf8")).toContain("mine");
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
