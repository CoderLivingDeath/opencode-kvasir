import { expect, test } from "bun:test";
import { createServer } from "node:http";
import { rerankDocuments } from "../src/rerank";

test("optional Qwen reranking uses a bounded loopback vLLM-compatible mock", async () => {
    const previous = {
        url: process.env.NOTES_RERANK_URL,
        model: process.env.NOTES_RERANK_MODEL,
        timeout: process.env.NOTES_RERANK_TIMEOUT_MS,
    };
    let requestBody: any;
    let oversized = false;
    const server = createServer(async (req, res) => {
        const pieces: Buffer[] = [];
        for await (const piece of req) pieces.push(Buffer.from(piece));
        requestBody = JSON.parse(Buffer.concat(pieces).toString("utf8"));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(oversized ? " ".repeat(65537) : JSON.stringify({ results: [
            { index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 },
        ] }));
    });
    try {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Mock listener did not start.");
        process.env.NOTES_RERANK_URL = `http://127.0.0.1:${address.port}/v1/rerank`;
        process.env.NOTES_RERANK_MODEL = "Qwen/Qwen3-Reranker-0.6B";
        process.env.NOTES_RERANK_TIMEOUT_MS = "1000";
        expect(await rerankDocuments("query", ["first", "api_key=sk-or-v1-123456789012345678901234"])).toEqual([1, 0]);
        expect(requestBody).toMatchObject({
            model: "Qwen/Qwen3-Reranker-0.6B", query: "query", documents: ["first", "api_key=[REDACTED]"],
            top_n: 2, return_documents: false,
        });
        oversized = true;
        await expect(rerankDocuments("query", ["first", "second"])).rejects.toThrow("too large");
        oversized = false;
        process.env.NOTES_RERANK_URL = "https://example.com/v1/rerank";
        await expect(rerankDocuments("query", ["text"])).rejects.toThrow("loopback");
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        if (previous.url === undefined) delete process.env.NOTES_RERANK_URL; else process.env.NOTES_RERANK_URL = previous.url;
        if (previous.model === undefined) delete process.env.NOTES_RERANK_MODEL; else process.env.NOTES_RERANK_MODEL = previous.model;
        if (previous.timeout === undefined) delete process.env.NOTES_RERANK_TIMEOUT_MS; else process.env.NOTES_RERANK_TIMEOUT_MS = previous.timeout;
    }
});

test("reranking is off by default", async () => {
    const oldUrl = process.env.NOTES_RERANK_URL;
    const oldModel = process.env.NOTES_RERANK_MODEL;
    delete process.env.NOTES_RERANK_URL;
    delete process.env.NOTES_RERANK_MODEL;
    try { expect(await rerankDocuments("query", ["a", "b"])).toEqual([0, 1]); }
    finally {
        if (oldUrl === undefined) delete process.env.NOTES_RERANK_URL; else process.env.NOTES_RERANK_URL = oldUrl;
        if (oldModel === undefined) delete process.env.NOTES_RERANK_MODEL; else process.env.NOTES_RERANK_MODEL = oldModel;
    }
});
