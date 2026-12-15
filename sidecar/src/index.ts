import readline from "node:readline";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { overview, reindexNotes, searchNotes, status, syncNotes, setIndexConfig, getIndexConfig } from "./store";
import type { NotePayload } from "./chunk";
import {
    boardSave, checkStorage, closeVault, folderSave, graphSave, noteMove, noteSave, openVault, projectSave,
    sourceSave, storageChanges, storageDefaults, storageRestore, storageStatus, storageTrash, taskLink, taskSave,
    updateBindings, draftSave, draftList, draftClear,
} from "./storage";
import { migrationExport, migrationPreview, migrationRollback, migrationRun } from "./migrate";

function logFile(): string {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_SIDECAR_LOG || path.join(base, "opencode-notes", "sidecar.log"));
}

function log(...args: any[]) {
    try {
        const file = logFile();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, new Date().toISOString() + " " + args.map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg)).join(" ") + "\n");
    } catch {}
}

log("start", { pid: process.pid, cwd: process.cwd(), argv: process.argv, bun: typeof Bun !== "undefined" ? process.versions?.bun : undefined });

function write(message: any) {
    process.stdout.write(JSON.stringify(message) + "\n");
}

async function dispatch(method: string, params: any) {
    if (method === "status") return status();
    if (method === "sync") return syncNotes(params?.notes || [], params?.force === true, params);
    if (method === "reindex") return reindexNotes(params?.notes || []);
    if (method === "search") return searchNotes(params || {});
    if (method === "overview") return overview(params || {});
    if (method === "storage.defaults") return storageDefaults();
    if (method === "storage.check") return checkStorage(params || {});
    if (method === "storage.open") return openVault(params || {});
    if (method === "storage.close") return closeVault(params || {});
    if (method === "storage.status") return storageStatus(params || {});
    if (method === "storage.changes") return storageChanges(params || {});
    if (method === "storage.rescan") return storageChanges({ ...(params || {}), rescan: true });
    if (method === "storage.bindings") return updateBindings(params || {});
    if (method === "storage.trash") return storageTrash(params || {});
    if (method === "storage.restore") return storageRestore(params || {});
    if (method === "draft.save") return draftSave(params || {});
    if (method === "draft.list") return draftList(params || {});
    if (method === "draft.clear") return draftClear(params || {});
    if (method === "note.save") return noteSave(params || {});
    if (method === "note.move") return noteMove(params || {});
    if (method === "task.save") return taskSave(params || {});
    if (method === "task.link") return taskLink(params || {});
    if (method === "board.save") return boardSave(params || {});
    if (method === "source.save") return sourceSave(params || {});
    if (method === "source.remove") return sourceSave({ ...(params || {}), remove: true, id: params?.sourceId || params?.id });
    if (method === "folder.save") return folderSave(params || {});
    if (method === "folder.remove") return folderSave({ ...(params || {}), remove: true });
    if (method === "graph.save") return graphSave(params || {});
    if (method === "project.save") return projectSave(params || {});
    if (method === "migration.preview") return migrationPreview(params || {});
    if (method === "migration.export") return migrationExport(params || {});
    if (method === "migration.run") return migrationRun(params || {});
    if (method === "migration.rollback") return migrationRollback(params || {});
    if (method === "index.configure") {
        if (params && params.vaultId) {
            setIndexConfig({ rootDir: params.rootDir || params.indexPath, vaultId: params.vaultId });
        } else {
            setIndexConfig(null);
        }
        return { configured: getIndexConfig() || null };
    }
    if (method === "ping") return { ok: true, model: status ? "ready" : "ready" };
    throw new Error("Unknown method: " + method);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
// One writer; reads can use committed chunks while the next note embeds.
let writer = Promise.resolve();
const reads = new Set<Promise<void>>();
let indexing = 0;

const mutatingMethods = new Set([
    "sync", "reindex", "storage.open", "storage.close", "storage.trash", "storage.restore", "storage.bindings",
    "note.save", "note.move", "task.save", "task.link", "board.save", "source.save", "source.remove",
    "folder.save", "folder.remove", "graph.save", "project.save", "migration.export", "migration.run", "migration.rollback",
    "index.configure", "draft.save", "draft.clear",
]);

rl.on("line", (line) => {
    if (!line.trim()) return;
    let request;
    try {
        request = JSON.parse(line);
    } catch (error: any) {
        write({ id: null, error: String(error.message), code: "BAD_REQUEST" });
        return;
    }
    const { id, method, params } = request || {};
    const mutating = mutatingMethods.has(method);
    async function respond() {
        try {
            const result = await dispatch(method, params);
            const extra = result && typeof result === "object" && !Array.isArray(result) ? { ...result, indexing: indexing > 0 } : { result };
            write({ id, result: extra });
        } catch (error: any) {
            const payload: any = { id, error: String(error?.message || error), code: error?.code || "ERROR" };
            if (error?.details !== undefined) payload.details = error.details;
            write(payload);
        }
    }
    if (mutating) {
        indexing++;
        writer = writer.then(respond).finally(() => { indexing--; });
    } else {
        const read = respond();
        reads.add(read);
        read.finally(() => reads.delete(read));
    }
});

rl.on("close", () => {
    Promise.all([writer, ...reads]).then(() => process.exit(0));
});

process.on("uncaughtException", (error) => {
    log("uncaught", String(error?.stack || error));
    console.error("notes-sidecar uncaught:", error);
});
process.on("unhandledRejection", (error) => {
    log("unhandled", String(error?.stack || error));
    console.error("notes-sidecar unhandled:", error);
});

export type { NotePayload };
