const SIDECAR_DIR = (typeof process !== "undefined" && process.env && process.env.NOTES_SIDECAR_DIR)
    || "C:\\repos\\opencode-notes\\sidecar";
const BUN_EXE = (typeof process !== "undefined" && process.env && process.env.NOTES_BUN)
    || "C:\\Users\\NAEug\\AppData\\Roaming\\npm\\node_modules\\bun\\bin\\bun.exe";

function createNotesEmbeddings(ctx, notes) {
    const Process = ctx.services.Process;
    let handle = null;
    let buffer = "";
    let nextId = 1;
    let disposed = false;
    const pending = new Map();

    function parseLine(line) {
        const trimmed = line.trim();
        if (!trimmed) return;
        let message;
        try {
            message = JSON.parse(trimmed);
        } catch {
            return;
        }
        if (!message || typeof message !== "object") return;
        const item = pending.get(message.id);
        if (!item) return;
        pending.delete(message.id);
        if (item.timer) clearTimeout(item.timer);
        if (message.error) item.reject(new Error(String(message.error)));
        else item.resolve(message.result);
    }

    function drain() {
        let index;
        while ((index = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            parseLine(line);
        }
        const trimmed = buffer.trim();
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
            try {
                JSON.parse(trimmed);
            } catch {
                return;
            }
            buffer = "";
            parseLine(trimmed);
        }
    }

    function failAll(message) {
        for (const item of pending.values()) {
            if (item.timer) clearTimeout(item.timer);
            item.reject(new Error(message));
        }
        pending.clear();
    }

    function start() {
        if (disposed) throw new Error("Embeddings service is disposed.");
        if (handle && handle.Running()) return;
        buffer = "";
        let spawned;
        try {
            spawned = Process.Spawn({
                program: BUN_EXE,
                args: [SIDECAR_DIR + "\\src\\index.ts"],
                cwd: SIDECAR_DIR,
                keepStdin: true,
            });
        } catch (error) {
            throw new Error("Could not start notes embedding sidecar: " + (error && error.message ? error.message : error));
        }
        handle = spawned;
        spawned.Output.Connect((stream, chunk) => {
            if (stream === "stderr") {
                console.error("notes embeddings:", chunk);
                return;
            }
            buffer += chunk;
            drain();
        });
        spawned.Exited.Connect((exit) => {
            if (handle === spawned) handle = null;
            const reason = exit && exit.error ? ": " + exit.error : exit && exit.code !== undefined ? " with code " + exit.code : ".";
            failAll("Notes embedding sidecar exited" + reason);
        });
    }

    function request(method, params, timeoutMs = 120000) {
        start();
        const active = handle;
        if (!active || !active.Running()) return Promise.reject(new Error("Notes embedding sidecar is not running."));
        const id = nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error("Notes embedding request timed out: " + method));
            }, timeoutMs);
            pending.set(id, { resolve, reject, timer });
            const payload = JSON.stringify({ id, method, params: params || {} }) + "\n";
            let attempts = 0;
            const send = () => {
                if (!pending.has(id)) return;
                if (handle !== active || !active.Running()) {
                    clearTimeout(timer);
                    pending.delete(id);
                    reject(new Error("Notes embedding sidecar is not running."));
                    return;
                }
                let written = false;
                try {
                    written = active.Write(payload, false);
                } catch {
                    written = false;
                }
                if (written) return;
                attempts++;
                if (attempts >= 150) {
                    clearTimeout(timer);
                    pending.delete(id);
                    reject(new Error("Could not write to notes embedding sidecar."));
                    return;
                }
                setTimeout(send, 20);
            };
            send();
        });
    }

    function snapshot() {
        const data = notes.Get();
        return (data.notes || []).filter((note) => note && !note.deletedAt).map((note) => ({
            id: note.id,
            title: note.title || "",
            body: note.body || "",
            project: note.project || null,
            folderId: note.folderId || null,
            isTask: note.isTask === true,
            status: note.status || null,
            updatedAt: note.updatedAt || 0,
        }));
    }

    function sync(force = false) {
        return request("sync", { notes: snapshot(), force }, 600000);
    }

    function reindex() {
        return request("reindex", { notes: snapshot() }, 600000);
    }

    async function search(params) {
        await sync(false);
        return request("search", params, 180000);
    }

    function overview(params) {
        return request("overview", params || {}, 30000);
    }

    function status() {
        return request("status", {}, 30000);
    }

    function dispose() {
        disposed = true;
        if (handle) {
            try {
                handle.Kill();
            } catch {}
            handle = null;
        }
        failAll("Notes embedding service disposed.");
    }

    return { sync, reindex, search, overview, status, dispose };
}

module.exports = { createNotesEmbeddings };
