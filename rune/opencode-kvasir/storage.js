const {
    columnsOf, fieldsOf, hasNote, taskFields, noteColumn, nextOrder, noteTemplate, noteParts,
    setNoteProp, nextTimestamp, initialNotes, initialStorageSettings, matchesProject, normProject, projectTitle,
} = require("./model");
const { createSidecarClient } = require("./bridge");

function normalizeSettings(raw) {
    const value = raw && typeof raw === "object" ? raw : {};
    const { previous, ...rest } = value;
    return {
        ...initialStorageSettings(),
        ...rest,
        version: 2,
        mode: "vault",
        agentTools: value.agentTools !== false,
        openRouterDiagnostics: value.openRouterDiagnostics === true,
        bindings: value.bindings && typeof value.bindings === "object" ? { ...value.bindings } : {},
    };
}

function createMemoryStore(initial) {
    let value = initial;
    const listeners = new Set();
    let version = 0;
    return {
        Get: () => value,
        Set: (next) => { value = next; version++; for (const listener of [...listeners]) { try { listener(); } catch {} } },
        Version: () => version,
        Changed: { Connect: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } },
    };
}

const readTtl = 8000;

function createNotesStorage(ctx, stores = {}) {
    let embeddings = stores.embeddings || null;
    let settingsStore = stores.storageSettings;
    if (!settingsStore) {
        try {
            if (ctx && typeof ctx.GetService === "function") {
                settingsStore = ctx.GetService("Store").Value("storage-settings", initialStorageSettings());
            }
        } catch {}
    }
    if (!settingsStore) settingsStore = createMemoryStore(initialStorageSettings());
    let settings = normalizeSettings(settingsStore.Get());
    let mode = "vault";
    let client = null;
    let activeVaultId = null;
    let lastRevision = 0;
    let vaultData = { ...initialNotes(), meta: { status: "disconnected", errors: [], broken: [], missingNotes: [], warnings: [] } };
    const ephemeralNotes = new Map();
    const chunkReads = new Map();
    const ghostNotes = new Map();
    let statusState = { mode: "vault", status: "connecting", error: "", readOnly: false, indexing: false, paths: null, meta: null };
    let opening = null;
    let refreshing = null;
    let refreshQueued = false;
    let lastAppliedCheck = null;
    const listeners = new Set();
    const vaultSignal = ctx && typeof ctx.CreateSignal === "function" ? ctx.CreateSignal() : null;
    let localVersion = 0;

    function randomId() {
        try {
            if (ctx && ctx.services && ctx.services.System && typeof ctx.services.System.RandomId === "function") return ctx.services.System.RandomId();
        } catch {}
        return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    }

    function getClient() {
        if (client) return client;
        const existing = embeddings && embeddings.client ? embeddings.client : null;
        if (existing) client = existing;
        else client = createSidecarClient(ctx);
        client.onEvent((event) => {
            if (!event || event.event !== "storage.changes") return;
            if (event.vaultId && event.vaultId !== activeVaultId) return;
            refreshFromSidecar().catch(() => {});
        });
        client.onDisconnect(() => {
            if (mode === "vault") {
                activeVaultId = null;
                statusState = { ...statusState, status: "error", error: "Kvasir sidecar disconnected." };
                fire();
            }
        });
        return client;
    }

    function fire() {
        localVersion++;
        for (const listener of [...listeners]) { try { listener(); } catch {} }
        if (vaultSignal) { try { vaultSignal.Fire(); } catch {} }
    }

    function subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
    }

    const notesFacade = {
        Get: () => vaultData,
        IndexVersion: () => activeVaultId + ":" + lastRevision,
        IndexTarget: () => ({ vaultId: activeVaultId, provider: settings.embeddingProvider, diagnostics: settings.openRouterDiagnostics }),
        Set: () => { throw new Error("Direct Store writes are disabled; use storage operations."); },
        Version: () => localVersion,
        Changed: { Connect: subscribe },
    };

    function setOpenRouterDiagnostics(enabled) {
        persistSettings({ ...settings, openRouterDiagnostics: enabled === true });
        fire();
    }

    function persistSettings(next) {
        if (settings.mode !== next.mode || settings.vaultId !== next.vaultId) chunkReads.clear();
        settings = normalizeSettings(next);
        settingsStore.Set(settings);
        mode = "vault";
    }

    function pruneEphemeral() {
        const now = Date.now();
        for (const [id, entry] of ephemeralNotes) {
            const next = { ...entry };
            if (next.readAt && now - next.readAt > 60000) delete next.readAt;
            if (next.highlightAt && now - next.highlightAt > 5000) delete next.highlightAt;
            if (Object.keys(next).length) ephemeralNotes.set(id, next);
            else ephemeralNotes.delete(id);
        }
    }

    function decorateNote(note) {
        const extra = ephemeralNotes.get(note.id);
        return extra ? { ...note, ...extra } : note;
    }

    function decorateNotes(notes) {
        pruneEphemeral();
        const list = notes.map(decorateNote);
        const now = Date.now();
        for (const [id, ghost] of ghostNotes) {
            if (ghost.until <= now) { ghostNotes.delete(id); continue; }
            if (!list.some((note) => note.id === id)) list.push(ghost.record);
        }
        return list;
    }

    function applySnapshot(data, meta) {
        const next = { ...initialNotes(), ...(data || {}) };
        next.meta = meta || data?.meta || null;
        if (!Array.isArray(next.notes)) next.notes = [];
        next.notes = decorateNotes(next.notes);
        if (!Array.isArray(next.sources)) next.sources = [];
        vaultData = next;
    }

    function applyDelta(changes) {
        if (!changes) return;
        const notes = vaultData.notes.slice();
        if (changes.removedNotes && changes.removedNotes.length) {
            const removed = new Set(changes.removedNotes);
            for (let i = notes.length - 1; i >= 0; i--) if (removed.has(notes[i].id)) notes.splice(i, 1);
        }
        if (changes.notes && changes.notes.length) {
            for (const note of changes.notes) {
                const index = notes.findIndex((item) => item.id === note.id);
                if (index >= 0) notes[index] = note; else notes.push(note);
            }
        }
        notes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const next = { ...vaultData, notes: decorateNotes(notes) };
        if (changes.sources !== null && changes.sources !== undefined) next.sources = changes.sources;
        if (changes.columns !== null && changes.columns !== undefined) next.columns = changes.columns;
        if (changes.fields !== null && changes.fields !== undefined) next.fields = changes.fields;
        if (changes.hidden !== null && changes.hidden !== undefined) next.hidden = changes.hidden;
        if (changes.canvases != null) next.canvases = changes.canvases;
        if (changes.graphGroups !== null && changes.graphGroups !== undefined) next.graphGroups = changes.graphGroups;
        if (changes.projects !== null && changes.projects !== undefined) next.projects = changes.projects;
        if (changes.folders !== null && changes.folders !== undefined) next.folders = changes.folders;
        if (changes.sourceFolders !== null && changes.sourceFolders !== undefined) next.sourceFolders = changes.sourceFolders;
        vaultData = next;
    }

    function updateVaultMeta(meta) {
        if (!meta) return;
        vaultData = { ...vaultData, meta };
        if (Array.isArray(meta.projects)) {
            vaultData = {
                ...vaultData,
                projectList: meta.projects,
                projects: meta.projects.map((item) => item.path).filter(Boolean),
            };
        }
    }

    async function refreshFromSidecar() {
        if (!activeVaultId) return null;
        refreshQueued = true;
        if (refreshing) return refreshing;
        const perform = async () => {
            const result = await getClient().request("storage.changes", { vaultId: activeVaultId, since: lastRevision }, 60000);
            if (!result) return null;
            if (result.reset) applySnapshot(result.snapshot, result.meta || result.snapshot?.meta);
            else applyDelta(result.changes);
            lastRevision = result.revision ?? lastRevision;
            updateVaultMeta(result.meta);
            if (statusState.status !== "indexing") {
                statusState = {
                    ...statusState,
                    status: result.meta?.errors?.length ? (result.meta.errors.some((e) => e.code === "VAULT_UNAVAILABLE") ? "unavailable" : "error") : (result.meta?.readOnly ? "read-only" : "connected"),
                    readOnly: !!result.meta?.readOnly,
                    error: (result.meta?.errors || []).map((e) => e.message || e.code).join("; "),
                };
            }
            fire();
            return result;
        };
        const current = (async () => {
            let result = null;
            while (refreshQueued) {
                refreshQueued = false;
                result = await perform();
            }
            return result;
        })();
        let pending;
        pending = current.finally(async () => {
            if (refreshing === pending) refreshing = null;
            if (refreshQueued) await refreshFromSidecar();
        });
        refreshing = pending;
        return pending;
    }

    async function embeddingConfig(provider, newKey = "", verify = false) {
        if (provider !== "openrouter") return { embeddingProvider: "local" };
        let apiKey = newKey;
        if (!apiKey) {
            try {
                apiKey = stores.openRouterKey || await ctx.services.Secrets?.GetAsync("openrouter-api-key") || "";
            } catch { apiKey = ""; }
        }
        if (verify) {
            if (!apiKey) throw new Error("Enter an OpenRouter API key.");
            await getClient().request("embeddings.check", { apiKey }, 35000);
            if (newKey && !await ctx.services.Secrets?.SetAsync("openrouter-api-key", newKey)) {
                throw new Error("Could not save the key in the system keychain.");
            }
        }
        return { embeddingProvider: provider, apiKey };
    }

    async function openActiveVault(options = {}) {
        if (!settings.vaultPath) throw new Error("Vault path is not configured.");
        statusState = { ...statusState, status: "connecting", error: "" };
        fire();
        try {
            const result = await getClient().request("storage.open", {
                ...(settings.embeddingProvider === "openrouter" ? await embeddingConfig("openrouter") : {}),
                vaultPath: settings.vaultPath,
                tasksPath: settings.tasksPath,
                indexPath: settings.indexPath,
                create: options.create !== false,
                projectBindings: settings.bindings || {},
            }, 120000);
            activeVaultId = result.vaultId;
            lastRevision = result.revision;
            applySnapshot(result.data, result.meta);
            try { embeddings?.resync?.(); } catch {}
            statusState = {
                mode: "vault",
                status: result.status || (result.readOnly ? "read-only" : "connected"),
                error: (result.meta?.errors || []).map((e) => e.message || e.code).join("; "),
                readOnly: !!result.readOnly,
                indexing: false,
                paths: result.paths,
                meta: result.meta,
            };
            settings = { ...settings, vaultId: result.vaultId };
            if (settingsStore.Get().vaultId !== result.vaultId) settingsStore.Set(settings);
            fire();
            return result;
        } catch (error) {
            statusState = { mode: "vault", status: "error", error: String(error.message || error), readOnly: false, indexing: false, paths: settings, meta: vaultData.meta || null };
            fire();
            throw error;
        }
    }

    async function ready() {
        if (opening) await opening;
        if (!activeVaultId || statusState.status === "unavailable" || statusState.status === "disconnected") {
            throw new Error(statusState.error || "Vault is not connected.");
        }
    }

    async function start() {
        if (!settings.vaultPath) {
            statusState = { mode: "vault", status: "disconnected", error: "", readOnly: false, indexing: false, paths: settings, meta: vaultData.meta || null };
            fire();
            return statusInfo();
        }
        try {
            opening = openActiveVault().catch(() => {}); // openActiveVault records the error for diagnostics.
            await opening;
        } finally { opening = null; }
        return statusInfo();
    }

    function normalizeCandidate(candidate = {}) {
        const vaultPath = candidate.vaultPath === undefined ? settings.vaultPath : candidate.vaultPath;
        let tasksPath = candidate.tasksPath;
        if (candidate.tasksMode === "inside") tasksPath = null;
        else if (candidate.tasksMode === "separate" && !tasksPath) tasksPath = candidate.tasksPath;
        if (tasksPath === ".rune" || tasksPath === ".\\rune" || tasksPath === "") tasksPath = null;
        let indexPath = candidate.indexPath;
        if (candidate.indexMode === "default") indexPath = null;
        if (indexPath === "") indexPath = null;
        return {
            vaultPath: vaultPath === undefined ? null : (String(vaultPath || "").trim() || null),
            tasksPath: tasksPath === undefined ? settings.tasksPath : (tasksPath === null ? null : (String(tasksPath || "").trim() || null)),
            indexPath: indexPath === undefined ? settings.indexPath : (indexPath === null ? null : (String(indexPath || "").trim() || null)),
            embeddingProvider: (candidate.embeddingProvider ?? settings.embeddingProvider) === "openrouter" ? "openrouter" : "local",
            bindings: candidate.bindings && typeof candidate.bindings === "object" ? { ...candidate.bindings } : { ...settings.bindings },
        };
    }

    async function checkStorage(candidate = {}) {
        const normalized = normalizeCandidate(candidate);
        const result = await getClient().request("storage.check", {
            vaultPath: normalized.vaultPath || (settings.vaultPath || ""),
            tasksPath: normalized.tasksPath,
            indexPath: normalized.indexPath,
            useDefaults: !normalized.vaultPath,
        }, 30000);
        lastAppliedCheck = { candidate: normalized, result };
        return result;
    }

    async function applyStorage(candidate = {}, options = {}) {
        const normalized = normalizeCandidate(candidate);
        if (!normalized.vaultPath) throw new Error("Vault folder is required.");
        const checked = await checkStorage(normalized);
        if (!checked.ok) {
            const error = new Error((checked.errors && checked.errors[0] && checked.errors[0].message) || "Storage check failed.");
            error.code = checked.errors && checked.errors[0] ? checked.errors[0].code : "CHECK_FAILED";
            error.details = checked;
            throw error;
        }
        const targetVaultPath = checked.paths.vaultPath;
        const targetTasksPath = checked.paths.tasksRelative ? null : checked.paths.tasksPath;
        const targetIndexPath = checked.paths.indexSetting;
        // If only index/tasks/vault changes, open the checked target; preserve old configuration until success.
        const nextSettings = {
            version: 2,
            mode: "vault",
            agentTools: settingsStore.Get().agentTools !== false,
            vaultId: options.vaultId || (String(targetVaultPath).toLowerCase() === String(settings.vaultPath || "").toLowerCase() ? settings.vaultId : null),
            vaultPath: targetVaultPath,
            tasksPath: targetTasksPath,
            indexPath: targetIndexPath,
            embeddingProvider: normalized.embeddingProvider,
            openRouterDiagnostics: settings.openRouterDiagnostics === true,
            bindings: normalized.bindings || settings.bindings || {},
        };
        const clientHandle = getClient();
        try {
            const config = await embeddingConfig(nextSettings.embeddingProvider, options.openRouterKey, true);
            const result = await clientHandle.request("storage.open", {
                ...config,
                vaultPath: nextSettings.vaultPath,
                tasksPath: nextSettings.tasksPath,
                indexPath: nextSettings.indexPath,
                vaultId: nextSettings.vaultId || undefined,
                create: options.create !== false,
                readOnly: checked.state === "read-only",
                projectBindings: nextSettings.bindings,
            }, 120000);
            const resolvedVaultId = result.vaultId;
            const committed = {
                ...nextSettings,
                vaultId: resolvedVaultId,
                vaultPath: result.paths.vaultPath,
                tasksPath: result.paths.tasksSetting ?? null,
                indexPath: result.paths.indexSetting ?? null,
            };
            const providerChanged = settings.embeddingProvider !== committed.embeddingProvider;
            const indexChanged = String(settings.vaultId || "") !== String(committed.vaultId) ||
                normProject(settings.indexPath) !== normProject(committed.indexPath);
            if (String(settings.vaultId || "") !== String(committed.vaultId)) {
                try { if (activeVaultId) await clientHandle.request("storage.close", { vaultId: activeVaultId }, 10000); } catch {}
            }
            persistSettings(committed);
            activeVaultId = resolvedVaultId;
            lastRevision = result.revision;
            applySnapshot(result.data, result.meta);
            statusState = {
                mode: "vault",
                status: result.status || (result.readOnly ? "read-only" : "connected"),
                error: (result.meta?.errors || []).map((e) => e.message || e.code).join("; "),
                readOnly: !!result.readOnly,
                indexing: false,
                paths: result.paths,
                meta: result.meta,
            };
            if (embeddings && (indexChanged || providerChanged || options.openRouterKey)) embeddings.resync();
            fire();
            return { result, check: checked, settings: committed };
        } catch (error) {
            throw error;
        }
    }

    async function bindProjects(map) {
        const merged = { ...(settings.bindings || {}), ...(map || {}) };
        if (mode !== "vault" || !activeVaultId) {
            persistSettings({ ...settings, bindings: merged });
            return merged;
        }
        await getClient().request("storage.bindings", { vaultId: activeVaultId, projectBindings: map }, 30000);
        persistSettings({ ...settings, bindings: merged });
        await refreshFromSidecar().catch(() => {});
        fire();
        return merged;
    }

    function findProjectBindingId(directory) {
        const norm = normProject(directory);
        if (!norm) return null;
        for (const project of (vaultData.projectList || [])) {
            if (matchesProject(normProject(project.path), norm)) return project.id;
        }
        return null;
    }

    async function ensureProject(directory) {
        const norm = normProject(directory);
        if (!norm) return null;
        const existing = findProjectBindingId(norm);
        if (existing) return existing;
        const result = await getClient().request("project.save", {
            vaultId: activeVaultId,
            project: { name: projectTitle(norm), createFolder: true },
            bindingPath: norm,
        }, 30000);
        const bindings = { ...(settings.bindings || {}), [result.projectId]: norm };
        persistSettings({ ...settings, bindings });
        await refreshFromSidecar().catch(() => {});
        return result.projectId;
    }

    function mapProjectForVault(project) {
        if (project === null || project === undefined || project === "") return null;
        const norm = normProject(project);
        if (!norm) return null;
        return norm;
    }

    function projectIdFromPath(project) {
        const norm = mapProjectForVault(project);
        if (!norm) return null;
        return ensureProject(norm);
    }

    function resolveVaultRecord(id) {
        return vaultData.notes.find((item) => item.id === id || item.noteId === id || item.taskId === id);
    }

    function vaultNoteId(record) {
        if (!record) return null;
        return record.noteId || (record.isNote ? record.id : null);
    }

    function vaultTaskId(record) {
        if (!record) return null;
        return record.taskId || (record.isTask && !record.isNote ? record.id : null);
    }

    // ---------- Notes operations ----------

    function createNote(args = {}) {
                return (async () => {
        const isTask = args.isTask === true;
        const wantsNote = args.isNote !== false && !(isTask && args.isNote !== true);
        const projectId = await projectIdFromPath(args.project);
        if (isTask) {
            if (wantsNote) {
                const createdNote = await getClient().request("note.save", {
                    vaultId: activeVaultId, create: true, title: args.title || "Untitled",
                    body: typeof args.body === "string" && args.body !== noteTemplate(fieldsOf(vaultData)) ? args.body : "",
                    projectId, folderId: args.folderId || null,
                    sourceIds: args.sourceIds || [],
                }, 60000);
                const createdTask = await getClient().request("task.save", {
                    vaultId: activeVaultId, create: true, title: args.title || "Untitled",
                    projectId, noteId: createdNote.note_id, status: args.status,
                    fields: args.fields || {}, description: args.description,
                }, 60000);
                await refreshFromSidecar();
                const record = resolveVaultRecord(createdNote.note_id);
                return {
                    note_id: createdNote.note_id, task_id: createdTask.task_id, id: createdNote.note_id,
                    title: createdNote.title, body: createdNote.body, scope: record?.project || args.project || "global",
                    project: record?.project || null, projectId: record?.projectId || projectId,
                    folder_id: createdNote.folder_id, folderId: createdNote.folder_id,
                    is_task: true, isTask: true, is_note: true, isNote: true,
                    status: createdTask.status, order: createdTask.order, fields: createdTask.fields,
                    created_at: createdTask.created_at, createdAt: createdTask.createdAt,
                    updated_at: createdTask.updatedAt, updatedAt: createdTask.updatedAt, record,
                };
            }
            const body = typeof args.body === "string" && args.body.trim() ? args.body : "";
            const parsed = noteParts(body);
            const description = args.description !== undefined ? args.description : (parsed.props ? parsed.content : body);
            const fields = { ...(args.fields || {}) };
            if (parsed.props) {
                for (const field of fieldsOf(vaultData)) {
                    if (parsed.props[field.key] && !fields[field.key]) fields[field.key] = parsed.props[field.key];
                }
            }
            const created = await getClient().request("task.save", {
                vaultId: activeVaultId, create: true, title: args.title || "Untitled task",
                projectId, status: args.status, fields, description: description || undefined,
            }, 60000);
            await refreshFromSidecar();
            const record = resolveVaultRecord(created.task_id);
            return {
                note_id: created.task_id, task_id: created.task_id, id: created.task_id,
                title: created.title, body: "", scope: record?.project || args.project || "global",
                project: record?.project || null, projectId: record?.projectId || projectId,
                folder_id: null, folderId: null, is_task: true, isTask: true, is_note: false, isNote: false,
                status: created.status, order: created.order, fields: created.fields,
                created_at: created.createdAt, createdAt: created.createdAt,
                updated_at: created.updatedAt, updatedAt: created.updatedAt, record,
            };
        }
        const result = await getClient().request("note.save", {
            vaultId: activeVaultId, create: true,
            title: args.title === undefined ? "Untitled" : (String(args.title).trim() || "Untitled"),
            body: typeof args.body === "string" ? args.body : "",
            projectId, folderId: args.folderId || null, sourceIds: args.sourceIds || [],
        }, 60000);
        await refreshFromSidecar();
        const record = resolveVaultRecord(result.note_id);
        return {
            note_id: result.note_id, id: result.note_id, noteId: result.note_id, taskId: null,
            title: result.title, body: result.body, scope: record?.project || args.project || "global",
            project: record?.project || null, projectId: record?.projectId || projectId,
            folder_id: result.folder_id, folderId: result.folder_id,
            sourceIds: record?.sourceIds || [], is_task: false, isTask: false, is_note: true, isNote: true,
            createdAt: record?.createdAt || result.updatedAt, updated_at: result.updatedAt, updatedAt: result.updatedAt,
            contentHash: result.content_hash, path: result.path, record,
        };
    
        })();
    }

    function createTask(args = {}) {
                return (async () => {
        return createNote({
            ...args, isTask: true, isNote: args.isNote === true,
            fields: args.fields || {},
        });
    
        })();
    }

    function matchesNoteId(note, id) {
        return note && (note.id === id || note.noteId === id || note.taskId === id);
    }

    function recentChunks() {
        const now = Date.now();
        for (const [id, chunk] of chunkReads) {
            if (now - chunk.readAt >= readTtl) chunkReads.delete(id);
        }
        return chunkReads;
    }

    function markChunksRead(rows) {
        const reads = recentChunks();
        const readAt = Date.now();
        const ids = [];
        for (const row of rows) {
            if (!row.note_id && !row.source_id) continue;
            if (row.note_id) ids.push(row.note_id);
            if (row.chunk_index == null) continue;
            const id = row.chunk_id || row.note_id + ":" + row.chunk_index;
            reads.set(id, { chunk_id: id, note_id: row.note_id, chunk_index: row.chunk_index,
                scope: row.scope, updated_at: row.updated_at, title: row.title, readAt });
        }
        if (ids.length) return markRead(ids);
        fire();
    }

    function markRead(idsOrId, primaryId) {
        const ids = [...new Set((Array.isArray(idsOrId) ? idsOrId : [idsOrId]).filter(Boolean).map(String))];
        if (!ids.length) return Promise.resolve();
        const now = Date.now();
                const primary = primaryId ? String(primaryId) : ids[0];
        const targets = [];
        for (const id of ids) {
            const record = vaultData.notes.find((note) => matchesNoteId(note, id));
            if (record && !targets.includes(record.id)) targets.push({ id: record.id, requested: id });
        }
        if (!targets.length) return Promise.resolve();
        targets.forEach(({ id, requested }, index) => {
            const stamp = requested === primary || targets.findIndex((item) => item.requested === primary) === index ? now : Math.max(1, now - 1 - index);
            ephemeralNotes.set(id, { ...(ephemeralNotes.get(id) || {}), readAt: stamp });
        });
        vaultData = {
            ...vaultData,
            notes: vaultData.notes.map((note) => ephemeralNotes.has(note.id) ? { ...note, ...ephemeralNotes.get(note.id) } : note),
        };
        fire();
        return Promise.resolve();
    }

    function markHighlight(idsOrId) {
        const ids = [...new Set((Array.isArray(idsOrId) ? idsOrId : [idsOrId]).filter(Boolean).map(String))];
        if (!ids.length) return Promise.resolve();
        const now = Date.now();
                const recordIds = [];
        for (const id of ids) {
            const record = vaultData.notes.find((note) => matchesNoteId(note, id));
            if (record && !recordIds.includes(record.id)) recordIds.push(record.id);
        }
        if (!recordIds.length) return Promise.resolve();
        for (const id of recordIds) ephemeralNotes.set(id, { ...(ephemeralNotes.get(id) || {}), highlightAt: now });
        vaultData = {
            ...vaultData,
            notes: vaultData.notes.map((note) => ephemeralNotes.has(note.id) ? { ...note, ...ephemeralNotes.get(note.id) } : note),
        };
        fire();
        return Promise.resolve();
    }

    function updateNote(id, patch = {}, options = {}) {
                return (async () => {
        let record = resolveVaultRecord(id);
        if (!record) throw new Error("Unknown note: " + id);
        const onlyMeta = Object.keys(patch).length > 0 && Object.keys(patch).every((key) => key === "readAt" || key === "highlightAt");
        if (onlyMeta) {
            if (patch.readAt) await markRead(record.id);
            return resolveVaultRecord(id);
        }
        const touched = Object.keys(patch).filter((key) => !["readAt", "highlightAt"].includes(key));
        if (!touched.length) {
            if (patch.readAt) await markRead(record.id);
            return record;
        }
        // Task-only record updates route to task.save
        if (record.isTask && !record.isNote) {
            const taskId = vaultTaskId(record);
            const taskPatch = {};
            let noteCreateArgs = null;
            if (patch.title !== undefined) taskPatch.title = String(patch.title).trim() || "Untitled task";
            if (patch.description !== undefined) taskPatch.description = patch.description;
            if (patch.body !== undefined) taskPatch.description = patch.body;
            if (patch.status !== undefined) taskPatch.status = patch.status;
            if (patch.order !== undefined) taskPatch.order = patch.order;
            if (patch.fields !== undefined) taskPatch.fields = patch.fields;
            if (patch.project !== undefined) taskPatch.projectId = await projectIdFromPath(patch.project);
            if (patch.sourceIds !== undefined) { /* card-only has no note sources */ }
            if (patch.isTask === false) {
                // Convert card-only task into a note; remove the card only after the note is created.
                const created = await getClient().request("note.save", {
                    vaultId: activeVaultId, create: true, title: patch.title || record.title,
                    body: patch.body !== undefined ? patch.body : (record.description || ""),
                    projectId: taskPatch.projectId !== undefined ? taskPatch.projectId : record.projectId,
                }, 60000);
                await getClient().request("storage.trash", { vaultId: activeVaultId, kind: "task", id: taskId }, 30000);
                await refreshFromSidecar();
                return resolveVaultRecord(created.note_id);
            }
            if (patch.isNote === true) {
                const linked = await getClient().request("task.link", { vaultId: activeVaultId, taskId, createNote: true, title: patch.title || record.title, body: patch.body || "" }, 60000);
                await refreshFromSidecar();
                return resolveVaultRecord(linked.note_id);
            }
            if (Object.keys(taskPatch).length) {
                if (options.expectedUpdatedAt !== undefined) taskPatch.expectedUpdatedAt = options.expectedUpdatedAt;
                await getClient().request("task.save", { vaultId: activeVaultId, id: taskId, ...taskPatch }, 60000);
                await refreshFromSidecar();
            }
            return resolveVaultRecord(id);
        }
        const noteId = vaultNoteId(record);
        const taskId = vaultTaskId(record);
        // Task-related toggles/fields for pair
        const hasTaskFields = patch.status !== undefined || patch.order !== undefined || patch.fields !== undefined || patch.isTask === false;
        const hasNoteFields = patch.title !== undefined || patch.body !== undefined || patch.project !== undefined ||
            patch.folderId !== undefined || patch.sourceIds !== undefined || patch.isNote === false || patch.isNote === true;
        if (hasTaskFields && taskId) {
            if (patch.isTask === false) {
                await getClient().request("storage.trash", { vaultId: activeVaultId, kind: "task", id: taskId }, 30000);
                await refreshFromSidecar();
                record = resolveVaultRecord(id);
                if (patch.body !== undefined || patch.title !== undefined || patch.project !== undefined) {
                    return updateNote(noteId, { ...patch, isTask: undefined }, options);
                }
                return record;
            }
            const taskPatch = {};
            if (patch.status !== undefined) taskPatch.status = patch.status;
            if (patch.order !== undefined) taskPatch.order = patch.order;
            if (patch.fields !== undefined) taskPatch.fields = patch.fields;
            if (patch.title !== undefined && !hasNoteFields) taskPatch.title = patch.title;
            if (Object.keys(taskPatch).length) {
                await getClient().request("task.save", { vaultId: activeVaultId, id: taskId, ...taskPatch }, 60000);
                await refreshFromSidecar();
                record = resolveVaultRecord(id);
            }
        }
        if (patch.isNote === false && taskId && record.isNote) {
            await getClient().request("task.link", { vaultId: activeVaultId, taskId, unlink: true }, 30000);
            await refreshFromSidecar();
            return resolveVaultRecord(id);
        }
        if (patch.isNote === true && record.isTask && !record.isNote) {
            const linked = await getClient().request("task.link", { vaultId: activeVaultId, taskId, createNote: true, title: patch.title || record.title }, 60000);
            await refreshFromSidecar();
            return resolveVaultRecord(linked.note_id);
        }
        if (hasNoteFields && noteId) {
            const notePatch = {};
            if (patch.title !== undefined) notePatch.title = String(patch.title).trim();
            if (patch.body !== undefined) notePatch.body = patch.body;
            if (patch.folderId !== undefined) notePatch.folderId = patch.folderId || null;
            if (patch.sourceIds !== undefined) notePatch.sourceIds = patch.sourceIds;
            if (patch.project !== undefined) notePatch.projectId = await projectIdFromPath(patch.project);
            if (options.baseHash !== undefined) notePatch.baseHash = options.baseHash;
            if (options.expectedUpdatedAt !== undefined) notePatch.expectedUpdatedAt = options.expectedUpdatedAt;
            if (options.moveTask !== undefined) notePatch.moveTask = options.moveTask;
            if (options.unlinkTask !== undefined) notePatch.unlinkTask = options.unlinkTask;
            try {
                await getClient().request("note.save", { vaultId: activeVaultId, id: noteId, ...notePatch }, 60000);
            } catch (error) {
                if (error.code === "PAIR_SCOPE_CONFLICT" && options.onPairConflict) {
                    const choice = await options.onPairConflict(error.details || {});
                    if (choice === "cancel" || !choice) return resolveVaultRecord(id);
                    const retry = { ...notePatch };
                    if (choice === "move") retry.moveTask = true; else if (choice === "unlink") retry.unlinkTask = true;
                    await getClient().request("note.save", { vaultId: activeVaultId, id: noteId, ...retry }, 60000);
                } else throw error;
            }
            await refreshFromSidecar();
            return resolveVaultRecord(id) || record;
        }
        if (record.isTask && !record.isNote) {
            if (patch.isNote === true) {
                const linked = await getClient().request("task.link", { vaultId: activeVaultId, taskId: vaultTaskId(record), createNote: true, title: patch.title || record.title }, 60000);
                await refreshFromSidecar();
                return resolveVaultRecord(linked.note_id);
            }
        }
        if (patch.isNote === true && record.isTask && !record.isNote) {
            const linked = await getClient().request("task.link", { vaultId: activeVaultId, taskId: vaultTaskId(record), createNote: true, title: patch.title || record.title }, 60000);
            await refreshFromSidecar();
            return resolveVaultRecord(linked.note_id);
        }
        if (!record.isTask && patch.isTask === true) {
            await setTaskOnBoard(record.id);
            return resolveVaultRecord(id);
        }
        return resolveVaultRecord(id) || record;
    
        })();
    }

    function renameNote(id, title, options = {}) {
                return (async () => {
        const record = resolveVaultRecord(id);
        if (!record) throw new Error("Unknown note: " + id);
        const noteId = vaultNoteId(record);
        if (!noteId) throw new Error("Task has no linked note.");
        const payload = { vaultId: activeVaultId, id: noteId, title, dryRun: options.dryRun === true, updateLinks: options.updateLinks };
        if (options.project !== undefined) payload.projectId = await projectIdFromPath(options.project);
        if (options.folderId !== undefined) payload.folderId = options.folderId || null;
        if (options.moveTask !== undefined) payload.moveTask = options.moveTask;
        if (options.unlinkTask !== undefined) payload.unlinkTask = options.unlinkTask;
        const result = await getClient().request("note.move", payload, 60000);
        if (!options.dryRun) await refreshFromSidecar();
        return result;
    
        })();
    }

    function appendNote(id, text, options = {}) {
                return (async () => {
        const record = resolveVaultRecord(id);
        if (!record) throw new Error("Unknown note: " + id);
        if (record.isTask && !record.isNote) {
            const desc = record.description ? record.description + "\n" : "";
            return saveTaskFields(vaultTaskId(record), { description: desc + text });
        }
        const result = await updateNote(id, { body: (record.body && !record.body.endsWith("\n") ? record.body + "\n" : record.body) + text }, options);
        return { note_id: id, updated_at: result.updatedAt, record: result };
    
        })();
    }

    function removeNote(id, options = {}) {
                return (async () => {
        const record = resolveVaultRecord(id);
        if (!record) throw new Error("Unknown note: " + id);
        const taskOnly = options.taskOnly === true || (options.kind === "task");
        const noteOnly = options.noteOnly === true || (options.kind === "note");
        let kind;
        let targetId;
        if (taskOnly && record.isTask) { kind = "task"; targetId = vaultTaskId(record); }
        else if (record.isNote) { kind = "note"; targetId = vaultNoteId(record); }
        else { kind = "task"; targetId = vaultTaskId(record); }
        const ghostBase = { ...record };
        const result = await getClient().request("storage.trash", { vaultId: activeVaultId, kind, id: targetId }, 30000);
        await refreshFromSidecar();
        const now = Date.now();
        const stillExists = vaultData.notes.some((note) => note.id === ghostBase.id && !note.deletedAt);
        const ghostId = stillExists ? ghostBase.id + "::removed-" + now : ghostBase.id;
        const ghost = {
            ...ghostBase,
            id: ghostId,
            deletedAt: now,
            ...(kind === "note" ? { isTask: false, isNote: true } : { isTask: true, isNote: false }),
        };
        ghostNotes.set(ghostId, { record: ghost, until: now + 1100 });
        if (!vaultData.notes.some((note) => note.id === ghostId)) {
            vaultData = { ...vaultData, notes: [...vaultData.notes, ghost] };
        }
        fire();
        const timer = setTimeout(() => {
            ghostNotes.delete(ghostId);
            vaultData = { ...vaultData, notes: vaultData.notes.filter((note) => note.id !== ghostId) };
            fire();
        }, 980);
        if (timer && typeof timer.unref === "function") timer.unref();
        return { ...result, note_id: id };
    
        })();
    }

    async function restoreTrash(trashId) {
                const result = await getClient().request("storage.restore", { vaultId: activeVaultId, trashId }, 30000);
        await refreshFromSidecar();
        return result;
    }

    function saveTaskFields(taskId, patch = {}, options = {}) {
                return (async () => {
        const record = resolveVaultRecord(taskId);
        if (!record) throw new Error("Unknown task: " + taskId);
        const id = vaultTaskId(record);
        if (!id) throw new Error("Unknown task: " + taskId);
        const payload = { vaultId: activeVaultId, id };
        if (patch.title !== undefined) payload.title = patch.title;
        if (patch.description !== undefined) payload.description = patch.description;
        if (patch.status !== undefined) payload.status = patch.status;
        if (patch.order !== undefined) payload.order = patch.order;
        if (patch.fields !== undefined) payload.fields = patch.fields;
        if (patch.project !== undefined) payload.projectId = await projectIdFromPath(patch.project);
        if (patch.noteId !== undefined) payload.noteId = patch.noteId;
        if (options.baseHash !== undefined) payload.baseHash = options.baseHash;
        if (options.expectedUpdatedAt !== undefined) payload.expectedUpdatedAt = options.expectedUpdatedAt;
        const result = await getClient().request("task.save", payload, 60000);
        await refreshFromSidecar();
        return resolveVaultRecord(record.id) || result;
    
        })();
    }

    function setTaskField(id, fieldKey, value, options = {}) {
                return (async () => {
        const record = resolveVaultRecord(id);
        if (!record || !record.isTask) throw new Error("Not a task.");
        const taskId = vaultTaskId(record);
        const result = await saveTaskFields(taskId, { fields: { [fieldKey]: value } }, options);
        return { note_id: record.id, task_id: taskId, field_key: fieldKey, value, updated_at: result?.updatedAt || Date.now(), record: result };
    
        })();
    }

    // ---------- Board task operations ----------

    function saveTask(id, patch = {}, options = {}) {
                return (async () => {
        const record = resolveVaultRecord(id);
        if (!record) throw new Error("Unknown task: " + id);
        if (!record.isTask) {
            if (patch.isTask === true) return setTaskOnBoard(record.id);
            throw new Error("Not a task.");
        }
        return saveTaskFields(vaultTaskId(record), patch, options);
    
        })();
    }

    function setTaskOnBoard(noteId) {
                return (async () => {
        const record = resolveVaultRecord(noteId);
        if (!record) throw new Error("Unknown note: " + noteId);
        const existing = vaultData.notes.find((item) => item.isVault && item.isTask && item.noteId === record.id);
        if (existing) return existing;
        if (record.isTask && !record.isNote) {
            const linked = await getClient().request("task.link", { vaultId: activeVaultId, taskId: vaultTaskId(record), createNote: true, title: record.title }, 60000);
            await refreshFromSidecar();
            return resolveVaultRecord(linked.note_id);
        }
        const columns = columnsOf(vaultData);
        await getClient().request("task.save", {
            vaultId: activeVaultId, create: true, title: record.taskTitle || record.title || "Untitled task",
            projectId: record.projectId ?? null, noteId: record.noteId || record.id,
            status: columns[0].id, fields: {},
        }, 60000);
        await refreshFromSidecar();
        return resolveVaultRecord(record.id);
    
        })();
    }

    function moveTask(id, columnId, options = {}) {
                return (async () => {
        const record = resolveVaultRecord(id);
        if (!record || !record.isTask) throw new Error("Not a task. Set is_task first.");
        const columns = columnsOf(vaultData);
        if (!columns.some((column) => column.id === columnId)) throw new Error("Unknown column: " + columnId);
        const taskId = vaultTaskId(record);
        const projectKey = record.projectId ?? null;
        const lane = vaultData.notes
            .filter((item) => item.isTask && item.id !== record.id && (item.projectId ?? null) === projectKey && item.status === columnId)
            .sort((a, b) => (a.order || 0) - (b.order || 0));
        let at;
        if (options.anchorId !== undefined) {
            const anchor = lane.findIndex((item) => item.id === options.anchorId);
            at = anchor < 0 ? lane.length : anchor + (options.after ? 1 : 0);
        } else {
            if (options.position !== undefined && (!Number.isSafeInteger(options.position) || options.position < 0)) throw new Error("Invalid position.");
            at = options.position === undefined ? lane.length : Math.min(options.position, lane.length);
        }
        const prev = at > 0 ? Number(lane[at - 1].order ?? 0) : null;
        const next = at < lane.length ? Number(lane[at].order ?? 0) : null;
        let order;
        if (prev === null && next === null) order = 1;
        else if (prev === null) order = next - 1;
        else if (next === null) order = prev + 1;
        else if (next > prev) order = (prev + next) / 2;
        else {
            let cursor = 1;
            for (let i = 0; i <= lane.length; i++) {
                if (i === at) { order = cursor++; continue; }
                const item = lane[i < at ? i : i - 1];
                await getClient().request("task.save", { vaultId: activeVaultId, id: vaultTaskId(item), order: cursor++ }, 60000);
            }
        }
        await getClient().request("task.save", { vaultId: activeVaultId, id: taskId, status: columnId, order }, 60000);
        await refreshFromSidecar();
        return { task_id: taskId, note_id: record.noteId || null, column_id: columnId, position: at, order, record: resolveVaultRecord(record.id) };
    
        })();
    }

    function linkTask(taskId, noteId, options = {}) {
                return (async () => {
        const record = resolveVaultRecord(taskId);
        if (!record || !record.isTask) throw new Error("Unknown task: " + taskId);
        const result = await getClient().request("task.link", {
            vaultId: activeVaultId, taskId: vaultTaskId(record),
            noteId: options.unlink ? null : noteId, unlink: options.unlink === true,
            createNote: options.createNote === true, title: options.title, body: options.body,
        }, 60000);
        await refreshFromSidecar();
        return result;
    
        })();
    }

    function unlinkTask(taskId) {
        return linkTask(taskId, null, { unlink: true });
    }

    function createNoteForTask(taskId, options = {}) {
        return linkTask(taskId, options.noteId || null, { createNote: !options.noteId, title: options.title, body: options.body });
    }

    // ---------- Sources ----------

    function createSource(source = {}) {
                return (async () => {
        const projectId = source.project !== undefined ? await projectIdFromPath(source.project) : undefined;
        const folderId = source.folderId === "" ? null : (source.folderId || null);
        const result = await getClient().request("source.save", {
            vaultId: activeVaultId, source: {
                id: source.id, title: source.title || source.value, kind: source.kind, value: source.value,
                projectId, folderId: source.folderId === undefined ? undefined : folderId,
                description: source.description, createdAt: source.createdAt,
            },
        }, 30000);
        await refreshFromSidecar();
        return result;
    
        })();
    }

    function updateSource(id, patch = {}) {
                return (async () => {
        const payload = { vaultId: activeVaultId, source: { id } };
        if (patch.title !== undefined) payload.source.title = patch.title;
        if (patch.description !== undefined) payload.source.description = patch.description;
        if (patch.indexChunks !== undefined) {
            const source = vaultData.sources.find((item) => item.id === id);
            if (!source) throw new Error("Unknown source: " + id);
            payload.source.indexChunks = patch.indexChunks;
            payload.source.expectedValue = source.value;
            payload.source.expectedIndexedAt = source.indexedAt || 0;
        }
        if (patch.value !== undefined) payload.source.value = patch.value;
        if (patch.kind !== undefined) payload.source.kind = patch.kind;
        if (patch.folderId !== undefined) payload.source.folderId = patch.folderId || null;
        if (patch.project !== undefined) payload.source.projectId = await projectIdFromPath(patch.project);
        const result = await getClient().request("source.save", payload, 30000);
        await refreshFromSidecar();
        return result;
    
        })();
    }

    async function setSourceIndex(source, chunks) {
        const current = notesFacade.Get().sources.find((item) => item.id === source.id);
        if (!current || current.value !== source.value || current.indexedAt !== source.indexedAt) {
            throw new Error("Источник или его индекс изменился. Повторите операцию.");
        }
        const existing = current.indexChunks || [];
        if (chunks.length !== existing.length || chunks.some((text, i) => text !== existing[i])) {
            await updateSource(source.id, { indexChunks: chunks, indexedAt: Math.max(Date.now(), (current.indexedAt || 0) + 1) });
        }
    }

    function removeSource(id) {
                return (async () => {
        const result = await getClient().request("source.remove", { vaultId: activeVaultId, id }, 30000);
        await refreshFromSidecar();
        return result;
    
        })();
    }

    // ---------- Folders ----------

    function createFolder(kind, title, parentId = null) {
        kind = kind === "source" ? "source" : "note";
        title = String(title || "").trim();
        if (!title) throw new Error("Title is required.");
                return (async () => {
        const result = await getClient().request("folder.save", { vaultId: activeVaultId, kind, title, parentId: parentId || null }, 30000);
        await refreshFromSidecar();
        return { ...result, id: result.folder_id, parentId: result.parent_id ?? result.parentId ?? null };
    
        })();
    }

    function updateFolder(kind, folderId, patch = {}) {
        kind = kind === "source" ? "source" : "note";
                return (async () => {
        const payload = { vaultId: activeVaultId, kind, folderId };
        if (patch.title !== undefined) payload.title = patch.title;
        if (patch.parentId !== undefined) payload.parentId = patch.parentId || null;
        const result = await getClient().request("folder.save", payload, 30000);
        await refreshFromSidecar();
        return result;
    
        })();
    }

    function removeFolder(kind, folderId) {
        kind = kind === "source" ? "source" : "note";
                return (async () => {
        const result = await getClient().request("folder.remove", { vaultId: activeVaultId, kind, folderId }, 30000);
        await refreshFromSidecar();
        return result;
    
        })();
    }

    // ---------- Board settings / graph / projects ----------

    function setBoard(patch = {}) {
        return (async () => {
        const result = await getClient().request("board.save", { vaultId: activeVaultId, board: patch }, 30000);
        await refreshFromSidecar();
        return result;
    
        })();
    }

    function saveCanvas(key, revision, items) {
        return setBoard({ canvas: { key, revision, items } }).then((result) => {
            if (result.board?.canvases?.[key]?.revision !== revision + 1) {
                throw new Error("Холст не сохранён. Перезапустите Rune для обновления хранилища.");
            }
        });
    }

    function setColumns(columns) {
        return setBoard({ columns });
    }

    function setFields(fields) {
        return setBoard({ fields });
    }

    function setHidden(key, hidden) {
        return (async () => {
        const current = Array.isArray(vaultData.hidden) ? vaultData.hidden : [];
        const nextHidden = hidden ? [...new Set([...current, key])] : current.filter((item) => item !== key);
        await setBoard({ hidden: nextHidden });
        return nextHidden;
    
        })();
    }

    function setGraphGroups(groups) {
        return (async () => {
        const result = await getClient().request("graph.save", { vaultId: activeVaultId, groups }, 30000);
        await refreshFromSidecar();
        return result.graphGroups || groups;
    
        })();
    }

    function addProject(directory) {
        const norm = normProject(directory);
        if (!norm) return null;
        return (async () => {
        await ensureProject(norm);
        await refreshFromSidecar();
        return norm;
    
        })();
    }

    function cleanupProjects() {}

    async function rescan() {
                const result = await getClient().request("storage.changes", { vaultId: activeVaultId, rescan: true, since: lastRevision }, 60000);
        if (result.reset) applySnapshot(result.snapshot, result.meta || result.snapshot?.meta);
        else applyDelta(result.changes);
        lastRevision = result.revision ?? lastRevision;
        updateVaultMeta(result.meta);
        fire();
        return result;
    }

    function attachEmbeddings(value) {
        embeddings = value || null;
    }

    async function defaults() {
        return getClient().request("storage.defaults", {}, 15000);
    }

    async function saveDraft(draft = {}) {
        if (!activeVaultId) return null;
        return getClient().request("draft.save", { vaultId: activeVaultId, ...draft }, 10000);
    }

    async function listDrafts() {
        if (!activeVaultId) return [];
        const result = await getClient().request("draft.list", { vaultId: activeVaultId }, 10000);
        return result && Array.isArray(result.drafts) ? result.drafts : [];
    }

    async function clearDraft(noteId) {
        if (!activeVaultId) return null;
        return getClient().request("draft.clear", { vaultId: activeVaultId, noteId }, 10000);
    }

    function statusInfo() {
        return { ...statusState, mode, vaultId: activeVaultId || settings.vaultId || null, settings, paths: statusState.paths || settings };
    }

    function purgeNote(id) {
        return removeNote(id, { kind: "note" });
    }

    return {
        notes: notesFacade,
        settingsStore,
        get: () => notesFacade.Get(),
        isVault: () => true,
        mode: () => mode,
        settings: () => settings,
        status: statusInfo,
        statusInfo,
        subscribe,
        fire,
        attachEmbeddings,
        start,
        ready,
        checkStorage,
        defaults,
        saveDraft,
        listDrafts,
        clearDraft,
        applyStorage,
        setOpenRouterDiagnostics,
        bindProjects,
        ensureProject,
        rescan,
        randomId,
        createNote,
        createTask,
        updateNote,
        renameNote,
        appendNote,
        removeNote,
        restoreTrash,
        markRead,
        markChunksRead,
        recentChunks,
        markHighlight,
        saveTask,
        saveTaskFields,
        setTaskOnBoard,
        setTaskField,
        moveTask,
        linkTask,
        unlinkTask,
        createNoteForTask,
        createSource,
        updateSource,
        setSourceIndex,
        removeSource,
        createFolder,
        updateFolder,
        removeFolder,
        setBoard,
        saveCanvas,
        setColumns,
        setFields,
        setHidden,
        setGraphGroups,
        addProject,
        cleanupProjects,
        deleteNote: removeNote,
        purgeNote,
        trashTask: (taskId) => removeNote(taskId, { kind: "task", taskOnly: true }),
        updateSourceFields: updateSource,
    };
}

module.exports = { createNotesStorage, normalizeSettings, initialStorageSettings, readTtl };
