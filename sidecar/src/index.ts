import { modelInfo, configureEmbeddings, openRouterVectors, QWEN } from "./embed";
import readline from "node:readline";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withIndexLock } from "./index-lock";
import { dbDir, overview, reindexNotes, searchNotes, status, syncNotes, verifyNotes, setIndexConfig, getIndexConfig } from "./store";
import type { NotePayload } from "./chunk";
import {
    boardSave, checkStorage, closeVault, folderSave, graphSave, noteMove, noteSave, openVault, projectSave,
    sourceSave, storageChanges, storageDefaults, storageRestore, storageStatus, storageTrash, taskLink, taskSave,
    updateBindings, draftSave, draftList, draftClear,
} from "./storage";

function logFile(): string {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_SIDECAR_LOG || path.join(base, "Kvasir", "sidecar.log"));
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
    // Reject a queued snapshot or query from the previous Vault/provider after a switch.
    if (params?.target && (params.target.vaultId !== getIndexConfig()?.vaultId ||
        (params.target.provider === "openrouter") !== (modelInfo().model === QWEN))) {
        throw new Error("Search settings changed. Retry after the Vault connects.");
    }
    if (method === "status") return status(params || {});
    if (method === "verify") return verifyNotes(params?.notes || [], params?.scopeKeys || (params?.scopeKey ? [params.scopeKey] : undefined));
    if (method === "sync" || method === "reindex" || method === "rebuild" || method === "regenerate") {
        const progress = (state: object) => write({ event: "index.progress", ...state });
        progress({ waiting: true });
        try {
            if (method === "regenerate" && params?.confirmCost !== true) throw new Error("Confirm full embedding regeneration before continuing.");
            const scopeKeys = params?.scopeKeys || (params?.scopeKey ? [params.scopeKey] : undefined);
            const targetScopes = scopeKeys || [...new Set((params?.notes || []).map((note: any) => note?.project || "global"))];
            if ((params?.notes || []).some((note: any) => note?.indexAllowed !== false && !(note?.localOnly === true && modelInfo().model === QWEN))) {
                for (const scopeKey of targetScopes) {
                    const current = await status({ scope_key: scopeKey });
                    if (current.indexVersion === 1 && current.hasTable && params?.allowLegacyUpgrade !== true) {
                        throw new Error("A v1 index is available read-only. Confirm creating a separate v2 index before embedding this scope.");
                    }
                }
            }
            return await withIndexLock(dbDir(), () => method === "reindex" || method === "rebuild" || method === "regenerate"
                ? reindexNotes(params?.notes || [], progress, { scopeKeys, forceEmbeddings: method === "regenerate", diagnostics: params?.target?.diagnostics === true })
                : syncNotes(params?.notes || [], params?.force === true, { ...params, scopeKeys, progress, diagnostics: params?.target?.diagnostics === true }));
        } finally {
            progress({ finished: true });
        }
    }
    if (method === "search") return searchNotes({ ...params, diagnostics: params?.target?.diagnostics === true });
    if (method === "overview") return overview(params || {});
    if (method === "storage.defaults") return storageDefaults();
    if (method === "storage.check") return checkStorage(params || {});
    if (method === "embeddings.check") {
        await openRouterVectors(["Kvasir connection check"], params?.apiKey || "");
        return { model: QWEN };
    }
    if (method === "storage.open") {
        const { embeddingProvider, apiKey, ...vault } = params || {};
        const result = openVault(vault);
        configureEmbeddings(embeddingProvider === "openrouter" ? apiKey || "" : null);
        return result;
    }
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
    if (method === "index.configure") {
        if (params && params.vaultId) {
            setIndexConfig({ rootDir: params.rootDir || params.indexPath, vaultId: params.vaultId });
        } else {
            setIndexConfig(null);
        }
        return { configured: getIndexConfig() || null };
    }
    if (method === "ping") return { ok: true, model: "ready" };
    throw new Error("Unknown method: " + method);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
// Vault and index writes are independent until an operation changes their target.
let writer = Promise.resolve();
let indexWriter = Promise.resolve();
let barrier = Promise.resolve();
const switches = new Set(["storage.open", "storage.close", "index.configure"]);
const reads = new Set<Promise<void>>();
let indexing = 0;

const mutatingMethods = new Set([
    "storage.trash", "storage.restore", "storage.bindings",
    "note.save", "note.move", "task.save", "task.link", "board.save", "source.save", "source.remove",
    "folder.save", "folder.remove", "graph.save", "project.save",
    "draft.save", "draft.clear",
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
    const received = Date.now();
    const indexJob = method === "sync" || method === "reindex" || method === "rebuild" || method === "regenerate";
    async function respond() {
        try {
            // A timed-out Apply must not enable remote indexing later.
            if (method === "storage.open" && Date.now() - received > 110000) {
                throw new Error("Index busy. Retry when indexing finishes.");
            }
            const result = await dispatch(method, params);
            const extra = result && typeof result === "object" && !Array.isArray(result) ? { ...result, indexing: indexing > 0 } : { result };
            // Only clients advertising support can receive a multi-line snapshot.
            const field = method === "storage.open" || method === "storage.bindings" ? "data"
                : method === "storage.changes" ? (extra.reset ? "snapshot" : "changes") : null;
            const notes = field && extra[field]?.notes;
            if (request.streamNotes && field && Array.isArray(notes) && notes.length) {
                let start = 0, size = 0;
                for (let i = 0; i < notes.length; i++) {
                    size += notes[i].body?.length || 0;
                    if (size < 64000 && i - start < 31 && i + 1 < notes.length) continue;
                    write({ id, offset: start, noteBatch: notes.slice(start, i + 1) });
                    start = i + 1;
                    size = 0;
                }
                write({ id, field, noteCount: notes.length, result: { ...extra, [field]: { ...extra[field], notes: [] } } });
            } else write({ id, result: extra });
        } catch (error: any) {
            if (params?.target?.diagnostics === true && error?.diagnostic) {
                log("OpenRouter diagnostics", { method, ...error.diagnostic });
            }
            const payload: any = { id, error: String(error?.message || error), code: error?.code || "ERROR" };
            if (error?.details !== undefined) payload.details = error.details;
            write(payload);
        }
    }
    if (switches.has(method)) {
        barrier = Promise.all([writer, indexWriter, ...reads]).then(respond);
        writer = indexWriter = barrier;
    } else if (indexJob) {
        indexing++;
        indexWriter = indexWriter.then(respond).finally(() => { indexing--; });
    } else if (mutatingMethods.has(method)) {
        writer = writer.then(respond);
    } else {
        const read = barrier.then(respond);
        reads.add(read);
        read.finally(() => reads.delete(read));
    }
});

rl.on("close", () => {
    Promise.all([writer, indexWriter, ...reads]).then(() => process.exit(0));
});

process.on("uncaughtException", (error) => {
    log("uncaught", String(error?.stack || error));
    console.error("kvasir-sidecar uncaught:", error);
});
process.on("unhandledRejection", (error) => {
    log("unhandled", String(error?.stack || error));
    console.error("kvasir-sidecar unhandled:", error);
});

export type { NotePayload };
