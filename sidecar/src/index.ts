import readline from "node:readline";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { overview, reindexNotes, searchNotes, status, syncNotes } from "./store";
import type { NotePayload } from "./chunk";

function logFile(): string {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_SIDECAR_LOG || path.join(base, "opencode-notes", "sidecar.log"));
}

function log(...args: any[]) {
    try {
        const file = logFile();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, new Date().toISOString() + " " + args.map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg)).join(" ") + "\n");
    } catch {}
}

log("start", { pid: process.pid, cwd: process.cwd(), argv: process.argv, bun: typeof Bun !== "undefined" ? process.versions?.bun : undefined });

function write(message: any) {
    process.stdout.write(JSON.stringify(message) + "\n");
}

async function dispatch(method: string, params: any) {
    if (method === "status") return status();
    if (method === "sync") return syncNotes(params?.notes || [], params?.force === true);
    if (method === "reindex") return reindexNotes(params?.notes || []);
    if (method === "search") return searchNotes(params || {});
    if (method === "overview") return overview(params || {});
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
    log("uncaught", String(error?.stack || error));
    console.error("notes-sidecar uncaught:", error);
});
process.on("unhandledRejection", (error) => {
    log("unhandled", String(error?.stack || error));
    console.error("notes-sidecar unhandled:", error);
});

export type { NotePayload };
