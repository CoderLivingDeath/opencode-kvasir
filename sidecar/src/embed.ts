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

export function isFake(): boolean {
    return process.env.NOTES_EMBED_FAKE === "1";
}

export function modelInfo() {
    return {
        model: isFake() ? "fake-bag-of-words" : MODEL_ID,
        modelVersion: MODEL_VERSION,
        dim: isFake() ? FAKE_DIM : REAL_DIM,
        dtype: isFake() ? "fake" : DTYPE,
    };
}

function cacheDir(): string {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_MODEL_CACHE || path.join(base, "opencode-notes", "models"));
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
    if (isFake()) return strings.map(fakeEmbedding);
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

export async function embedQuery(text: string): Promise<number[]> {
    const [vector] = await runBatch([QUERY_PREFIX + String(text || "")]);
    return vector;
}

export async function embedDocuments(items: { text: string; title?: string }[]): Promise<number[][]> {
    if (!items.length) return [];
    const strings = items.map((item) => {
        const title = String(item.title || "").trim();
        const prefix = title ? "title: " + title + " | text: " : DOC_PREFIX;
        return prefix + item.text;
    });
    return runBatch(strings);
}

export { QUERY_PREFIX, DOC_PREFIX };
