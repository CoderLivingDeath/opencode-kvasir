import * as lancedb from "@lancedb/lancedb";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chunkNote, hashNote, type NotePayload } from "./chunk";
import { embedDocuments, embedQuery, modelInfo } from "./embed";

const TABLE_NAME = process.env.NOTES_EMBED_TABLE || "note_chunks_v1";

export function dbDir(): string {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_EMBED_DB || path.join(base, "opencode-notes", "lancedb"));
}

function scopesRoot(): string {
    return path.join(dbDir(), "scopes");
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

async function scopeSummary(scopeKey: string) {
    const dir = scopeDir(scopeKey);
    let hasTable = false;
    let rows = 0;
    let notes = 0;
    try {
        const opened = await openScopeTable(scopeKey);
        if (opened && opened.table) {
            hasTable = true;
            rows = await opened.table.countRows();
            if (rows > 0) {
                try {
                    const ids = await opened.table.query().select(["note_id"]).toArray();
                    notes = new Set(ids.map((row: any) => row.note_id)).size;
                } catch {}
            }
        }
    } catch {}
    return { scope: scopeKey, dir, hasTable, rows, notes, sizeBytes: directorySize(dir) };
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

export async function syncNotes(notes: NotePayload[], force = false) {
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
    const knownScopes = new Set<string>();
    for (const entry of listScopes()) knownScopes.add(entry.scope);
    for (const scopeKey of incomingByScope.keys()) knownScopes.add(scopeKey);

    let added = 0;
    let updated = 0;
    let removed = 0;
    let unchanged = 0;
    let chunks = 0;

    for (const scopeKey of knownScopes) {
        const incoming = incomingByScope.get(scopeKey) || new Map<string, NotePayload>();
        const opened = await openScopeTable(scopeKey);
        let table = opened ? opened.table : null;
        const existing = new Map<string, string>();
        if (table) {
            try {
                const rows = await table.query().select(["note_id", "content_hash"]).toArray();
                for (const row of rows) if (!existing.has(row.note_id)) existing.set(row.note_id, row.content_hash);
            } catch (error: any) {
                console.error("notes-sidecar: failed to read existing rows:", error?.message || error);
            }
        }
        const changed: NotePayload[] = [];
        for (const note of incoming.values()) {
            const hash = hashNote(note);
            if (force || existing.get(note.id) !== hash) changed.push(note);
        }
        const removedIds: string[] = [];
        for (const id of existing.keys()) {
            if (!incoming.has(id)) removedIds.push(id);
        }
        const scopeUnchanged = incoming.size - changed.length;
        unchanged += scopeUnchanged;
        if (!changed.length && !removedIds.length) continue;
        if (table) {
            for (const note of changed) await table.delete("note_id = " + sqlString(note.id));
            for (const id of removedIds) await table.delete("note_id = " + sqlString(id));
        }
        const rows: any[] = [];
        const indexedAt = Date.now();
        for (const note of changed) {
            if (existing.has(note.id)) updated++;
            else added++;
            const noteChunks = chunkNote(note);
            if (!noteChunks.length) continue;
            const vectors = await embedDocuments(noteChunks.map((chunk) => ({ text: chunk.text, title: note.title })));
            rows.push(...buildRows(note, scopeKey, noteChunks, vectors, hashNote(note), indexedAt));
        }
        removed += removedIds.length;
        if (rows.length) {
            if (!table) {
                const created = await openScopeDb(scopeKey, true);
                if (!created) throw new Error("Could not create scope database: " + scopeKey);
                table = await created.db.createTable(TABLE_NAME, rows);
            } else {
                await table.add(rows);
                // metadata file already exists
            }
            await ensureFts(table);
            chunks += rows.length;
        }
    }

    const databases = await databaseSummaries();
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
    for (const entry of listScopes()) {
        try {
            const opened = await openScopeDb(entry.scope, false);
            if (!opened) continue;
            const names = await opened.db.tableNames();
            if (names.includes(TABLE_NAME)) await opened.db.dropTable(TABLE_NAME);
        } catch {}
    }
    dbCache.clear();
    try {
        fs.rmSync(scopesRoot(), { recursive: true, force: true });
    } catch {}
    return syncNotes(notes, true);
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

    const tables: any[] = [];
    let totalRows = 0;
    for (const scopeKey of scopeKeys) {
        const opened = await openScopeTable(scopeKey);
        if (opened && opened.table) {
            tables.push(opened.table);
            totalRows += await opened.table.countRows();
        }
    }
    if (!tables.length) return { results: [], totalRows: 0 };

    let queryVector: number[] | null = null;
    let vectorError: any = null;
    try {
        queryVector = await embedQuery(query);
    } catch (error: any) {
        vectorError = error;
    }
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
            note_id: row.note_id,
            title: row.title || "",
            scope: row.scope_key || "global",
            folder_id: row.folder_id || null,
            is_task: row.is_task === 1,
            status: row.status || null,
            chunk_index: row.chunk_index,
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
}

export async function overview(params: { limit?: number; offset?: number; scope_key?: string } = {}) {
    const scopeKey = String(params.scope_key || "global");
    const summary = await scopeSummary(scopeKey);
    const databases = await databaseSummaries();
    const info = { ...modelInfo(), table: TABLE_NAME, scope: scopeKey, dbDir: summary.dir, hasTable: summary.hasTable, rows: summary.rows, notes: summary.notes, sizeBytes: summary.sizeBytes, databases };
    if (!summary.hasTable) return { ...info, chunks: [], total: 0 };
    let rows: any[] = [];
    try {
        const opened = await openScopeTable(scopeKey);
        rows = await opened.table.query().select([
            "chunk_id", "note_id", "title", "scope_key", "folder_id", "is_task", "status",
            "chunk_index", "chunk_text", "content_hash", "updated_at", "indexed_at", "model", "dim",
        ]).toArray();
    } catch (error: any) {
        return { ...info, chunks: [], total: 0, error: String(error?.message || error) };
    }
    rows.sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")) || a.chunk_index - b.chunk_index);
    const limit = Math.max(1, Math.min(500, Number(params.limit) || 200));
    const offset = Math.max(0, Number(params.offset) || 0);
    return {
        ...info,
        total: rows.length,
        chunks: rows.slice(offset, offset + limit).map((row) => ({
            chunk_id: row.chunk_id,
            note_id: row.note_id,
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
}

export async function status(params: { scope_key?: string } = {}) {
    const info = modelInfo();
    if (params.scope_key) {
        const summary = await scopeSummary(String(params.scope_key));
        return { ...info, table: TABLE_NAME, dbDir: summary.dir, scope: summary.scope, hasTable: summary.hasTable, rows: summary.rows, notes: summary.notes, sizeBytes: summary.sizeBytes };
    }
    const databases = await databaseSummaries();
    return {
        ...info,
        table: TABLE_NAME,
        dbDir: dbDir(),
        hasTable: databases.some((item) => item.hasTable),
        rows: databases.reduce((sum, item) => sum + item.rows, 0),
        notes: databases.reduce((sum, item) => sum + item.notes, 0),
        sizeBytes: databases.reduce((sum, item) => sum + item.sizeBytes, 0),
        databases,
    };
}
