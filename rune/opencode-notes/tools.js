const { columnsOf, fieldsOf, noteColumn, nextOrder, normProject, notePreview, noteTemplate, nextTimestamp, setNoteProp } = require("./model");
const { createNotesEmbeddings } = require("./embeddings");

const string = { type: "string" };
const scope = {
    type: "string",
    enum: ["all", "global", "project"],
    description: "all (default): global notes plus the calling session's project. global: shared notes only. project: one project folder, from project_directory or the calling session's folder.",
};
const project = {
    type: "string",
    description: "Absolute project folder. Omit to use the calling session's folder; pass an empty string for global.",
};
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
    description: "Folder id. Pass an empty string to move to the root.",
};
const fieldType = {
    type: "string",
    enum: ["text", "select", "bool", "date", "daterange"],
};


const definitions = {
    list: ["List notes in the user's Rune Notes panel. Returns summaries; use notes_get for the full Markdown body.", {
        scope, project_directory: project, query: string,
    }, []],
    get: ["Read one note's Markdown body and its attached sources. The Notes panel shows read nullproject.", { note_id: string }, ["note_id"]],
    create: ["Create a note. Defaults to the calling session's project; pass scope \"global\" or project_directory \"\" for a shared note.", {
        title: { type: "string", minLength: 1 }, body: { type: "string", description: "Markdown body. Omit to start from the task template (assignee, dates, priority, labels)." },
        scope, project_directory: project, folder_id: folderId,
        is_task: { type: "boolean", description: "Mark the note as a task on the board." },
    }, ["title"]],
    update: ["Replace supplied fields of a note. Send expected_updated_at from notes_get to avoid overwriting a newer edit. project_directory moves the note (an empty string makes it global).", {
        note_id: string, title: { type: "string", minLength: 1 }, body: string, project_directory: project,
        folder_id: folderId, source_ids: { type: "array", items: string, description: "Replace the attached sources with these source ids." },
        is_task: { type: "boolean", description: "Show the Task marker for this note." },
        expected_updated_at: { type: "number" },
    }, ["note_id"]],
    append: ["Append Markdown to a note, such as a work log entry, without rewriting its body.", {
        note_id: string, text: { type: "string", minLength: 1 },
    }, ["note_id", "text"]],
    move: ["Move a task to a column at a zero-based position. Omit position to append.", {
        note_id: string, column_id: string, position: { type: "integer", minimum: 0 },
    }, ["note_id", "column_id"]],
    remove: ["Remove a note.", { note_id: string }, ["note_id"]],
    sources: ["List the data sources the user registered for notes: web URLs and file or folder paths. Read one with notes_read_source.", {
        scope, project_directory: project, query: string,
    }, []],
    read_source: ["Read a source's text: fetches a URL, or reads a file or folder entry from disk.", {
        source_id: string, max_chars: { type: "integer", minimum: 100, maximum: 20000, default: 20000 },
    }, ["source_id"]],
    add_source: ["Register a data source for notes. Read a path with your file tools and a URL with your web tools.", {
        title: string, kind: sourceKind, value: { type: "string", minLength: 1 }, scope, project_directory: project, folder_id: folderId,
    }, ["value"]],
    remove_source: ["Unregister a data source. Notes that mentioned it keep their text.", { source_id: string }, ["source_id"]],
    source_update: ["Change a source's title, kind, value, scope or folder.", {
        source_id: string, title: string, kind: sourceKind, value: { type: "string", minLength: 1 },
        scope, project_directory: project, folder_id: folderId,
    }, ["source_id"]],
    folders: ["List note folders or source folders as a flat list with parent ids.", { kind: folderKind }, []],
    folder_create: ["Create a note folder or source folder, optionally inside a parent folder.", {
        kind: folderKind, title: { type: "string", minLength: 1 }, parent_id: string,
    }, ["title"]],
    folder_update: ["Rename or move a note folder or source folder. An empty parent_id moves it to the root.", {
        kind: folderKind, folder_id: string, title: { type: "string", minLength: 1 }, parent_id: string,
    }, ["folder_id"]],
    folder_remove: ["Delete a folder; its child folders follow its parent, and its notes or sources move to the parent folder.", {
        kind: folderKind, folder_id: string,
    }, ["folder_id"]],
    columns: ["List the Kanban columns.", {}, []],
    column_create: ["Create a Kanban column at the end.", {
        title: { type: "string", minLength: 1 }, color: string,
    }, ["title"]],
    column_update: ["Rename, recolor or reorder a Kanban column by zero-based position.", {
        column_id: string, title: { type: "string", minLength: 1 }, color: string, position: { type: "integer", minimum: 0 },
    }, ["column_id"]],
    column_remove: ["Delete a Kanban column. Pass move_to when it still has notes; they move to that column.", {
        column_id: string, move_to: string,
    }, ["column_id"]],
    fields: ["List task fields (built-in and custom).", {}, []],
    field_create: ["Create a custom task field. The key defaults to the lowercased label; type defaults to text.", {
        label: { type: "string", minLength: 1 }, key: string, type: fieldType,
        options: { type: "array", items: string }, show: { type: "boolean" }, colors: { type: "object", additionalProperties: string },
    }, ["label"]],
    field_update: ["Change a custom task field's label, type, options, visibility or value colors.", {
        field_key: string, label: { type: "string", minLength: 1 }, type: fieldType,
        options: { type: "array", items: string }, show: { type: "boolean" }, colors: { type: "object", additionalProperties: string },
    }, ["field_key"]],
    field_remove: ["Remove a custom task field.", { field_key: string }, ["field_key"]],
    set_property: ["Set one task property on a note by field key, keeping its Markdown body valid.", {
        note_id: string, field_key: string, value: string,
    }, ["note_id", "field_key", "value"]],
    semantic_search: ["Search notes by meaning using the local LanceDB embedding index. Returns matching note chunks with note_id, title, score and text.", {
        query: { type: "string", minLength: 1 }, k: { type: "integer", minimum: 1, maximum: 20, default: 6 },
        scope, project_directory: project, folder_id: string, is_task: { type: "boolean" },
    }, ["query"]],
    index_status: ["Show the local semantic index status: model, dimensions, rows, indexed notes.", {}, []],
    reindex: ["Rebuild the local semantic embedding index for all notes.", {}, []],
};

function registerNotesTools(ctx, stores) {
    const { System, Workspace, Http, Process } = ctx.services;
    const { notes, toolsEnabled } = stores;
    const embeddings = stores.embeddings || createNotesEmbeddings(ctx, notes);
    if (ctx.Disposing) ctx.Disposing.Connect(() => embeddings.dispose());

    function scopeOf(args, context) {
        if (args.scope === "global") return { global: true, directory: null };
        const directory = normProject(args.project_directory) || normProject(context.directory);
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

    function summary(note) {
        return {
            id: note.id, title: note.title, scope: note.project || "global",
            preview: notePreview(note.body), source_ids: note.sourceIds || [], status: note.status || null,
            folder_id: note.folderId || null, is_task: note.isTask === true, updated_at: note.updatedAt || 0,
        };
    }

    async function run(program, args, env) {
        try {
            return await Process.RunAsync({ program, args, env, timeout: 10 });
        } catch (error) {
            return { ok: false, error: error?.message };
        }
    }

    async function readPath(path) {
        const result = await Workspace.ReadFileAsync(path);
        if (result.text !== undefined) return result.text;
        // The host confines Workspace reads to the session workspace; a registered source may be anywhere.
        const cat = await run("cat", [path]);
        if (cat.ok) return cat.stdout;
        const powershell = await run("powershell", [
            "-NoProfile", "-NonInteractive", "-Command",
            "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " +
            "[IO.File]::ReadAllText($env:NOTES_READ_PATH,[System.Text.Encoding]::UTF8)",
        ], { NOTES_READ_PATH: path });
        if (powershell.ok) return powershell.stdout;
        throw new Error("Could not read " + path + ": " + (result.error || powershell.error || "unavailable"));
    }

    async function readSource(args) {
        const data = notes.Get();
        const source = data.sources.find((item) => item.id === args.source_id);
        if (!source) throw new Error("Unknown source: " + args.source_id);
        const limit = Number.isInteger(args.max_chars) ? Math.max(100, Math.min(20000, args.max_chars)) : 20000;
        let text;
        if (source.kind === "url") {
            const response = await Http.FetchAsync({ url: source.value, timeout: 20 });
            if (!response.ok) throw new Error("Could not fetch " + source.value + ": " + (response.error || "HTTP " + response.status));
            text = response.text;
        } else {
            text = await readPath(source.value);
        }
        const truncated = text.length > limit;
        return {
            source_id: source.id, title: source.title, kind: source.kind, value: source.value, truncated,
            content: truncated ? text.slice(0, limit) + "\n…" : text,
        };
    }

    function call(name, args, context) {
        if (!toolsEnabled.Get()) throw new Error("Notes agent tools are disabled in Rune settings.");
        const data = notes.Get();

        if (name === "list" || name === "sources") {
            const value = scopeOf(args, context);
            const query = String(args.query || "").trim().toLowerCase();
            if (name === "list") {
                const list = data.notes.filter((note) => !note.deletedAt && visible(note, value))
                    .filter((note) => !query || (note.title + " " + note.body).toLowerCase().includes(query))
                    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
                    .map(summary);
                return { scope: value.directory || "global", notes: list };
            }
            const list = data.sources.filter((source) => visible(source, value))
                .filter((source) => !query || (source.title + " " + source.value).toLowerCase().includes(query))
                .map((source) => ({
                    id: source.id, title: source.title, kind: source.kind, value: source.value,
                    scope: source.project || "global", folder_id: source.folderId || null,
                }));
            return { scope: value.directory || "global", sources: list };
        }

        if (name === "create") {
            const title = String(args.title || "").trim();
            if (!title) throw new Error("Title is required.");
            const now = Date.now();
            const columns = columnsOf(data);
            const fields = fieldsOf(data);
            const status = columns[0].id;
            const note = {
                id: System.RandomId(), title, body: typeof args.body === "string" ? args.body : noteTemplate(fields),
                project: projectFor(args, context), folderId: checkedFolder(data, "note", args.folder_id) ?? null,
                sourceIds: [], status, order: nextOrder(data.notes, status),
                isTask: args.is_task === true,
                createdAt: now, updatedAt: now, highlightAt: now,
            };
            notes.Set({ ...data, notes: [...data.notes, note] });
            return {
                note_id: note.id, title: note.title, scope: note.project || "global",
                folder_id: note.folderId, is_task: note.isTask,
            };
        }

        if (name === "add_source") {
            const value = String(args.value || "").trim();
            if (!value) throw new Error("Source value is required.");
            const kind = args.kind === "url" || args.kind === "path" ? args.kind : /^https?:\/\//i.test(value) ? "url" : "path";
            const source = {
                id: System.RandomId(), title: String(args.title || "").trim() || value, kind, value,
                project: projectFor(args, context), folderId: checkedFolder(data, "source", args.folder_id) ?? null,
                createdAt: Date.now(),
            };
            notes.Set({ ...data, sources: [...data.sources, source] });
            return {
                source_id: source.id, title: source.title, kind, value,
                scope: source.project || "global", folder_id: source.folderId,
            };
        }

        if (name === "read_source") return readSource(args);

        if (name === "remove_source") {
            const source = data.sources.find((item) => item.id === args.source_id);
            if (!source) throw new Error("Unknown source: " + args.source_id);
            notes.Set({
                ...data,
                notes: data.notes.map((note) => (note.sourceIds || []).includes(source.id)
                    ? { ...note, sourceIds: note.sourceIds.filter((id) => id !== source.id) }
                    : note),
                sources: data.sources.filter((item) => item.id !== source.id),
            });
            return { source_id: source.id, removed: true };
        }

        if (name === "semantic_search") {
            const query = String(args.query || "").trim();
            if (!query) return Promise.reject(new Error("Query is required."));
            const visible = scopeOf(args, context);
            const keys = visible.global
                ? (visible.directory ? ["global", visible.directory] : ["global"])
                : [visible.directory];
            const params = { query, k: args.k, scope_keys: keys };
            if (args.folder_id !== undefined) params.folder_id = String(args.folder_id);
            if (args.is_task !== undefined) params.is_task = !!args.is_task;
            return embeddings.search(params).then((result) => ({
                ...result,
                scope: visible.directory || "global",
            }));
        }

        if (name === "index_status") return embeddings.status();
        if (name === "reindex") return embeddings.reindex();

        if (name === "source_update") {
            const source = data.sources.find((item) => item.id === args.source_id);
            if (!source) throw new Error("Unknown source: " + args.source_id);
            const patch = {};
            if (args.title !== undefined) {
                if (typeof args.title !== "string" || !args.title.trim()) throw new Error("Invalid title.");
                patch.title = args.title.trim();
            }
            if (args.value !== undefined) {
                if (typeof args.value !== "string" || !args.value.trim()) throw new Error("Invalid value.");
                patch.value = args.value.trim();
            }
            if (args.kind !== undefined) {
                if (args.kind !== "url" && args.kind !== "path") throw new Error("Invalid kind.");
                patch.kind = args.kind;
            }
            if (args.project_directory !== undefined || args.scope !== undefined) patch.project = projectFor(args, context);
            const folder = checkedFolder(data, "source", args.folder_id);
            if (folder !== undefined) patch.folderId = folder;
            const next = { ...source, ...patch };
            if (Object.keys(patch).length) {
                notes.Set({ ...data, sources: data.sources.map((item) => item.id === source.id ? next : item) });
            }
            return {
                source_id: next.id, title: next.title, kind: next.kind, value: next.value,
                scope: next.project || "global", folder_id: next.folderId || null,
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
            const title = String(args.title || "").trim();
            if (!title) throw new Error("Title is required.");
            const list = foldersIn(data, kind);
            const parent = String(args.parent_id || "").trim() || null;
            if (parent && !list.some((folder) => folder.id === parent)) throw new Error("Unknown parent folder: " + parent);
            const folder = { id: System.RandomId(), title, parentId: parent };
            notes.Set({ ...data, [folderKey(kind)]: [...list, folder] });
            return { folder_id: folder.id, title: folder.title, parent_id: folder.parentId, kind };
        }

        if (name === "folder_update") {
            const kind = args.kind === "source" ? "source" : "note";
            const list = foldersIn(data, kind);
            const folder = list.find((item) => item.id === args.folder_id);
            if (!folder) throw new Error("Unknown folder: " + args.folder_id);
            const patch = {};
            if (args.title !== undefined) {
                if (typeof args.title !== "string" || !args.title.trim()) throw new Error("Invalid title.");
                patch.title = args.title.trim();
            }
            if (args.parent_id !== undefined) {
                const parent = String(args.parent_id || "").trim() || null;
                if (parent && !list.some((item) => item.id === parent)) throw new Error("Unknown parent folder: " + parent);
                let cursor = parent;
                while (cursor) {
                    if (cursor === folder.id) throw new Error("A folder cannot move inside itself.");
                    const ancestor = list.find((item) => item.id === cursor);
                    if (!ancestor) break;
                    cursor = ancestor.parentId || null;
                }
                patch.parentId = parent;
            }
            const next = { ...folder, ...patch };
            notes.Set({ ...data, [folderKey(kind)]: list.map((item) => item.id === folder.id ? next : item) });
            return { folder_id: next.id, title: next.title, parent_id: next.parentId || null, kind };
        }

        if (name === "folder_remove") {
            const kind = args.kind === "source" ? "source" : "note";
            const list = foldersIn(data, kind);
            const folder = list.find((item) => item.id === args.folder_id);
            if (!folder) throw new Error("Unknown folder: " + args.folder_id);
            const parent = folder.parentId || null;
            const itemKey = kind === "source" ? "sources" : "notes";
            notes.Set({
                ...data,
                [folderKey(kind)]: list
                    .filter((item) => item.id !== folder.id)
                    .map((item) => item.parentId === folder.id ? { ...item, parentId: parent } : item),
                [itemKey]: data[itemKey].map((item) => item.folderId === folder.id ? { ...item, folderId: parent } : item),
            });
            return { folder_id: folder.id, kind, removed: true, parent_id: parent };
        }

        if (name === "columns") {
            return { columns: columnsOf(data).map((column) => ({ id: column.id, title: column.title, color: column.color })) };
        }

        if (name === "column_create") {
            const title = String(args.title || "").trim();
            if (!title) throw new Error("Title is required.");
            const columns = columnsOf(data);
            const column = {
                id: System.RandomId(), title,
                color: args.color === undefined ? "text-weak" : String(args.color || "").trim() || "text-weak",
            };
            notes.Set({ ...data, columns: [...columns, column] });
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
                if (!Number.isSafeInteger(args.position) || args.position < 0 || args.position >= next.length) {
                    throw new Error("Invalid position.");
                }
                const moved = next[index];
                next = next.filter((column) => column.id !== moved.id);
                next.splice(args.position, 0, moved);
            }
            notes.Set({ ...data, columns: next });
            const updated = next.find((column) => column.id === args.column_id);
            return {
                column_id: updated.id, title: updated.title, color: updated.color,
                position: next.findIndex((column) => column.id === updated.id),
            };
        }

        if (name === "column_remove") {
            const columns = columnsOf(data);
            if (columns.length <= 1) throw new Error("The last column cannot be removed.");
            const column = columns.find((item) => item.id === args.column_id);
            if (!column) throw new Error("Unknown column: " + args.column_id);
            const affected = data.notes.filter((note) => noteColumn(note, columns) === column.id);
            const moveTo = String(args.move_to || "").trim() || null;
            if (affected.length && !moveTo) throw new Error("Column has notes; pass move_to.");
            if (moveTo) {
                if (moveTo === column.id) throw new Error("move_to must be another column.");
                if (!columns.some((item) => item.id === moveTo)) throw new Error("Unknown column: " + moveTo);
            }
            let order = moveTo ? nextOrder(data.notes, moveTo) : 0;
            const moved = new Set(affected.map((note) => note.id));
            notes.Set({
                ...data,
                columns: columns.filter((item) => item.id !== column.id),
                notes: data.notes.map((note) => moved.has(note.id)
                    ? { ...note, status: moveTo, order: order++, updatedAt: nextTimestamp(note) }
                    : note),
            });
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
                field.colors = Object.fromEntries(Object.entries(args.colors).map(([name, color]) => [name, String(color)]));
            }
            notes.Set({ ...data, fields: [...fields, field] });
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
                patch.colors = Object.fromEntries(Object.entries(args.colors).map(([name, color]) => [name, String(color)]));
            }
            const next = { ...field, ...patch };
            notes.Set({ ...data, fields: fields.map((item) => item.key === field.key ? next : item) });
            return next;
        }

        if (name === "field_remove") {
            const fields = fieldsOf(data);
            const field = fields.find((item) => item.key === args.field_key);
            if (!field) throw new Error("Unknown field: " + args.field_key);
            notes.Set({ ...data, fields: fields.filter((item) => item.key !== field.key) });
            return { field_key: field.key, removed: true };
        }

        const note = data.notes.find((item) => item.id === args.note_id);
        if (!note) throw new Error("Unknown note: " + args.note_id);

        if (name === "set_property") {
            const field = fieldsOf(data).find((item) => item.key === args.field_key);
            if (!field) throw new Error("Unknown field: " + args.field_key);
            const value = args.value === undefined || args.value === null ? "" : String(args.value);
            const next = { ...note, body: setNoteProp(note.body, field.key, field.label, value), updatedAt: nextTimestamp(note) };
            notes.Set({ ...data, notes: data.notes.map((item) => item.id === note.id ? next : item) });
            return { note_id: next.id, field_key: field.key, value, updated_at: next.updatedAt };
        }

        if (name === "move") {
            const columns = columnsOf(data);
            if (!columns.some((column) => column.id === args.column_id)) throw new Error("Unknown column: " + args.column_id);
            const position = args.position;
            if (position !== undefined && (!Number.isSafeInteger(position) || position < 0)) throw new Error("Invalid position.");
            const target = data.notes
                .filter((item) => item.status === args.column_id && item.id !== note.id)
                .sort((a, b) => (a.order || 0) - (b.order || 0));
            const at = position === undefined ? target.length : Math.min(position, target.length);
            target.splice(at, 0, note);
            const order = new Map(target.map((item, index) => [item.id, index + 1]));
            notes.Set({
                ...data,
                notes: data.notes.map((item) => {
                    if (item.id === note.id) {
                        return { ...item, status: args.column_id, order: order.get(item.id), updatedAt: nextTimestamp(item) };
                    }
                    if (order.has(item.id) && order.get(item.id) !== item.order) return { ...item, order: order.get(item.id) };
                    return item;
                }),
            });
            return { task_id: note.id, column_id: args.column_id, position: at };
        }

        if (name === "get") {
            const sources = (note.sourceIds || [])
                .map((id) => data.sources.find((item) => item.id === id))
                .filter(Boolean)
                .map((source) => ({ id: source.id, title: source.title, kind: source.kind, value: source.value }));
            notes.Set({
                ...data,
                notes: data.notes.map((item) => item.id === note.id ? { ...item, readAt: Date.now() } : item),
            });
            return {
                ...note, scope: note.project || "global", folder_id: note.folderId || null,
                is_task: note.isTask === true, updated_at: note.updatedAt || 0, sources,
            };
        }

        if (name === "remove") {
            notes.Set({ ...data, notes: data.notes.map((item) => item.id === note.id ? { ...item, deletedAt: Date.now() } : item) });
            if (typeof task !== "undefined") {
                task.spawn(async () => {
                    await task.wait(0.9);
                    notes.Set({ ...notes.Get(), notes: notes.Get().notes.filter((item) => item.id !== note.id) });
                });
            } else {
                notes.Set({ ...notes.Get(), notes: notes.Get().notes.filter((item) => item.id !== note.id) });
            }
            return { note_id: note.id, removed: true };
        }

        if (name === "append") {
            const text = String(args.text || "");
            if (!text.trim()) throw new Error("Text is required.");
            const body = note.body && !note.body.endsWith("\n") ? note.body + "\n" : note.body;
            const next = { ...note, body: body + text, updatedAt: nextTimestamp(note) };
            notes.Set({ ...data, notes: data.notes.map((item) => item.id === note.id ? next : item) });
            return { note_id: note.id, updated_at: next.updatedAt };
        }

        if (args.expected_updated_at !== undefined && args.expected_updated_at !== note.updatedAt) {
            throw new Error("Note changed. Read it again before updating.");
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
                if (!data.sources.some((source) => source.id === id)) throw new Error("Unknown source: " + id);
            }
            patch.sourceIds = ids;
        }
        if (args.is_task !== undefined) patch.isTask = !!args.is_task;
        if (!Object.keys(patch).length) return { ...summary(note), updated_at: note.updatedAt || 0 };
        const next = { ...note, ...patch, updatedAt: nextTimestamp(note) };
        notes.Set({ ...data, notes: data.notes.map((item) => item.id === note.id ? next : item) });
        return {
            ...next, scope: next.project || "global", folder_id: next.folderId || null,
            is_task: next.isTask === true, updated_at: next.updatedAt,
        };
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
                name: "notes_" + name,
                description: spec[0],
                inputSchema: { type: "object", properties: spec[1], required: spec[2] || [], additionalProperties: false },
                call: (args, context) => call(name, args, context),
            })
        );
    }
    toolsEnabled.Changed.Connect(registerTools);
    registerTools();
}

module.exports = { registerNotesTools };
