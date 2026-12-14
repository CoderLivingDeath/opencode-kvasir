import { createHash } from "node:crypto";

export interface NotePayload {
    id: string;
    title?: string;
    body?: string;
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

function splitLong(text: string, limit: number): string[] {
    if (text.length <= limit) return [text];
    const parts: string[] = [];
    let rest = text;
    while (rest.length > limit) {
        let cut = rest.lastIndexOf("\n", limit);
        if (cut < limit * 0.5) cut = rest.lastIndexOf(". ", limit);
        if (cut < limit * 0.5) cut = rest.lastIndexOf(" ", limit);
        if (cut < limit * 0.3) cut = limit;
        parts.push(rest.slice(0, cut).trim());
        rest = rest.slice(Math.max(cut - OVERLAP, 0)).trim();
    }
    if (rest.trim()) parts.push(rest.trim());
    return parts;
}

export function chunkNote(note: NotePayload): NoteChunk[] {
    const body = String(note.body || "").replace(/\r\n?/g, "\n").trim();
    if (!body) return [];
    const blocks = body.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
    const pieces: string[] = [];
    for (const block of blocks) pieces.push(...splitLong(block, MAX_CHARS));
    const chunks: string[] = [];
    let current = "";
    for (const piece of pieces) {
        if (!current) {
            current = piece;
        } else if (current.length + 2 + piece.length <= MAX_CHARS) {
            current += "\n\n" + piece;
        } else {
            chunks.push(current);
            const tail = current.slice(-OVERLAP);
            current = tail ? tail + "\n\n" + piece : piece;
        }
    }
    if (current.trim()) chunks.push(current.trim());
    return chunks.map((text, index) => ({ index, text }));
}

export function hashNote(note: NotePayload): string {
    return createHash("sha256")
        .update(JSON.stringify([
            note.title || "",
            note.body || "",
            note.project || "",
            note.folderId || "",
            note.isTask === true ? 1 : 0,
            note.status || "",
        ]))
        .digest("hex");
}
