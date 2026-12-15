import { createHash } from "node:crypto";

export interface NotePayload {
    id: string;
    title?: string;
    body?: string;
    indexChunks?: string[];
    project?: string | null;
    folderId?: string | null;
    isTask?: boolean;
    status?: string | null;
    updatedAt?: number;
}

export interface NoteChunk {
    index: number;
    text: string;
}

const MAX_CHARS = 1800;
const OVERLAP = 200;

export function chunkNote(note: NotePayload): NoteChunk[] {
    if (note.indexChunks) return note.indexChunks.map((text, index) => ({ index, text }));
    const body = String(note.body || "").replace(/\r\n?/g, "\n").trim();
    const chunks: NoteChunk[] = [];
    let start = 0;
    while (start < body.length) {
        let end = start + MAX_CHARS;
        if (end < body.length) {
            for (const separator of ["\n\n", "\n", ". ", " "]) {
                const cut = body.lastIndexOf(separator, end - 1);
                if (cut >= start + MAX_CHARS / 2) {
                    end = cut + 1;
                    break;
                }
            }
        }
        const text = body.slice(start, end).trim();
        if (text) chunks.push({ index: chunks.length, text });
        if (end >= body.length) break;
        start = end - OVERLAP;
    }
    return chunks;
}

export function hashNote(note: NotePayload): string {
    return createHash("sha256")
        .update(JSON.stringify([
            note.title || "",
            note.indexChunks || note.body || "",
        ]))
        .digest("hex");
}
