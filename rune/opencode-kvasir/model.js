const columnColors = ["text-weak", "status-info", "status-warning", "accent", "status-success", "status-danger"];

function defaultColumns() {
    return [
        { id: "todo", title: "To do", color: columnColors[0] },
        { id: "doing", title: "In progress", color: columnColors[2] },
        { id: "done", title: "Done", color: columnColors[4] },
    ];
}

function columnsOf(data) {
    return Array.isArray(data.columns) && data.columns.length ? data.columns : defaultColumns();
}

function noteColumn(note, columns) {
    return columns.some((column) => column.id === note.status) ? note.status : columns[0].id;
}

// First card whose midpoint is below the pointer, also used for the buffered viewport.
function cardIndexAt(items, y) {
    let low = 0;
    let high = items.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        const item = items[mid];
        if (item.y + item.height / 2 <= y) low = mid + 1;
        else high = mid;
    }
    return low;
}

function hasNote(item) {
    // Older tasks stored their optional note after the Markdown fields.
    return !item.isTask || (item.isNote ?? !!noteParts(item.body).content.trim());
}

function taskFields(data, status = columnsOf(data)[0].id) {
    return { isTask: true, status, order: nextOrder(data.notes, status) };
}

function nextOrder(items, status) {
    return Math.max(0, ...items.filter((item) => item.isTask && item.status === status).map((item) => item.order || 0)) + 1;
}

function projectPrefix(name) {
    const words = name.replace(/([a-zа-яё])([A-ZА-ЯЁ])/g, "$1 $2").match(/[A-Za-zА-Яа-яЁё0-9]+/g);
    if (!words) return "PRJ";
    const first = words[0];
    if (words.length === 1 || /^[A-ZА-ЯЁ]{2,5}$/.test(first)) return first.slice(0, 5).toUpperCase();
    return words.slice(0, 5).map(word => word[0]).join("").toUpperCase();
}

function kanbanNumbers(data, vault, store) {
    const projects = new Map((data.projectList || []).map(p => [p.id, p.name]));
    const groups = new Map();
    for (const note of data.notes) {
        if (!note.isTask || note.deletedAt) continue;
        const project = note.taskProjectId !== undefined ? note.taskProjectId : note.projectId || note.project;
        if (!groups.has(project)) groups.set(project, []);
        groups.get(project).push(note);
    }
    const saved = store.Get() || {};
    const next = { ...saved };
    const labels = new Map();
    let changed = false;
    for (const [project, tasks] of groups) {
        const key = JSON.stringify([vault, project || null]);
        const name = projects.get(project) || projectTitle(tasks[0].project || project || "Global");
        const prefix = project ? projectPrefix(name) : "GLB";
        // Preserve slots for deleted tasks so a restore keeps the original number.
        const ids = saved[key] || [];
        const numbers = new Map(ids.map((id, i) => [id, i + 1]));
        const idOf = n => n.taskId || n.id;
        const added = tasks.filter(n => !numbers.has(idOf(n)));
        if (added.length) {
            added.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || idOf(a).localeCompare(idOf(b)));
            next[key] = ids.concat(added.map(idOf));
            added.forEach((n, i) => numbers.set(idOf(n), ids.length + i + 1));
            changed = true;
        }
        for (const note of tasks) labels.set(idOf(note), prefix + "-" + numbers.get(idOf(note)));
    }
    if (changed) store.Set(next);
    return labels;
}

function kanbanWidth(column) {
    return column.width || 320;
}

function cardFields(fields, props) {
    const extra = [];
    let priority, assignee, start, due;
    for (const field of fields) {
        const value = String(props[field.key] ?? "").trim();
        if (!value || field.show === false) continue;
        if (field.key === "assignee") assignee = { field, value };
        else if (field.key === "priority") priority = { field, value };
        else if (field.key === "start") start = { field, value };
        else if (field.key === "due") due = { field, value };
        else extra.push({ field, value });
    }
    if (start && due) {
        extra.unshift({ field: { key: "dates", label: start.field.label + " – " + due.field.label, type: "date" },
            value: start.value === due.value ? due.value : start.value + " – " + due.value });
    } else if (start || due) extra.unshift(start || due);
    const rows = [];
    for (let i = 0; i < extra.length; i += 2) rows.push(extra.slice(i, i + 2));
    return { priority, assignee, rows };
}

function defaultFields() {
    return [
        { key: "assignee", label: "Assignee", type: "text", options: [], show: true },
        { key: "start", label: "Start", type: "date", options: [], show: true },
        { key: "due", label: "Due", type: "date", options: [], show: true },
        { key: "priority", label: "Priority", type: "select", options: ["low", "normal", "high"], show: true },
        { key: "labels", label: "Labels", type: "text", options: [], show: true },
    ];
}

function fieldsOf(data) {
    return Array.isArray(data.fields) && data.fields.length ? data.fields : defaultFields();
}

function noteTemplate(fields = defaultFields()) {
    const list = Array.isArray(fields) && fields.length ? fields : defaultFields();
    return list.map((field) => "**" + field.label + ":**").join("\n");
}

function noteParts(body) {
    const source = String(body || "");
    const yaml = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
    if (yaml) {
        const data = {};
        for (const line of yaml[1].split(/\r?\n/)) {
            const item = /^\s*([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
            if (item) data[item[1].toLowerCase()] = item[2].trim();
        }
        return { props: data, content: source.slice(yaml[0].length) };
    }
    const lines = source.split(/\r?\n/);
    const props = {};
    let index = 0;
    while (index < lines.length) {
        const item = /^\s*\*\*([^*\n]+?):\*\*\s*(.*)$/.exec(lines[index]);
        if (!item) break;
        props[item[1].trim().toLowerCase()] = item[2].trim();
        index++;
    }
    if (!index) return { props: null, content: source };
    while (index < lines.length && !lines[index].trim()) index++;
    return { props, content: lines.slice(index).join("\n") };
}

function setNoteProp(body, key, label, value) {
    const source = String(body || "");
    const text = value ? " " + value : "";
    const yaml = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
    if (yaml) {
        const lines = yaml[1].split(/\r?\n/);
        let found = false;
        const next = lines.map((line) => {
            const item = /^(\s*)([A-Za-z][\w-]*)(\s*):(.*)$/.exec(line);
            if (!item || item[2].toLowerCase() !== key) return line;
            found = true;
            return item[1] + item[2] + item[3] + ":" + text;
        });
        if (!found) next.push(key + ":" + text);
        return "---\n" + next.join("\n") + "\n---\n" + source.slice(yaml[0].length);
    }
    const lines = source.split(/\r?\n/);
    let index = 0;
    let found = false;
    while (index < lines.length) {
        const item = /^\s*\*\*([^*\n]+?):\*\*\s*(.*)$/.exec(lines[index]);
        if (!item) break;
        if (item[1].trim().toLowerCase() === key) {
            lines[index] = "**" + label + ":**" + text;
            found = true;
        }
        index++;
    }
    if (!found) lines.splice(index, 0, "**" + label + ":**" + text);
    return lines.join("\n");
}

function initialNotes() {
    return { notes: [], sources: [], columns: defaultColumns(), fields: defaultFields(), folders: [], sourceFolders: [], graphGroups: [], projects: [] };
}

function initialStorageSettings() {
    return {
        version: 2, mode: "vault", vaultId: null, vaultPath: null, tasksPath: null, indexPath: null,
        bindings: {}, agentTools: true, embeddingProvider: "local", openRouterDiagnostics: false,
    };
}

function notesStores(ctx) {
    const Store = ctx.GetService("Store");
    const storageSettings = Store.Value("storage-settings", initialStorageSettings());
    const graphLayouts = Store.Value("graph-layouts", {});
    const toolsEnabled = {
        Get: () => storageSettings.Get().agentTools !== false,
        Set: (next) => storageSettings.Set({ ...storageSettings.Get(), agentTools: !!next }),
        Version: () => storageSettings.Version(),
        Changed: storageSettings.Changed,
    };
    const taskNumbers = Store.Value("task-numbers", {});
    return { storageSettings, graphLayouts, taskNumbers, toolsEnabled };
}

function taskPropsOf(item) {
    if (item && item.isVault && item.isTask) return item.fields || item.taskFields || {};
    return noteParts(item && item.body).props || {};
}

function taskTitleOf(item) {
    if (item && item.isVault && item.isTask) return item.taskTitle || item.title || "Untitled task";
    return item && item.title;
}

function normProject(value) {
    if (typeof value !== "string") return null;
    const path = value.trim().replace(/[\\/]+$/, "");
    return path || null;
}

function projectTitle(path) {
    return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

function nextTimestamp(item) {
    return Math.max(Date.now(), (item.updatedAt || 0) + 1);
}

function inScope(item, scope) {
    if (!item) return false;
    return scope === null || scope === undefined ? !item.project : item.project === scope;
}

function folderProject(projects, folderId) {
    let owner;
    for (const project of projects) {
        if (folderId !== project.root && !folderId.startsWith(project.root + "/")) continue;
        if (!owner || project.root.length > owner.root.length) owner = project;
    }
    return owner;
}

function matchesProject(project, scope) {
    if (project === scope) return true;
    if (!project || !scope || !/^[a-z]:[\\/]/i.test(project)) return false;
    return project.replace(/\\/g, "/").toLowerCase() === scope.replace(/\\/g, "/").toLowerCase();
}

function projectFolders(folders, projects, scope) {
    const visible = [];
    for (const folder of folders) {
        const owner = folderProject(projects, folder.id);
        if (owner) {
            if (!matchesProject(owner.path || owner.id, scope)) continue;
            visible.push(folder.id === owner.root ? { ...folder, parentId: null } : folder);
        } else if (folder.id !== "Projects" && !folder.id.startsWith("Projects/")) {
            visible.push(folder);
        }
    }
    return visible;
}

function notePreview(body) {
    const text = String(body || "")
        .replace(/^(?:\*\*[^*\n]+:\*\*[^\n]*(?:\n+|$))+/, "")
        .replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60/g, " ")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\x60([^\x60]*)\x60/g, "$1")
        .replace(/\*\*(.*?)\*\*/g, "$1")
        .replace(/\*(.*?)\*/g, "$1")
        .replace(/~~(.*?)~~/g, "$1")
        .replace(/^[#>*\-\s]+/gm, " ")
        .replace(/\[[ xX]\]\s*/g, "")
        .replace(/\s+/g, " ")
        .trim();
    return text.length > 90 ? text.slice(0, 89).trimEnd() + "…" : text;
}

module.exports = {
    folderProject, matchesProject, projectFolders,
    kanbanNumbers, kanbanWidth, cardFields, cardIndexAt, columnColors, defaultColumns, columnsOf, defaultFields, fieldsOf, hasNote, taskFields, noteColumn, nextOrder, noteTemplate, noteParts, setNoteProp,
    initialNotes, initialStorageSettings, notesStores, normProject, projectTitle, nextTimestamp, inScope, notePreview, taskPropsOf, taskTitleOf,
};
