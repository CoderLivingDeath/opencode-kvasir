import * as lancedb from "@lancedb/lancedb";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chunkNote, hashNote, type NotePayload } from "./chunk";
import { embedDocuments, embedQuery, modelInfo } from "./embed";

const TABLE_NAME = process.env.NOTES_EMBED_TABLE || "note_chunks_v1";

export function dbDir(): string {
    if (indexConfig && indexConfig.rootDir && indexConfig.vaultId) {
        return path.join(indexConfig.rootDir, indexConfig.vaultId);
    }
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_EMBED_DB || path.join(base, "opencode-notes", "lancedb"));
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
        promise = lancedb.connect(dir);
        dbCache.set(dir, promise);
    }
    return { dir, db: await promise };
}

async function openScopeTable(scopeKey: string): Promise<{ dir: string; db: any; table: any } | null> {
    const opened = await openScopeDb(scopeKey, false);
    if (!opened) return null;
    const names = await opened.db.tableNames();
    if (!names.includes(TABLE_NAME)) return { dir: opened.dir, db: opened.db, table: null };
    return { dir: opened.dir, db: opened.db, table: await opened.db.openTable(TABLE_NAME) };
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

function directorySize(dir: string): number {
    let total = 0;
    let entries: fs.Dirent[] = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return 0;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) total += directorySize(full);
        else if (entry.isFile()) {
            try {
                total += fs.statSync(full).size;
            } catch {}
        }
    }
    return total;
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
        console.error("notes-sidecar: FTS index unavailable:", error?.message || error);
    }
}

function buildRows(note: NotePayload, scopeKey: string, chunks: { index: number; text: string }[], vectors: number[][], hash: string, indexedAt: number) {
    const info = modelInfo();
    return chunks.map((chunk, i) => ({
        chunk_id: note.id + ":" + chunk.index,
        note_id: note.id,
        title: note.title || "",
        scope_key: scopeKey,
        folder_id: note.folderId || "",
        is_task: note.isTask === true ? 1 : 0,
        status: note.status || "",
        chunk_index: chunk.index,
        chunk_text: chunk.text,
        content_hash: hash,
        updated_at: note.updatedAt || 0,
        indexed_at: indexedAt,
        model: info.model,
        dim: info.dim,
        vector: vectors[i],
    }));
}

const summaryCache = new Map<string, any>();

async function scopeSummary(scopeKey: string) {
    const cached = summaryCache.get(scopeKey);
    if (cached) return cached;
    const dir = scopeDir(scopeKey);
    let hasTable = false;
    let rows = 0;
    let notes = 0;
    let sources = 0;
    let tasks = 0;
    try {
        const opened = await openScopeTable(scopeKey);
        if (opened && opened.table) {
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
    const summary = { scope: scopeKey, dir, hasTable, rows, notes, sources, tasks, sizeBytes: directorySize(dir) };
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

export async function syncNotes(notes: NotePayload[], force = false, options: { delta?: boolean; summary?: boolean; removed?: { id: string; project?: string | null }[] } = {}) {
    const delta = options.delta === true;
    const incomingByScope = new Map<string, Map<string, NotePayload>>();
    for (const note of notes || []) {
        if (!note || !note.id) continue;
        const scopeKey = scopeKeyOf(note);
        let map = incomingByScope.get(scopeKey);
        if (!map) {
            map = new Map();
            incomingByScope.set(scopeKey, map);
        }
        map.set(note.id, note);
    }
    const removedByScope = new Map<string, Set<string>>();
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
    if (!delta) for (const entry of listScopes()) knownScopes.add(entry.scope);
    for (const scopeKey of incomingByScope.keys()) knownScopes.add(scopeKey);
    for (const scopeKey of removedByScope.keys()) knownScopes.add(scopeKey);

    let added = 0;
    let updated = 0;
    let removed = 0;
    let unchanged = 0;
    let chunks = 0;

    for (const scopeKey of knownScopes) {
        const incoming = incomingByScope.get(scopeKey) || new Map<string, NotePayload>();
        const explicitRemoved = removedByScope.get(scopeKey);
        const state = await withDb(async () => {
            const opened = await openScopeTable(scopeKey);
            const table = opened ? opened.table : null;
            const existing = new Map<string, {
                content_hash: string; updated_at: number; folder_id: string; is_task: number; status: string;
            }>();
            if (table) {
                let query = table.query().select(["note_id", "content_hash", "updated_at", "folder_id", "is_task", "status"]);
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
                if (force || row?.content_hash !== hash) {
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
            const removedIds = [...existing.keys()].filter((id) => !incoming.has(id) && (!delta || explicitRemoved?.has(id)));
            if (removedIds.length) {
                await table.delete("note_id IN (" + removedIds.map(sqlString).join(",") + ")");
                summaryCache.delete(scopeKey);
            }
            return { table, existing, changed, removedIds, metadataUpdates };
        });
        let { table } = state;
        const { existing, changed, removedIds } = state;
        updated += state.metadataUpdates;
        unchanged += incoming.size - changed.length - state.metadataUpdates;
        removed += removedIds.length;
        if (!changed.length && !removedIds.length) continue;
        // Batch short notes together, but commit each note independently.
        for (let offset = 0; offset < changed.length; offset += 4) {
            const batch = changed.slice(offset, offset + 4).map((item) => ({ ...item, parts: chunkNote(item.note) }));
            const documents = batch.flatMap(({ note, parts }) => parts.map(({ text }) => ({ text, title: note.title })));
            const vectors = await embedDocuments(documents);
            let cursor = 0;
            for (const { note, parts, hash } of batch) {
                const rows = buildRows(note, scopeKey, parts, vectors.slice(cursor, cursor + parts.length), hash, Date.now());
                cursor += parts.length;
                table = await withDb(async () => {
                    summaryCache.delete(scopeKey);
                    let current = table;
                    if (current && existing.has(note.id)) await current.delete("note_id = " + sqlString(note.id));
                    if (rows.length) {
                        if (!current) {
                            const created = await openScopeDb(scopeKey, true);
                            if (!created) throw new Error("Could not create scope database: " + scopeKey);
                            current = await created.db.createTable(TABLE_NAME, rows);
                        } else {
                            await current.add(rows);
                        }
                    }
                    return current;
                });
                if (rows.length) {
                    if (existing.has(note.id)) updated++;
                    else added++;
                    chunks += rows.length;
                }
            }
        }
        if (table && changed.length) {
            await withDb(() => ensureFts(table));
            summaryCache.delete(scopeKey);
        }
        // shortcut: no compaction; run table.optimize() if update volume makes the scope slow.
    }

    if (options.summary === false) return { added, updated, removed, unchanged, chunks, databases: [], totalRows: undefined };
    const databases = await withDb(databaseSummaries);
    return {
        added,
        updated,
        removed,
        unchanged,
        chunks,
        totalRows: databases.reduce((sum, item) => sum + item.rows, 0),
        databases,
    };
}

export async function reindexNotes(notes: NotePayload[]) {
    summaryCache.clear();
    const result = await syncNotes(notes, true);
    return { ...result, added: result.added + result.updated, updated: 0 };
}

export async function searchNotes(params: {
    query: string;
    k?: number;
    scope_keys?: string[];
    folder_id?: string;
    is_task?: boolean;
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
    const candidateLimit = Math.max(limit * 3, 12);

    if (!scopeKeys.some((key) => fs.existsSync(scopeDir(key)))) return { results: [], totalRows: 0, indexMissing: true };
    let queryVector: number[] | null = null;
    let vectorError: any = null;
    try {
        queryVector = await embedQuery(query);
    } catch (error: any) {
        vectorError = error;
    }
    return withDb(async () => {
        const tables: any[] = [];
        let totalRows = 0;
        for (const scopeKey of scopeKeys) {
            const opened = await openScopeTable(scopeKey);
            if (opened && opened.table) {
                tables.push(opened.table);
                totalRows += await opened.table.countRows();
            }
        }
        if (!tables.length) return { results: [], totalRows: 0, indexMissing: true };
        const vectorAll: any[] = [];
        const ftsAll: any[] = [];
        for (const table of tables) {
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
                console.error("notes-sidecar: FTS search failed:", error?.message || error);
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
            const id = row.chunk_id;
            let entry = merged.get(id);
            if (!entry) {
                entry = { row, rrf: 0, vectorRank: null, ftsRank: null, vectorScore: null, ftsScore: null };
                merged.set(id, entry);
            }
            entry.rrf += 1 / (60 + rank + 1);
            if (source === "vector") {
                entry.vectorRank = rank;
                entry.vectorScore = typeof row._distance === "number" ? 1 - row._distance : null;
            } else {
                entry.ftsRank = rank;
                entry.ftsScore = typeof row._score === "number" ? row._score : null;
            }
            if (!entry.row.chunk_text && row.chunk_text) entry.row = row;
        };
        vectorAll.forEach((row, index) => merge(row, index, "vector"));
        ftsAll.forEach((row, index) => merge(row, index, "fts"));
        const sorted = [...merged.values()].sort((a, b) => b.rrf - a.rrf);
        const perNote = new Map<string, number>();
        const results: any[] = [];
        for (const entry of sorted) {
            const row = entry.row;
            const count = perNote.get(row.note_id) || 0;
            if (count >= 2) continue;
            perNote.set(row.note_id, count + 1);
            results.push({
                ...recordId(row.note_id),
                chunk_id: row.chunk_id,
                title: row.title || "",
                scope: row.scope_key || "global",
                folder_id: row.folder_id || null,
                is_task: row.is_task === 1,
                status: row.status || null,
                chunk_index: row.chunk_index,
                updated_at: Number(row.updated_at || 0),
                text: row.chunk_text,
                score: Number(entry.rrf.toFixed(5)),
                vector_rank: entry.vectorRank,
                fts_rank: entry.ftsRank,
                vector_score: entry.vectorScore,
                fts_score: entry.ftsScore,
            });
            if (results.length >= limit) break;
        }
        return { results, totalRows };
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
    const info = { ...modelInfo(), table: TABLE_NAME, scope: scopeKey, dbDir: summary.dir, hasTable: summary.hasTable, rows: summary.rows, notes: summary.notes, sources: summary.sources, tasks: summary.tasks || 0, sizeBytes: summary.sizeBytes, databases };
    if (!summary.hasTable) return { ...info, chunks: [], total: 0 };
    const limit = Math.max(1, Math.min(500, Number(params.limit) || 200));
    const offset = Math.max(0, Number(params.offset) || 0);
    let total = summary.rows;
    let rows: any[] = [];
    try {
        const opened = await openScopeTable(scopeKey);
        total = await opened.table.countRows();
        if (total > 0 && offset < total) {
            let query = opened.table.query().select([
                "chunk_id", "note_id", "title", "scope_key", "folder_id", "is_task", "status",
                "chunk_index", "chunk_text", "content_hash", "updated_at", "indexed_at", "model", "dim",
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
            content_hash: row.content_hash,
            updated_at: row.updated_at || 0,
            indexed_at: row.indexed_at || 0,
            model: row.model,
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
        return { ...info, table: TABLE_NAME, dbDir: summary.dir, scope: summary.scope, hasTable: summary.hasTable, rows: summary.rows, notes: summary.notes, sources: summary.sources, tasks: summary.tasks || 0, sizeBytes: summary.sizeBytes };
    }
    const databases = await databaseSummaries();
    return {
        ...info,
        table: TABLE_NAME,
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
