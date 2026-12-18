import { AutoModel, AutoTokenizer, env } from "@huggingface/transformers";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MODEL_ID = "onnx-community/embeddinggemma-300m-ONNX";
const MODEL_VERSION = "embeddinggemma-300m-v1";
const DTYPE = process.env.NOTES_EMBED_DTYPE || "q8";
const REAL_DIM = 768;
const FAKE_DIM = 64;
const QUERY_PREFIX = "task: search result | query: ";
const DOC_PREFIX = "title: none | text: ";

export const QWEN = "qwen/qwen3-embedding-8b";
const QWEN_DIM = 4096;
// null selects local inference. A missing remote key must never select another model.
let routerKey: string | null = null;

export function configureEmbeddings(key: string | null) {
    routerKey = key;
}

const SECRET_KEY = "(?:api[_-]?key|apikey|access[_-]?key|secret[_-]?key|client[_-]?secret|secret|token|access[_-]?token|refresh[_-]?token|auth[_-]?token|authorization|password|passwd|pwd|private[_-]?key|credentials?|session[_-]?id|cookie|database[_-]?url|db[_-]?url|redis[_-]?url|mongo(?:db)?[_-]?(?:uri|url)|dsn|key)";

function isSensitiveKey(key: string): boolean {
    const normalized = String(key || "")
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .toLowerCase();
    return /(?:^|[._-])(?:api[_-]?key|apikey|access[_-]?key|secret(?:[_-]?key)?|token|access[_-]?token|refresh[_-]?token|auth(?:orization)?|password|passwd|pwd|private[_-]?key|client[_-]?secret|credentials?|session[_-]?id|cookie|database[_-]?url|db[_-]?url|redis[_-]?url|mongo(?:db)?[_-]?(?:uri|url)|dsn|key)(?:$|[._-])/.test(normalized);
}

export function redactSecrets(input: string): string {
    let text = String(input ?? "");
    text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gi, "[REDACTED_PRIVATE_KEY]");
    text = text.replace(/(?:\x60{3,}|~{3,})[ \t]*(?:env|dotenv|\.env)\b[^\n]*\n[\s\S]*?(?:\x60{3,}|~{3,})/gi, "[REDACTED_ENV]");
    text = text.replace(/^([ \t]*([A-Za-z_][\w.-]*)[ \t]*:[ \t]*)([|>][+-]?[ \t]*\r?\n)(?:[ \t]+[^\r\n]*(?:\r?\n|$))*/gm,
        (block, prefix, key) => isSensitiveKey(key) ? prefix + "[REDACTED]\n" : block);
    text = text.replace(/(\bAuthorization\s*[:=]\s*)(?:Bearer|Basic)?\s*[^\s,;"']+/gi, "$1[REDACTED]");
    text = text.replace(/\b(Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]");
    text = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@]*):([^/\s@]+)@/gi, "$1[REDACTED]@");
    text = text.replace(/^[ \t]*[A-Za-z0-9+/]{40,}={0,2}[ \t]*$/gm, "[REDACTED_KEY_MATERIAL]");
    text = text.replace(/^([ \t]*(?:export[ \t]+)?([A-Za-z_][\w.-]*)[ \t]*=[ \t]*).*$/gm, (line, prefix, key) => {
        return isSensitiveKey(key) ? prefix + "[REDACTED]" : line;
    });
    const tokenPatterns = [
        /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
        /\b(?:AKIA|ASIA|AIDA|AROA)[A-Z0-9]{16}\b/g,
        /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
        /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
        /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
        /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
        /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
        /\bsk-(?:or-v1-|proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g,
        /\bnpm_[A-Za-z0-9]{30,}\b/g,
        /\bhf_[A-Za-z0-9]{20,}\b/g,
        /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    ];
    for (const pattern of tokenPatterns) text = text.replace(pattern, "[REDACTED]");
    text = text.replace(new RegExp("([\"']" + SECRET_KEY + "[\"']\\s*[:=]\\s*)([\"'])([\\s\\S]*?)\\2", "gi"), (_match, prefix, quote) => prefix + quote + "[REDACTED]" + quote);
    text = text.replace(new RegExp("(\\b" + SECRET_KEY + "\\s*[:=]\\s*)([\"'])([\\s\\S]*?)\\2", "gi"), (_match, prefix, quote) => prefix + quote + "[REDACTED]" + quote);
    text = text.replace(new RegExp("(\\b" + SECRET_KEY + "\\s*[:=]\\s*)([\"']?)(?!\\[REDACTED\\])([^\\s\"'\x60,;}\\]]+)\\2", "gi"), (_match, prefix, quote) => {
        return prefix + quote + "[REDACTED]" + quote;
    });
    text = text.replace(/([?&](?:api[_-]?key|access[_-]?token|token|key|secret|password|passwd|pwd|sig|signature|auth)=)[^&#\s]+/gi, "$1[REDACTED]");
    return text;
}

export async function openRouterVectors(input: string[], key: string, send = fetch, diagnostics = false, progress?: { completed: number; total: number }): Promise<number[][]> {
    if (!key || /\s/.test(key)) throw new Error("Enter a valid OpenRouter API key.");
    const safeInput = input.map((item) => redactSecrets(String(item ?? "")));
    const vectors: number[][] = [];
    for (let i = 0; i < safeInput.length; i += 16) {
        const batch = safeInput.slice(i, i + 16);
        const startedAt = Date.now();
        const requestInfo = {
            batch: Math.floor(i / 16) + 1,
            totalBatches: Math.ceil(safeInput.length / 16),
            inputCount: batch.length,
            inputChars: batch.reduce((sum, item) => sum + item.length, 0),
            ...(progress ? { completedBeforeBatch: progress.completed, totalInputs: progress.total } : {}),
        };
        const response = await send("https://openrouter.ai/api/v1/embeddings", {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
            headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
            body: JSON.stringify({ model: QWEN, input: batch, encoding_format: "float" }),
        }).catch((error: any) => {
            if (!diagnostics) throw new Error("OpenRouter request failed. Check your connection and retry.");
            const cause = error?.cause;
            const safe = (value: unknown) => redactSecrets(String(value || "")).replace(/https?:\/\/\S+/gi, "[URL]").slice(0, 200);
            const detail = {
                ...requestInfo,
                elapsedMs: Date.now() - startedAt,
                errorName: safe(error?.name || "Error"),
                errorCode: safe(cause?.code || error?.code),
                causeName: safe(cause?.name),
                causeCode: safe(cause?.code),
                cause: safe(cause?.message || error?.message || "Unknown transport error"),
            };
            const message = [detail.errorName, detail.errorCode, detail.cause].filter(Boolean).join(" · ");
            const failure: any = new Error("OpenRouter request failed: " + message);
            failure.diagnostic = detail;
            throw failure;
        });
        if (!response.ok) {
            const hint = response.status === 401 ? "Check your API key." : response.status === 402 ? "Check your credits."
                : response.status === 429 ? "Rate limit reached. Try again later." : "Embedding request failed.";
            const failure: any = new Error("OpenRouter " + response.status + ": " + hint);
            if (diagnostics) failure.diagnostic = { ...requestInfo, elapsedMs: Date.now() - startedAt, stage: "http", status: response.status };
            throw failure;
        }
        const result: any = await response.json().catch(() => null);
        if (!result) throw new Error("OpenRouter returned an empty or invalid JSON response.");
        if (result.error) {
            const code = Number.isInteger(result.error.code) ? ` (${result.error.code})` : "";
            throw new Error(`OpenRouter reported an embedding error${code}. Check provider availability and credits.`);
        }
        // Upstream providers may echo their own namespace and capitalization.
        if (result.model && (typeof result.model !== "string" ||
            !/^(?:[\w.-]+\/)*qwen3-embedding-8b(?::[\w.-]+)?$/i.test(result.model))) {
            throw new Error("OpenRouter returned a different model. Expected Qwen3-Embedding-8B.");
        }
        if (!Array.isArray(result.data)) throw new Error("OpenRouter response has no embedding data array.");
        if (result.data.length !== batch.length) {
            throw new Error(`OpenRouter returned ${result.data.length} embeddings for ${batch.length} inputs.`);
        }
        const rows = result.data.slice().sort((a: any, b: any) => a?.index - b?.index);
        for (const [index, row] of rows.entries()) {
            const v = row?.embedding;
            if (row?.index !== index || !Array.isArray(v) || v.length !== QWEN_DIM || !v.every(Number.isFinite) || !v.some(Boolean)) {
                throw new Error("Invalid Qwen3-Embedding-8B vector.");
            }
            vectors.push(normalize(v, QWEN_DIM));
        }
    }
    return vectors;
}

export function isFake(): boolean {
    return process.env.NOTES_EMBED_FAKE === "1";
}

export function modelInfo() {
    if (routerKey !== null) return { model: QWEN, modelVersion: QWEN, dim: QWEN_DIM, dtype: "float32" };
    return {
        model: isFake() ? "fake-bag-of-words" : MODEL_ID,
        modelVersion: MODEL_VERSION,
        dim: isFake() ? FAKE_DIM : REAL_DIM,
        dtype: isFake() ? "fake" : DTYPE,
    };
}

function cacheDir(): string {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_MODEL_CACHE || path.join(base, "Kvasir", "models"));
}

function normalize(input: number[], dim: number): number[] {
    const vector = input.slice(0, dim);
    let sum = 0;
    for (const value of vector) sum += value * value;
    const norm = Math.sqrt(sum) || 1;
    return vector.map((value) => value / norm);
}

function fakeEmbedding(text: string): number[] {
    const vector = new Array<number>(FAKE_DIM).fill(0);
    const tokens = String(text || "").toLowerCase().match(/[\p{L}\p{N}_-]+/gu) || [];
    for (const token of tokens) {
        let hash = 2166136261;
        for (let i = 0; i < token.length; i++) {
            hash ^= token.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        const index = Math.abs(hash) % FAKE_DIM;
        vector[index] += 1;
    }
    return normalize(vector, FAKE_DIM);
}

let tokenizerPromise: Promise<any> | undefined;
let modelPromise: Promise<any> | undefined;

async function loadModel() {
    if (!tokenizerPromise) {
        const dir = cacheDir();
        fs.mkdirSync(dir, { recursive: true });
        (env as any).cacheDir = dir;
        tokenizerPromise = AutoTokenizer.from_pretrained(MODEL_ID);
        modelPromise = AutoModel.from_pretrained(MODEL_ID, { dtype: DTYPE as any });
    }
    return { tokenizer: await tokenizerPromise, model: await modelPromise };
}

async function runBatch(strings: string[]): Promise<number[][]> {
    if (isFake()) {
        const delay = Number(process.env.NOTES_EMBED_FAKE_DELAY_MS) || 0;
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        return strings.map(fakeEmbedding);
    }
    const { tokenizer, model } = await loadModel();
    const result: number[][] = [];
    const batchSize = 4;
    for (let offset = 0; offset < strings.length; offset += batchSize) {
        const batch = strings.slice(offset, offset + batchSize);
        const inputs = await tokenizer(batch, { padding: true, truncation: true, max_length: 1024 });
        const output = await model(inputs);
        const tensor = output.sentence_embedding || output.text_embeds || output.last_hidden_state;
        if (!tensor) throw new Error("Embedding model returned no embedding tensor.");
        const rows = typeof tensor.tolist === "function" ? tensor.tolist() : tensor;
        const list = Array.isArray(rows[0]) ? rows : [rows];
        for (const row of list) result.push(normalize(row as number[], REAL_DIM));
    }
    return result;
}

export async function embedQuery(text: string, diagnostics = false): Promise<number[]> {
    if (routerKey !== null) {
        const query = "Instruct: Given a search query, retrieve relevant passages that answer the query\nQuery: " + text;
        return (await openRouterVectors([query], routerKey, fetch, diagnostics))[0];
    }
    const [vector] = await runBatch([QUERY_PREFIX + String(text || "")]);
    return vector;
}

export async function embedDocuments(items: { text: string; title?: string }[], diagnostics = false, progress?: { completed: number; total: number }): Promise<number[][]> {
    if (!items.length) return [];
    if (routerKey !== null) return openRouterVectors(items.map(item => item.title ? item.title + "\n" + item.text : item.text), routerKey, fetch, diagnostics, progress);
    const strings = items.map((item) => {
        const title = String(item.title || "").trim();
        const prefix = title ? "title: " + title + " | text: " : DOC_PREFIX;
        return prefix + item.text;
    });
    return runBatch(strings);
}

export { QUERY_PREFIX, DOC_PREFIX };
