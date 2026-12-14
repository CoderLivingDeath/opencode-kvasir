import readline from "node:readline";
import { reindexNotes, searchNotes, status, syncNotes } from "./store";
import type { NotePayload } from "./chunk";

function write(message: any) {
    process.stdout.write(JSON.stringify(message) + "\n");
}

async function dispatch(method: string, params: any) {
    if (method === "status") return status();
    if (method === "sync") return syncNotes(params?.notes || [], params?.force === true);
    if (method === "reindex") return reindexNotes(params?.notes || []);
    if (method === "search") return searchNotes(params || {});
    if (method === "ping") return { ok: true, model: status ? "ready" : "ready" };
    throw new Error("Unknown method: " + method);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();

rl.on("line", (line) => {
    const raw = line.trim();
    if (!raw) return;
    queue = queue.then(async () => {
        let id: any = null;
        try {
            const request = JSON.parse(raw);
            id = request.id;
            const result = await dispatch(String(request.method || ""), request.params || {});
            write({ id, result });
        } catch (error: any) {
            write({ id, error: String(error?.message || error) });
        }
    });
});

rl.on("close", () => {
    queue.then(() => process.exit(0));
});

process.on("uncaughtException", (error) => {
    console.error("notes-sidecar uncaught:", error);
});

export type { NotePayload };
