const installed = require("./runtime-paths");
const env = (typeof process !== "undefined" && process.env) || {};
const SIDECAR_DIR = env.NOTES_SIDECAR_DIR || installed.sidecar ||
    (typeof __dirname !== "undefined" ? __dirname + "/../../sidecar" : "");
const BUN_EXE = env.NOTES_BUN || installed.bun || "bun";

const clients = typeof WeakMap !== "undefined" ? new WeakMap() : null;

function createSidecarClient(ctx) {
    if (clients && ctx && typeof ctx === "object" && clients.has(ctx)) return clients.get(ctx);
    const Process = ctx.services.Process;
    let handle = null;
    let buffer = "";
    let draining = false;
    let nextId = 1;
    let disposed = false;
    const pending = new Map();
    const eventHandlers = new Set();
    const disconnectHandlers = new Set();

    function emitEvent(message) {
        const event = message.event ? message : message.event === undefined && message.id === undefined ? message : null;
        if (!event) return;
        for (const handler of [...eventHandlers]) {
            try { handler(event); } catch {}
        }
    }

    function parseLine(line) {
        const trimmed = line.trim();
        if (!trimmed) return true;
        let message;
        try { message = JSON.parse(trimmed); } catch { return false; }
        if (!message || typeof message !== "object") return;
        if (message.event) {
            emitEvent(message);
            return;
        }
        const item = pending.get(message.id);
        if (!item) return;
        if (Array.isArray(message.noteBatch)) {
            if (!item.notes) item.notes = [];
            if (message.offset === item.notes.length) {
                for (const note of message.noteBatch) item.notes.push(note);
                return;
            }
            message.error = "Out-of-order Vault snapshot";
        } else if (message.noteCount !== undefined) {
            if (item.notes?.length !== message.noteCount || !["data", "snapshot", "changes"].includes(message.field)
                || !Array.isArray(message.result?.[message.field]?.notes)) message.error = "Incomplete Vault snapshot";
            else message.result[message.field].notes = item.notes;
        }
        pending.delete(message.id);
        if (item.timer) clearTimeout(item.timer);
        if (message.error) {
            const error = new Error(String(message.error));
            error.code = message.code || "ERROR";
            error.details = message.details;
            item.reject(error);
        } else item.resolve(message.result);
    }

    function drain() {
        draining = true;
        const until = Date.now() + 8;
        let index;
        while ((index = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            parseLine(line);
            if (Date.now() >= until) {
                setTimeout(drain, 1);
                return;
            }
        }
        // Rune can also deliver a complete line without its newline.
        if (buffer.endsWith("}") && parseLine(buffer) !== false) buffer = "";
        draining = false;
    }

    function failAll(message) {
        for (const item of pending.values()) {
            if (item.timer) clearTimeout(item.timer);
            const error = new Error(message);
            error.code = "SIDECAR_DISCONNECTED";
            item.reject(error);
        }
        pending.clear();
        for (const handler of [...disconnectHandlers]) {
            try { handler(message); } catch {}
        }
    }

    function start() {
        if (disposed) throw new Error("Sidecar client is disposed.");
        if (handle && handle.Running()) return;
        if (!SIDECAR_DIR) throw new Error("Install Kvasir with its sidecar before opening the Vault.");
        buffer = "";
        let spawned;
        try {
            spawned = Process.Spawn({
                program: BUN_EXE,
                args: [SIDECAR_DIR + "/src/index.ts"],
                cwd: SIDECAR_DIR,
                keepStdin: true,
            });
        } catch (error) {
            throw new Error("Could not start Kvasir sidecar: " + (error && error.message ? error.message : error));
        }
        handle = spawned;
        spawned.Output.Connect((stream, chunk) => {
            if (stream === "stderr") {
                console.error("Kvasir sidecar:", chunk);
                return;
            }
            if (handle !== spawned) return;
            buffer += chunk;
            if (!draining) drain();
        });
        spawned.Exited.Connect((exit) => {
            if (handle !== spawned) return;
            handle = null;
            const reason = exit && exit.error ? ": " + exit.error : exit && exit.code !== undefined ? " with code " + exit.code : ".";
            failAll("Kvasir sidecar exited" + reason);
        });
    }

    function request(method, params, timeoutMs = 120000) {
        if (disposed) return Promise.reject(new Error("Sidecar client is disposed."));
        start();
        const active = handle;
        if (!active || !active.Running()) return Promise.reject(new Error("Kvasir sidecar is not running."));
        const id = nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error("Kvasir sidecar request timed out: " + method));
            }, timeoutMs);
            pending.set(id, { resolve, reject, timer });
            const payload = JSON.stringify({ id, method, params: params || {}, streamNotes: true }) + "\n";
            let attempts = 0;
            const send = () => {
                if (!pending.has(id)) return;
                if (handle !== active || !active.Running()) {
                    clearTimeout(timer);
                    pending.delete(id);
                    reject(new Error("Kvasir sidecar is not running."));
                    return;
                }
                let written = false;
                try { written = active.Write(payload, false); } catch { written = false; }
                if (written) return;
                attempts++;
                if (attempts >= 150) {
                    clearTimeout(timer);
                    pending.delete(id);
                    reject(new Error("Could not write to Kvasir sidecar."));
                    return;
                }
                setTimeout(send, 20);
            };
            send();
        });
    }

    function onEvent(handler) {
        eventHandlers.add(handler);
        return () => eventHandlers.delete(handler);
    }

    function onDisconnect(handler) {
        disconnectHandlers.add(handler);
        return () => disconnectHandlers.delete(handler);
    }

    function restart() {
        if (handle) {
            try { handle.Kill(); } catch {}
            handle = null;
        }
        failAll("Kvasir sidecar restarted.");
        start();
    }

    function dispose() {
        disposed = true;
        if (handle) {
            try { handle.Kill(); } catch {}
            handle = null;
        }
        failAll("Kvasir sidecar disposed.");
    }

    const client = { request, onEvent, onDisconnect, restart, dispose, isRunning: () => !!(handle && handle.Running()) };
    if (clients && ctx && typeof ctx === "object") clients.set(ctx, client);
    return client;
}

module.exports = { createSidecarClient, SIDECAR_DIR, BUN_EXE };
