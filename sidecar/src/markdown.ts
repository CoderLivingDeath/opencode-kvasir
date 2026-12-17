import fs from "node:fs";
import path from "node:path";
import { readJsonFile, writeJsonAtomic } from "./paths";

export interface FrontmatterInfo {
    hasFrontmatter: boolean;
    rawHeader: string;
    headerText: string;
    content: string;
    props: Record<string, any>;
    yamlError: boolean;
    aliases: string[];
    tags: string[];
    runeId: string | null;
}

function parseScalar(value: string): any {
    let text = value.trim();
    if (!text) return "";
    if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
        const quote = text[0];
        text = text.slice(1, -1);
        if (quote === '"') text = text.replace(/\\"/g, '"').replace(/\\\\/g, "\\").replace(/\\n/g, "\n");
        return text;
    }
    if (text === "null" || text === "~") return null;
    if (text === "true") return true;
    if (text === "false") return false;
    return text;
}

function splitInlineList(value: string): string[] {
    const inner = value.trim().slice(1, -1);
    const result: string[] = [];
    let current = "";
    let quote: string | null = null;
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (quote) {
            current += ch;
            if (ch === quote && inner[i - 1] !== "\\") quote = null;
        } else if (ch === '"' || ch === "'") {
            quote = ch;
            current += ch;
        } else if (ch === ",") {
            result.push(current);
            current = "";
        } else current += ch;
    }
    result.push(current);
    return result.map((item) => parseScalar(item)).filter((item) => item !== "" && item !== null).map(String);
}

export function parseFrontmatter(rawText: string): FrontmatterInfo {
    const source = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
    const open = /^---[ \t]*\r?\n/.exec(source);
    if (!open) {
        return { hasFrontmatter: false, rawHeader: "", headerText: "", content: source, props: {}, yamlError: false, aliases: [], tags: [], runeId: null };
    }
    const rest = source.slice(open[0].length);
    const close = /(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/.exec(rest);
    if (!close) {
        return { hasFrontmatter: false, rawHeader: "", headerText: "", content: source, props: {}, yamlError: true, aliases: [], tags: [], runeId: null };
    }
    const headerBody = rest.slice(0, close.index);
    const headerEnd = close.index + close[0].length;
    const rawHeader = source.slice(0, open[0].length + headerEnd);
    const content = source.slice(open[0].length + headerEnd);
    const props: Record<string, any> = {};
    const aliases: string[] = [];
    const tags: string[] = [];
    let yamlError = false;
    const lines = headerBody.split(/\r?\n/);
    let currentKey: string | null = null;
    for (const line of lines) {
        if (!line.trim() || /^\s*#/.test(line)) continue;
        if (/^\t/.test(line) || /^\s+\t/.test(line)) { yamlError = true; continue; }
        const listItem = /^\s*-\s+(.*)$/.exec(line);
        if (listItem && currentKey) {
            const value = String(parseScalar(listItem[1]));
            if (currentKey === "aliases") aliases.push(value);
            else if (currentKey === "tags") tags.push(value);
            if (!Array.isArray(props[currentKey])) props[currentKey] = [];
            props[currentKey].push(value);
            continue;
        }
        const item = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
        if (!item) { yamlError = true; currentKey = null; continue; }
        currentKey = item[1].toLowerCase();
        const value = item[2].trim();
        if (!value) {
            props[currentKey] = [];
        } else if (value.startsWith("[") && value.endsWith("]")) {
            const list = splitInlineList(value);
            props[currentKey] = list;
            if (currentKey === "aliases") aliases.push(...list);
            if (currentKey === "tags") tags.push(...list);
        } else {
            const parsed = parseScalar(value);
            props[currentKey] = parsed;
            if (currentKey === "aliases") aliases.push(String(parsed));
            if (currentKey === "tags") tags.push(String(parsed));
        }
    }
    const runeIdRaw = props["rune_id"] ?? props["rune-id"];
    const runeId = typeof runeIdRaw === "string" && runeIdRaw.trim() ? runeIdRaw.trim() : null;
    return { hasFrontmatter: true, rawHeader, headerText: headerBody, content, props, yamlError, aliases, tags, runeId };
}

export function eolOf(text: string): "\n" | "\r\n" {
    return /\r\n/.test(text) ? "\r\n" : "\n";
}

export function addRuneIdToContent(content: string, id: string, eol: "\n" | "\r\n" = "\n"): string {
    const fm = parseFrontmatter(content);
    if (fm.hasFrontmatter) {
        if (fm.runeId) return content;
        if (fm.yamlError) return content;
        const openMatch = /^---[ \t]*\r?\n/.exec(content);
        if (!openMatch) return content;
        const insert = 'rune_id: "' + id + '"' + eol;
        return content.slice(0, openMatch[0].length) + insert + content.slice(openMatch[0].length);
    }
    if (fm.yamlError) return content;
    const trimmed = content.replace(/^\uFEFF/, "");
    return "---" + eol + 'rune_id: "' + id + '"' + eol + "---" + eol + trimmed;
}

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
export function sanitizeFileTitle(title: string, fallback = "Untitled"): string {
    let text = String(title || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
    text = text.replace(/[. ]+$/g, "");
    if (!text) text = fallback;
    if (RESERVED_NAMES.test(text)) text = "_" + text;
    if (text.length > 120) text = text.slice(0, 120).trim();
    return text || fallback;
}

export function uniqueFileName(existing: Set<string>, base: string, ext = ".md"): string {
    const lc = new Set([...existing].map((item) => item.toLowerCase()));
    let candidate = base;
    let index = 2;
    while (lc.has((candidate + ext).toLowerCase())) {
        candidate = base + " (" + index + ")";
        index++;
    }
    return candidate + ext;
}

export function isSafeId(id: string): boolean {
    return /^[A-Za-z0-9._-]{1,120}$/.test(String(id || "")) && id !== "." && id !== "..";
}

export function normalizeRel(p: string): string {
    return String(p || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

export interface IdentityEntry { path: string; hash: string; title?: string; updatedAt?: number; missing?: boolean; previousPaths?: string[]; duplicateId?: string; deletedAt?: number; }
export interface IdentitiesData { version: number; notes: Record<string, IdentityEntry>; paths: Record<string, string>; }

export function emptyIdentities(): IdentitiesData {
    return { version: 1, notes: {}, paths: {} };
}

export function loadIdentities(vaultPath: string): { data: IdentitiesData; exists: boolean; error?: string } {
    const file = path.join(vaultPath, ".rune-vault", "identities.json");
    const parsed = readJsonFile(file);
    if (!parsed.exists) return { data: emptyIdentities(), exists: false };
    if (!parsed.ok || !parsed.data || typeof parsed.data !== "object") return { data: emptyIdentities(), exists: true, error: "CORRUPT_IDENTITIES" };
    const raw = parsed.data;
    return {
        data: {
            version: Number(raw.version || 1),
            notes: raw.notes && typeof raw.notes === "object" ? raw.notes : {},
            paths: raw.paths && typeof raw.paths === "object" ? raw.paths : {},
        },
        exists: true,
    };
}

export function saveIdentities(vaultPath: string, data: IdentitiesData): void {
    writeJsonAtomic(path.join(vaultPath, ".rune-vault", "identities.json"), data);
}

