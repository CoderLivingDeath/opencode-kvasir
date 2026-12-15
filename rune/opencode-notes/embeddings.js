const { createSidecarClient } = require("./bridge");

function createNotesEmbeddings(ctx, notes) {
    const client = createSidecarClient(ctx);
    let sent = null;
    let job = null;
    let rebuilding = false;
    let lastError = null;
    let disposed = false;

    function request(method, params, timeoutMs = 120000) {
        return client.request(method, params, timeoutMs);
    }

    function snapshot() {
        const data = notes.Get();
        const records = (data.notes || []).filter((note) => note && !note.deletedAt).map((note) => {
            const baseTitle = note.title || "";
            const taskTitle = note.taskTitle && note.taskTitle !== baseTitle ? note.taskTitle : "";
            const title = taskTitle ? baseTitle + " / " + taskTitle : baseTitle;
            let body = note.body || "";
            if (note.isVault && note.isTask && !note.isNote) {
                // Card-only tasks have no Markdown file; index their title/description/fields as searchable text.
                const parts = [note.taskTitle || note.title || "", note.description || ""];
                if (note.fields && typeof note.fields === "object") {
                    for (const value of Object.values(note.fields)) {
                        if (value !== null && value !== undefined && String(value).trim()) parts.push(String(value));
                    }
                }
                body = parts.filter((part) => String(part).trim()).join("\n");
            } else {
                if (note.isVault && note.description && !body) body = note.description;
                if (note.isVault && note.fields && typeof note.fields === "object") {
                    const values = Object.values(note.fields).filter((value) => value !== null && value !== undefined && String(value).trim()).map(String);
                    if (values.length) body = body + (body ? "\n" : "") + "Fields: " + values.join(", ");
                }
            }
            return {
                id: note.id,
                title,
                body,
                project: note.project || null,
                folderId: note.folderId || null,
                isTask: note.isTask === true,
                status: note.isTask ? note.status : null,
                updatedAt: note.updatedAt || 0,
            };
        });
        for (const source of data.sources || []) {
            if (!Array.isArray(source.indexChunks) || !source.indexChunks.length) continue;
            records.push({
                id: "source:" + source.id, title: source.title || source.value, indexChunks: source.indexChunks,
                project: source.project || null, folderId: source.folderId || null, updatedAt: source.indexedAt,
            });
        }
        return records;
    }

    function signatureOf(note) {
        return [note.updatedAt || 0, note.title || "", (note.body || "").length, note.project || "",
            note.folderId || "", note.isTask === true ? 1 : 0, note.status || ""].join("|");
    }

    function sync(force = false) {
        if (job) {
            if (force && !rebuilding) return job.then(() => sync(true));
            // A background reindex may have captured an older snapshot; follow up with a delta sync.
            if (!force) return job.then(() => sync(false), () => sync(false));
            return job;
        }
        const current = snapshot();
        const nextSent = new Map();
        let method = "sync";
        let params;
        if (force || !sent) {
            method = force ? "reindex" : "sync";
            params = { notes: current };
            for (const note of current) nextSent.set(note.id, { sig: signatureOf(note), project: note.project || null });
        } else {
            const changed = [];
            const removed = [];
            for (const note of current) {
                const sig = signatureOf(note);
                const previous = sent.get(note.id);
                if (previous && previous.project !== note.project) removed.push({ id: note.id, project: previous.project });
                if (!previous || previous.sig !== sig) changed.push(note);
                nextSent.set(note.id, { sig, project: note.project || null });
            }
            for (const [id, previous] of sent) {
                if (nextSent.has(id)) continue;
                removed.push({ id, project: previous.project });
            }
            if (!changed.length && !removed.length) {
                return Promise.resolve({ added: 0, updated: 0, removed: 0, unchanged: current.length, chunks: 0, skipped: true });
            }
            params = { notes: changed, removed, delta: true, summary: false };
        }
        rebuilding = force;
        lastError = null;
        job = request(method, params, 3600000)
            .then((result) => {
                sent = nextSent;
                return result;
            })
            .catch((error) => {
                lastError = String(error.message || error);
                throw error;
            })
            .finally(() => { job = null; rebuilding = false; });
        return job;
    }

    function reindex() {
        return sync(true);
    }

    function startReindex() {
        reindex().catch(() => {}); // status() exposes background failures.
        return { indexing: true };
    }

    async function search(params) {
        const pendingSync = sync();
        // Keep fast incremental searches fresh, but don't block on a large import.
        const complete = await Promise.race([
            pendingSync.then(() => true),
            new Promise((resolve) => setTimeout(() => resolve(false), 350)),
        ]);
        let result;
        try {
            result = await request("search", params, 180000);
        } catch (error) {
            lastError = String(error.message || error);
            throw error;
        }
        if (result.indexMissing && !rebuilding) {
            sync(true).catch(() => {});
        }
        // Never surface old text after deletion, edits or a change of scope.
        const data = notes.Get();
        const current = new Map((data.notes || []).map((note) => [note.id, note]));
        const sources = new Map((data.sources || []).map((source) => [source.id, source]));
        result.results = (result.results || []).filter((row) => {
            if (row.source_id) {
                const source = sources.get(row.source_id);
                return source && source.indexedAt === row.updated_at && (source.project || "global") === row.scope;
            }
            const note = current.get(row.note_id);
            return note && !note.deletedAt && (note.project || "global") === row.scope
                && (note.updatedAt || 0) === row.updated_at;
        });
        return { ...result, partial: !complete || !!result.indexing, indexError: lastError, indexMissing: !!result.indexMissing };
    }

    function overview(params) {
        return request("overview", params || {}, 30000);
    }

    async function status() {
        const result = await request("status", {}, 30000);
        return { ...result, indexing: !!job || result.indexing, indexError: lastError };
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        client.dispose();
    }

    return { sync, reindex, startReindex, search, overview, status, dispose, client };
}

module.exports = { createNotesEmbeddings };
