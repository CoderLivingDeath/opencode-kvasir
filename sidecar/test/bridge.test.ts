import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "notes-bridge-"));
process.env.NOTES_SIDECAR_DIR = path.resolve(import.meta.dir, "..");
process.env.NOTES_EMBED_FAKE = "1";
process.env.NOTES_EMBED_DB = path.join(tempDir, "lancedb");
process.env.NOTES_EMBED_TABLE = "bridge_chunks";
process.env.NOTES_EMBED_DIM = "";
process.env.NOTES_DRAFTS_FILE = path.join(tempDir, "drafts.json");

const require = createRequire(import.meta.url);
const { createNotesEmbeddings } = require("../../rune/opencode-kvasir/embeddings.js");

const requests: any[] = [];

function mockProcess() {
    return {
        Spawn(spec: any) {
            const child = spawn(spec.program, spec.args || [], {
                cwd: spec.cwd,
                stdio: ["pipe", "pipe", "pipe"],
            });
            const outputHandlers: any[] = [];
            const exitHandlers: any[] = [];
            let running = true;
            child.stdout.on("data", (data) => {
                for (const handler of [...outputHandlers]) handler("stdout", data.toString());
            });
            child.stderr.on("data", (data) => {
                for (const handler of [...outputHandlers]) handler("stderr", data.toString());
            });
            child.on("exit", (code) => {
                running = false;
                for (const handler of [...exitHandlers]) handler({ code: code ?? 0 });
            });
            return {
                Running: () => running,
                Write: (text: string, close?: boolean) => {
                    try {
                        for (const line of String(text).split("\n")) {
                            if (!line.trim()) continue;
                            try { requests.push(JSON.parse(line)); } catch {}
                        }
                        child.stdin.write(text);
                        if (close) child.stdin.end();
                        return true;
                    } catch {
                        return false;
                    }
                },
                Kill: () => child.kill(),
                WaitAsync: () => new Promise((resolve) => child.on("exit", (code) => resolve({ code }))),
                Output: { Connect: (handler: any) => outputHandlers.push(handler) },
                Exited: { Connect: (handler: any) => exitHandlers.push(handler) },
            };
        },
    };
}

afterAll(() => {
    try {
        fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
});

test("Markdown embedding policy flags survive the Rune bridge without indexing properties", async () => {
    const data = { notes: [
        { id: "no-index", title: "No index", body: "private", props: { index: false } },
        { id: "sensitive", title: "Sensitive", body: "private", props: { sensitive: true } },
        { id: "local", title: "Local", body: "private", props: { embedding: "local" } },
        { id: "normal", title: "Normal", body: "public", props: {} },
    ] };
    const embeddings = createNotesEmbeddings({ services: { Process: {} } }, { Get: () => data });
    let captured: any;
    embeddings.client.request = async (method: string, params: any) => { captured = { method, params }; return {}; };
    try {
        await embeddings.sync();
        expect(captured.method).toBe("sync");
        expect(captured.params.notes.map((note: any) => [note.id, note.indexAllowed, note.localOnly])).toEqual([
            ["no-index", false, false], ["sensitive", true, true], ["local", true, true], ["normal", true, false],
        ]);
        captured = null;
        await embeddings.search({ query: "public", scope_keys: ["global"] });
        expect(captured.method).toBe("search");
    } finally { embeddings.dispose(); }
});

test("scoped sync reconciles each project independently at the same Vault revision", async () => {
    const data = { notes: [{ id: "a", project: "proj", body: "A" }, { id: "b", project: null, body: "B" }] };
    const embeddings = createNotesEmbeddings({ services: { Process: {} } }, { Get: () => data, IndexVersion: () => "v1" });
    const calls: any[] = [];
    embeddings.client.request = async (_method: string, params: any) => { calls.push(params); return {}; };
    try {
        await embeddings.sync(false, { scopeKey: "proj" });
        await embeddings.sync(false, { scopeKey: "global" });
        data.notes.pop();
        await embeddings.sync(false, { scopeKey: "global" });
        expect(calls.map(p => [p.scopeKeys[0], p.notes.map((n: any) => n.id)])).toEqual([
            ["proj", ["a"]], ["global", ["b"]], ["global", []],
        ]);
        expect(calls.every(p => !p.delta)).toBe(true);
    } finally { embeddings.dispose(); }
});

test("embeddings bridge speaks ndjson to the sidecar", async () => {
    const data = {
        notes: [
            { id: "a", title: "Mermaid граф", body: "flowchart diagram graph notes", project: "C:\\proj", updatedAt: 1 },
            { id: "b", title: "SSH config", body: "ssh keys config global", project: null, updatedAt: 2 },
            { id: "c", title: "Task", body: "roadmap gantt task", project: "C:\\proj", folderId: "f1", isTask: true, status: "todo", updatedAt: 3 },
        ],
    };
    const notes = { Get: () => ({ notes: data.notes }) };
    const embeddings = createNotesEmbeddings({ services: { Process: mockProcess() } }, notes);
    const progress: any[] = [];
    embeddings.client.onEvent((e: any) => { if (e.event === "index.progress") progress.push(e); });
    const synced = await embeddings.sync();
    expect(requests.find(r => r.method === "sync").params.explicit).toBe(true);
    expect(progress[0].waiting).toBe(true);
    expect(progress.at(-1).finished).toBe(true);
    expect(progress.filter(e => e.done != null).map(e => e.done)).toEqual([0, 2, 2, 3]);
    expect(progress.at(-2)).toMatchObject({ total: 3, chunks: synced.chunks, scope: "global" });
    expect(synced.added).toBe(3);
    expect(synced.chunks).toBeGreaterThanOrEqual(3);
    const st = await embeddings.status();
    expect(st.notes).toBe(3);
    expect(st.hasTable).toBe(true);
    const overview = await embeddings.overview({ limit: 10, scope_key: "C:\\proj" });
    expect(overview.total).toBeGreaterThanOrEqual(2);
    expect(overview.chunks.length).toBe(overview.total);
    expect(overview.chunks.every((chunk: any) => chunk.scope === "C:\\proj")).toBe(true);
    expect(overview.databases.length).toBe(2);
    const before = requests.length;
    for (let i = 0; i < 20; i++) {
        const empty = await embeddings.search({ query: "absent", scope_keys: ["empty"] });
        expect(empty.results).toEqual([]);
        expect(empty.indexMissing).toBe(true);
    }
    expect(requests.slice(before).some(r => r.method === "reindex")).toBe(false);
    const original = embeddings.client.request;
    const repairs: any[] = [];
    embeddings.client.request = async (method: string, params: any) => {
        if (method === "search") return { results: [], missingScopes: ["global"], indexMissing: true };
        repairs.push({ method, params });
        return {};
    };
    await embeddings.search({ query: "ssh", scope_keys: ["global", "C:\\proj"] });
    embeddings.client.request = original;
    expect(repairs).toEqual([]);
    const found = await embeddings.search({ query: "mermaid graph", k: 4, scope_keys: ["global", "C:\\proj"] });
    expect(found.results.length).toBeGreaterThan(0);
    expect(found.results[0].note_id).toBe("a");
    const filtered = await embeddings.search({ query: "roadmap gantt", k: 4, scope_keys: ["C:\\proj"], folder_id: "f1", is_task: true });
    expect(filtered.results.length).toBeGreaterThan(0);
    expect(filtered.results.every((row: any) => row.folder_id === "f1" && row.is_task === true)).toBe(true);
    data.notes[0] = { ...data.notes[0], body: "flowchart updated diagram", updatedAt: 10 };
    await embeddings.sync();
    const deltaUpdate = requests.filter((r) => r.method === "sync").pop();
    expect(deltaUpdate.params.delta).toBe(true);
    expect(deltaUpdate.params.notes.map((n: any) => n.id)).toEqual(["a"]);
    expect(deltaUpdate.params.removed).toEqual([]);
    progress.length = 0;
    const started = embeddings.startReindex();
    expect(started.indexing).toBe(true);
    const [during, whileSearching] = await Promise.all([embeddings.status(), embeddings.search({ query: "mermaid", scope_keys: ["C:\\proj"] })]);
    expect(during.indexing).toBe(true);
    expect(whileSearching.results.some((r: any) => r.note_id === "a")).toBe(true);
    const rebuilt = await embeddings.reindex();
    expect(rebuilt.added).toBe(3);
    expect(progress.at(-2)).toMatchObject({ total: 3, done: 3, chunks: rebuilt.chunks });
    expect(progress.at(-1).finished).toBe(true);
    expect((await embeddings.status()).indexing).toBe(false);
    data.notes.splice(1, 1);
    const afterRemove = await embeddings.sync();
    expect(afterRemove.removed).toBe(1);
    const deltaRemove = requests.filter((r) => r.method === "sync").pop();
    expect(deltaRemove.params.removed).toEqual([{ id: "b", project: null }]);
    expect((await embeddings.search({ query: "ssh keys config", k: 4, scope_keys: ["global"] })).results.length).toBe(0);
    data.notes[0].updatedAt++;
    await embeddings.sync();
    expect((await embeddings.search({ query: "flowchart", scope_keys: ["C:\\proj"] })).results[0].updated_at).toBe(11);
    data.notes[0].project = "C:\\other";
    await embeddings.sync();
    expect((await embeddings.overview({ scope_key: "C:\\proj" })).total).toBe(1);
    expect((await embeddings.overview({ scope_key: "C:\\other" })).total).toBe(1);
    const restarted = createNotesEmbeddings({ services: { Process: mockProcess() } }, { Get: () => ({ notes: [] }) });
    try {
        await restarted.sync();
        expect((await restarted.status()).rows).toBe(0);
    } finally {
        restarted.dispose();
    }
    embeddings.dispose();
}, 30000);

test("Vault writes do not wait for indexing, and two clients share an index", async () => {
    const clients = [0, 1].map(() => createNotesEmbeddings({ services: { Process: mockProcess() } }, { Get: () => ({ notes: [] }) }));
    try {
        const [a, b] = clients.map(e => e.client);
        const vault = { vaultPath: path.join(tempDir, "shared"), indexPath: path.join(tempDir, "shared-index"), create: true };
        const { vaultId } = await a.request("storage.open", vault);
        await b.request("storage.open", vault);
        const draft = { vaultId, noteId: "test", body: "draft" };
        const docs = Array.from({ length: 12 }, (_, i) => ({ id: "n" + i, title: "title", body: "v1" }));
        const order: string[] = [];
        const record = (key: string) => (v: any) => { order.push(key); return v; };
        const [first, second, saved, note] = await Promise.all([
            a.request("sync", { notes: docs }).then(record("index")),
            b.request("sync", { notes: docs }).then(record("peer")),
            a.request("draft.save", draft).then(record("draft")),
            a.request("note.save", { vaultId, create: true, title: "saved", body: "v2" }).then(record("write")),
        ]);
        expect(saved.saved).toBe(true);
        expect(note.note_id).toBeTruthy();
        expect((await a.request("draft.list", { vaultId })).drafts[0].body).toBe("draft");
        expect(order.indexOf("draft")).toBeLessThan(order.indexOf("index"));
        expect(order.indexOf("write")).toBeLessThan(order.indexOf("index"));
        expect(first.chunks + second.chunks).toBe(12);
        expect((await a.request("draft.clear", draft)).indexing).toBe(false);
        expect((await a.request("status", {})).rows).toBe(12);
    } finally { clients.forEach(e => e.dispose()); }
}, 60000);
