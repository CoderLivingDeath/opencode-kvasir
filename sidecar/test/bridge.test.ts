import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "notes-bridge-"));
process.env.NOTES_EMBED_FAKE = "1";
process.env.NOTES_EMBED_DB = path.join(tempDir, "lancedb");
process.env.NOTES_EMBED_TABLE = "bridge_chunks";
process.env.NOTES_EMBED_DIM = "";

const require = createRequire(import.meta.url);
const { createNotesEmbeddings } = require("../../rune/opencode-notes/embeddings.js");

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

test("embeddings bridge speaks ndjson to the sidecar", async () => {
    const notes = {
        Get: () => ({
            notes: [
                { id: "a", title: "Mermaid граф", body: "flowchart diagram graph notes", project: "C:\\proj", updatedAt: 1 },
                { id: "b", title: "SSH config", body: "ssh keys config global", project: null, updatedAt: 2 },
                { id: "c", title: "Task", body: "roadmap gantt task", project: "C:\\proj", folderId: "f1", isTask: true, status: "todo", updatedAt: 3 },
            ],
        }),
    };
    const embeddings = createNotesEmbeddings({ services: { Process: mockProcess() } }, notes);
    const synced = await embeddings.sync();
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
    const found = await embeddings.search({ query: "mermaid graph", k: 4, scope_keys: ["global", "C:\\proj"] });
    expect(found.results.length).toBeGreaterThan(0);
    expect(found.results[0].note_id).toBe("a");
    const filtered = await embeddings.search({ query: "roadmap gantt", k: 4, scope_keys: ["C:\\proj"], folder_id: "f1", is_task: true });
    expect(filtered.results.length).toBeGreaterThan(0);
    expect(filtered.results.every((row: any) => row.folder_id === "f1" && row.is_task === true)).toBe(true);
    const rebuilt = await embeddings.reindex();
    expect(rebuilt.added).toBe(3);
    embeddings.dispose();
}, 30000);
