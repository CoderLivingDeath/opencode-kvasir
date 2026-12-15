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

function nextOrder(items, status) {
    return Math.max(0, ...items.filter((item) => item.status === status).map((item) => item.order || 0)) + 1;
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

function notesStores(ctx) {
    const Store = ctx.GetService("Store");
    return {
        notes: Store.Value("notes", initialNotes()),
        toolsEnabled: Store.Value("agent-tools", true),
    };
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
    columnColors, defaultColumns, columnsOf, defaultFields, fieldsOf, noteColumn, nextOrder, noteTemplate, noteParts, setNoteProp,
    initialNotes, notesStores, normProject, projectTitle, nextTimestamp, inScope, notePreview,
};
