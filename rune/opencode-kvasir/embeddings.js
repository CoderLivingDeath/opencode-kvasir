const { createSidecarClient } = require("./bridge");

function createNotesEmbeddings(ctx, notes) {
    const client = createSidecarClient(ctx);
    let sent = null;
    let job = null;
    let queued = null;
    let syncedVersion;
    let rebuilding = false;
    let lastError = null;
    let disposed = false;

    function request(method, params, timeoutMs = 120000) {
        return client.request(method, { ...params, target: notes.IndexTarget?.() }, timeoutMs);
    }

    function snapshot(scopeKey) {
        const data = notes.Get();
        const records = (data.notes || []).filter((note) => note && !note.deletedAt && (scopeKey === undefined || (note.project || "global") === scopeKey)).map((note) => {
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
                indexAllowed: note.props?.index !== false,
                localOnly: note.props?.sensitive === true || String(note.props?.embedding || "").toLowerCase() === "local",
                project: note.project || null,
                folderId: note.folderId || null,
                isTask: note.isTask === true,
                status: note.isTask ? note.status : null,
                updatedAt: note.updatedAt || 0,
            };
        });
        for (const source of data.sources || []) {
            if (!Array.isArray(source.indexChunks) || !source.indexChunks.length || (scopeKey !== undefined && (source.project || "global") !== scopeKey)) continue;
            records.push({
                id: "source:" + source.id, title: source.title || source.value, indexChunks: source.indexChunks,
                project: source.project || null, folderId: source.folderId || null, updatedAt: source.indexedAt,
            });
        }
        return records;
    }

    function signatureOf(note) {
        return [note.updatedAt || 0, note.title || "", note.body || "", note.indexAllowed === false ? 0 : 1,
            note.localOnly === true ? 1 : 0, note.project || "",
            note.folderId || "", note.isTask === true ? 1 : 0, note.status || ""].join("|");
    }

    function sync(force = false, options = {}) {
        // A scoped snapshot never represents the whole Vault, even at the same revision.
        if (options.scopeKey) {
            if (job) return job.then(() => sync(force, options));
            resync();
            return track(request(force ? "reindex" : "sync", {
                notes: snapshot(options.scopeKey), scopeKeys: [options.scopeKey],
                explicit: true, allowLegacyUpgrade: options.allowLegacyUpgrade === true,
            }, 3600000));
        }
        if (job) {
            if (force && !rebuilding) return job.then(() => sync(true, options));
            // A background reindex may have captured an older snapshot; follow up with a delta sync.
            if (force) return job;
            if (!queued) {
                const followUp = () => { queued = null; return sync(false, options); };
                queued = job.then(followUp, followUp);
            }
            return queued;
        }
        const version = notes.IndexVersion?.();
        if (!force && version !== undefined && syncedVersion === version) {
            return Promise.resolve({ skipped: true, chunks: 0 });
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
                syncedVersion = version;
                return Promise.resolve({ added: 0, updated: 0, removed: 0, unchanged: current.length, chunks: 0, skipped: true });
            }
            params = { notes: changed, removed, delta: true, summary: false };
        }
        rebuilding = force;
        lastError = null;
        job = request(method, { ...params, explicit: true, allowLegacyUpgrade: options.allowLegacyUpgrade === true }, 3600000)
            .then((result) => {
                sent = nextSent;
                syncedVersion = version;
                return result;
            })
            .catch((error) => {
                lastError = String(error.message || error);
                throw error;
            })
            .finally(() => { job = null; rebuilding = false; });
        return job;
    }

    // Reset per-vault/provider bookkeeping; embedding stays an explicit action.
    function resync() {
        sent = null;
        syncedVersion = undefined;
        return Promise.resolve({ skipped: true, chunks: 0 });
    }

    function reindex() {
        return rebuild();
    }

    function track(promise) {
        lastError = null;
        return promise.catch((error) => {
            lastError = String(error.message || error);
            throw error;
        });
    }

    function rebuild(options = {}) {
        return track(request("rebuild", { notes: snapshot(options.scopeKey), ...(options.scopeKey ? { scopeKeys: [options.scopeKey] } : {}), allowLegacyUpgrade: options.allowLegacyUpgrade === true, explicit: true }, 3600000));
    }

    function regenerate(options = {}) {
        return track(request("regenerate", { notes: snapshot(options.scopeKey), ...(options.scopeKey ? { scopeKeys: [options.scopeKey] } : {}), allowLegacyUpgrade: options.allowLegacyUpgrade === true, explicit: true, confirmCost: true }, 3600000));
    }

    function verify(options = {}) {
        return track(request("verify", { notes: snapshot(options.scopeKey), ...(options.scopeKey ? { scopeKeys: [options.scopeKey] } : {}) }, 120000));
    }

    function startReindex() {
        reindex().catch((error) => { lastError = String(error.message || error); }); // status() exposes background failures.
        return { indexing: true };
    }

    async function search(params) {
        let result;
        try {
            result = await request("search", params, 180000);
        } catch (error) {
            lastError = String(error.message || error);
            throw error;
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
        return { ...result, partial: !!result.indexing || !!result.indexMissing || !!result.partial, indexError: result.indexError || lastError, indexMissing: !!result.indexMissing };
    }

    function overview(params) {
        return request("overview", params || {}, 30000);
    }

    async function status(params) {
        const result = await request("status", params || {}, 30000);
        return { ...result, indexing: !!job || result.indexing, indexError: lastError };
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        client.dispose();
    }

    return { sync, resync, reindex, rebuild, regenerate, verify, startReindex, search, overview, status, dispose, client };
}

module.exports = { createNotesEmbeddings };
