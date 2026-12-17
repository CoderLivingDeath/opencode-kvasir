import { createHash } from "node:crypto";

export interface NotePayload {
    id: string;
    title?: string;
    body?: string;
    indexChunks?: string[];
    indexAllowed?: boolean;
    localOnly?: boolean;
    project?: string | null;
    folderId?: string | null;
    isTask?: boolean;
    status?: string | null;
    updatedAt?: number;
    path?: string;
}

export interface NoteChunk {
    index: number;
    id: string;
    text: string;
    embeddingText: string;
    context: string;
    headingPath: string[];
    path: string[];
    sectionId: string;
    start: number;
    end: number;
    tokens: number;
    kind: string;
    manual?: boolean;
    embeddingHash?: string;
}

export const CHUNK_INDEX_VERSION = 3;
export const TARGET_TOKENS_MIN = 300;
export const TARGET_TOKENS_MAX = 500;
export const MAX_CHUNK_CHARS = 1800;
export const MAX_OVERLAP_CHARS = 200;

type BlockKind = "code" | "table" | "list" | "paragraph";

interface Line {
    text: string;
    start: number;
    end: number;
}

interface Block {
    start: number;
    end: number;
    kind: BlockKind;
}

interface Section {
    start: number;
    end: number;
    headingPath: string[];
    headingStart: number;
    level: number;
}

function sha256(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

export function estimateTokens(text: string): number {
    const value = String(text || "").trim();
    if (!value) return 0;
    return Math.max(1, Math.ceil(value.length / 4));
}

export function hashEmbeddingInput(input: {
    model: string;
    modelVersion: string;
    title?: string;
    path?: string[];
    headingPath?: string[];
    text: string;
    embeddingText?: string;
}): string {
    return sha256(JSON.stringify([
        input.model,
        input.modelVersion,
        input.title || "",
        input.path || [],
        input.headingPath || [],
        input.text || "",
        input.embeddingText ?? "",
    ]));
}

export function adaptiveOverlap(chunkLength: number, kind: string = "paragraph"): number {
    if (chunkLength < 400) return 0;
    const ratio = kind === "code" || kind === "table" ? 0.08 : 0.12;
    return Math.min(MAX_OVERLAP_CHARS, Math.max(48, Math.round(chunkLength * ratio)));
}

function buildPath(note: NotePayload, headingPath: string[]): string[] {
    const result: string[] = [];
    if (note.path && String(note.path).trim()) result.push(String(note.path).trim());
    if (note.title && String(note.title).trim()) result.push(String(note.title).trim());
    for (const heading of headingPath) {
        const value = String(heading || "").trim();
        if (value) result.push(value);
    }
    return result;
}

function composeEmbedding(note: NotePayload, headingPath: string[], text: string) {
    const path = buildPath(note, headingPath);
    const context = path.join(" > ");
    const embeddingText = context ? "Path: " + context + "\n\n" + text : text;
    return { path, context, embeddingText };
}

function trimRange(source: string, start: number, end: number): { start: number; end: number } {
    let left = Math.max(0, start);
    let right = Math.min(source.length, end);
    while (left < right && /\s/.test(source[left])) left++;
    while (right > left && /\s/.test(source[right - 1])) right--;
    return { start: left, end: right };
}

function scanLines(source: string, start: number, end: number): Line[] {
    const lines: Line[] = [];
    let pos = Math.max(0, start);
    const limit = Math.min(source.length, end);
    while (pos < limit) {
        const newline = source.indexOf("\n", pos);
        if (newline === -1 || newline >= limit) {
            lines.push({ text: source.slice(pos, limit), start: pos, end: limit });
            break;
        }
        lines.push({ text: source.slice(pos, newline), start: pos, end: newline });
        pos = newline + 1;
    }
    return lines;
}

function atxHeading(text: string): { level: number; title: string } | null {
    const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t\r]*$/.exec(text);
    if (!match) return null;
    const title = String(match[2] || "").replace(/[ \t]+#+[ \t]*$/, "").trim();
    return { level: match[1].length, title };
}

function setextLevel(text: string | undefined): number | null {
    if (!text) return null;
    if (/^ {0,3}=+[ \t\r]*$/.test(text)) return 1;
    if (/^ {0,3}-+[ \t\r]*$/.test(text)) return 2;
    return null;
}

function fenceOpen(text: string): { char: string; length: number } | null {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    if (!match) return null;
    if (match[1][0] === "`" && match[2].includes("`")) return null;
    return { char: match[1][0], length: match[1].length };
}

function fenceClose(text: string, open: { char: string; length: number }): boolean {
    const re = open.char === "`" ? /^ {0,3}(`{3,})[ \t\r]*$/ : /^ {0,3}(~{3,})[ \t\r]*$/;
    const match = re.exec(text);
    return !!match && match[1].length >= open.length;
}

function isListItem(text: string): boolean {
    return /^\s*(?:[-*+]|\d{1,9}[.)])\s+/.test(text);
}

function isTableLine(text: string): boolean {
    return text.includes("|") && text.trim().length > 0;
}

function isSeparatorRow(text: string): boolean {
    if (!text.includes("|")) return false;
    const cells = text.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
    return cells.length >= 2 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function isTableStart(lines: Line[], index: number): boolean {
    const current = lines[index];
    if (!current || !isTableLine(current.text)) return false;
    const next = lines[index + 1];
    if (!next || !next.text.trim()) return false;
    if (isSeparatorRow(next.text)) return true;
    const trimmed = current.text.trim();
    return (trimmed.startsWith("|") || trimmed.endsWith("|")) && next.text.trim().startsWith("|");
}

function parseBlocks(source: string, start: number, end: number): Block[] {
    const lines = scanLines(source, start, end);
    const blocks: Block[] = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.text.trim()) {
            i++;
            continue;
        }
        const fence = fenceOpen(line.text);
        if (fence) {
            let lastEnd = line.end;
            let j = i + 1;
            while (j < lines.length) {
                lastEnd = lines[j].end;
                if (fenceClose(lines[j].text, fence)) {
                    j++;
                    break;
                }
                j++;
            }
            blocks.push({ start: line.start, end: lastEnd, kind: "code" });
            i = j;
            continue;
        }
        if (isTableStart(lines, i)) {
            let lastEnd = line.end;
            let j = i + 1;
            while (j < lines.length && lines[j].text.trim() && isTableLine(lines[j].text)) {
                lastEnd = lines[j].end;
                j++;
            }
            blocks.push({ start: line.start, end: lastEnd, kind: "table" });
            i = j;
            continue;
        }
        if (isListItem(line.text)) {
            let lastEnd = line.end;
            let j = i + 1;
            while (j < lines.length) {
                if (!lines[j].text.trim()) {
                    let k = j;
                    while (k < lines.length && !lines[k].text.trim()) k++;
                    if (k < lines.length && (isListItem(lines[k].text) || /^\s{2,}\S/.test(lines[k].text))) {
                        j = k;
                        continue;
                    }
                    break;
                }
                if (fenceOpen(lines[j].text) || isTableStart(lines, j)) break;
                lastEnd = lines[j].end;
                j++;
            }
            blocks.push({ start: line.start, end: lastEnd, kind: "list" });
            i = j;
            continue;
        }
        let lastEnd = line.end;
        let j = i + 1;
        while (j < lines.length) {
            const next = lines[j];
            if (!next.text.trim()) break;
            if (fenceOpen(next.text) || isTableStart(lines, j) || isListItem(next.text) || atxHeading(next.text)) break;
            lastEnd = next.end;
            j++;
        }
        blocks.push({ start: line.start, end: lastEnd, kind: "paragraph" });
        i = j;
    }
    return blocks;
}

function parseSections(body: string): Section[] {
    const lines = scanLines(body, 0, body.length);
    const sections: Section[] = [];
    const stack: { level: number; title: string }[] = [];
    let headingPath: string[] = [];
    let sectionStart = 0;
    let headingStart = 0;
    let sectionLevel = 0;
    let fence: { char: string; length: number } | null = null;
    let i = 0;
    const pushSection = (end: number) => {
        if (trimRange(body, sectionStart, end).start < trimRange(body, sectionStart, end).end) {
            sections.push({ start: sectionStart, end, headingPath: headingPath.slice(), headingStart, level: sectionLevel });
        }
    };
    while (i < lines.length) {
        const line = lines[i];
        if (fence) {
            if (fenceClose(line.text, fence)) fence = null;
            i++;
            continue;
        }
        const open = fenceOpen(line.text);
        if (open) {
            fence = open;
            i++;
            continue;
        }
        const atx = atxHeading(line.text);
        if (atx) {
            pushSection(line.start);
            while (stack.length && stack[stack.length - 1].level >= atx.level) stack.pop();
            stack.push({ level: atx.level, title: atx.title });
            headingPath = stack.map((item) => item.title).filter((title) => !!title.trim());
            sectionStart = line.end < body.length ? line.end + 1 : body.length;
            headingStart = line.start;
            sectionLevel = atx.level;
            i++;
            continue;
        }
        const setext = setextLevel(lines[i + 1]?.text);
        if (setext && line.text.trim() && !isListItem(line.text) && !atxHeading(line.text)) {
            pushSection(line.start);
            while (stack.length && stack[stack.length - 1].level >= setext) stack.pop();
            stack.push({ level: setext, title: line.text.trim() });
            headingPath = stack.map((item) => item.title).filter((title) => !!title.trim());
            const underline = lines[i + 1];
            sectionStart = underline.end < body.length ? underline.end + 1 : body.length;
            headingStart = line.start;
            sectionLevel = setext;
            i += 2;
            continue;
        }
        i++;
    }
    pushSection(body.length);
    return sections;
}

function sentenceCut(source: string, start: number, limit: number, minEnd: number): number | null {
    const slice = source.slice(start, limit);
    const re = /[.!?…]["')\]]*(?=\s)/g;
    let match: RegExpExecArray | null;
    let best: number | null = null;
    while ((match = re.exec(slice))) {
        const at = start + match.index + match[0].length;
        if (at >= minEnd && at <= limit) best = at;
    }
    return best;
}

function chooseSplitEnd(source: string, start: number, limit: number, kind: BlockKind): number {
    const minEnd = start + Math.floor((limit - start) * 0.45);
    if (limit - start <= 1) return limit;
    const codeLike = kind === "code" || kind === "table" || kind === "list";
    if (codeLike) {
        const newline = source.lastIndexOf("\n", limit - 1);
        if (newline >= minEnd && newline < limit) return newline;
        const space = source.lastIndexOf(" ", limit - 1);
        if (space >= minEnd && space < limit) return space;
    } else {
        const sentence = sentenceCut(source, start, limit, minEnd);
        if (sentence !== null) return sentence;
        const newline = source.lastIndexOf("\n", limit - 1);
        if (newline >= minEnd && newline < limit) return newline;
        const space = source.lastIndexOf(" ", limit - 1);
        if (space >= minEnd && space < limit) return space;
    }
    return limit;
}

function alignOverlapStart(source: string, target: number, start: number, end: number): number {
    let pos = Math.max(start + 1, Math.min(end - 1, target));
    if (/\s/.test(source[pos] || "") || /\s/.test(source[pos - 1] || "")) return pos;
    let next = pos;
    while (next < end && !/\s/.test(source[next]) && next - pos < 80) next++;
    if (next < end && next > pos && /\s/.test(source[next])) return next;
    return pos;
}

function rangesForSection(source: string, section: Section): { start: number; end: number; kind: BlockKind }[] {
    const blocks = parseBlocks(source, section.start, section.end);
    if (!blocks.length) return [];
    const bounds = trimRange(source, blocks[0].start, blocks[blocks.length - 1].end);
    const sectionEnd = bounds.end;
    const ranges: { start: number; end: number; kind: BlockKind }[] = [];
    let pos = bounds.start;
    let lastChunkEnd = -1;
    let guard = 0;
    while (pos < sectionEnd && guard++ < 10000) {
        let end = sectionEnd;
        let kind: BlockKind = blocks[blocks.length - 1].kind;
        if (sectionEnd - pos > MAX_CHUNK_CHARS) {
            const limit = pos + MAX_CHUNK_CHARS;
            let candidate = 0;
            let candidateKind: BlockKind = "paragraph";
            for (const block of blocks) {
                if (block.end > pos && block.end > lastChunkEnd && block.end <= limit) {
                    candidate = block.end;
                    candidateKind = block.kind;
                }
            }
            if (candidate > pos) {
                end = candidate;
                kind = candidateKind;
            } else {
                const block = blocks.find((item) => item.end > limit)
                    || blocks.find((item) => item.end > lastChunkEnd)
                    || blocks[blocks.length - 1];
                kind = block.kind;
                end = chooseSplitEnd(source, pos, Math.min(limit, sectionEnd), kind);
                if (end <= lastChunkEnd) end = Math.min(sectionEnd, lastChunkEnd + 1);
            }
        } else {
            const block = blocks.find((item) => item.end > pos) || blocks[blocks.length - 1];
            kind = block.kind;
        }
        const trimmed = trimRange(source, pos, end);
        if (trimmed.end <= trimmed.start || trimmed.end <= lastChunkEnd) break;
        ranges.push({ start: trimmed.start, end: trimmed.end, kind });
        lastChunkEnd = trimmed.end;
        if (trimmed.end >= sectionEnd) break;
        const length = trimmed.end - trimmed.start;
        const overlap = adaptiveOverlap(length, kind);
        let next = overlap > 0 ? trimmed.end - overlap : trimmed.end;
        if (next <= trimmed.start) next = trimmed.end;
        else if (overlap > 0) next = alignOverlapStart(source, next, trimmed.start, trimmed.end);
        if (next <= pos) next = Math.max(pos + 1, trimmed.end);
        pos = next;
    }
    return ranges;
}

function sectionIdFor(headingPath: string[], counts: Map<string, number>): string {
    const base = "sec-" + sha256(headingPath.join("\u001f")).slice(0, 12);
    const count = (counts.get(base) || 0) + 1;
    counts.set(base, count);
    return count === 1 ? base : base + "-" + count;
}

function sectionRanges(body: string, sections: Section[]): { section: Section; range: { start: number; end: number; kind: string } }[] {
    const result: { section: Section; range: { start: number; end: number; kind: string } }[] = [];
    for (let i = 0; i < sections.length;) {
        const first = sections[i];
        const ranges = rangesForSection(body, first);
        const canMerge = first.level > 1 && first.headingPath.length > 1 && ranges.length === 1
            && estimateTokens(body.slice(ranges[0].start, ranges[0].end)) < TARGET_TOKENS_MIN;
        if (!canMerge) {
            for (const range of ranges) result.push({ section: first, range });
            i++;
            continue;
        }
        const parent = first.headingPath.slice(0, -1).join("\u001f");
        let last = i;
        let end = ranges[0].end;
        let kind = ranges[0].kind;
        while (last + 1 < sections.length) {
            const next = sections[last + 1];
            if (next.level !== first.level || next.headingPath.slice(0, -1).join("\u001f") !== parent) break;
            const nextRanges = rangesForSection(body, next);
            if (nextRanges.length !== 1 || estimateTokens(body.slice(nextRanges[0].start, nextRanges[0].end)) >= TARGET_TOKENS_MIN) break;
            const candidateEnd = nextRanges[0].end;
            const mergedText = body.slice(first.headingStart, candidateEnd);
            if (mergedText.length > MAX_CHUNK_CHARS || estimateTokens(mergedText) > TARGET_TOKENS_MAX) break;
            end = candidateEnd;
            if (kind !== nextRanges[0].kind) kind = "section-group";
            last++;
            if (estimateTokens(mergedText) >= TARGET_TOKENS_MIN) break;
        }
        if (last > i) {
            result.push({ section: first, range: { start: first.headingStart, end, kind: kind === ranges[0].kind ? "section-group" : kind } });
            i = last + 1;
        } else {
            result.push({ section: first, range: ranges[0] });
            i++;
        }
    }
    return result;
}

function manualChunks(note: NotePayload): NoteChunk[] {
    const counts = new Map<string, number>();
    return (note.indexChunks || []).map((text, index) => {
        const raw = String(text ?? "");
        const embedding = composeEmbedding(note, [], raw);
        const sectionId = "manual-" + index;
        return {
            index,
            id: note.id + ":" + index,
            text: raw,
            embeddingText: embedding.embeddingText,
            context: embedding.context,
            headingPath: [],
            path: embedding.path,
            sectionId,
            start: 0,
            end: raw.length,
            tokens: estimateTokens(raw),
            kind: "manual",
            manual: true,
        };
    });
}

export function chunkNote(note: NotePayload): NoteChunk[] {
    if (Array.isArray(note.indexChunks)) return manualChunks(note);
    const body = String(note.body || "");
    if (!body.trim()) return [];
    const sections = parseSections(body);
    const sectionCounts = new Map<string, number>();
    const sectionIds = new Map<Section, string>();
    const idCounts = new Map<string, number>();
    const chunks: NoteChunk[] = [];
    for (const { section, range } of sectionRanges(body, sections)) {
        let sectionId = sectionIds.get(section);
        if (!sectionId) {
            sectionId = sectionIdFor(section.headingPath, sectionCounts);
            sectionIds.set(section, sectionId);
        }
        const text = body.slice(range.start, range.end);
        if (!text) continue;
        const embedding = composeEmbedding(note, section.headingPath, text);
        const contentHash = sha256(embedding.embeddingText).slice(0, 10);
        const baseId = note.id + ":" + sectionId + ":" + contentHash;
        const occurrence = (idCounts.get(baseId) || 0) + 1;
        idCounts.set(baseId, occurrence);
        chunks.push({
            index: chunks.length,
            id: occurrence === 1 ? baseId : baseId + "-" + occurrence,
            text,
            embeddingText: embedding.embeddingText,
            context: embedding.context,
            headingPath: section.headingPath.slice(),
            path: embedding.path,
            sectionId,
            start: range.start,
            end: range.end,
            tokens: estimateTokens(text),
            kind: range.kind,
        });
    }
    return chunks.map((chunk, index) => ({ ...chunk, index }));
}

export function hashNote(note: NotePayload): string {
    return createHash("sha256")
        .update(JSON.stringify([
            note.title || "",
            Array.isArray(note.indexChunks) ? note.indexChunks : [CHUNK_INDEX_VERSION, note.body || ""],
        ]))
        .digest("hex");
}

export function chunkEmbeddingHash(note: NotePayload, chunk: NoteChunk, model: string, modelVersion: string): string {
    return hashEmbeddingInput({
        model,
        modelVersion,
        title: note.title || "",
        path: chunk.path || [],
        headingPath: chunk.headingPath || [],
        text: chunk.text,
        embeddingText: chunk.embeddingText || chunk.text,
    });
}
