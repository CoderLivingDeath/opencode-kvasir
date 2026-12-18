const { columnsOf, fieldsOf, hasNote, taskFields, noteColumn, nextOrder, matchesProject, normProject, notePreview, noteTemplate, nextTimestamp } = require("./model");
const { createNotesEmbeddings } = require("./embeddings");
const { createNotesStorage } = require("./storage");

const { screenshot } = require("./screenshot");

const string = { type: "string" };
const scope = {
    type: "string",
    enum: ["all", "global", "project"],
    description: "all (default): global notes plus the calling session's project. global: shared notes only. project: one project folder, from project_directory or the calling session's folder.",
};
const project = {
    type: "string",
    description: "Absolute project folder, not a Vault subfolder. Defaults to the session directory. For global reads set scope=global and omit this field.",
};
const writeScope = {
    ...scope,
    description: "Use project for the session folder or global for a shared item. Omit project_directory for global. On update omit both to keep the current scope.",
};
const recordId = { type: "string", description: "Use the item's id from list, or its note_id or task_id. Never a title or file path." };
const sourceId = { type: "string", description: "Registered source id from sources or add_source, not the path or URL." };
const sourceKind = {
    type: "string",
    enum: ["url", "path"],
    description: "url for a web address, path for a file or folder on disk. Guessed from value when omitted.",
};
const folderKind = {
    type: "string",
    enum: ["note", "source"],
    description: "note (default) for note folders, source for source folders.",
};
const folderId = {
    type: "string",
    description: "Use an id from folders of the matching kind. Empty string selects the root; omit on update to keep the folder.",
};
const fieldType = {
    type: "string",
    enum: ["text", "select", "bool", "date", "daterange"],
};

const { canvasDefinitions, canvasTool } = require("./canvas-tools");

const definitions = {
    ...canvasDefinitions,
    screenshot: ["Capture the open OpenCode Rune window on Windows as a local PNG. Includes visible chats and panels. Returns path, width and height. Read the returned file to inspect the UI.", {}],
    list: ["Find Markdown notes by case-insensitive substring in title or body. For Board tasks pass is_task=true. Returns summaries; use id as note_id in kvasir_get. For concepts use kvasir_semantic_search.", {
        scope, project_directory: project, query: string,
        is_task: { type: "boolean", description: "Omit for all Markdown notes including linked tasks; true for all Board tasks including standalone cards; false for notes without a task." },
    }, []],
    get: ["Read a note or Board card by id from kvasir_list. Returns body, linked sources, task fields and updated_at. Read before editing; marks the item as read.", { note_id: recordId }, ["note_id"]],
    create: ["Create one Markdown note in the current project by default. For a Board card use is_task=true; add is_note=true for a linked note. Use scope=global for a shared item. Check kvasir_list before creating duplicates.", {
        title: { type: "string", minLength: 1 }, body: { type: "string", description: "Markdown text or task description. Omit for an empty body." },
        scope: writeScope, project_directory: project, folder_id: folderId,
        is_task: { type: "boolean", description: "Create a Board task instead of a note." },
        is_note: { type: "boolean", description: "Also show a task in Notes." },
    }, ["title"]],
    update: ["Edit only supplied fields. Read kvasir_get first and pass its updated_at as expected_updated_at. body and source_ids replace the entire previous values. Use kvasir_append for an addition, kvasir_move for Board status.", {
        note_id: recordId, title: { type: "string", minLength: 1 }, body: { type: "string", description: "Complete replacement Markdown. Omit to keep existing text." }, project_directory: { ...project, description: "Move to this absolute project folder. Empty string moves to Global. Omit to keep the current project." },
        folder_id: folderId, source_ids: { type: "array", items: string, description: "Complete list of source ids for a Markdown note. Include existing ids to keep them; [] detaches all." },
        is_task: { type: "boolean", description: "Add to or remove from Board." },
        is_note: { type: "boolean", description: "Also show a task in Notes." },
        expected_updated_at: { type: "number", description: "Copy updated_at from get. On conflict read again and merge edits." },
    }, ["note_id"]],
    append: ["Add Markdown at the end of a note or card description. Pass only the new text. Not idempotent: check kvasir_get before retrying.", {
        note_id: recordId, text: { type: "string", minLength: 1 },
    }, ["note_id", "text"]],
    move: ["Move an existing Board task to a column id from kvasir_columns. Position starts at 0; omit to append. To move a note between folders use kvasir_update.", {
        note_id: recordId, column_id: string, position: { type: "integer", minimum: 0 },
    }, ["note_id", "column_id"]],
    remove: ["Trash the Markdown note; a linked Board card survives unlinked. For a card without a note, removes the card. Check is_note and is_task with kvasir_get first.", { note_id: recordId }, ["note_id"]],
    sources: ["Find registered sources by substring in title, address or description. Returns metadata, not content. Use id as source_id in kvasir_read_source.", {
        scope, project_directory: project, query: string,
    }, []],
    read_source: ["Read the current file, directory listing or URL of a registered source. Continue with next_offset until null. For stored search passages use kvasir_source_index_get.", {
        offset: { type: "integer", minimum: 0, description: "Character offset. Continue from next_offset when truncated." },
        source_id: sourceId, max_chars: { type: "integer", minimum: 100, maximum: 20000, default: 20000 },
    }, ["source_id"]],
    source_index: ["Index curated passages from one source. Check kvasir_source_index_get first: the default replaces all passages. append=true merges unique chunks. Limit: 100 chunks per source, 1800 characters each.", {
        source_id: sourceId, chunks: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", minLength: 1, maxLength: 1800 } },
        append: { type: "boolean" },
    }, ["source_id", "chunks"]],
    source_index_get: ["Inspect saved search passages, not the live source. Returns total, chunks and next_offset. Use before replacing or extending the source index.", {
        source_id: sourceId, offset: { type: "integer", minimum: 0 },
    }, ["source_id"]],
    source_index_clear: ["Clear only this source’s indexed passages. Keeps its registration, description and original content. Does not rebuild the Vault index.", {
        source_id: sourceId,
    }, ["source_id"]],
    add_source: ["Register a file, folder or URL. This does not attach it to a note or index its contents. Use kvasir_update with source_ids to attach, kvasir_source_index to index.", {
        title: string, description: string, kind: sourceKind, value: { type: "string", minLength: 1 }, scope: writeScope, project_directory: project, folder_id: folderId,
    }, ["value"]],
    remove_source: ["Unregister a source and detach it from notes. Does not delete the original file or change note text.", { source_id: sourceId }, ["source_id"]],
    source_update: ["Edit source metadata or location. Changing the source address clears its saved passages. Omit unchanged fields.", {
        source_id: sourceId, title: string, description: string, kind: sourceKind, value: { type: "string", minLength: 1 },
        scope: writeScope, project_directory: project, folder_id: folderId,
    }, ["source_id"]],
    folders: ["List the Vault folder tree as id, title and parent_id. Use kind=note for Markdown or kind=source for sources. Do not mix their ids.", { kind: folderKind }, []],
    folder_create: ["Create a folder under a parent_id from kvasir_folders of the same kind. Return folder_id for subsequent writes.", {
        kind: folderKind, title: { type: "string", minLength: 1 }, parent_id: string,
    }, ["title"]],
    folder_update: ["Rename or move a folder. Global, Projects and project roots are protected. Use the returned folder_id after a move.", {
        kind: folderKind, folder_id: string, title: { type: "string", minLength: 1 }, parent_id: string,
    }, ["folder_id"]],
    folder_remove: ["Remove a folder, moving its contents to the parent. Global, Projects and project roots are protected.", {
        kind: folderKind, folder_id: string,
    }, ["folder_id"]],
    columns: ["Read Board column ids, titles and order. Match task status to id, not title. To list cards use kvasir_list with is_task=true.", {}, []],
    column_create: ["Add a shared Board column at the end. Use kvasir_move to place tasks in it.", {
        title: { type: "string", minLength: 1 }, color: string,
    }, ["title"]],
    column_update: ["Change the Board column title, color or zero-based position. Does not move individual tasks.", {
        column_id: string, title: { type: "string", minLength: 1 }, color: string, position: { type: "integer", minimum: 0 },
    }, ["column_id"]],
    column_remove: ["Remove a Board column. For a nonempty column supply another column id as move_to. Cannot remove the last column.", {
        column_id: string, move_to: string,
    }, ["column_id"]],
    fields: ["List Board field definitions, keys, types and allowed options. Use key as field_key in kvasir_set_property. For one card’s values use kvasir_get.", {}, []],
    field_create: ["Create a custom task field. The key defaults to the lowercased label; type defaults to text.", {
        label: { type: "string", minLength: 1 }, key: string, type: fieldType,
        options: { type: "array", items: string }, show: { type: "boolean" }, colors: { type: "object", additionalProperties: string },
    }, ["label"]],
    field_update: ["Change a Board field definition across tasks. To edit a value on one task use kvasir_set_property.", {
        field_key: string, label: { type: "string", minLength: 1 }, type: fieldType,
        options: { type: "array", items: string }, show: { type: "boolean" }, colors: { type: "object", additionalProperties: string },
    }, ["field_key"]],
    field_remove: ["Remove a field definition from the Board, not a value on a single card.", { field_key: string }, ["field_key"]],
    set_property: ["Set one field on an existing Board task. Use field_key from kvasir_fields and a string value. For column status use kvasir_move. Not for Markdown frontmatter.", {
        note_id: recordId, field_key: string, value: string,
    }, ["note_id", "field_key", "value"]],
    semantic_search: ["Search by meaning across indexed notes, tasks and source passages. Returns ranked chunks; follow note_id with kvasir_get or source_id with kvasir_read_source. If partial=true check kvasir_index_status. For exact substrings use kvasir_list.", {
        query: { type: "string", minLength: 1 }, k: { type: "integer", minimum: 1, maximum: 20, default: 6 },
        scope, project_directory: project, folder_id: string, is_task: { type: "boolean" },
    }, ["query"]],
    index_status: ["Inspect local DB health without changing it: indexing, indexError, counts, model and per-scope databases. rows counts chunks, not unique notes. Check before reindexing. Pass scope project or global to inspect one database.", {
        scope, project_directory: project,
    }, []],
    reindex: ["Start a full background rebuild of the local search index across all scopes. Not a search or a source fetch. If already indexing, check kvasir_index_status instead of restarting.", {}, []],
};

function registerKvasirTools(ctx, stores) {
    const { System, Workspace, Http } = ctx.services;
    const { toolsEnabled } = stores;
    const storage = stores.storage || createNotesStorage(ctx, stores);
    const notes = storage.notes;
    const embeddings = stores.embeddings || createNotesEmbeddings(ctx, notes);
    const ownedStorage = !stores.storage;
    if (ownedStorage) storage.attachEmbeddings(embeddings);
    if (ctx.Disposing) ctx.Disposing.Connect(() => { embeddings.dispose(); if (!ownedStorage) { /* shared disposal handled by plugin */ } });

    function scopeOf(args, context) {
        if (args.scope === "global") return { global: true, directory: null };
        const requested = normProject(args.project_directory) || normProject(context.directory);
        const directory = (notes.Get().projects || []).find(path => matchesProject(path, requested)) || requested;
        if (args.scope === "project") {
            if (!directory) throw new Error("No project folder: pass project_directory.");
            return { global: false, directory };
        }
        return { global: true, directory };
    }

    function visible(item, value) {
        if (!item.project) return value.global;
        return !!value.directory && item.project === value.directory;
    }

    function projectFor(args, context) {
        if (args.project_directory !== undefined) return normProject(args.project_directory);
        if (args.scope === "global") return null;
        return normProject(context.directory);
    }

    const folderKey = (kind) => (kind === "source" ? "sourceFolders" : "folders");
    const foldersIn = (data, kind) => (Array.isArray(data[folderKey(kind)]) ? data[folderKey(kind)] : []);

    function checkedFolder(data, kind, id) {
        if (id === undefined) return undefined;
        const value = String(id || "").trim();
        if (!value) return null;
        if (!foldersIn(data, kind).some((folder) => folder.id === value)) throw new Error("Unknown folder: " + value);
        return value;
    }

    function flashInteraction(ids) {
        try {
            if (!storage || typeof storage.markHighlight !== "function") return;
            const list = Array.isArray(ids) ? ids : [ids];
            const pending = storage.markHighlight(list.filter(Boolean));
            if (pending && typeof pending.catch === "function") pending.catch(() => {});
        } catch {}
    }

    function readInteraction(rows) {
        try {
            if (!rows?.length) return;
            const pending = storage.markChunksRead(rows);
            if (pending && typeof pending.catch === "function") pending.catch(() => {});
        } catch {}
    }

    function summary(note) {
        const result = {
            id: note.id, title: note.title, scope: note.project || "global",
            preview: notePreview(note.body), source_ids: note.sourceIds || [], status: note.isTask ? note.status : null,
            folder_id: note.folderId || null, is_task: note.isTask === true, is_note: hasNote(note), updated_at: note.updatedAt || 0,
        };
        if (note.isVault) {
            result.note_id = note.isNote ? (note.noteId || note.id) : null;
            result.task_id = note.isTask ? (note.taskId || note.id) : null;
            if (note.taskTitle) result.task_title = note.taskTitle;
        }
        return result;
    }

    async function readPath(path, maxChars) {
        const result = await Workspace.ReadFileAsync(path, maxChars);
        if (result.text !== undefined) return result.text;
        const reason = result.error || "unavailable";
        const hint = /workspace|outside|escape|permission|denied/i.test(reason)
            ? " Agent file access is limited to the active workspace; saved passages are available via kvasir_source_index_get."
            : "";
        throw new Error("Could not read " + path + ": " + reason + hint);
    }

    async function readSource(args) {
        const data = storage.get();
        const source = (data.sources || []).find((item) => item.id === args.source_id);
        if (!source) throw new Error("Unknown source: " + args.source_id);
        const limit = Number.isInteger(args.max_chars) ? Math.max(100, Math.min(20000, args.max_chars)) : 20000;
        const offset = Number.isInteger(args.offset) && args.offset > 0 ? args.offset : 0;
        const budget = offset + limit + 1;
        let text;
        if (source.kind === "url") {
            const response = typeof Http.FetchLimitedAsync === "function"
                ? await Http.FetchLimitedAsync({ url: source.value, timeout: 20, maxChars: budget })
                : await Http.FetchAsync({ url: source.value, timeout: 20 });
            if (!response.ok) throw new Error("Could not fetch " + source.value + ": " + (response.error || "HTTP " + response.status));
            text = response.text;
        } else {
            text = await readPath(source.value, budget);
        }
        let start = offset;
        if (start > 0 && start < text.length && /[\uDC00-\uDFFF]/.test(text[start]) && /[\uD800-\uDBFF]/.test(text[start - 1])) start++;
        let end = Math.min(text.length, start + limit);
        if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end]) && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
        const content = text.slice(start, end);
        const hasMore = end < text.length;
        return {
            source_id: source.id, title: source.title, description: source.description || "", kind: source.kind, value: source.value, truncated: hasMore,
            content, next_offset: hasMore ? end : null,
        };
    }

    function formatGet(note, data) {
        const sources = (note.sourceIds || [])
            .map((id) => (data.sources || []).find((item) => item.id === id))
            .filter(Boolean)
            .map((source) => ({ id: source.id, title: source.title, description: source.description || "", kind: source.kind, value: source.value }));
        const result = {
            ...note, scope: note.project || "global", folder_id: note.folderId || null,
            is_task: note.isTask === true, is_note: hasNote(note), updated_at: note.updatedAt || 0, sources,
        };
        if (note.isVault) {
            result.note_id = note.isNote ? (note.noteId || note.id) : null;
            result.task_id = note.isTask ? (note.taskId || note.id) : null;
        }
        return result;
    }

    function formatUpdated(note, extra = {}) {
        const result = {
            ...note, scope: note.project || "global", folder_id: note.folderId || null,
            is_task: note.isTask === true, is_note: hasNote(note), updated_at: note.updatedAt || note.updatedAt === 0 ? note.updatedAt : note.updatedAt,
            ...extra,
        };
        if (note.isVault) {
            result.note_id = note.isNote ? (note.noteId || note.id) : null;
            result.task_id = note.isTask ? (note.taskId || note.id) : null;
        }
        return result;
    }

    async function sourceIndex(name, args) {
        const source = storage.get().sources.find((item) => item.id === args.source_id);
        if (!source) throw new Error("Unknown source: " + args.source_id);
        const existing = source.indexChunks || [];
        const info = { source_id: source.id, title: source.title, scope: source.project || "global" };
        if (name === "source_index_get") {
            const offset = args.offset || 0;
            const chunks = existing.slice(offset, offset + 10).map((text, i) => ({
                ...info, updated_at: source.indexedAt, chunk_index: offset + i, chunk_id: "source:" + source.id + ":" + (offset + i), text,
            }));
            if (chunks.length) readInteraction(chunks);
            return { ...info, chunks, total: existing.length, next_offset: offset + chunks.length < existing.length ? offset + chunks.length : null };
        }
        let chunks = [];
        if (name === "source_index") {
            if (!Array.isArray(args.chunks) || !args.chunks.length ||
                args.chunks.some((text) => typeof text !== "string" || !text.trim() || text.length > 1800)) {
                throw new Error("Provide non-empty chunks of up to 1800 characters each.");
            }
            chunks = [...new Set([...(args.append ? existing : []), ...args.chunks.map((text) => text.trim())])];
            if (chunks.length > 100) throw new Error("A source can have at most 100 manual chunks.");
        }
        await storage.setSourceIndex(source, chunks);
        return { ...info, total: chunks.length };
    }

    async function call(name, args, context) {
        if (!toolsEnabled.Get()) throw new Error("Kvasir agent tools are disabled in Rune settings.");
        const report = (result, error) => {
            // A UI failure must not turn a completed write into a failed tool call.
            try { stores.onTool?.(name, result, error); } catch {}
            return result;
        };
        const fail = (error) => { report(null, error); throw error; };
        let result;
        try {
            if (name !== "screenshot") await stores.ensureStorage?.();
            if (name !== "screenshot" && name !== "index_status") await storage.ready();
            if (name === "screenshot") {
                result = screenshot(ctx);
            } else if (name.startsWith("canvas_")) {
                result = canvasTool(storage, name, args, args.scope === "global" ? null : projectFor(args, context));
            } else if (name === "source_index" || name === "source_index_get" || name === "source_index_clear") {
                result = sourceIndex(name, args);
            } else {
                result = callVault(name, args, context);
            }
        } catch (error) {
            return fail(error);
        }
        return result && typeof result.then === "function"
            ? result.then(report, fail) : report(result);
    }

    async function callVault(name, args, context) {
        const data = storage.get();

        if (name === "list" || name === "sources") {
            const value = scopeOf(args, context);
            const query = String(args.query || "").trim().toLowerCase();
            if (name === "list") {
                const list = (data.notes || []).filter((note) => !note.deletedAt && visible(note, value))
                    .filter((note) => args.is_task === undefined ? hasNote(note) : !!note.isTask === args.is_task)
                    .filter((note) => !query || (note.title + " " + (note.body || "") + " " + (note.taskTitle || "")).toLowerCase().includes(query))
                    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
                    .map(summary);
                return { scope: value.directory || "global", notes: list };
            }
            const list = (data.sources || []).filter((source) => visible(source, value))
                .filter((source) => !query || (source.title + " " + source.value + " " + (source.description || "")).toLowerCase().includes(query))
                .map((source) => ({
                    id: source.id, title: source.title, description: source.description || "", kind: source.kind, value: source.value,
                    scope: source.project || "global", folder_id: source.folderId || null,
                }));
            return { scope: value.directory || "global", sources: list };
        }

        if (name === "create") {
            const title = String(args.title || "").trim();
            if (!title) throw new Error("Title is required.");
            const isTask = args.is_task === true;
            const result = await storage.createNote({
                title, body: typeof args.body === "string" ? args.body : "",
                project: projectFor(args, context), folderId: checkedFolder(data, "note", args.folder_id) ?? null,
                sourceIds: [], isTask, isNote: args.is_note === true, status: undefined,
            });
            flashInteraction(result.note_id || result.task_id);
            return {
                note_id: result.is_task ? (result.note_id || result.task_id) : result.note_id,
                task_id: isTask ? (result.task_id || result.note_id) : undefined,
                title: result.title, scope: result.scope || (result.project || "global"),
                folder_id: result.folder_id, is_task: result.is_task, is_note: result.is_note,
            };
        }

        if (name === "add_source") {
            const value = String(args.value || "").trim();
            if (!value) throw new Error("Source value is required.");
            const kind = args.kind === "url" || args.kind === "path" ? args.kind : /^https?:\/\//i.test(value) ? "url" : "path";
            const result = await storage.createSource({
                title: String(args.title || "").trim() || value, kind, value, description: args.description,
                project: projectFor(args, context), folderId: checkedFolder(data, "source", args.folder_id) ?? null,
            });
            return {
                source_id: result.source_id, title: result.title, description: result.description || "", kind: result.kind, value: result.value,
                scope: result.project || result.scope || "global", folder_id: result.folder_id || null,
            };
        }

        if (name === "read_source") return readSource(args);

        if (name === "remove_source") {
            const source = (data.sources || []).find((item) => item.id === args.source_id);
            if (!source) throw new Error("Unknown source: " + args.source_id);
            const result = await storage.removeSource(source.id);
            return { source_id: result.source_id || source.id, removed: true };
        }

        if (name === "semantic_search") {
            const query = String(args.query || "").trim();
            if (!query) throw new Error("Query is required.");
            const visibleScope = scopeOf(args, context);
            const keys = visibleScope.global
                ? (visibleScope.directory ? ["global", visibleScope.directory] : ["global"])
                : [visibleScope.directory];
            const params = { query, k: args.k, scope_keys: keys };
            if (args.folder_id !== undefined) params.folder_id = String(args.folder_id);
            if (args.is_task !== undefined) params.is_task = !!args.is_task;
            const result = await embeddings.search(params);
            readInteraction(result.results);
            return { ...result, scope: visibleScope.directory || "global" };
        }

        if (name === "index_status") {
            const { global, directory } = scopeOf(args, context);
            if (args.scope === "all" || args.scope === undefined) return embeddings.status();
            return embeddings.status({ scope_key: global ? "global" : directory });
        }
        if (name === "reindex") return embeddings.startReindex();

        if (name === "source_update") {
            const source = (data.sources || []).find((item) => item.id === args.source_id);
            if (!source) throw new Error("Unknown source: " + args.source_id);
            const patch = {};
            if (args.title !== undefined) {
                if (typeof args.title !== "string" || !args.title.trim()) throw new Error("Invalid title.");
                patch.title = args.title.trim();
            }
            if (args.description !== undefined) patch.description = args.description;
            if (args.value !== undefined) {
                if (typeof args.value !== "string" || !args.value.trim()) throw new Error("Invalid value.");
                patch.value = args.value.trim();
            }
            if (args.kind !== undefined) {
                if (args.kind !== "url" && args.kind !== "path") throw new Error("Invalid kind.");
                patch.kind = args.kind;
            }
            if (args.project_directory !== undefined || args.scope !== undefined) patch.project = projectFor(args, context);
            if (args.folder_id !== undefined) patch.folderId = checkedFolder(data, "source", args.folder_id);
            const result = Object.keys(patch).length ? await storage.updateSource(source.id, patch) : source;
            return {
                source_id: result.source_id || result.id, title: result.title, description: result.description || "", kind: result.kind, value: result.value,
                scope: result.project || result.scope || "global", folder_id: result.folder_id || null,
            };
        }

        if (name === "folders") {
            const kind = args.kind === "source" ? "source" : "note";
            return {
                kind,
                folders: foldersIn(data, kind).map((folder) => ({
                    id: folder.id, title: folder.title, parent_id: folder.parentId || null,
                })),
            };
        }

        if (name === "folder_create") {
            const kind = args.kind === "source" ? "source" : "note";
            const result = await storage.createFolder(kind, args.title, String(args.parent_id || "").trim() || null);
            return { folder_id: result.folder_id || result.id, title: result.title, parent_id: result.parent_id || result.parentId || null, kind };
        }

        if (name === "folder_update") {
            const kind = args.kind === "source" ? "source" : "note";
            const patch = {};
            if (args.title !== undefined) {
                if (typeof args.title !== "string" || !args.title.trim()) throw new Error("Invalid title.");
                patch.title = args.title.trim();
            }
            if (args.parent_id !== undefined) patch.parentId = String(args.parent_id || "").trim() || null;
            const result = await storage.updateFolder(kind, args.folder_id, patch);
            return { folder_id: result.folder_id || result.id, title: result.title, parent_id: result.parent_id || result.parentId || null, kind };
        }

        if (name === "folder_remove") {
            const kind = args.kind === "source" ? "source" : "note";
            const result = await storage.removeFolder(kind, args.folder_id);
            return { folder_id: result.folder_id || args.folder_id, kind, removed: true, parent_id: result.parent_id ?? null };
        }

        if (name === "columns") {
            return { columns: columnsOf(data).map((column) => ({ id: column.id, title: column.title, color: column.color })) };
        }

        if (name === "column_create") {
            const title = String(args.title || "").trim();
            if (!title) throw new Error("Title is required.");
            const columns = columnsOf(data);
            const column = { id: storage.randomId(), title, color: args.color === undefined ? "text-weak" : String(args.color || "").trim() || "text-weak" };
            await storage.setColumns([...columns, column]);
            return { column_id: column.id, title: column.title, color: column.color, position: columns.length };
        }

        if (name === "column_update") {
            const columns = columnsOf(data);
            const index = columns.findIndex((column) => column.id === args.column_id);
            if (index < 0) throw new Error("Unknown column: " + args.column_id);
            const patch = {};
            if (args.title !== undefined) {
                if (typeof args.title !== "string" || !args.title.trim()) throw new Error("Invalid title.");
                patch.title = args.title.trim();
            }
            if (args.color !== undefined) patch.color = String(args.color || "").trim() || "text-weak";
            let next = columns.map((column) => column.id === args.column_id ? { ...column, ...patch } : column);
            if (args.position !== undefined) {
                if (!Number.isSafeInteger(args.position) || args.position < 0 || args.position >= next.length) throw new Error("Invalid position.");
                const moved = next[index];
                next = next.filter((column) => column.id !== moved.id);
                next.splice(args.position, 0, moved);
            }
            await storage.setColumns(next);
            const updated = next.find((column) => column.id === args.column_id);
            return { column_id: updated.id, title: updated.title, color: updated.color, position: next.findIndex((column) => column.id === updated.id) };
        }

        if (name === "column_remove") {
            const columns = columnsOf(data);
            if (columns.length <= 1) throw new Error("The last column cannot be removed.");
            const column = columns.find((item) => item.id === args.column_id);
            if (!column) throw new Error("Unknown column: " + args.column_id);
            const affected = (data.notes || []).filter((note) => note.isTask && noteColumn(note, columns) === column.id);
            const moveTo = String(args.move_to || "").trim() || null;
            if (affected.length && !moveTo) throw new Error("Column has tasks; pass move_to.");
            if (moveTo) {
                if (moveTo === column.id) throw new Error("move_to must be another column.");
                if (!columns.some((item) => item.id === moveTo)) throw new Error("Unknown column: " + moveTo);
            }
            const rest = columns.filter((item) => item.id !== column.id);
            if (affected.length && !rest.length) throw new Error("The last column cannot be removed.");
            let order = moveTo ? nextOrder(data.notes, moveTo) : 0;
            await storage.setColumns(rest);
            for (const note of affected) {
                await storage.saveTask(note.id, { status: moveTo, order: order++ });
            }
            return { column_id: column.id, removed: true, moved: affected.length, move_to: moveTo };
        }

        if (name === "fields") return { fields: fieldsOf(data) };

        if (name === "field_create") {
            const label = String(args.label || "").trim();
            if (!label) throw new Error("Label is required.");
            const key = String(args.key || label).trim().toLowerCase();
            const fields = fieldsOf(data);
            if (fields.some((field) => field.key === key)) throw new Error("Field already exists: " + key);
            const type = args.type || "text";
            if (!["text", "select", "bool", "date", "daterange"].includes(type)) throw new Error("Invalid field type.");
            const field = {
                key, label, type,
                options: Array.isArray(args.options) ? args.options.map((option) => String(option).trim()).filter(Boolean) : [],
                show: args.show !== false,
            };
            if (args.colors && typeof args.colors === "object") {
                field.colors = Object.fromEntries(Object.entries(args.colors).map(([key, color]) => [key, String(color)]));
            }
            await storage.setFields([...fields, field]);
            return field;
        }

        if (name === "field_update") {
            const fields = fieldsOf(data);
            const field = fields.find((item) => item.key === args.field_key);
            if (!field) throw new Error("Unknown field: " + args.field_key);
            const patch = {};
            if (args.label !== undefined) {
                if (typeof args.label !== "string" || !args.label.trim()) throw new Error("Invalid label.");
                patch.label = args.label.trim();
            }
            if (args.type !== undefined) {
                if (!["text", "select", "bool", "date", "daterange"].includes(args.type)) throw new Error("Invalid field type.");
                patch.type = args.type;
            }
            if (args.options !== undefined) {
                if (!Array.isArray(args.options)) throw new Error("Invalid options.");
                patch.options = args.options.map((option) => String(option).trim()).filter(Boolean);
            }
            if (args.show !== undefined) patch.show = !!args.show;
            if (args.colors !== undefined) {
                if (!args.colors || typeof args.colors !== "object" || Array.isArray(args.colors)) throw new Error("Invalid colors.");
                patch.colors = Object.fromEntries(Object.entries(args.colors).map(([key, color]) => [key, String(color)]));
            }
            const next = { ...field, ...patch };
            await storage.setFields(fields.map((item) => item.key === field.key ? next : item));
            return next;
        }

        if (name === "field_remove") {
            const fields = fieldsOf(data);
            const field = fields.find((item) => item.key === args.field_key);
            if (!field) throw new Error("Unknown field: " + args.field_key);
            await storage.setFields(fields.filter((item) => item.key !== field.key));
            return { field_key: field.key, removed: true };
        }

        const targetNote = (data.notes || []).find((item) => item.id === args.note_id || item.taskId === args.note_id || item.noteId === args.note_id);
        if (!targetNote) throw new Error("Unknown note: " + args.note_id);

        if (name === "set_property") {
            const field = fieldsOf(data).find((item) => item.key === args.field_key);
            if (!field) throw new Error("Unknown field: " + args.field_key);
            const value = args.value === undefined || args.value === null ? "" : String(args.value);
            const result = await storage.setTaskField(targetNote.id, field.key, value);
            flashInteraction(targetNote.id);
            return {
                note_id: targetNote.id, task_id: targetNote.taskId || null, field_key: field.key, value,
                updated_at: result?.updated_at ?? result?.updatedAt ?? Date.now(),
            };
        }

        if (name === "move") {
            if (!targetNote.isTask) throw new Error("Not a task. Set is_task first.");
            const result = await storage.moveTask(targetNote.id, args.column_id, { position: args.position });
            return { task_id: result.task_id || targetNote.taskId || targetNote.id, column_id: args.column_id, position: result.position };
        }

        if (name === "get") {
            await storage.markRead(targetNote.id);
            const fresh = storage.get();
            const current = (fresh.notes || []).find((item) => item.id === targetNote.id) || targetNote;
            return formatGet(current, fresh);
        }

        if (name === "remove") {
            const kind = targetNote.isTask && !targetNote.isNote ? "task" : "note";
            const result = await storage.removeNote(targetNote.id, { kind });
            return { note_id: targetNote.id, removed: true, kind: result.kind || kind, task_id: kind === "task" ? (targetNote.taskId || targetNote.id) : undefined };
        }

        if (name === "append") {
            const text = String(args.text || "");
            if (!text.trim()) throw new Error("Text is required.");
            const result = await storage.appendNote(targetNote.id, text);
            flashInteraction(targetNote.id);
            return { note_id: targetNote.id, updated_at: result.updated_at ?? result.updatedAt };
        }

        if (args.expected_updated_at !== undefined && args.expected_updated_at !== targetNote.updatedAt) {
            throw new Error("Note changed. Read it again before updating. Current updated_at: " + (targetNote.updatedAt || 0));
        }
        const patch = {};
        if (args.title !== undefined) {
            if (typeof args.title !== "string" || !args.title.trim()) throw new Error("Invalid title.");
            patch.title = args.title.trim();
        }
        if (args.body !== undefined) {
            if (typeof args.body !== "string") throw new Error("Invalid body.");
            patch.body = args.body;
        }
        if (args.project_directory !== undefined) patch.project = projectFor(args, context);
        if (args.folder_id !== undefined) patch.folderId = checkedFolder(data, "note", args.folder_id);
        if (args.source_ids !== undefined) {
            if (!Array.isArray(args.source_ids)) throw new Error("Invalid source_ids.");
            const ids = [...new Set(args.source_ids.map((id) => String(id)))];
            for (const id of ids) {
                if (!(data.sources || []).some((source) => source.id === id)) throw new Error("Unknown source: " + id);
            }
            patch.sourceIds = ids;
        }
        if (args.is_task !== undefined && args.is_task !== !!targetNote.isTask) {
            patch.isTask = !!args.is_task;
            if (args.is_task) patch.isNote = args.is_note === undefined ? true : !!args.is_note;
            else if (targetNote.isNote) patch.isNote = true;
        }
        if (args.is_note !== undefined && (patch.isTask ?? targetNote.isTask)) patch.isNote = !!args.is_note;
        if (!Object.keys(patch).length) return { ...summary(targetNote), updated_at: targetNote.updatedAt || 0 };
        const updated = await storage.updateNote(targetNote.id, patch, { expectedUpdatedAt: args.expected_updated_at });
        flashInteraction(updated && (updated.id || updated.note_id) || targetNote.id);
        return formatUpdated(updated);
    }

    let contributions = [];
    function registerTools() {
        if (!toolsEnabled.Get()) {
            for (const contribution of contributions) contribution.Withdraw();
            contributions = [];
            return;
        }
        if (contributions.length) return;
        contributions = Object.entries(definitions).map(([name, spec]) =>
            ctx.AddMcpTool({
                name: "kvasir_" + name,
                description: spec[0],
                inputSchema: { type: "object", properties: spec[1], required: spec[2] || [], additionalProperties: false },
                call: (args, context) => call(name, args, context),
            })
        );
    }
    toolsEnabled.Changed.Connect(registerTools);
    registerTools();
}

module.exports = { registerKvasirTools };
