import { expect, test } from "bun:test";
import { configureEmbeddings, embedDocuments, embedQuery, modelInfo, openRouterVectors, QWEN } from "../src/embed";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { dbDir, setIndexConfig, closeIndexConnections, syncNotes, searchNotes, overview, status as indexStatus } from "../src/store";

test("OpenRouter diagnostics report batch timing without logging note text or credentials", async () => {
    const secret = "sk-or-v1-abcdefghijklmnopqrstuvwxyz123456";
    const noteText = "private note contents";
    const send = async () => {
        const cause = Object.assign(new Error("ECONNRESET https://example.test/?key=private"), { code: "ECONNRESET" });
        throw Object.assign(new TypeError("fetch failed " + secret + " " + noteText), { cause });
    };

    try {
        await openRouterVectors([noteText], secret, send as typeof fetch, true, { completed: 16, total: 90 });
        throw new Error("Expected the mocked request to fail.");
    } catch (error: any) {
        expect(error.diagnostic).toMatchObject({
            batch: 1, totalBatches: 1, inputCount: 1, completedBeforeBatch: 16, totalInputs: 90,
            errorCode: "ECONNRESET", causeCode: "ECONNRESET",
        });
        expect(error.diagnostic.elapsedMs).toBeGreaterThanOrEqual(0);
        expect(JSON.stringify(error.diagnostic)).not.toContain(secret);
        expect(JSON.stringify(error.diagnostic)).not.toContain(noteText);
        expect(JSON.stringify(error.diagnostic)).not.toContain("example.test");
    }

    try {
        await openRouterVectors([noteText], secret, (async () => new Response("private response", { status: 429 })) as typeof fetch, true);
        throw new Error("Expected the mocked HTTP response to fail.");
    } catch (error: any) {
        expect(error.diagnostic).toMatchObject({ stage: "http", status: 429, inputCount: 1 });
        expect(JSON.stringify(error.diagnostic)).not.toContain("private response");
    }
});

test("OpenRouter uses only Qwen3-Embedding-8B and preserves the local index", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kvasir-router-"));
    setIndexConfig({ rootDir: root, vaultId: "test" });
    const local = dbDir();
    const localModel = modelInfo();
    const original = globalThis.fetch;
    const calls: any[] = [];
    let status = 200;
    let responseModel = QWEN;
    globalThis.fetch = (async (url: string, opts: any) => {
        const body = JSON.parse(opts.body);
        calls.push({ url, auth: opts.headers.Authorization, ...body });
        if (status === 503) return Response.json({ error: { code: 503, message: "private response" } });
        if (status === 204) return Response.json({ data: [] });
        if (status === 422) return Response.json({ data: [{ index: 0, embedding: [1] }] });
        if (status !== 200) return new Response("private response", { status });
        const data = body.input.map((_: string, index: number) => {
            const embedding = Array(4096).fill(0);
            embedding[index] = 2;
            return { index, embedding };
        }).reverse();
        return Response.json({ model: responseModel, data });
    }) as typeof fetch;
    try {
        configureEmbeddings("test-key");
        expect(modelInfo().model).toBe("qwen/qwen3-embedding-8b");
        expect(dbDir()).not.toBe(local);
        const docs = await embedDocuments([{ title: "Title", text: "A" }, { text: "B" }]);
        expect(docs.map(row => row.slice(0, 2))).toEqual([[1, 0], [0, 1]]);
        expect((await embedQuery("find")).length).toBe(4096);
        expect(calls[0]).toEqual({ url: "https://openrouter.ai/api/v1/embeddings", auth: "Bearer test-key",
            input: ["Title\nA", "B"], model: QWEN, encoding_format: "float" });
        expect(calls[1].input[0]).toContain("Query: find");
        const note = { id: "n", title: "Test", body: "Cloud passage", updatedAt: 123 };
        await syncNotes([note]);
        const requestCount = calls.length;
        await syncNotes([
            note,
            { id: "opt-out", title: "Do not index", body: "index-false-secret", indexAllowed: false, updatedAt: 2 },
            { id: "local-only", title: "Local only", body: "local-only-secret", localOnly: true, updatedAt: 3 },
            { id: "normal", title: "Normal", body: "ordinary remote passage", updatedAt: 4 },
        ]);
        expect(calls.length).toBe(requestCount + 1);
        expect(JSON.stringify(calls.at(-1).input)).not.toContain("index-false-secret");
        expect(JSON.stringify(calls.at(-1).input)).not.toContain("local-only-secret");
        expect((await overview({ scope_key: "global", limit: 20 })).chunks.some((row: any) => row.note_id === "opt-out" || row.note_id === "local-only")).toBe(false);
        expect((await searchNotes({ query: "Cloud passage", scope_keys: ["global"] })).results[0].note_id).toBe("n");
        configureEmbeddings(null);
        expect((await indexStatus()).rows).toBe(0);
        configureEmbeddings("test-key");
        expect((await indexStatus()).rows).toBe(2);
        responseModel = "Qwen/Qwen3-Embedding-8B";
        expect((await embedQuery("find")).length).toBe(4096);
        responseModel = "Qwen3-Embedding-8B";
        expect((await embedQuery("find")).length).toBe(4096);
        responseModel = "qwen/qwen3-embedding-4b";
        await expect(embedQuery("find")).rejects.toThrow("different model");
        responseModel = QWEN;
        status = 503;
        await expect(embedQuery("find")).rejects.toThrow("embedding error (503)");
        status = 204;
        await expect(embedQuery("find")).rejects.toThrow("0 embeddings for 1 inputs");
        status = 422;
        await expect(embedQuery("find")).rejects.toThrow("Invalid Qwen3-Embedding-8B vector.");
        status = 401;
        await expect(embedQuery("find")).rejects.toThrow("OpenRouter 401: Check your API key.");
        const sent = calls.length;
        configureEmbeddings("");
        await expect(embedQuery("find")).rejects.toThrow("Enter a valid OpenRouter API key.");
        expect(calls.length).toBe(sent);
    } finally {
        globalThis.fetch = original;
        configureEmbeddings(null);
        await closeIndexConnections();
        setIndexConfig(null);
        fs.rmSync(root, { recursive: true, force: true });
    }
    expect(modelInfo()).toEqual(localModel);
});
