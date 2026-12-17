const { taskTitleOf, inScope, noteColumn, columnsOf } = require("./model");
const { createNode, rebase, isNode, shapes, tips, descendants } = require("./canvas");

const string = { type: "string" }, bool = { type: "boolean" };
const choice = (...values) => ({ type: "string", enum: values });
const number = (minimum, maximum) => ({ type: "number", minimum, maximum });
const coordinate = number(-1000000, 1000000);
const point = { type: "object", properties: { x: coordinate, y: coordinate }, required: ["x", "y"], additionalProperties: false };
const hex = { type: "string", pattern: "^#[0-9a-fA-F]{6}$" };
const side = choice("auto", "n", "ne", "e", "se", "s", "sw", "w", "nw");
const tip = choice("none", "arrow", "dot", "diamond");
const align = choice("start", "center", "end");
const kind = choice("rect", "circle", "text", "sticky", "frame", "task", "arrow", "pen");
const nodeFields = {
    x: coordinate, y: coordinate, w: number(1, 100000), h: number(1, 100000), angle: number(-360, 360),
    shape: choice(...shapes.map(row => row[0])), fill: hex, transparent: bool, borderWidth: number(0, 12),
    opacity: number(0, 1), font: number(5, 128), bold: bool, italic: bool, mono: bool, underline: bool,
    align, valign: align, collapsed: bool, autoLayout: bool, taskId: string, kanban: bool, url: string, comment: string,
};
const edgeFields = {
    from: string, to: string, fromSide: side, toSide: side, fromPoint: point, toPoint: point,
    bends: { type: "array", items: point }, style: choice("straight", "curve", "elbow"),
    startTip: tip, endTip: tip, labelAt: number(0, 1), jumps: bool,
};
const fields = {
    id: string, text: string, group: string, hidden: bool, locked: bool, mind: bool,
    stroke: hex, ink: hex, paper: hex, highlight: hex, color: { type: "integer", minimum: 0, maximum: 5 },
    thickness: number(1, 12), dashed: bool, points: { type: "array", items: point, minItems: 2 },
    ...nodeFields, ...edgeFields,
};
const batch = create => ({
    type: "array", maxItems: 100, items: {
        type: "object", properties: create ? { ...fields, type: kind } : fields,
        required: create ? ["id", "type"] : ["id"], additionalProperties: false,
    },
});
const target = {
    scope: { ...choice("global", "project"), description: "One canvas. Default: session project, or global outside a project." },
    project_directory: { ...string, description: "Project folder; empty string means global." },
};
const filters = {
    ...target, query: string, ids: { type: "array", items: string },
    offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 200 },
};
const canvasDefinitions = {
    canvas_get: ["Read a diagram, not the Board task list. Returns objects in layer order, geometry, hidden layers, task titles and revision. Follow next_offset for more pages. Use revision in kvasir_canvas_edit.", { ...filters, type: kind }],
    canvas_text: ["Read or search Canvas text, arrow labels, comments, links and task titles with object ids and revision. Use kvasir_get for task bodies.", filters],
    canvas_links: ["Read Canvas arrows with endpoint ids and titles, labels, bends, tips and direction. Set object_id to inspect connections of one object.", {
        ...filters, object_id: string, direction: choice("in", "out", "both"),
    }],
    canvas_edit: ["Atomically create, patch or remove Canvas objects. Read kvasir_canvas_get first and supply its revision as expected_revision. Choose unique ids for create; reference them in the same batch. Nodes use top-left x,y and optional w,h. Arrows use from/to ids or fromPoint/toPoint, text for label, bends:[] to straighten. Colors #RRGGBB. Use frame with kanban:true or task with taskId. Remove incident arrows explicitly. Never changes underlying tasks.", {
        ...target, expected_revision: { type: "integer", minimum: 0 }, create: batch(true), update: batch(false),
        remove: { type: "array", items: string, maxItems: 100 },
    }, ["expected_revision"]],
};

function valid(value, spec) {
    if (spec === point) return valid(value?.x, coordinate) && valid(value?.y, coordinate)
        && Object.keys(value).every(k => k === "x" || k === "y");
    if (spec.type === "array") return Array.isArray(value) && value.length >= (spec.minItems || 0) && value.every(v => valid(v, spec.items));
    if (spec.type === "number" || spec.type === "integer") return Number.isFinite(value) && value >= spec.minimum && value <= spec.maximum
        && (spec.type !== "integer" || Number.isInteger(value));
    return typeof value === spec.type && (!spec.enum || spec.enum.includes(value)) && (!spec.pattern || new RegExp(spec.pattern).test(value));
}

function patchItem(old, patch, tasks) {
    const type = old ? old.type : patch.type;
    if (!kind.enum.includes(type)) throw new Error("Unknown canvas type: " + type);
    const node = isNode({ type });
    for (const [key, value] of Object.entries(patch)) {
        if (!old && key === "type") continue;
        if (!Object.prototype.hasOwnProperty.call(fields, key) || !valid(value, fields[key])
            || (key in nodeFields && !node) || (key in edgeFields && type !== "arrow")
            || (key === "points" && type !== "pen") || (key === "taskId" && type !== "task")
            || (key === "kanban" && type !== "frame") || (key === "shape" && !["rect", "circle"].includes(type))
            || (key === "text" && ["task", "pen"].includes(type))) throw new Error("Invalid " + type + " field: " + key);
    }
    if (patch.url && !/^https?:\/\/\S+$/i.test(patch.url)) throw new Error("Expected an http(s) URL");
    if (!old && node && (patch.x == null || patch.y == null)) throw new Error("Canvas nodes need x and y");
    const n = old ? { ...old, ...patch } : node ? createNode(type, patch, 2, patch) : { color: 2, ...patch };
    if (old && patch.text !== undefined && patch.text !== old.text) n.marks = rebase(old, patch.text);
    if (patch.shape) {
        n.type = patch.shape === "circle" ? "circle" : "rect";
        const [, name, radius] = shapes.find(row => row[0] === patch.shape);
        n.radius = radius;
        if (!old && patch.text == null) n.text = name;
    }
    if (patch.fill && patch.transparent === undefined) n.transparent = false;
    if (type === "task" && !tasks.has(n.taskId)) throw new Error("Unknown task in this scope");
    if (type === "pen" && !n.points) throw new Error("Pen needs points");
    if (patch.kanban !== undefined) {
        n.board = patch.kanban;
        if (n.kanban && !old) {
            n.w = patch.w || 700;
            n.h = patch.h || 420;
            n.text = patch.text || "Kanban";
        }
    }
    if (type === "arrow") {
        if (patch.bends) delete n.bend;
        for (const end of ["from", "to"]) {
            const p = end + "Point";
            if (patch[end] !== undefined && patch[p]) throw new Error("Specify only " + end + " or " + p);
            if (patch[end] !== undefined) delete n[p];
            if (patch[p]) { delete n[end]; delete n[end + "Side"]; }
        }
    }
    return n;
}

async function edit(storage, key, board, args, tasks) {
    if (args.expected_revision !== board.revision) throw new Error("Canvas changed. Read kvasir_canvas_get again.");
    const byId = new Map(board.items.map(n => [n.id, n]));
    const touched = new Set();
    for (const op of ["create", "update", "remove"]) {
        const rows = args[op] === undefined ? [] : args[op];
        if (!Array.isArray(rows) || rows.length > 100) throw new Error("Invalid canvas batch: " + op);
        for (const row of rows) {
            const id = op === "remove" ? row : row?.id;
            if (typeof id !== "string" || !id.trim() || touched.has(id)) throw new Error("Invalid or duplicate canvas id: " + id);
            const old = byId.get(id);
            if (op === "create" ? !!old : !old) throw new Error((old ? "Duplicate" : "Unknown") + " canvas id: " + id);
            if (old?.locked && !(op === "update" && row.locked === false && Object.keys(row).length === 2))
                throw new Error("Locked canvas object: " + id);
            if (op === "remove") byId.delete(id);
            else byId.set(id, patchItem(old, row, tasks));
            touched.add(id);
        }
    }
    if (!touched.size) throw new Error("Empty canvas edit");
    const items = [...byId.values()];
    if (items.filter(n => n.kanban).length > 1) throw new Error("Only one live Kanban per canvas");
    for (const edge of items) {
        if (edge.type !== "arrow" || ![edge.id, edge.from, edge.to].some(id => touched.has(id))) continue;
        for (const end of ["from", "to"]) {
            const node = byId.get(edge[end]);
            if (edge[end] ? !node || !isNode(node) : edge.mind || !edge[end + "Point"])
                throw new Error("Missing " + end + " endpoint for " + edge.id + ". Reconnect or remove the arrow.");
        }
        if (edge.mind && touched.has(edge.id) && descendants(items, [edge.to]).has(edge.from))
            throw new Error("Mind Flow cycle: " + edge.id);
    }
    await storage.saveCanvas(key, board.revision, items);
    return { key, revision: board.revision + 1, changed: [...touched].filter(id => byId.has(id)), removed: args.remove || [] };
}

function canvasTool(storage, name, args, scope) {
    if (args.scope === "project" && !scope) throw new Error("No project folder: pass project_directory.");
    const key = "scope:" + (scope || "global");
    const data = storage.get();
    const board = data.canvases?.[key] || { revision: 0, items: [] };
    const tasks = new Map(data.notes.filter(n => n.isTask && !n.deletedAt && inScope(n, scope)).map(n => [n.taskId || n.id, n]));
    if (name === "canvas_edit") return edit(storage, key, board, args, tasks);
    const nodes = new Map(board.items.map(n => [n.id, n]));
    const text = n => n?.type === "task" ? (tasks.has(n.taskId) ? taskTitleOf(tasks.get(n.taskId)) : "") : n?.text || "";
    const query = (args.query || "").trim().toLowerCase();
    const ids = args.ids && new Set(args.ids);
    const links = name === "canvas_links";
    const { object_id: id, direction = "both", offset = 0, limit = 50 } = args;
    if (id && !nodes.has(id)) throw new Error("Unknown canvas id: " + id);
    const matches = board.items.filter(n => {
        if ((ids && !ids.has(n.id)) || (args.type && args.type !== n.type)) return false;
        if (links && (n.type !== "arrow" || (id && !(direction !== "in" && n.from === id || direction !== "out" && n.to === id)))) return false;
        if (name === "canvas_text" && !text(n) && !n.comment && !n.url) return false;
        return !query || [text(n), n.comment, n.url, ...(links ? [text(nodes.get(n.from)), text(nodes.get(n.to))] : [])]
            .some(value => value && value.toLowerCase().includes(query));
    });
    const items = matches.slice(offset, offset + limit).map(n => {
        if (name === "canvas_text") return { id: n.id, type: n.type, text: text(n), comment: n.comment, url: n.url, taskId: n.taskId };
        if (links) return { ...n, ...tips(n), from_text: text(nodes.get(n.from)), to_text: text(nodes.get(n.to)) };
        if (n.type === "task") {
            const task = tasks.get(n.taskId);
            return { ...n, text: text(n), note_id: task?.id, column_id: task && noteColumn(task, columnsOf(data)) };
        }
        return n;
    });
    return { key, revision: board.revision, total: matches.length, items, next_offset: offset + items.length < matches.length ? offset + items.length : null };
}

module.exports = { canvasDefinitions, canvasTool };