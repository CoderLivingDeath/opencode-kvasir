import * as lancedb from "@lancedb/lancedb";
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

let dbPromise: Promise<any> | undefined;

function getDb(): Promise<any> {
    if (!dbPromise) {
        fs.mkdirSync(dbDir(), { recursive: true });
        dbPromise = lancedb.connect(dbDir());
    }
    return dbPromise;
}

async function tableExists(): Promise<boolean> {
    const db = await getDb();
    const names = await db.tableNames();
    return names.includes(TABLE_NAME);
}

async function openTable(): Promise<any> {
    if (!(await tableExists())) return null;
    const db = await getDb();
    return db.openTable(TABLE_NAME);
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
        if (entry.isDirectory()) {
            total += directorySize(full);
        } else if (entry.isFile()) {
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

function buildRows(note: NotePayload, chunks: { index: number; text: string }[], vectors: number[][], hash: string, indexedAt: number) {
    const info = modelInfo();
    return chunks.map((chunk, i) => ({
        chunk_id: note.id + ":" + chunk.index,
        note_id: note.id,
        title: note.title || "",
        scope_key: note.project || "global",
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

export async function syncNotes(notes: NotePayload[], force = false) {
    const incoming = new Map<string, NotePayload>();
    for (const note of notes || []) {
        if (!note || !note.id) continue;
        incoming.set(note.id, note);
    }
    let table = await openTable();
    let existing = new Map<string, string>();
    if (table) {
        try {
            const rows = await table.query().select(["note_id", "content_hash"]).toArray();
            for (const row of rows) {
                if (!existing.has(row.note_id)) existing.set(row.note_id, row.content_hash);
            }
        } catch (error: any) {
            console.error("notes-sidecar: failed to read existing rows:", error?.message || error);
            existing = new Map();
        }
    }
    const changed: NotePayload[] = [];
    for (const note of incoming.values()) {
        const hash = hashNote(note);
        if (force || existing.get(note.id) !== hash) changed.push(note);
    }
    const removed: string[] = [];
    for (const id of existing.keys()) {
        if (!incoming.has(id)) removed.push(id);
    }
    const unchanged = incoming.size - changed.length;
    if (!changed.length && !removed.length) {
        return { added: 0, updated: 0, removed: 0, unchanged, chunks: 0, totalRows: table ? await table.countRows() : 0 };
    }
    if (table) {
        for (const id of changed) await table.delete("note_id = " + sqlString(id));
        for (const id of removed) await table.delete("note_id = " + sqlString(id));
    }
    const rows: any[] = [];
    const indexedAt = Date.now();
    for (const note of changed) {
        const chunks = chunkNote(note);
        if (!chunks.length) continue;
        const vectors = await embedDocuments(chunks.map((chunk) => ({ text: chunk.text, title: note.title })));
        rows.push(...buildRows(note, chunks, vectors, hashNote(note), indexedAt));
    }
    if (rows.length) {
        if (!table) {
            const db = await getDb();
            table = await db.createTable(TABLE_NAME, rows);
        } else {
            await table.add(rows);
        }
        await ensureFts(table);
    }
    const totalRows = table ? await table.countRows() : 0;
    return {
        added: changed.length,
        updated: changed.length,
        removed: removed.length,
        unchanged,
        chunks: rows.length,
        totalRows,
    };
}

export async function reindexNotes(notes: NotePayload[]) {
    const db = await getDb();
    if (await tableExists()) await db.dropTable(TABLE_NAME);
    const result = await syncNotes(notes, true);
    return result;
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
    const table = await openTable();
    if (!table) return { results: [], totalRows: 0 };
    const limit = Math.max(1, Math.min(30, Number(params.k) || 6));
    const filters: string[] = [];
    if (Array.isArray(params.scope_keys) && params.scope_keys.length) {
        filters.push("scope_key IN (" + params.scope_keys.map(sqlString).join(", ") + ")");
    }
    if (params.folder_id !== undefined) filters.push("folder_id = " + sqlString(String(params.folder_id || "")));
    if (params.is_task !== undefined) filters.push("is_task = " + (params.is_task ? 1 : 0));
    const where = filters.join(" AND ");
    const candidateLimit = Math.max(limit * 3, 12);
    let vectorRows: any[] = [];
    let ftsRows: any[] = [];
    let vectorError: any = null;
    try {
        const vector = await embedQuery(query);
        let q = table.vectorSearch(vector).distanceType("cosine").limit(candidateLimit);
        if (where) q = q.where(where);
        vectorRows = await q.toArray();
    } catch (error: any) {
        vectorError = error;
    }
    try {
        if (typeof table.search === "function") {
            let q = table.search(query, "fts", "chunk_text").limit(candidateLimit);
            if (where) q = q.where(where);
            ftsRows = await q.toArray();
        }
    } catch (error: any) {
        console.error("notes-sidecar: FTS search failed:", error?.message || error);
    }
    if (vectorError && !ftsRows.length) throw vectorError;
    const merged = new Map<string, any>();
    const merge = (row: any, rank: number, source: "vector" | "fts") => {
        const id = row.chunk_id;
        let entry = merged.get(id);
        if (!entry) {
            entry = {
                row,
                rrf: 0,
                vectorRank: null,
                ftsRank: null,
                vectorScore: null,
                ftsScore: null,
            };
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
    vectorRows.forEach((row, index) => merge(row, index, "vector"));
    ftsRows.forEach((row, index) => merge(row, index, "fts"));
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
    return { results, totalRows: await table.countRows() };
}

export async function overview(params: { limit?: number; offset?: number } = {}) {
    const info = await status();
    const table = await openTable();
    if (!table) return { ...info, chunks: [], total: 0 };
    let rows: any[] = [];
    try {
        rows = await table.query().select([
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

export async function status() {
    const info = modelInfo();
    let rows = 0;
    let notes = 0;
    let hasTable = false;
    try {
        const table = await openTable();
        if (table) {
            hasTable = true;
            rows = await table.countRows();
            try {
                const ids = await table.query().select(["note_id"]).toArray();
                notes = new Set(ids.map((row: any) => row.note_id)).size;
            } catch {
                notes = 0;
            }
        }
    } catch (error: any) {
        return {
            ...info, dbDir: dbDir(), table: TABLE_NAME, hasTable: false, rows: 0, notes: 0,
            sizeBytes: directorySize(dbDir()), error: String(error?.message || error),
        };
    }
    return { ...info, dbDir: dbDir(), table: TABLE_NAME, hasTable, rows, notes, sizeBytes: directorySize(dbDir()) };
}
