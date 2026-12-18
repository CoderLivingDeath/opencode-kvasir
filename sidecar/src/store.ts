import * as lancedb from "@lancedb/lancedb";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chunkEmbeddingHash, chunkNote, hashNote, type NoteChunk, type NotePayload } from "./chunk";
import { embedDocuments, embedQuery, modelInfo, QWEN } from "./embed";
import { rerankDocuments } from "./rerank";
import { directorySize } from "./paths";

export const INDEX_VERSION = 2;

export function tableName(version = INDEX_VERSION): string {
    const configured = process.env.NOTES_EMBED_TABLE || "note_chunks_v1";
    const base = configured.replace(/_v\d+$/i, "") || "note_chunks";
    return base + (version >= 2 ? "_v2" : "_v1");
}

export function legacyTableName(): string {
    return tableName(1);
}

export function dbDir(): string {
    const root = indexRoot();
    return modelInfo().model === QWEN ? path.join(root, "qwen3-embedding-8b") : root;
}

function indexRoot(): string {
    if (indexConfig && indexConfig.rootDir && indexConfig.vaultId) {
        return path.join(indexConfig.rootDir, indexConfig.vaultId);
    }
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_EMBED_DB || path.join(base, "Kvasir", "lancedb"));
}

function scopesRoot(): string {
    return path.join(dbDir(), "scopes");
}


// Index configuration (vault-scoped isolation).
let indexConfig: { rootDir?: string; vaultId?: string } | null = null;

async function closeDbCache(): Promise<void> {
    const connections = [...dbCache.values()];
    dbCache.clear();
    summaryCache.clear();
    for (const promise of connections) {
        try {
            const connection: any = await promise;
            if (connection && typeof connection.close === "function") await connection.close();
        } catch {}
    }
}

export function setIndexConfig(config: { rootDir?: string; vaultId?: string } | null): void {
    const next = config && config.rootDir && config.vaultId ? { rootDir: path.resolve(config.rootDir), vaultId: String(config.vaultId) } : null;
    const previousKey = indexConfig ? JSON.stringify(indexConfig) : "";
    const nextKey = next ? JSON.stringify(next) : "";
    indexConfig = next;
    summaryCache.clear();
    if (previousKey !== nextKey) void closeDbCache();
}

export async function closeIndexConnections(): Promise<void> {
    await closeDbCache();
}

export function getIndexConfig() {
    return indexConfig;
}

export function scopeKeyOf(note: NotePayload): string {
    return note.project || "global";
}

function scopeDir(scopeKey: string): string {
    if (scopeKey === "global") return path.join(scopesRoot(), "global");
    const hash = createHash("sha256").update(scopeKey).digest("hex").slice(0, 16);
    const base = scopeKey.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() || "project";
    const safe = base.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 32) || "project";
    return path.join(scopesRoot(), "projects", safe + "-" + hash);
}

function writeScopeMeta(scopeKey: string, dir: string): void {
    try {
        fs.writeFileSync(path.join(dir, "scope.json"), JSON.stringify({ scope: scopeKey }), "utf8");
    } catch {}
}

function readScopeMeta(dir: string): string | null {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, "scope.json"), "utf8"));
        return parsed && typeof parsed.scope === "string" ? parsed.scope : null;
    } catch {
        return null;
    }
}

function listScopes(): { scope: string; dir: string }[] {
    const result: { scope: string; dir: string }[] = [];
    const global = path.join(scopesRoot(), "global");
    if (fs.existsSync(global)) {
        result.push({ scope: readScopeMeta(global) || "global", dir: global });
    }
    const projects = path.join(scopesRoot(), "projects");
    if (fs.existsSync(projects)) {
        for (const entry of fs.readdirSync(projects, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const dir = path.join(projects, entry.name);
            const scope = readScopeMeta(dir);
            if (scope) result.push({ scope, dir });
        }
    }
    return result;
}

const dbCache = new Map<string, Promise<any>>();

async function openScopeDb(scopeKey: string, create = false): Promise<{ dir: string; db: any } | null> {
    const dir = scopeDir(scopeKey);
    if (create) {
        fs.mkdirSync(dir, { recursive: true });
        writeScopeMeta(scopeKey, dir);
    } else if (!fs.existsSync(dir)) {
        return null;
    }
    let promise = dbCache.get(dir);
    if (!promise) {
        promise = lancedb.connect(dir, { readConsistencyInterval: 0 });
        dbCache.set(dir, promise);
    }
    return { dir, db: await promise };
}

async function openScopeTable(scopeKey: string, version = INDEX_VERSION): Promise<{ dir: string; db: any; table: any; version: number } | null> {
    const opened = await openScopeDb(scopeKey, false);
    if (!opened) return null;
    const names = await opened.db.tableNames();
    const table = tableName(version);
    if (!names.includes(table)) return { dir: opened.dir, db: opened.db, table: null, version };
    return { dir: opened.dir, db: opened.db, table: await opened.db.openTable(table), version };
}

async function openReadTable(scopeKey: string) {
    const current = await openScopeTable(scopeKey);
    if (current?.table) return current;
    const legacy = await openScopeTable(scopeKey, 1);
    return legacy?.table ? legacy : current;
}

let dbTail = Promise.resolve();

function withDb<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = dbTail.then(fn, fn);
    dbTail = run.then(() => undefined, () => undefined);
    return run;
}

function sqlString(value: string): string {
    return "'" + String(value).replace(/'/g, "''") + "'";
}


async function ensureFts(table: any): Promise<void> {
    try {
        const indices = typeof table.listIndices === "function" ? await table.listIndices() : [];
        const hasFts = Array.isArray(indices) && indices.some((index: any) => {
            const kind = String(index.indexType || index.index_type || "").toLowerCase();
            const name = String(index.name || index.indexName || "").toLowerCase();
            return kind.includes("fts") || kind.includes("fulltext") || name.includes("chunk_text");
        });
        if (hasFts) return;
        await table.createIndex("chunk_text", { config: lancedb.Index.fts() });
    } catch (error: any) {
        console.error("kvasir-sidecar: FTS index unavailable:", error?.message || error);
    }
}

function buildRows(note: NotePayload, scopeKey: string, chunks: NoteChunk[], vectors: number[][], hash: string, indexedAt: number, info = modelInfo()) {
    return chunks.map((chunk, i) => ({
        chunk_id: chunk.id || note.id + ":" + chunk.index,
        note_id: note.id,
        title: note.title || "",
        scope_key: scopeKey,
        folder_id: note.folderId || "",
        is_task: note.isTask === true ? 1 : 0,
        status: note.status || "",
        chunk_index: chunk.index,
        chunk_text: chunk.text,
        embedding_text: chunk.embeddingText || chunk.text,
        embedding_hash: chunk.embeddingHash || "",
        section_id: chunk.sectionId || "",
        heading_path: JSON.stringify(chunk.headingPath || []),
        chunk_kind: chunk.kind || "",
        start_offset: chunk.start ?? 0,
        end_offset: chunk.end ?? 0,
        token_count: chunk.tokens || 0,
        manual: chunk.manual ? 1 : 0,
        content_hash: hash,
        updated_at: note.updatedAt || 0,
        indexed_at: indexedAt,
        model: info.model,
        model_version: info.modelVersion || "",
        dim: info.dim,
        vector: vectors[i],
    }));
}

function vectorValue(value: any): number[] | null {
    if (!value) return null;
    if (Array.isArray(value)) return value as number[];
    if (ArrayBuffer.isView(value)) return Array.from(value as any) as number[];
    if (typeof value.length === "number") return Array.from(value as any) as number[];
    return null;
}

function parseHeadingPath(value: any): string[] {
    if (Array.isArray(value)) return value.map(String);
    if (typeof value === "string" && value) {
        try {
            const parsed = JSON.parse(value);
            if (Array.isArray(parsed)) return parsed.map(String);
        } catch {}
    }
    return [];
}

const summaryCache = new Map<string, any>();

async function scopeSummary(scopeKey: string) {
    const cached = summaryCache.get(scopeKey);
    const dir = scopeDir(scopeKey);
    if (cached?.dir === dir) return cached;
    let hasTable = false;
    let rows = 0;
    let notes = 0;
    let sources = 0;
    let tasks = 0;
    let tableVersion = INDEX_VERSION;
    let legacyAvailable = false;
    try {
        const opened = await openReadTable(scopeKey);
        if (opened && opened.table) {
            tableVersion = opened.version;
            legacyAvailable = (await opened.db.tableNames()).includes(legacyTableName());
            hasTable = true;
            rows = await opened.table.countRows();
            if (rows > 0) {
                try {
                    const ids = await opened.table.query().select(["note_id", "is_task"]).toArray();
                    const keys = new Set<string>(ids.map((row: any) => row.note_id));
                    sources = [...keys].filter((id) => id.startsWith("source:")).length;
                    notes = keys.size - sources;
                    tasks = new Set(ids.filter((row: any) => Number(row.is_task) === 1).map((row: any) => row.note_id)).size;
                } catch {}
            }
        }
    } catch {}
    const summary = { scope: scopeKey, dir, hasTable, rows, notes, sources, tasks, tableVersion, legacyAvailable, sizeBytes: directorySize(dir) };
    if (hasTable || rows > 0) summaryCache.set(scopeKey, summary);
    return summary;
}

async function databaseSummaries() {
    const scopes = listScopes();
    const summaries = [];
    for (const entry of scopes) summaries.push(await scopeSummary(entry.scope));
    summaries.sort((a, b) => {
        if (a.scope === "global") return 1;
        if (b.scope === "global") return -1;
        return a.scope.localeCompare(b.scope);
    });
    return summaries;
}

type IndexProgress = (state: { scope: string; done: number; total: number; chunks: number; pending: number; batch: number }) => void;

export async function syncNotes(notes: NotePayload[], force = false, options: { progress?: IndexProgress; delta?: boolean; summary?: boolean; removed?: { id: string; project?: string | null }[]; forceEmbeddings?: boolean; scopeKeys?: string[]; diagnostics?: boolean } = {}) {
    const delta = options.delta === true;
    const selectedScopes = Array.isArray(options.scopeKeys) ? new Set(options.scopeKeys.map(String)) : null;
    if (!delta) summaryCache.clear();
    const incomingByScope = new Map<string, Map<string, NotePayload>>();
    const removedByScope = new Map<string, Set<string>>();
    const info = modelInfo();
    for (const note of notes || []) {
        if (!note || !note.id) continue;
        const scopeKey = scopeKeyOf(note);
        if (selectedScopes && !selectedScopes.has(scopeKey)) continue;
        if (note.indexAllowed === false || (note.localOnly === true && info.model === QWEN)) {
            let set = removedByScope.get(scopeKey);
            if (!set) { set = new Set(); removedByScope.set(scopeKey, set); }
            set.add(note.id);
            continue;
        }
        let map = incomingByScope.get(scopeKey);
        if (!map) {
            map = new Map();
            incomingByScope.set(scopeKey, map);
        }
        map.set(note.id, note);
    }
    for (const item of options.removed || []) {
        if (!item || !item.id) continue;
        const scopeKey = item.project || "global";
        let set = removedByScope.get(scopeKey);
        if (!set) {
            set = new Set();
            removedByScope.set(scopeKey, set);
        }
        set.add(item.id);
    }
    const knownScopes = new Set<string>();
    if (!delta && !selectedScopes) for (const entry of listScopes()) knownScopes.add(entry.scope);
    if (selectedScopes && !delta) for (const scopeKey of selectedScopes) knownScopes.add(scopeKey);
    for (const scopeKey of incomingByScope.keys()) knownScopes.add(scopeKey);
    for (const scopeKey of removedByScope.keys()) knownScopes.add(scopeKey);

    let added = 0;
    let updated = 0;
    let removed = 0;
    let unchanged = 0;
    let chunks = 0;
    let reusedVectors = 0;
    const total = [...incomingByScope.values()].reduce((sum, group) => sum + group.size, 0);
    let done = 0;
    for (const scopeKey of knownScopes) {
        const report = (pending = 0, batch = 0) => options.progress?.({ scope: scopeKey, done, total, chunks, pending, batch });
        const incoming = incomingByScope.get(scopeKey) || new Map<string, NotePayload>();
        const explicitRemoved = removedByScope.get(scopeKey);
        const state = await withDb(async () => {
            const opened = await openScopeTable(scopeKey);
            const table = opened ? opened.table : null;
            const existing = new Map<string, {
                content_hash: string; updated_at: number; folder_id: string; is_task: number; status: string;
                model: string; model_version: string; indexed_at: number;
            }>();
            if (table) {
                let query = table.query().select([
                    "note_id", "content_hash", "updated_at", "folder_id", "is_task", "status", "model", "model_version", "indexed_at",
                ]);
                if (delta) {
                    const ids = [...incoming.keys(), ...(explicitRemoved || [])];
                    query = query.where("note_id IN (" + ids.map(sqlString).join(",") + ")");
                }
                for (const row of await query.toArray()) existing.set(row.note_id, row);
            }
            const changed: { note: NotePayload; hash: string }[] = [];
            let metadataUpdates = 0;
            for (const note of incoming.values()) {
                const hash = hashNote(note);
                const row = existing.get(note.id);
                const modelChanged = !!row && (String(row.model || "") !== info.model
                    || String(row.model_version || "") !== String(info.modelVersion || ""));
                if (force || row?.content_hash !== hash || modelChanged) {
                    changed.push({ note, hash });
                    continue;
                }
                const values = {
                    updated_at: note.updatedAt || 0, folder_id: note.folderId || "",
                    is_task: note.isTask ? 1 : 0, status: note.status || "",
                };
                if (Number(row.updated_at) !== values.updated_at || row.folder_id !== values.folder_id
                    || Number(row.is_task) !== values.is_task || row.status !== values.status) {
                    await table.update({ where: "note_id = " + sqlString(note.id), values });
                    summaryCache.delete(scopeKey);
                    metadataUpdates++;
                }
            }
            const reconcileScope = !delta;
            const removedIds = [...existing.keys()].filter((id) => !incoming.has(id) && (reconcileScope || explicitRemoved?.has(id)));
            return { table, existing, changed, removedIds, metadataUpdates };
        });
        let { table } = state;
        const { existing, changed, removedIds } = state;
        updated += state.metadataUpdates;
        unchanged += incoming.size - changed.length - state.metadataUpdates;
        removed += removedIds.length;
        done += incoming.size - changed.length;
        report();
        if (!changed.length && !removedIds.length) continue;
        for (let offset = 0; offset < changed.length; offset += 4) {
            const batch = changed.slice(offset, offset + 4).map((item) => ({
                ...item,
                parts: chunkNote(item.note).map((part) => ({
                    ...part,
                    embeddingHash: chunkEmbeddingHash(item.note, part, info.model, info.modelVersion || ""),
                })),
            }));
            const batchIds = batch.map((item) => item.note.id);
            const previousScopeById = new Map((options.removed || []).map((item) => [item.id, item.project || "global"]));
            const reuseScopes = new Set([scopeKey]);
            for (const id of batchIds) {
                const previousScope = previousScopeById.get(id);
                if (previousScope) reuseScopes.add(previousScope);
            }
            const previousVectors = batchIds.length ? await withDb(async () => {
                const byNote = new Map<string, Map<string, number[]>>();
                for (const sourceScope of reuseScopes) {
                    try {
                        const opened = sourceScope === scopeKey ? { table } : await openScopeTable(sourceScope);
                        if (!opened?.table) continue;
                        const query = opened.table.query().select(["note_id", "embedding_hash", "vector"])
                            .where("note_id IN (" + batchIds.map(sqlString).join(",") + ")");
                        for (const row of await query.toArray()) {
                            const embeddingHash = String(row.embedding_hash || "");
                            const vector = vectorValue(row.vector);
                            if (!embeddingHash || !vector) continue;
                            let byHash = byNote.get(row.note_id);
                            if (!byHash) {
                                byHash = new Map();
                                byNote.set(row.note_id, byHash);
                            }
                            if (!byHash.has(embeddingHash)) byHash.set(embeddingHash, vector);
                        }
                    } catch {}
                }
                return byNote;
            }) : new Map<string, Map<string, number[]>>();
            const totalParts = batch.reduce((sum, item) => sum + item.parts.length, 0);
            const vectors: (number[] | undefined)[] = new Array(totalParts);
            const missing: { flat: number; text: string }[] = [];
            let flat = 0;
            for (const { note, parts } of batch) {
                const byHash = previousVectors.get(note.id);
                for (const part of parts) {
                    const hit = options.forceEmbeddings ? null : byHash?.get(part.embeddingHash || "");
                    if (hit) {
                        vectors[flat] = hit;
                        reusedVectors++;
                    } else {
                        missing.push({ flat, text: part.embeddingText || part.text });
                    }
                    flat++;
                }
            }
            // Report large sources between requests; commit complete records together.
            for (let start = 0; start < missing.length; start += 16) {
                const docs = missing.slice(start, start + 16);
                const embedded = await embedDocuments(docs.map((item) => ({ text: item.text })), options.diagnostics === true, { completed: start, total: missing.length });
                for (let i = 0; i < embedded.length; i++) vectors[docs[i].flat] = embedded[i];
                if (start + 16 < missing.length) report(Math.min(start + 16, missing.length), missing.length);
            }
            let cursor = 0;
            const additions: any[] = [];
            const replacementTimes = new Map<string, number>();
            for (const { note, parts, hash } of batch) {
                const indexedAt = Math.max(Date.now(), Number(existing.get(note.id)?.indexed_at || 0) + 1);
                const rows = buildRows(note, scopeKey, parts, vectors.slice(cursor, cursor + parts.length) as number[][], hash, indexedAt, info);
                cursor += parts.length;
                additions.push(...rows);
                if (existing.has(note.id)) replacementTimes.set(note.id, indexedAt);
                if (rows.length) {
                    if (existing.has(note.id)) updated++;
                    else added++;
                    chunks += rows.length;
                }
            }
            table = await withDb(async () => {
                summaryCache.delete(scopeKey);
                let current = table;
                if (additions.length) {
                    if (!current) {
                        const created = await openScopeDb(scopeKey, true);
                        if (!created) throw new Error("Could not create scope database: " + scopeKey);
                        current = await created.db.createTable(tableName(), additions);
                    } else {
                        await current.add(additions);
                    }
                }
                // Add first: a failed append must never erase the last working records.
                if (current && replacementTimes.size) {
                    for (const [id, indexedAt] of replacementTimes) {
                        await current.delete("note_id = " + sqlString(id) + " AND indexed_at < " + indexedAt);
                    }
                }
                return current;
            });
            done += batch.length;
            report();
        }
        if (table && changed.length) {
            await withDb(() => ensureFts(table));
            summaryCache.delete(scopeKey);
        }
        if (table && removedIds.length) {
            await withDb(async () => {
                await table.delete("note_id IN (" + removedIds.map(sqlString).join(",") + ")");
                summaryCache.delete(scopeKey);
            });
        }
        // shortcut: no compaction; run table.optimize() if update volume makes the scope slow.
    }

    if (options.summary === false) {
        return { added, updated, removed, unchanged, chunks, reusedVectors, databases: [], totalRows: undefined };
    }
    const databases = await withDb(databaseSummaries);
    return {
        added,
        updated,
        removed,
        unchanged,
        chunks,
        reusedVectors,
        totalRows: databases.reduce((sum, item) => sum + item.rows, 0),
        databases,
    };
}

export async function reindexNotes(notes: NotePayload[], progress?: IndexProgress, options: { forceEmbeddings?: boolean; scopeKeys?: string[]; diagnostics?: boolean } = {}) {
    summaryCache.clear();
    const result = await syncNotes(notes, true, { progress, forceEmbeddings: options.forceEmbeddings, scopeKeys: options.scopeKeys, diagnostics: options.diagnostics });
    return { ...result, added: result.added + result.updated, updated: 0 };
}

export async function verifyNotes(notes: NotePayload[], scopeKeys?: string[]) {
    return withDb(async () => {
        const scopes = scopeKeys?.length ? [...new Set(scopeKeys.map(String))] : [...new Set((notes || []).map(scopeKeyOf))];
        const incoming = new Map<string, { hash: string; scope: string }>();
        const info = modelInfo();
        for (const note of notes || []) {
            if (!note?.id) continue;
            const scope = scopeKeyOf(note);
            if (scopeKeys?.length && !scopes.includes(scope)) continue;
            if (note.indexAllowed === false || (note.localOnly === true && info.model === QWEN)) continue;
            incoming.set(scope + "\u0000" + note.id, { hash: hashNote(note), scope });
        }
        const indexed = new Map<string, string>();
        const legacyScopes: string[] = [];
        for (const scope of scopes) {
            const current = await openScopeTable(scope);
            const legacy = await openScopeTable(scope, 1);
            if (legacy?.table) legacyScopes.push(scope);
            if (!current?.table) continue;
            for (const row of await current.table.query().select(["note_id", "content_hash"]).toArray()) {
                indexed.set(scope + "\u0000" + row.note_id, String(row.content_hash || ""));
            }
        }
        const missing: string[] = [];
        const changed: string[] = [];
        const stale: string[] = [];
        for (const [key, record] of incoming) {
            const hash = indexed.get(key);
            if (hash === undefined) missing.push(record.scope + ":" + key.slice(key.indexOf("\u0000") + 1));
            else if (hash !== record.hash) changed.push(record.scope + ":" + key.slice(key.indexOf("\u0000") + 1));
        }
        for (const key of indexed.keys()) if (!incoming.has(key)) stale.push(key.replace("\u0000", ":"));
        return { scopes, indexed: indexed.size, missing, changed, stale, legacyScopes, valid: !missing.length && !changed.length && !stale.length };
    });
}

function normalizedSearchText(value: string): string {
    return String(value || "")
        .replace(/\b(?:does|do|did|is|are|was|were|will|can|could|should|must)n['’]t\b/gi, " not")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1")
        .replace(/~~~[^\n]*\n?([\s\S]*?)~~~/g, "$1")
        .replace(/^\s{0,3}#{1,6}\s+/gm, " ")
        .replace(/[>*_~`|]/g, " ")
        .toLocaleLowerCase()
        .match(/[\p{L}\p{N}_-]+/gu)?.join(" ") || "";
}

function conditionMarkers(value: string): string {
    const fixed = new Set("not no never without unless except only cannot must may might can could should shall allow deny enable disable on off increase decrease online offline available unavailable active inactive enabled disabled true false не нет никогда без кроме только нельзя можно надо нужно".split(" "));
    return [...new Set(value.split(" ").filter((word) => fixed.has(word)
        || /^(?:долж|включ|отключ|доступ|недоступ|актив|неактив|разреш|запрещ|истин|лож)[\p{L}]*$/u.test(word)))].sort().join(" ");
}

function cosineSimilarity(a: number[] | null, b: number[] | null): number {
    if (!a || !b || a.length !== b.length || !a.length) return -1;
    let dot = 0, aa = 0, bb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
    return dot / (Math.sqrt(aa * bb) || 1);
}

function duplicateContent(a: any, b: any): boolean {
    const leftRow = a.row || a;
    const rightRow = b.row || b;
    if (String(leftRow.scope_key || "global") !== String(rightRow.scope_key || "global") || leftRow.note_id === rightRow.note_id) return false;
    const left = normalizedSearchText(leftRow.chunk_text);
    const right = normalizedSearchText(rightRow.chunk_text);
    const leftWords = new Set(left.split(" ").filter(Boolean));
    const rightWords = new Set(right.split(" ").filter(Boolean));
    if (Math.min(leftWords.size, rightWords.size) < 8 || conditionMarkers(left) !== conditionMarkers(right)) return false;
    const overlap = [...leftWords].filter((word) => rightWords.has(word)).length;
    const lexical = left === right || overlap / Math.max(1, new Set([...leftWords, ...rightWords]).size) >= 0.88;
    const sizeRatio = Math.min(leftWords.size, rightWords.size) / Math.max(leftWords.size, rightWords.size);
    return lexical || (sizeRatio >= 0.7 && cosineSimilarity(a.vector || leftRow._dedupeVector, b.vector || rightRow._dedupeVector) >= 0.965);
}

export async function searchNotes(params: {
    query: string;
    k?: number;
    scope_keys?: string[];
    folder_id?: string;
    is_task?: boolean;
    diagnostics?: boolean;
}) {
    const query = String(params.query || "").trim();
    if (!query) throw new Error("Query is required.");
    const limit = Math.max(1, Math.min(30, Number(params.k) || 6));
    const scopeKeys = Array.isArray(params.scope_keys) && params.scope_keys.length
        ? [...new Set(params.scope_keys.map(String))]
        : listScopes().map((entry) => entry.scope);
    const filters: string[] = [];
    if (params.folder_id !== undefined) filters.push("folder_id = " + sqlString(String(params.folder_id || "")));
    if (params.is_task !== undefined) filters.push("is_task = " + (params.is_task ? 1 : 0));
    const where = filters.join(" AND ");
    const candidateLimit = 35;

    if (!scopeKeys.some((key) => fs.existsSync(scopeDir(key)))) return { results: [], totalRows: 0, indexMissing: true, missingScopes: scopeKeys };
    let queryVector: number[] | null = null;
    let vectorError: any = null;
    let partial = false;
    const embedTimeout = Number(process.env.NOTES_SEARCH_EMBED_TIMEOUT_MS) || (modelInfo().model === QWEN ? 32000 : 2000);
    let timer: any;
    try {
        const embed = embedQuery(query, params.diagnostics === true).then(
            (vector) => ({ vector }),
            (error) => ({ error }),
        );
        const timeout = new Promise<{ timeout: true }>((resolve) => {
            timer = setTimeout(() => resolve({ timeout: true }), embedTimeout);
        });
        const outcome: any = await Promise.race([embed, timeout]);
        if (outcome.vector) queryVector = outcome.vector;
        else if (outcome.timeout) { vectorError = new Error("Query embedding timed out; showing text matches only."); partial = true; }
        else vectorError = outcome.error;
    } catch (error: any) {
        vectorError = error;
    } finally {
        if (timer) clearTimeout(timer);
    }
    return withDb(async () => {
        const tables: { scope: string; table: any; version: number }[] = [];
        const missingScopes: string[] = [];
        let totalRows = 0;
        for (const scopeKey of scopeKeys) {
            const opened = await openReadTable(scopeKey);
            if (opened && opened.table) {
                tables.push({ scope: scopeKey, table: opened.table, version: opened.version });
                totalRows += await opened.table.countRows();
            } else missingScopes.push(scopeKey);
        }
        if (!tables.length) return { results: [], totalRows: 0, indexMissing: true, missingScopes };
        const vectorAll: any[] = [];
        const ftsAll: any[] = [];
        for (const { table } of tables) {
            if (queryVector) {
                try {
                    let q = table.vectorSearch(queryVector).distanceType("cosine").limit(candidateLimit);
                    if (where) q = q.where(where);
                    vectorAll.push(...await q.toArray());
                } catch (error: any) {
                    vectorError = vectorError || error;
                }
            }
            try {
                if (typeof table.search === "function") {
                    let q = table.search(query, "fts", "chunk_text").limit(candidateLimit);
                    if (where) q = q.where(where);
                    ftsAll.push(...await q.toArray());
                }
            } catch (error: any) {
                console.error("kvasir-sidecar: FTS search failed:", error?.message || error);
            }
        }
        if (vectorError && !ftsAll.length) throw vectorError;

        vectorAll.sort((a, b) => {
            const da = typeof a._distance === "number" ? a._distance : Infinity;
            const db = typeof b._distance === "number" ? b._distance : Infinity;
            return da - db;
        });
        ftsAll.sort((a, b) => (typeof b._score === "number" ? b._score : 0) - (typeof a._score === "number" ? a._score : 0));

        const merged = new Map<string, any>();
        const merge = (row: any, rank: number, source: "vector" | "fts") => {
            const id = String(row.scope_key || "global") + "\u0000" + row.chunk_id;
            let entry = merged.get(id);
            if (!entry) {
                entry = { row, rrf: 0, vectorRank: null, ftsRank: null, vectorScore: null, ftsScore: null };
                merged.set(id, entry);
            }
            entry.rrf += (source === "vector" ? 2 : 0.6) / (60 + rank + 1);
            if (source === "vector") {
                entry.vectorRank = rank;
                entry.vectorScore = typeof row._distance === "number" ? 1 - row._distance : null;
                entry.vector = vectorValue(row.vector);
            } else {
                entry.ftsRank = rank;
                entry.ftsScore = typeof row._score === "number" ? row._score : null;
            }
            if (!entry.row.chunk_text && row.chunk_text) entry.row = row;
        };
        vectorAll.forEach((row, index) => merge(row, index, "vector"));
        ftsAll.forEach((row, index) => merge(row, index, "fts"));
        for (const { scope, table } of tables) {
            const ids = [...new Set([...merged.values()]
                .filter((entry) => String(entry.row.scope_key || "global") === scope && !entry.vector)
                .map((entry) => String(entry.row.chunk_id)))];
            if (!ids.length) continue;
            for (let offset = 0; offset < ids.length; offset += 40) {
                try {
                    const rows = await table.query().select(["chunk_id", "vector"])
                        .where("chunk_id IN (" + ids.slice(offset, offset + 40).map(sqlString).join(",") + ")").toArray();
                    const byId = new Map(rows.map((row: any) => [String(row.chunk_id), vectorValue(row.vector)]));
                    for (const entry of merged.values()) {
                        if (String(entry.row.scope_key || "global") === scope) {
                            if (!entry.vector) entry.vector = byId.get(String(entry.row.chunk_id)) || null;
                        }
                    }
                } catch {}
            }
        }
        const terms = [...new Set(query.toLocaleLowerCase().match(/[\p{L}\p{N}_-]+/gu) || [])];
        const identifiers = query.toLocaleLowerCase().match(/[\p{L}\p{N}]+(?:[._:/-][\p{L}\p{N}]+)+/gu) || [];
        const rerank = (entry: any) => {
            const row = entry.row;
            const title = String(row.title || "").toLocaleLowerCase();
            const headings = parseHeadingPath(row.heading_path).join(" ").toLocaleLowerCase();
            const text = String(row.chunk_text || "").toLocaleLowerCase();
            const coverage = (value: string) => {
                const words = new Set(value.match(/[\p{L}\p{N}_-]+/gu) || []);
                return terms.length ? terms.filter((term) => words.has(term)).length / terms.length : 0;
            };
            const phrase = query.toLocaleLowerCase().length > 2 && (title.includes(query.toLocaleLowerCase()) || headings.includes(query.toLocaleLowerCase()) || text.includes(query.toLocaleLowerCase()));
            const identifier = identifiers.some((term) => (title + " " + headings + " " + text).includes(term));
            return entry.rrf + coverage(text) * 0.002 + coverage(title) * 0.006 + coverage(headings) * 0.004
                + (phrase ? 0.004 : 0) + (identifier ? 0.05 : 0);
        };
        let sorted = [...merged.values()].sort((a, b) => rerank(b) - rerank(a));
        let rerankerError: string | null = null;
        if (process.env.NOTES_RERANK_URL || process.env.NOTES_RERANK_MODEL) {
            const candidates = sorted.slice(0, 20);
            try {
                const order = await rerankDocuments(query, candidates.map(({ row }) => [
                    row.title || "", parseHeadingPath(row.heading_path).join(" > "), String(row.chunk_text || ""),
                ].filter(Boolean).join("\n\n")));
                sorted = [...candidates.map((_, index) => candidates[order[index]]), ...sorted.slice(candidates.length)];
            } catch (error: any) {
                rerankerError = String(error?.message || error);
            }
        }
        const perNote = new Map<string, number>();
        const selected: { entry: any; result: any; table: any }[] = [];
        const tableByScope = new Map(tables.map((item) => [item.scope, item]));
        for (const entry of sorted) {
            const row = entry.row;
            const duplicate = selected.find((item) => duplicateContent(item.entry, entry));
            if (duplicate) {
                duplicate.result.alternatives.push({
                    ...recordId(row.note_id), chunk_id: row.chunk_id, title: row.title || "",
                    scope: row.scope_key || "global", heading_path: parseHeadingPath(row.heading_path),
                    updated_at: Number(row.updated_at || 0),
                });
                continue;
            }
            const noteKey = String(row.scope_key || "global") + "\u0000" + row.note_id;
            const count = perNote.get(noteKey) || 0;
            if (count >= 2) continue;
            perNote.set(noteKey, count + 1);
            if (selected.length >= limit) continue;
            selected.push({ entry, table: tableByScope.get(row.scope_key || "global"), result: {
                ...recordId(row.note_id),
                chunk_id: row.chunk_id,
                title: row.title || "",
                scope: row.scope_key || "global",
                folder_id: row.folder_id || null,
                is_task: row.is_task === 1,
                status: row.status || null,
                chunk_index: row.chunk_index,
                section_id: row.section_id || null,
                heading_path: parseHeadingPath(row.heading_path),
                start_offset: row.start_offset ?? null,
                end_offset: row.end_offset ?? null,
                embedding_hash: row.embedding_hash || null,
                updated_at: Number(row.updated_at || 0),
                text: row.chunk_text,
                score: Number(entry.rrf.toFixed(5)),
                vector_rank: entry.vectorRank,
                fts_rank: entry.ftsRank,
                vector_score: entry.vectorScore,
                fts_score: entry.ftsScore,
                alternatives: [],
            } });
        }
        let contextBudget = 12000;
        const contextSeen = new Set<string>();
        const results = [];
        for (const item of selected) {
            const row = item.entry.row;
            const neighbors: any[] = [];
            if (item.table && row.section_id && Number.isFinite(Number(row.chunk_index)) && contextBudget > 0) {
                try {
                    const indices = [Number(row.chunk_index) - 1, Number(row.chunk_index) + 1].filter((index) => index >= 0);
                    const extra = await item.table.table.query().select(["chunk_id", "note_id", "scope_key", "section_id", "chunk_index", "chunk_text"])
                        .where("note_id = " + sqlString(row.note_id) + " AND section_id = " + sqlString(row.section_id)
                            + " AND chunk_index IN (" + indices.join(",") + ")")
                        .toArray();
                    extra.sort((a: any, b: any) => Number(a.chunk_index) - Number(b.chunk_index));
                    for (const neighbor of extra) {
                        const key = String(neighbor.scope_key) + "\u0000" + neighbor.chunk_id;
                        if (contextSeen.has(key) || contextBudget <= 0) continue;
                        const text = String(neighbor.chunk_text || "").slice(0, contextBudget);
                        if (!text) continue;
                        contextSeen.add(key);
                        contextBudget -= text.length;
                        neighbors.push({ ...recordId(neighbor.note_id), chunk_id: neighbor.chunk_id, scope: neighbor.scope_key || "global", section_id: neighbor.section_id, chunk_index: neighbor.chunk_index, context_kind: "neighbor", text });
                    }
                } catch {}
            }
            if (item.table?.version === 2 && Number(row.token_count) < 300 && contextBudget > 0) {
                const headingPath = parseHeadingPath(row.heading_path);
                if (headingPath.length > 1) {
                    try {
                        const parentPath = JSON.stringify(headingPath.slice(0, -1));
                        const parents = await item.table.table.query().select([
                            "chunk_id", "note_id", "scope_key", "section_id", "chunk_index", "chunk_text", "heading_path",
                        ]).where("note_id = " + sqlString(row.note_id) + " AND heading_path = " + sqlString(parentPath))
                            .limit(2).toArray();
                        for (const parent of parents) {
                            const key = String(parent.scope_key || "global") + "\u0000" + parent.chunk_id;
                            if (contextSeen.has(key) || contextBudget <= 0) continue;
                            const text = String(parent.chunk_text || "").slice(0, contextBudget);
                            if (!text) continue;
                            contextSeen.add(key);
                            contextBudget -= text.length;
                            neighbors.push({ ...recordId(parent.note_id), chunk_id: parent.chunk_id,
                                scope: parent.scope_key || "global", section_id: parent.section_id,
                                chunk_index: parent.chunk_index, heading_path: parseHeadingPath(parent.heading_path),
                                context_kind: "parent", text });
                        }
                    } catch {}
                }
            }
            results.push({ ...item.result, context_chunks: neighbors, context: neighbors.map((neighbor) => neighbor.text).join("\n\n") });
        }
        return { results, totalRows, missingScopes, partial: partial || !!vectorError, indexError: vectorError?.message || null, rerankerError };
    });
}

function recordId(id: string) {
    return id.startsWith("source:") ? { source_id: id.slice(7), note_id: null } : { note_id: id };
}

export async function overview(params: { limit?: number; offset?: number; scope_key?: string; chunk_id?: string } = {}) {
    return withDb(async () => {
    const scopeKey = String(params.scope_key || "global");
    const summary = await scopeSummary(scopeKey);
    const databases = await databaseSummaries();
    const info = { ...modelInfo(), table: summary.tableVersion === 1 ? legacyTableName() : tableName(), indexVersion: summary.tableVersion, legacyTable: legacyTableName(), legacyAvailable: summary.legacyAvailable, scope: scopeKey, dbDir: summary.dir, hasTable: summary.hasTable, rows: summary.rows, notes: summary.notes, sources: summary.sources, tasks: summary.tasks || 0, sizeBytes: summary.sizeBytes, databases };
    if (!summary.hasTable) return { ...info, chunks: [], total: 0 };
    const limit = Math.max(1, Math.min(500, Number(params.limit) || 200));
    const offset = Math.max(0, Number(params.offset) || 0);
    let total = summary.rows;
    let rows: any[] = [];
    try {
        const opened = await openReadTable(scopeKey);
        total = await opened.table.countRows();
        if (total > 0 && offset < total) {
            let query = opened.table.query().select(opened.version === 1 ? [
                "chunk_id", "note_id", "title", "scope_key", "folder_id", "is_task", "status",
                "chunk_index", "chunk_text", "content_hash", "updated_at", "indexed_at", "model", "dim",
            ] : [
                "chunk_id", "note_id", "title", "scope_key", "folder_id", "is_task", "status",
                "chunk_index", "chunk_text", "embedding_text", "embedding_hash", "section_id", "heading_path",
                "chunk_kind", "start_offset", "end_offset", "token_count", "manual",
                "content_hash", "updated_at", "indexed_at", "model", "model_version", "dim",
            ]);
            if (params.chunk_id) query = query.where("chunk_id = " + sqlString(params.chunk_id));
            rows = await query.offset(offset).limit(limit).toArray();
        }
    } catch (error: any) {
        return { ...info, chunks: [], total: 0, error: String(error?.message || error) };
    }
    return {
        ...info,
        offset,
        total,
        chunks: rows.map((row) => ({
            chunk_id: row.chunk_id,
            ...recordId(row.note_id),
            title: row.title || "",
            scope: row.scope_key || "global",
            folder_id: row.folder_id || null,
            is_task: row.is_task === 1,
            status: row.status || null,
            chunk_index: row.chunk_index,
            text: row.chunk_text,
            embedding_text: row.embedding_text || row.chunk_text,
            embedding_hash: row.embedding_hash || null,
            section_id: row.section_id || null,
            heading_path: parseHeadingPath(row.heading_path),
            kind: row.chunk_kind || null,
            start_offset: row.start_offset ?? null,
            end_offset: row.end_offset ?? null,
            tokens: row.token_count ?? null,
            manual: row.manual === 1,
            content_hash: row.content_hash,
            updated_at: row.updated_at || 0,
            indexed_at: row.indexed_at || 0,
            model: row.model,
            model_version: row.model_version || null,
            dim: row.dim,
        })),
    };
    });
}

export async function status(params: { scope_key?: string } = {}) {
    return withDb(async () => {
    const info = modelInfo();
    if (params.scope_key) {
        const summary = await scopeSummary(String(params.scope_key));
        return { ...info, indexVersion: summary.tableVersion, table: summary.tableVersion === 1 ? legacyTableName() : tableName(), legacyTable: legacyTableName(), legacyAvailable: summary.legacyAvailable, dbDir: summary.dir, scope: summary.scope, hasTable: summary.hasTable, rows: summary.rows, notes: summary.notes, sources: summary.sources, tasks: summary.tasks || 0, sizeBytes: summary.sizeBytes };
    }
    const databases = await databaseSummaries();
    return {
        ...info,
        indexVersion: databases.some((item) => item.hasTable && item.tableVersion === 2) ? INDEX_VERSION : databases.some((item) => item.hasTable) ? 1 : INDEX_VERSION,
        table: databases.some((item) => item.hasTable && item.tableVersion === 2) ? tableName() : databases.some((item) => item.hasTable) ? legacyTableName() : tableName(),
        legacyTable: legacyTableName(),
        legacyAvailable: databases.some((item) => item.legacyAvailable),
        dbDir: dbDir(),
        hasTable: databases.some((item) => item.hasTable),
        rows: databases.reduce((sum, item) => sum + item.rows, 0),
        notes: databases.reduce((sum, item) => sum + item.notes, 0),
        sources: databases.reduce((sum, item) => sum + item.sources, 0),
        tasks: databases.reduce((sum, item) => sum + (item.tasks || 0), 0),
        sizeBytes: databases.reduce((sum, item) => sum + item.sizeBytes, 0),
        databases,
    };
    });
}
