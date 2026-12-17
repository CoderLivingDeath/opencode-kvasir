const { kanbanWidth, taskTitleOf, columnsOf, noteColumn, inScope, projectTitle } = require("./model");

const colors = ["#FFE588", "#B9E9C8", "#AFD9FF", "#D7C4FF", "#FFB9BE", "#FFC391"];
const names = ["Жёлтый", "Зелёный", "Голубой", "Сиреневый", "Розовый", "Оранжевый"];
const isNode = (item) => item.type !== "arrow" && item.type !== "pen";
const uid = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 9);
const clampZoom = (z) => Math.max(0.2, Math.min(3, z));

const G = require("./canvas-geometry");
const shapes = [
    ["square", "Прямоугольник", 0], ["round", "Скруглённый", 18], ["circle", "Круг"], ["diamond", "Ромб"],
    ["star", "Звезда"], ["triangle", "Треугольник"], ["bubble", "Выноска"], ["block", "Стрелка-фигура"],
    ["pill", "Капсула", 500], ["hexagon", "Шестиугольник"], ["slant", "Параллелограмм"], ["trapezoid", "Трапеция"],
];
function tips(n) {
    return { startTip: n.startTip ?? (n.head === "both" ? "arrow" : "none"),
        endTip: n.endTip ?? (n.head === "none" || n.mind ? "none" : "arrow") };
}
const defaults = { kanban: "Kanban", sticky: "Стикер", rect: "Прямоугольник", circle: "Круг", text: "Текст", frame: "Рамка", pen: "Рисунок", arrow: "Стрелка", task: "Задача" };
function createNode(type, p, color, area) {
    const w = type === "frame" ? 480 : type === "task" ? 220 : type === "circle" ? 140 : 172;
    const h = type === "frame" ? 320 : type === "sticky" || type === "circle" ? 140 : type === "text" ? 50 : 90;
    return { id: uid(), type, x: p.x - w / 2, y: p.y - h / 2, w, h, text: defaults[type], color, ...area };
}
function descendants(items, roots) {
    const set = new Set(roots), children = new Map();
    for (const n of items) if (n.mind && n.type === "arrow") {
        if (!children.has(n.from)) children.set(n.from, []);
        children.get(n.from).push(n.to);
    }
    for (const id of set) for (const child of children.get(id) || []) set.add(child);
    return set;
}
function layoutMind(items, id) {
    const nodes = new Map(items.filter(isNode).map((n) => [n.id, n]));
    const parents = new Map(), kids = new Map();
    for (const n of items) if (n.mind && n.type === "arrow" && nodes.has(n.from) && nodes.has(n.to)) {
        parents.set(n.to, n.from);
        if (!kids.has(n.from)) kids.set(n.from, []);
        kids.get(n.from).push(n.to);
    }
    const seen = new Set();
    while (parents.has(id) && !seen.has(id)) { seen.add(id); id = parents.get(id); }
    const root = nodes.get(id);
    if (!root) return items;
    const sizes = new Map(), placed = new Map();
    function measure(key) {
        if (sizes.has(key)) return 0;
        sizes.set(key, 0);
        const n = nodes.get(key), list = n.collapsed ? [] : kids.get(key) || [];
        const h = Math.max(n.h, list.reduce((sum, child) => sum + measure(child) + 18, -18));
        sizes.set(key, h);
        return h;
    }
    function place(key, x, y) {
        if (placed.has(key)) return;
        const n = nodes.get(key);
        placed.set(key, { ...n, x, y: y + (sizes.get(key) - n.h) / 2 });
        if (n.collapsed) return;
        for (const child of kids.get(key) || []) {
            place(child, x + n.w + 72, y);
            y += sizes.get(child) + 18;
        }
    }
    place(id, root.x, root.y + (root.h - measure(id)) / 2);
    return items.map((n) => n.locked ? n : placed.get(n.id) || n);
}
function cloneObjects(list, dx, dy) {
    const ids = new Map(list.map((n) => [n.id, uid()]));
    const groups = new Map();
    return list.map((n) => {
        const copy = G.transform(n, (p) => G.shift(p, dx, dy));
        copy.id = ids.get(n.id);
        if (n.group) {
            if (!groups.has(n.group)) groups.set(n.group, uid());
            copy.group = groups.get(n.group);
        }
        if (n.type === "arrow") {
            copy.from = ids.get(n.from) || n.from;
            copy.to = ids.get(n.to) || n.to;
        }
        return copy;
    });
}

function near(p, a, b, tolerance) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p.x - a.x - dx * k, p.y - a.y - dy * k) <= tolerance;
}

function textIndex(text, offset) {
    let i = 0;
    for (const ch of text) {
        if (offset <= 0) break;
        const code = ch.codePointAt(0);
        offset -= code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
        i += ch.length;
    }
    return i;
}
function rebase(item, text) {
    if (!item.marks?.length) return;
    const old = item.text;
    let left = 0, right = 0;
    while (left < old.length && old[left] === text[left]) left++;
    while (right < Math.min(old.length, text.length) - left && old[old.length - right - 1] === text[text.length - right - 1]) right++;
    const delta = text.length - old.length;
    return item.marks.map(m => ({
        ...m, start: m.start < left ? m.start : Math.max(text.length - right, m.start + delta),
        end: m.end <= left ? m.end : m.end > old.length - right ? m.end + delta : left,
    })).filter(m => m.start < m.end);
}
function runs(n, text, change) {
    const marks = change ? [...(n.marks || []), change] : n.marks || [];
    const cuts = [...new Set([0, text.length, ...marks.flatMap(m => [m.start, m.end])])].sort((a, b) => a - b);
    return cuts.slice(1).map((end, i) => {
        const start = cuts[i], run = { start, end };
        for (const mark of marks) if (mark.start <= start && mark.end >= end) {
            if ("ink" in mark) run.ink = mark.ink;
            if ("highlight" in mark) run.highlight = mark.highlight;
        }
        return run;
    });
}

function canvasIdentity(storage, key) {
    return JSON.stringify([storage.mode(), storage.status().vaultId || "", key]);
}

function createCanvas({ ui, button, Dialog, Images, Theme, System, editor, storage, changed, surfaceImage, openNote, readOverlay, toolOverlay, lineActivity, showStorageError, reduced, toggleFocus, renderKanban }) {
    const shapeImages = new Map();
    function shapeImage(n, fill, border, thickness) {
        const points = G.outlines[n.shape];
        if (typeof points !== "string") return;
        const paint = fill ? Theme.Resolve(fill).slice(0, 7) : "none";
        const stroke = Theme.Resolve(border).slice(0, 7);
        const key = [n.shape, paint, stroke, thickness].join(":");
        if (!shapeImages.has(key)) {
            if (shapeImages.size >= 128) {
                const first = shapeImages.keys().next().value;
                Images.Release(shapeImages.get(first));
                shapeImages.delete(first);
            }
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="-2 -2 104 104">' +
                '<polygon points="' + points + '" stroke-linejoin="round" fill="' + paint + '" stroke="' + stroke +
                '" stroke-width="' + Number(thickness) + '"/></svg>';
            const image = Images.FromSvg(svg);
            if (image != null) shapeImages.set(key, image);
        }
        return shapeImages.get(key);
    }
    let state, finishEdit;
    editor.KeyPressed.Connect((key) => { if (key === "Escape") finishEdit?.(true); });
    editor.FocusChanged.Connect((focused) => { if (!focused) finishEdit?.(false); });
    const fire = () => changed.Fire();

    return function renderCanvas(scope, width, height, focused) {
        const data = storage.get();
        const key = "scope:" + (scope || "global");
        const identity = canvasIdentity(storage, key);
        const target = id => identity + ":" + id;
        const saved = data.canvases?.[key] || { revision: 0, items: [] };
        if (!Array.isArray(saved.items) || !Number.isSafeInteger(saved.revision) ||
            saved.items.some((item) => !item || (item.type === "pen" && !Array.isArray(item.points))
                || (item.bends != null && (!Array.isArray(item.bends) || item.bends.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))))
                || (item.marks != null && (!Array.isArray(item.marks) || item.marks.some(m => !Number.isInteger(m?.start) || !Number.isInteger(m?.end)))))) {
            return ui.text("Не удалось прочитать холст. Проверьте board.json.", { color: "status-danger" });
        }
        const fresh = !state || state.identity !== identity;
        // External edits are one undo step. Keep the viewport and invalidate stale gesture callbacks.
        if (!fresh && !state.saving && !state.edit && !state.drag && saved.revision > state.revision) {
            const ids = new Set(saved.items.filter(n => state.ids.has(n.id)).map(n => n.id));
            state = { ...state, items: saved.items, revision: saved.revision, ids, menu: null, pending: null,
                undo: [...state.undo.slice(-39), state.items], redo: [], running: false, enter: null, camera: null };
        }
        if (fresh) {
            state = { identity, items: saved.items, revision: saved.revision, zoom: 1, x: 0, y: 0, tool: "select", color: 0, undo: [], redo: [],
                ids: new Set(), guides: true, smart: true, jumps: true };
        }
        const s = state;
        if (!fresh && (s.width !== width || s.height !== height) && !s.drag && s.items.length) {
            s.camera = null;
            s.x += (width - s.width) / 2;
            s.y += (height - s.height) / 2;
        }
        s.width = width;
        s.height = height;
        const all = s.preview || s.items;
        const originalItems = new Map(s.items.map((item) => [item.id, item]));
        const hidden = new Set(all.filter((n) => n.hidden).map((n) => n.id));
        const closed = new Set(all.filter((n) => n.collapsed).map((n) => n.id));
        if (closed.size) {
            const roots = all.filter((n) => n.mind && closed.has(n.from)).map((n) => n.to);
            for (const id of descendants(all, roots)) hidden.add(id);
        }
        const items = all.filter((n) => !hidden.has(n.id) && !hidden.has(n.from) && !hidden.has(n.to));
        const nodes = new Map(items.filter(isNode).map((item) => [item.id, item]));
        const selection = items.filter((n) => s.ids.has(n.id));
        const selectedBox = G.bounds(selection);
        const selected = selection.find((item) => item.id === s.selected) || selection[0];
        const tasks = data.notes.filter((n) => n.isTask && !n.deletedAt && inScope(n, scope));
        const tasksById = new Map(tasks.map((n) => [n.taskId || n.id, n]));
        const columns = columnsOf(data);
        const boardWidth = Math.max(420, columns.reduce((sum, col) => sum + kanbanWidth(col) + 6, 14));
        const boardHeight = 420;
        const boardScale = n => Math.min(n.w / boardWidth, n.h / boardHeight);
        const screen = (p) => ({ x: p.x * s.zoom + s.x, y: p.y * s.zoom + s.y });
        const world = (p) => ({ x: (p.x - s.x) / s.zoom, y: (p.y - s.y) / s.zoom });
        const center = { x: width / 2, y: height / 2 };
        const replace = (item) => s.items.map((node) => node.id === item.id ? item : node);

        async function commit(next, history) {
            if (state !== s || s.saving || !next) return;
            const old = s.items;
            s.saving = true;
            s.items = next;
            fire();
            try {
                await storage.saveCanvas(key, s.revision, next);
                s.revision++;
                if (history) history.pop();
                else s.redo = [];
                const stack = history === s.undo ? s.redo : s.undo;
                stack.push(old);
                if (stack.length > 40) stack.shift();
            } catch (error) {
                s.items = old;
                showStorageError(error);
            } finally {
                s.saving = false;
                fire();
            }
        }

        function animate() {
            if (reduced() || s.running) return;
            s.running = true;
            task.spawn(async () => {
                try {
                    while (s === state && (s.camera || s.enter || s.sticker?.moving)) {
                        await task.wait(1 / 60);
                        const now = Date.now();
                        const sticker = s.sticker;
                        if (sticker?.moving) {
                            const { target, last, previous } = sticker;
                            // Blend consecutive screen positions without restarting a tween on each event.
                            const dx = (last.x + previous.x - 2 * target.x) / 3;
                            const dy = (last.y + previous.y - 2 * target.y) / 3;
                            const limit = Math.max(1, Math.hypot(dx, dy) / 32);
                            sticker.position = G.shift(target, dx / limit, dy / limit);
                            sticker.moving = previous !== target;
                            sticker.previous = last;
                            sticker.last = target;
                        }
                        const c = s.camera;
                        if (c) {
                            const t = Math.min(1, (now - c.start) / c.duration);
                            const k = 1 - (1 - t) ** 3;
                            for (const prop of ["x", "y", "zoom"]) s[prop] = c.from[prop] + (c.to[prop] - c.from[prop]) * k;
                            if (t === 1) s.camera = null;
                        }
                        if (s.enter && now - s.enter.start >= 180) s.enter = null;
                        fire();
                    }
                } finally { s.running = false; }
            });
        }

        function camera(to, duration) {
            if (!duration || reduced()) {
                s.camera = null;
                Object.assign(s, to);
                return;
            }
            s.camera = { start: Date.now(), duration, from: { x: s.x, y: s.y, zoom: s.zoom }, to };
            animate();
        }

        function zoomAt(p, value, duration = 180) {
            const anchor = world(p), zoom = clampZoom(value);
            camera({ zoom, x: p.x - anchor.x * zoom, y: p.y - anchor.y * zoom }, duration);
            fire();
        }

        function fit(redraw = true, contents = items) {
            const b = G.bounds(contents);
            if (!b) camera({ x: 0, y: 0, zoom: 1 }, redraw ? 240 : 0);
            else {
                const zoom = clampZoom(Math.min(1.4, (width - 108) / (b.w || 1), (height - 144) / (b.h || 1)));
                camera({ zoom, x: center.x + 24 - G.center(b).x * zoom,
                    y: center.y - G.center(b).y * zoom }, redraw ? 280 : 0);
            }
            if (redraw) fire();
        }
        if (fresh && items.length) fit(false);

        function select(id) {
            s.fragment = null;
            s.selected = id;
            s.ids = new Set(id ? [id] : []);
            s.menu = null;
            s.help = false;
            if (id && !reduced()) {
                s.enter = { id, start: Date.now() };
                animate();
            }
        }

        function branch(parent, text, y, color) {
            const child = { id: uid(), type: "rect", mind: true, x: parent.x + parent.w + 72,
                y, w: 178, h: 46, text, color };
            return [child, { id: uid(), type: "arrow", from: parent.id, to: child.id, color, mind: true }];
        }

        async function addBranch(parent) {
            const text = "Новая тема";
            const siblings = items.filter((n) => n.from === parent.id);
            let y = parent.y + parent.h / 2 - 23;
            while (items.some((n) => Math.abs(n.y - y) < 54 && Math.abs(n.x - parent.x - parent.w - 72) < 160)) y += 64;
            const pair = branch(parent, text, y, (siblings.length + 2) % colors.length);
            select(pair[0].id);
            const next = [...s.items.map((n) => n.id === parent.id ? { ...n, collapsed: false, mind: true } : n), ...pair];
            await commit(parent.autoLayout === false ? next : layoutMind(next, parent.id));
            if (screen(pair[0]).x + pair[0].w * s.zoom > width - 20 || screen(pair[0]).y > height - 100) fit(true, s.items);
        }

        async function mindFlow() {
            const bounds = G.bounds(s.items);
            const x = bounds ? bounds.x + bounds.w + 96 : 0;
            const root = { id: uid(), type: "rect", mind: true, x, y: 175, w: 200, h: 60, text: scope ? projectTitle(scope) : "Моя идея", color: 3 };
            const group = [root];
            ["Цель", "Аудитория", "Идеи", "Проверка", "Результат"].forEach((text, i) =>
                group.push(...branch(root, text, 54 + i * 64, [2, 3, 4, 5, 1][i])));
            setTool("select");
            await commit([...s.items, ...group]);
            fit(true, group);
        }
        function kanban() {
            const existing = s.items.find(n => n.kanban);
            if (existing) {
                setTool("select");
                select(existing.id);
                if (existing.hidden) update(s.ids, { hidden: false });
                return fit(true, [existing]);
            }
            return setTool("kanban");
        }
        function draft(p) {
            if (s.tool === "kanban") {
                const w = boardWidth, h = boardHeight;
                return createNode("frame", p, 2, { w, h, x: p.x - w / 2, y: p.y - h / 2, text: "Kanban", board: true, kanban: true });
            }
            return createNode(s.tool, p, s.color, s.tool === "rect" ? s.shape : null);
        }

        async function add(type) {
            if (type !== "task") return setTool(type);
            const taskId = await Dialog.SelectAsync({ title: "Задача на холсте",
                options: tasks.map((n) => ({ value: n.taskId || n.id, label: taskTitleOf(n) })) });
            if (taskId) return place({ ...createNode(type, world(center), s.color), taskId });
        }

        async function diagram() {
            const bounds = G.bounds(s.items);
            const x = bounds ? bounds.x + bounds.w + 100 : 0;
            const group = [];
            for (const [i, text] of ["Начало", "Действие", "Конец"].entries()) {
                const node = createNode("rect", { x: x + 86 + 246 * i, y: 45 }, i + 1,
                    { text, shape: i === 1 ? "square" : "pill", radius: i === 1 ? 0 : 500 });
                if (i) group.push({ id: uid(), type: "arrow", from: group[group.length - 1].id, to: node.id, color: 2 });
                group.push(node);
            }
            setTool("select");
            await commit([...s.items, ...group]);
            fit(true, group);
        }

        function splitLine(line, attrs) {
            s.menu = null;
            fire();
            const route = path(line), middle = G.onPath(route);
            if (!middle) return;
            const via = G.bends(line), split = G.project(route, middle, via).index;
            const room = Math.min(G.distance(route[0], middle), G.distance(route[route.length - 1], middle));
            if (room < 38) return showStorageError(new Error("Раздвиньте концы линии, чтобы вставить фигуру."));
            const w = Math.min(124, room * 1.2), h = Math.min(70, room);
            const node = createNode(attrs.type, middle, line.color, { ...attrs, w, h, x: middle.x - w / 2, y: middle.y - h / 2 });
            const at = line.labelAt ?? 0.5;
            const half = (first, bends) => G.endpoint({
                ...line, id: first ? line.id : uid(), bend: undefined, bends: bends.filter(p => !G.inside(node, p)),
                ...tips(line), [first ? "endTip" : "startTip"]: first && tips(line).endTip === "arrow" ? "arrow" : "none",
                labelAt: G.clamp(first ? at * 2 : at * 2 - 1, 0.1, 0.9),
                ...(first === (at < 0.5) ? {} : { text: "", marks: undefined }),
            }, first ? "to" : "from", { id: node.id, side: "auto" });
            const next = s.items.slice();
            next.splice(next.indexOf(line), 1, half(true, via.slice(0, split)), half(false, via.slice(split)), node);
            select(node.id);
            return commit(next);
        }

        function place(n) {
            setTool("select");
            select(n.id);
            return commit(n.type === "frame" ? [n, ...s.items] : [...s.items, n]);
        }

        function edit(item) {
            if (!item || item.locked || item.type === "pen") return;
            if (item.type === "task") {
                const task = tasksById.get(item.taskId);
                if (task) openNote(task.id);
                return;
            }
            select(item.id);
            s.edit = item.id;
            editor.SetText(item.text || "");
            finishEdit = (cancel) => {
                if (s.edit !== item.id) return;
                s.edit = null;
                finishEdit = null;
                const text = editor.Text();
                const sel = editor.Selection?.();
                if (!cancel && sel && sel.stop > sel.start) {
                    const start = textIndex(text, sel.start), end = textIndex(text, sel.stop);
                    if (start || end < text.length) s.fragment = { start, end, text, id: item.id };
                }
                if (s.fragment) {
                    const point = isNode(item) ? G.center(item) : G.onPath(path(item), item.labelAt);
                    if (point) showMenu(G.shift(screen(point), 24, 20), "paint");
                }
                editor.Blur();
                fire();
                if (!cancel && text !== (item.text || "")) return commit(replace({ ...item, text, marks: rebase(item, text) }));
            };
            fire();
            editor.Focus();
            editor.SelectAll();
        }

        function path(item) {
            return G.route(item, nodes);
        }

        const labelWidth = n => Math.min(200, 18 + n.text.length * 7);
        function onLabel(n, pts, p) {
            if (!n.text || !pts.length) return false;
            const at = G.onPath(pts, n.labelAt);
            return Math.abs(p.x - at.x) <= labelWidth(n) / 2 && Math.abs(p.y - at.y) <= 12;
        }
        function hitTest(p) {
            for (let i = items.length - 1; i >= 0; i--) {
                const n = items[i];
                if (isNode(n)) {
                    if (!G.inside(n, p)) continue;
                    if (n.type === "frame" && p.y > n.y + 36 && Math.min(p.x - n.x, n.x + n.w - p.x, n.y + n.h - p.y) > 8 / s.zoom) continue;
                    return n;
                }
                const pts = path(n);
                if (pts.some((b, j) => j && near(p, pts[j - 1], b, 7 / s.zoom))) return n;
                if (onLabel(n, pts, p)) return n;
            }
        }

        function choose(ids) {
            if (s.selected !== ids[ids.length - 1]) select(ids[ids.length - 1]);
            s.ids = new Set(ids);
        }
        function update(ids, patch) {
            return commit(s.items.map((n) => ids.has(n.id) ? { ...n, ...patch } : n));
        }
        function expanded(ids) {
            const set = descendants(s.items, ids);
            for (const frame of s.items) if (frame.type === "frame" && !frame.kanban && set.has(frame.id)) {
                for (const n of s.items) {
                    if (isNode(n) ? G.contains(frame, n) : n.points?.every((p) => G.contains(frame, p))) set.add(n.id);
                }
            }
            for (const n of s.items) if (n.type === "arrow" && set.has(n.from) && set.has(n.to)) set.add(n.id);
            for (const n of s.items) if (n.locked) set.delete(n.id);
            return set;
        }
        function objects(ids) {
            const set = expanded(ids);
            return s.items.filter((n) => set.has(n.id) && !n.kanban);
        }
        function insert(list, dx, dy) {
            if (!list?.length) return;
            const copies = cloneObjects(list, dx, dy);
            choose(copies.map((n) => n.id));
            return commit([...s.items, ...copies]);
        }
        function arrange(command) {
            const list = s.items.slice();
            const chosen = (n) => s.ids.has(n.id);
            if (command === "front" || command === "back") {
                const a = list.filter(chosen), b = list.filter((n) => !chosen(n));
                return commit(command === "front" ? [...b, ...a] : [...a, ...b]);
            }
            const step = command === "forward" ? 1 : -1;
            for (let i = step === 1 ? list.length - 2 : 1; i >= 0 && i < list.length && list[i + step]; i -= step) {
                if (chosen(list[i]) && !chosen(list[i + step])) [list[i], list[i + step]] = [list[i + step], list[i]];
            }
            return commit(list);
        }
        function align(command) {
            const axis = command.endsWith("x") ? "x" : "y", size = axis === "x" ? "w" : "h";
            const list = selection.filter(isNode).sort((a, b) => a[axis] - b[axis]);
            if (list.length < 2) return;
            const b = G.bounds(list);
            const gap = (b[size] - list.reduce((sum, n) => sum + n[size], 0)) / (list.length - 1);
            let pos = b[axis];
            const moved = new Map();
            for (const n of list) {
                const k = command.startsWith("mid") ? 0.5 : command.startsWith("end") ? 1 : 0;
                moved.set(n.id, { ...n, [axis]: command.startsWith("gap") ? pos : b[axis] + (b[size] - n[size]) * k });
                pos += gap + n[size];
            }
            return commit(s.items.map((n) => moved.get(n.id) || n));
        }
        const single = selection.length === 1 && selected;
        const locked = selection.some((n) => n.locked);
        const rect = !locked && (single && isNode(single) ? single : selection.length > 1 && selectedBox);
        const placing = ["rect", "circle", "sticky", "text", "frame", "kanban"].includes(s.tool);
        const anchor = (n, side) => G.handle(n, side, 20 / s.zoom);
        const rotateHandle = (n) => G.handle(n, "sw", 17 / s.zoom);
        const arrowPoints = single?.type === "arrow" && !locked ? path(single) : [];
        function showMenu(p, kind) {
            s.menu = { x: p.x, y: p.y, kind };
            s.help = false;
            fire();
        }
        function linkAt(p, e, exclude) {
            return e.ctrl || e.mod ? { point: p } : G.attach(nodes, p, 14 / s.zoom, exclude);
        }

        function down(e) {
            if (s.edit) return finishEdit?.(false);
            if (s.saving || !["left", "right", "middle"].includes(e.button)) return;
            if (s.menu) { s.menu = null; fire(); if (e.button === "left" && s.tool !== "arrow") return; }
            s.camera = null;
            const p = world(e), hit = hitTest(p);
            const close = (q) => q && G.distance(p, q) * s.zoom < 9;
            const d = { x: e.x, y: e.y, p, hit, alt: e.alt, shift: e.shift, panX: s.x, panY: s.y };
            s.drag = d;
            const side = s.tool === "select" && rect && G.corners.find((k) => close(G.handle(rect, k)));
            const port = s.tool === "select" && rect && single && single.type !== "frame"
                ? G.sides.find((k) => close(anchor(rect, k))) || (G.distance(p, G.edge(rect, "auto", p)) * s.zoom < 9 ? "auto" : null)
                : null;
            if (e.button !== "left" || s.space || s.tool === "hand") {
                d.pan = true;
                d.right = e.button === "right";
            } else if (placing) {
                s.sticker = null;
                d.node = draft(p);
            } else if (s.tool === "pen") {
                d.stroke = { id: uid(), type: "pen", points: [p], color: s.color };
            } else if (s.tool === "arrow" || port) {
                d.port = port;
                d.end = "to";
                d.newLine = true;
                d.pending = s.pending;
                const start = s.pending || (port ? { id: single.id, side: port } : linkAt(p, e));
                d.line = G.endpoint({ type: "arrow", id: uid(), style: s.arrowStyle, endTip: s.arrowEnd, color: s.color }, "from", start);
                d.start = start;
            } else if (arrowPoints.length && (close(arrowPoints[0]) || close(arrowPoints[arrowPoints.length - 1]))) {
                d.line = single;
                d.end = close(arrowPoints[0]) ? "from" : "to";
            } else if (arrowPoints.length && (!onLabel(single, arrowPoints, p) || e.shift) && G.bends(single).some(close)) {
                d.hit = single;
                d.vertex = G.bends(single).findIndex(close);
                d.bend = true;
            } else if (side) {
                d.resize = side;
                d.rect = rect;
            } else if (rect && single && single.type !== "frame" && close(rotateHandle(rect))) {
                d.rotate = single;
            } else if ((!hit || s.tool === "lasso")) {
                d.marquee = true;
                d.lasso = s.tool === "lasso" ? [p] : null;
                d.old = e.shift ? [...s.ids] : [];
                choose(d.old);
            } else {
                const group = hit.group ? items.filter((n) => n.group === hit.group).map((n) => n.id) : [hit.id];
                if (e.shift) choose(s.ids.has(hit.id) ? [...s.ids].filter((id) => !group.includes(id)) : [...s.ids, ...group]);
                else if (!s.ids.has(hit.id)) choose(group);
                d.move = expanded(s.ids);
                d.base = G.bounds(items.filter((n) => s.ids.has(n.id)));
                if (hit.type === "arrow" && s.ids.size === 1) {
                    const pts = path(hit);
                    d.label = onLabel(hit, pts, p);
                    d.bend = !d.label;
                    d.insert = G.project(pts, p, G.bends(hit)).index;
                }
            }
            fire();
        }

        function move(e) {
            const d = s.drag;
            const p = world(e);
            if (!d) {
                const hit = placing ? null : hitTest(p);
                s.pointer = p;
                if (s.hover !== hit?.id || placing || s.tool === "arrow" || rect) {
                    s.hover = hit?.id;
                    if (s.tool === "sticky" && !reduced()) {
                        const target = { x: e.x, y: e.y };
                        if (s.sticker) {
                            s.sticker.target = target;
                            s.sticker.moving = true;
                            return animate();
                        }
                        s.sticker = { position: target, last: target, previous: target, target };
                    } else s.sticker = null;
                    fire();
                }
                return;
            }
            if (!d.moved && G.distance(e, d) < 3) return;
            d.moved = true;
            d.current = p;
            const snap = (box, side) => {
                const others = [...nodes.values()].filter((n) => !(d.move || s.ids).has(n.id));
                const diff = G.snap(box, others, s.guides && !e.ctrl && !e.mod ? 6 / s.zoom : 0, side);
                d.guides = diff.guides;
                return diff;
            };
            if (d.pan) {
                s.x = d.panX + e.x - d.x;
                s.y = d.panY + e.y - d.y;
            } else if (d.node) {
                const area = G.box(d.p, p);
                area.w = Math.max(d.node.kanban ? 280 : 44, area.w);
                area.h = Math.max(d.node.kanban ? 200 : 32, area.h);
                if (e.shift) area.w = area.h = Math.max(area.w, area.h);
                d.node = { ...d.node, ...area };
            } else if (d.marquee) {
                d.area = G.box(d.p, p);
                if (d.lasso) d.lasso.push(p);
                const matches = items.filter((n) => {
                    if (n.locked) return false;
                    const b = isNode(n) ? n : G.bounds([{ type: "pen", points: path(n) }]);
                    return b && (d.lasso ? G.polygon(d.lasso, G.center(b)) : G.contains(d.area, b));
                });
                const groups = new Set(matches.map((n) => n.group).filter(Boolean));
                choose([...d.old, ...matches.map((n) => n.id), ...items.filter((n) => groups.has(n.group)).map((n) => n.id)]);
            } else if (d.line) {
                d.link = linkAt(p, e, d.line[d.end === "from" ? "to" : "from"]);
                const next = G.endpoint(d.line, d.end, d.link);
                s.preview = d.newLine ? [...s.items, next] : replace(next);
            } else if (d.stroke) {
                const points = d.stroke.points, last = points[points.length - 1];
                if (Math.hypot(p.x - last.x, p.y - last.y) * s.zoom < 5) return;
                if (points.length > 1 && near(last, points[points.length - 2], p, 0.8 / s.zoom)) points.pop();
                points.push(p);
                s.preview = [...s.items, d.stroke];
            } else if (d.hit?.locked || locked) {
                return;
            } else if (d.bend) {
                const bends = G.bends(d.hit).slice();
                if (d.vertex != null) bends[d.vertex] = p;
                else bends.splice(d.insert, 0, p);
                s.preview = replace({ ...d.hit, bend: undefined, bends });
            } else if (d.label) {
                s.preview = replace({ ...d.hit, labelAt: G.project(path(d.hit), p).t });
            } else if (d.rotate) {
                const c = G.center(d.rotate);
                const angle = (q) => Math.atan2(q.y - c.y, q.x - c.x) * 180 / Math.PI;
                const step = e.shift ? 15 : 1;
                s.preview = replace({ ...d.rotate, angle: Math.round(((d.rotate.angle || 0) + angle(p) - angle(d.p)) / step) * step });
            } else if (d.resize) {
                const b = d.rect, local = G.rotate(p, G.center(b), -b.angle);
                const diff = snap(G.resized(b, d.resize, local), d.resize);
                const r = G.resized(b, d.resize, G.shift(local, diff.x, diff.y));
                if (b.angle) {
                    const c = G.rotate(G.center(r), G.center(b), b.angle);
                    r.x = c.x - r.w / 2; r.y = c.y - r.h / 2;
                }
                const sx = r.w / (b.w || 1), sy = r.h / (b.h || 1);
                s.preview = s.items.map((n) => !s.ids.has(n.id) ? n : G.transform(n, (q) => ({
                    x: r.x + (q.x - b.x) * sx, y: r.y + (q.y - b.y) * sy,
                    ...(q.w ? { w: q.w * sx, h: q.h * sy } : {}),
                })));
            } else if (d.move && d.base) {
                let dx = p.x - d.p.x, dy = p.y - d.p.y;
                const diff = snap(G.shift(d.base, dx, dy));
                dx += diff.x; dy += diff.y;
                if (d.alt) {
                    if (!d.copies) d.copies = cloneObjects(s.items.filter((n) => d.move.has(n.id) && !n.kanban), 0, 0);
                    s.preview = [...s.items, ...d.copies.map((n) => G.transform(n, (q) => G.shift(q, dx, dy)))];
                } else {
                    s.preview = s.items.map((n) => d.move.has(n.id) ? G.transform(n, (q) => G.shift(q, dx, dy)) : n);
                    d.parent = d.hit.mind && !e.mod && !e.ctrl && [...nodes.values()].find((n) =>
                        n.mind && !n.locked && !d.move.has(n.id) && G.inside(n, p));
                }
            }
            fire();
        }

        function up(e) {
            let preview = s.preview;
            const d = s.drag;
            s.drag = s.preview = null;
            if (!d || e?.cancelled) { fire(); return; }
            if (d.moved) s.lastClick = null;
            if (d.right && !d.moved) {
                if (!s.ids.has(d.hit?.id)) select(d.hit?.id);
                s.sticker = null;
                s.tool = "select";
                s.pending = null;
                return showMenu(d);
            }
            if (d.node) return place(d.node);
            if (d.line) {
                if (!d.newLine && !d.moved) return fire();
                if (d.newLine && d.port && !d.moved) return fire();
                if (d.newLine && !d.moved && !d.pending && !d.port) {
                    s.pending = d.start;
                    select(d.start.id);
                    return fire();
                }
                let link = d.link || linkAt(d.p, e || {}, d.line.from);
                const next = s.items.slice();
                const line = G.endpoint(d.line, d.end, link);
                if (line.mind && (!line.from || !line.to || descendants(next.filter((n) => n.id !== line.id), [line.to]).has(line.from))) {
                    return fire();
                }
                setTool("select");
                select(line.id);
                return commit(d.newLine ? [...next, line] : replace(line));
            }
            if (d.copies) choose(d.copies.map((n) => n.id));
            if (d.parent && preview) {
                const parent = d.parent;
                preview = preview.filter((n) => !(n.mind && n.to === d.hit.id));
                preview.push({ id: uid(), type: "arrow", from: parent.id, to: d.hit.id, mind: true, color: d.hit.color });
                if (parent.autoLayout !== false) preview = layoutMind(preview, parent.id);
            }
            if (d.stroke && preview && s.smart) preview = [...s.items, G.recognize(d.stroke)];
            if (d.hit && !d.moved && !d.pan && !d.marquee && !d.shift && !d.resize && !d.rotate && !d.stroke) {
                const now = Date.now();
                if (s.lastClick === d.hit.id && now - s.clickTime < 340) {
                    s.lastClick = null;
                    if (d.vertex != null && !d.hit.locked) return commit(replace({ ...d.hit, bend: undefined,
                        bends: G.bends(d.hit).filter((_, i) => i !== d.vertex) }));
                    return edit(d.hit);
                }
                s.lastClick = d.hit.id;
                s.clickTime = now;
            }
            if (preview) return commit(preview);
            fire();
        }

        const layers = [];
        const grid = 40 * s.zoom * (s.zoom < 0.4 ? 4 : s.zoom < 0.8 ? 2 : 1);
        for (let x = s.x % grid; x < width; x += grid)
            layers.push(ui.box({ pin: { left: x, top: 0, bottom: 0 }, w: 1, fill: "border-weak", opacity: 0.35 }));
        for (let y = s.y % grid; y < height + 120; y += grid)
            layers.push(ui.box({ pin: { left: 0, right: 0, top: y }, h: 1, fill: "border-weak", opacity: 0.35 }));

        const inkColors = ["#BD8518", "#36A778", "#558AEA", "#9863EC", "#E65188", "#ED8036"];
        const inkOf = (n) => ui.hex((!isNode(n) && n.stroke) || inkColors[n.color] || inkColors[2]);
        const panel = { fill: "bg-base", border: "border-weak", borderWidth: 1, radius: 12, shadow: "floating", raise: true };
        const accent = ui.hex("#262A34");
        const progress = s.enter ? Math.min(1, (Date.now() - s.enter.start) / 180) : 1;
        const ease = 1 - (1 - progress) ** 3;
        function caption(n, text, props) {
            if (n.ink) props.color = ui.hex(n.ink);
            const span = (value, style) => n.mono || n.italic || n.underline
                ? ui.rich([{ text: value, mono: n.mono, italic: n.italic, underline: n.underline }], style)
                : ui.text(value, style);
            if (!text || (!n.marks?.length && !n.highlight && !n.paper)) return span(text, props);
            const parts = runs(n, text).map(m => {
                const ink = m.ink || n.ink, bg = m.highlight || n.highlight;
                return ui.row({ fill: bg ? ui.hex(bg) : undefined, maxW: n.w ? n.w * s.zoom - Math.min(n.h * 0.3, 24) * s.zoom : labelWidth(n), shrink: false }, [
                    span(text.slice(m.start, m.end), { ...props, w: undefined, color: ink ? ui.hex(ink) : bg ? accent : props.color }),
                ]);
            });
            return ui.row({ w: "full", align: "center", justify: props.textAlign, wrap: true, fill: n.paper ? ui.hex(n.paper) : undefined }, parts);
        }
        function drawNode(n) {
            const { x, y } = screen(n), w = n.w * s.zoom, h = n.h * s.zoom;
            if (x + w < 0 || y + h < 0 || x > width || y > height + 120) return;
            const moving = n.ghost || (!!s.drag && originalItems.get(n.id) !== n);
            const active = s.ids.has(n.id), hover = !s.drag && n.id === s.hover || s.drag?.parent?.id === n.id;
            const task = tasksById.get(n.taskId);
            const sticky = n.type === "sticky", card = n.type === "task", frame = n.type === "frame";
            const label = s.edit === n.id ? "" : !card ? n.text : task ? taskTitleOf(task) : "Задача недоступна";
            const status = task && columns.find((c) => c.id === noteColumn(task, columns));
            const tint = ui.hex(colors[n.color] || colors[0]);
            const radius = G.radius(n) * s.zoom;
            const stroke = n.stroke ? ui.hex(n.stroke) : card || frame ? "border-base" : inkOf(n);
            const contentZoom = n.kanban ? s.zoom * boardScale(n) : s.zoom;
            const font = (size) => Math.max(5, size * contentZoom);
            const fill = n.transparent ? undefined : n.fill ? ui.hex(n.fill) : sticky || n.heading ? tint
                : n.type === "text" || (frame && !n.board) ? undefined : "bg-base";
            const border = active || hover ? "accent" : stroke;
            const borderWidth = active ? Math.max(2, n.borderWidth || 0) : hover ? 1
                : n.borderWidth ?? (n.stroke ? 1.5 : sticky || n.heading || n.type === "text" ? 0 : 1.5);
            const image = shapeImage(n, fill, border, borderWidth);
            const opacity = n.ghost ? 0.5 : n.opacity ?? 1;
            const activity = n.ghost ? [] : toolOverlay("canvas", target(n.id), w, h);
            if (image != null) layers.push(ui.image({ key: moving ? "outline-preview:" + n.id + ":" + x + ":" + y : "outline-" + n.id, image, fit: "fill", opacity,
                layout: moving ? false : undefined,
                enter: moving ? "none" : undefined, exit: moving ? "none" : undefined,
                pin: { left: x - w * 0.02, top: y - h * 0.02 }, w: w * 1.04, h: h * 1.04, rotate: n.angle || 0 }));
            layers.push(ui.col({
                // Avoid restarting Rune's tween for each preview update.
                key: moving ? "canvas-preview:" + n.id + ":" + x + ":" + y : "canvas-" + n.id,
                pin: { left: x, top: y }, w, h, radius, clip: radius, rotate: n.angle || 0,
                opacity, layout: moving ? false : undefined,
                enter: moving ? "none" : undefined, exit: moving ? "none" : undefined,
                pad: Math.min(h * 0.15, 12 * contentZoom), gap: 5 * contentZoom,
                scale: !n.kanban && s.enter?.id === n.id ? 0.96 + 0.04 * ease : 1,
                fill: image == null ? fill : undefined, border, borderWidth: image == null ? borderWidth : 0,
                shadow: active && s.drag?.hit?.id === n.id ? "floating" : sticky || card ? "overlay" : undefined,
                align: card || frame ? "start" : "center", justify: n.valign || (frame ? "start" : "center"),
            }, [
                ...(frame && n.board ? [ui.row({ w: "full", align: "center", gap: 8 * contentZoom }, [
                    ui.icon("notes-kanban", { size: font(15), color: "accent" }),
                    caption(n, label, { size: font(15), weight: "semibold", grow: 1, truncate: true, textAlign: "start" }),
                ])] : [caption(n, label || "", { size: font(n.font || (n.type === "text" ? 20 : card || n.heading ? 13 : 15)),
                    w: "full", wrap: true, maxLines: Math.max(1, Math.floor(n.h / 22) - (card ? 1 : 0)),
                    textAlign: n.align || (card || frame ? "start" : "center"),
                    weight: frame || n.bold ? "semibold" : "medium", color: sticky || n.heading ? accent : n.type === "text" ? inkOf(n) : "text-base" })]),
                ...(status ? [ui.row({ align: "center", gap: 5 * s.zoom, w: "full" }, [
                    ui.box({ w: 7 * s.zoom, h: 7 * s.zoom, radius: 8, fill: status.color || "accent" }),
                    ui.text(status.title, { size: font(11), color: "text-weak", truncate: true, grow: 1 }),
                ])] : []),
                ...(task && !activity.length ? readOverlay(task, w, h) : activity),
            ]));
            if (n.comment || n.url) layers.push(ui.icon(n.comment ? "speech-bubble" : "link", {
                pin: { left: x + w - 16, top: y - 18 }, size: 15, color: "accent", help: n.comment || n.url,
            }));
            if (n.locked || n.collapsed) layers.push(ui.text(n.collapsed ? "+ ветка" : "🔒", {
                pin: { left: x + 4, top: y - 16 }, size: 11, color: "text-weak",
            }));
        }
        function line(a, b, fill, thickness, key, beam) {
            const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
            if (!length || Math.max(a.x, b.x) < 0 || Math.min(a.x, b.x) > width || Math.max(a.y, b.y) < 0 || Math.min(a.y, b.y) > height + 120) return;
            layers.push(ui.box({ key, layout: false, enter: "none", exit: "none", pin: { left: (a.x + b.x - length) / 2, top: (a.y + b.y - thickness) / 2 },
                rotate: Math.atan2(dy, dx) * 180 / Math.PI, w: length + 1, h: thickness, fill, ...beam }));
        }

        const segments = [];
        function drawLine(item) {
            const points = path(item).map(screen).filter((p, i, list) => !i || G.distance(p, list[i - 1]) > 0.001);
            if (points.length < 2) return;
            const ink = s.ids.has(item.id) || item.id === s.hover ? "accent" : inkOf(item);
            const activity = item.id && lineActivity(target(item.id));
            const length = activity ? points.reduce((sum, p, i) => i ? sum + G.distance(points[i - 1], p) : 0, 0) : 0;
            const beamEnd = length * (activity?.phase || 0);
            const beamStart = beamEnd - Math.min(70, length / 3);
            let travelled = 0;
            const previousSegments = segments.length;
            const thickness = (item.thickness || 2) + (s.ids.has(item.id) ? 1 : 0);
            // Keep each rotated piece attached to its own path when sibling layers change.
            const id = "path-" + (item.id || "preview") + "-";
            function head(a, b, end, tip) {
                if (tip === "none") return;
                if (tip === "dot" || tip === "diamond") {
                    layers.push(ui.box({ key: id + end, pin: { left: b.x - 5, top: b.y - 5 }, w: 10, h: 10,
                        radius: tip === "dot" ? 5 : 0, rotate: tip === "dot" ? 0 : 45, fill: ink }));
                    return;
                }
                const angle = Math.atan2(a.y - b.y, a.x - b.x);
                for (const sign of [-1, 1]) line(b, { x: b.x + 12 * Math.cos(angle + sign * 0.5),
                    y: b.y + 12 * Math.sin(angle + sign * 0.5) }, ink, thickness, id + end + sign);
            }
            for (let i = 1; i < points.length; i++) {
                const a = points[i - 1], b = points[i];
                if (item.dashed) {
                    const len = G.distance(a, b);
                    for (let j = 0; j < len; j += Math.max(14, len / 180)) {
                        line(G.onPath([a, b], j / len), G.onPath([a, b], (j + 8) / len), ink, thickness, id + i + "-dash-" + j);
                    }
                } else line(a, b, ink, thickness, id + i);
                if (activity) {
                    const len = G.distance(a, b);
                    if (travelled < beamEnd && travelled + len > beamStart) {
                        const start = G.onPath([a, b], (beamStart - travelled) / len);
                        const end = G.onPath([a, b], (beamEnd - travelled) / len);
                        line(start, end, undefined, thickness + 2, id + "beam-" + i, {
                            gradient: [travelled <= beamStart ? ui.hex("#00000000") : "accent", "accent",
                                travelled + len >= beamEnd ? "text-strong" : "accent"], angle: 90, opacity: activity.fade,
                        });
                    }
                    travelled += len;
                }
                if (item.type === "arrow" && item.style !== "curve" && !item.mind) {
                    if (s.jumps && item.jumps !== false) for (let j = 0; j < previousSegments; j++) {
                        const [c, d, other] = segments[j];
                        const cross = G.crossing(a, b, c, d);
                        if (!cross) continue;
                        const jump = id + i + "-over-" + other;
                        layers.push(ui.box({ key: jump, pin: { left: cross.x - 6, top: cross.y - 6 }, w: 12, h: 12, radius: 6, fill: "bg-weak" }));
                        const angle = Math.atan2(b.y - a.y, b.x - a.x);
                        const at = (t) => G.shift(cross, Math.cos(angle + t) * 6, Math.sin(angle + t) * 6);
                        for (let k = 0; k < 6; k++) line(at(k * Math.PI / 6), at((k + 1) * Math.PI / 6), ink, thickness, jump + "-" + k);
                    }
                    segments.push([a, b, id + i]);
                }
            }
            if (activity) {
                const { phase, fade } = activity;
                const at = G.onPath(points, phase);
                layers.push(ui.box({ key: id + "ai", pin: { left: at.x - 5, top: at.y - 5 }, w: 10, h: 10,
                    radius: 5, fill: "accent", border: "text-strong", borderWidth: 1, opacity: fade }));
            }
            if (item.type !== "arrow") return;
            const last = points.length - 1;
            const { startTip, endTip } = tips(item);
            head(points[last - 1], points[last], "end", endTip);
            head(points[1], points[0], "start", startTip);
            if (item.text && s.edit !== item.id) {
                const pos = G.onPath(points, item.labelAt);
                const w = labelWidth(item);
                layers.push(ui.row({ key: id + "label", pin: { left: pos.x - w / 2, top: pos.y - 12 },
                    scale: s.zoom, fill: "bg-base", radius: 5, w, h: 24, align: "center" }, [
                    caption(item, item.text, { size: 12, w: "full", truncate: true, textAlign: "center" }),
                    ...toolOverlay("canvas", target(item.id), w, 24),
                ]));
            }
        }
        for (const n of items) isNode(n) ? drawNode(n) : drawLine(n);
        const drag = s.drag;
        const dot = (p, r, fill, round = true) => {
            const at = screen(p);
            layers.push(ui.box({ pin: { left: at.x - r, top: at.y - r }, w: 2 * r, h: 2 * r,
                radius: round ? r : 2, fill, border: "accent", borderWidth: 1.5 }));
        };
        function outline(b, fill) {
            const p = screen(b);
            layers.push(ui.box({ pin: { left: p.x, top: p.y }, w: b.w * s.zoom, h: b.h * s.zoom,
                border: "accent", borderWidth: 1, fill, radius: 3 }));
        }
        if (drag?.node || (placing && s.pointer && !drag)) {
            const node = drag?.node || draft(s.sticker ? world(s.sticker.position) : s.pointer);
            drawNode({ ...node, id: "preview", ghost: true });
        }
        if (drag?.lasso) {
            const pts = drag.lasso.map(screen);
            pts.forEach((p, i) => line(p, pts[(i + 1) % pts.length], "accent", 1));
        } else if (drag?.area) outline(drag.area, ui.hex("#5599FF22"));
        if (rect && !s.edit && !s.menu && !drag && s.tool === "select") {
            if (!single) outline(rect);
            for (const side of G.corners) dot(G.handle(rect, side), 4, "bg-base", false);
            if (single && single.type !== "frame") {
                dot(rotateHandle(rect), 5, "bg-base");
                for (const side of G.sides) {
                    const p = anchor(rect, side);
                    dot(p, 5, "accent");
                }
            }
        }
        if (arrowPoints.length && !drag && !s.edit) {
            dot(arrowPoints[0], 6, "accent");
            dot(arrowPoints[arrowPoints.length - 1], 6, "accent");
            for (const p of G.bends(single)) dot(p, 5, "bg-base");
            if (!G.bends(single).length && !single.text) dot(G.onPath(arrowPoints), 5, "bg-base");
        }
        if (drag?.line || s.tool === "arrow") {
            const link = drag?.link || (s.pointer && G.attach(nodes, s.pointer, 14 / s.zoom));
            const target = nodes.get(link?.id);
            if (s.pending && s.pointer && !drag) drawLine(G.endpoint(G.endpoint({ type: "arrow", style: s.arrowStyle, endTip: s.arrowEnd, color: s.color }, "from", s.pending), "to", link));
            if (target) for (const side of [...G.corners, "auto"]) {
                dot(side === "auto" ? G.center(target) : G.edge(target, side), side === link.side ? 7 : 4, side === link.side ? "accent" : "bg-base");
            }
        }
        for (const { axis, at } of drag?.guides || []) {
            const pos = at * s.zoom + s[axis];
            const pin = axis === "x" ? { left: pos, top: 0, bottom: 0 } : { top: pos, left: 0, right: 0 };
            layers.push(ui.box({ pin, ...(axis === "x" ? { w: 1 } : { h: 1 }), fill: "accent" }));
        }
        if (drag?.moved && (drag.move || drag.resize || drag.node)) {
            const b = drag.node || selectedBox;
            if (drag.move && b && s.guides) {
                const gaps = {};
                for (const n of nodes.values()) {
                    if (drag.move.has(n.id)) continue;
                    for (const axis of ["x", "y"]) {
                        const size = axis === "x" ? "w" : "h", other = axis === "x" ? "y" : "x", span = axis === "x" ? "h" : "w";
                        const lo = Math.max(b[other], n[other]), hi = Math.min(b[other] + b[span], n[other] + n[span]);
                        if (hi <= lo) continue;
                        const before = n[axis] < b[axis];
                        const start = before ? n[axis] + n[size] : b[axis] + b[size];
                        const end = before ? b[axis] : n[axis], gap = end - start, id = axis + before;
                        if (gap <= 0 || gap * s.zoom > 280 || gaps[id]?.gap <= gap) continue;
                        const at = (v) => screen({ [axis]: v, [other]: (lo + hi) / 2 });
                        gaps[id] = { gap, a: at(start), b: at(end) };
                    }
                }
                for (const { gap, a, b: to } of Object.values(gaps)) {
                    line(a, to, "accent", 1);
                    layers.push(ui.text(String(Math.round(gap)), { pin: { left: (a.x + to.x) / 2 + 3, top: (a.y + to.y) / 2 - 16 },
                        size: 11, color: "accent", weight: "semibold" }));
                }
            }
            if (b) layers.push(ui.text(drag.move ? "Δ " + Math.round(drag.current.x - drag.p.x) + " · " + Math.round(drag.current.y - drag.p.y)
                : Math.round(b.w) + " × " + Math.round(b.h), { pin: { left: screen(b).x, top: screen(b).y - 20 }, size: 12, color: "accent" }));
        }
        const narrow = width < 520;
        const size = height < 475 ? 28 : 34;
        const image = surfaceImage();
        const zoom = () => s.camera?.to.zoom ?? s.zoom;
        function setTool(tool) {
            s.sticker = null;
            s.tool = tool;
            select(null);
            s.drag = s.preview = s.pending = s.lastClick = null;
            fire();
        }
        function undo() { return commit(s.undo[s.undo.length - 1], s.undo); }
        function redo() { return commit(s.redo[s.redo.length - 1], s.redo); }
        function remove() {
            if (!selection.length || locked) return;
            const ids = new Set(selection.map((n) => n.id));
            select(null);
            return commit(s.items.filter((n) => !ids.has(n.id) && !ids.has(n.from) && !ids.has(n.to)));
        }
        function duplicate() {
            if (!locked) return insert(objects(s.ids), 28, 28);
        }
        function paste(p) {
            if (!s.clipboard?.length) return;
            const b = G.bounds(s.clipboard);
            return insert(s.clipboard, b ? p.x - b.x : 24, b ? p.y - b.y : 24);
        }
        function keyDown(e) {
            if (s.edit) return;
            const key = e.key.toLowerCase();
            if (key === "escape") {
                if (s.menu || s.layers || s.help) { s.menu = null; s.layers = s.help = false; return fire(); }
                if (focused && !selected && !s.help && s.tool === "select") return toggleFocus();
                return setTool("select");
            }
            if (s.saving || s.drag || s.menu) return;
            if (key === " ") { s.space = true; return fire(); }
            if (e.mod) {
                if (key === "z") return e.shift ? redo() : undo();
                if (key === "y") return redo();
                if (key === "d") return duplicate();
                if (key === "a") { choose(items.filter((n) => !n.locked).map((n) => n.id)); return fire(); }
                if (key === "c" || key === "x") {
                    s.clipboard = objects(s.ids);
                    if (key === "x") return remove();
                }
                if (key === "v") return paste(s.pointer || world(center));
                if (key === "g" && selection.length > 1 && !locked) return update(s.ids, { group: e.shift ? null : uid() });
                if (key === "l" && e.shift && selection.length) return update(s.ids, { locked: !locked });
                return;
            }
            if (key === "delete" || key === "backspace") return remove();
            if (key === "tab" && single && isNode(single) && !locked) return addBranch(single);
            if (key === "enter" && single?.mind && !locked) {
                const parent = nodes.get(items.find((n) => n.mind && n.to === single.id)?.from);
                if (parent) return addBranch(parent);
            }
            if (key === "enter" && single) return edit(single);
            if (key === "s") return flyout("shapes")();
            if (key === "v") setTool("select");
            if (key === "h") setTool("hand");
            if (key === "p") setTool("pen");
            if (key === "a" || key === "l") { s.arrowEnd = "arrow"; setTool("arrow"); }
            if (key === "f") fit();
            if (key === "n") return add("sticky");
            if (key === "t") return add("text");
        }
        if (image != null) layers.push(ui.surface({
            key: "canvas-input", image, fit: "fill", pin: { top: 0, bottom: 0, left: 0, right: 0 },
            cursor: s.drag?.pan ? "grabbing" : s.space || s.tool === "hand" ? "grab"
                : s.tool !== "select" ? "crosshair" : s.hover ? "move" : "default",
            onPointerDown: down, onPointerMove: move, onPointerUp: up, onKeyDown: keyDown,
            onKeyUp: (e) => { if (e.key === " ") { s.space = false; fire(); } },
            onScroll: (e) => { if (!s.drag && e.dy) zoomAt(e, zoom() * Math.exp(e.dy * 0.0015), 120); },
        }));
        const board = items.find(n => n.kanban);
        if (board && renderKanban) {
            // Fit the board uniformly, using surplus space for more rows or columns.
            const at = screen(board);
            if (at.x < width && at.y < height && at.x + board.w * s.zoom > 0 && at.y + board.h * s.zoom > 0) {
                const scale = boardScale(board);
                const w = board.w / scale - 20, h = board.h / scale - 46;
                const zoom = s.zoom * scale;
                layers.push(ui.col({ key: "canvas-kanban", pin: { left: at.x + 10 * zoom, top: at.y + 36 * zoom },
                    w, h, origin: { x: 0, y: 0 }, scale: zoom, clip: true, layout: false }, [renderKanban(h)]));
            }
        }
        if (s.edit && selected) {
            const p = isNode(selected) ? G.center(selected) : G.onPath(path(selected), selected.labelAt);
            const at = p ? screen(p) : center;
            layers.push(ui.text("Выделите фрагмент и нажмите Enter для оформления", {
                pin: { left: 68, bottom: 14 }, size: 11, color: "text-weak",
            }));
            const w = Math.min(width - 12, Math.max(44, selected.w ? selected.w * s.zoom - 18 : 200));
            layers.push(ui.row({ key: "canvas-editor", w, h: 26, align: "center", rotate: selected.angle || 0,
                scale: selected.type === "arrow" ? s.zoom : 1,
                pin: { left: at.x - w / 2, top: selected.type === "frame" ? screen(selected).y + 6 : at.y - 13 } }, [
                ui.field({ key: "canvas-text", variant: "bare", editor, grow: 1, minW: 0, label: "Текст объекта",
                    keys: ["Escape"], onSubmit: () => finishEdit?.(false) }),
            ]));
        }
        const toolbarIcons = {
            plus: "plus", minus: "minus", close: "close", lock: "lock", trash: "outline-trash", check: "check",
            expand: "expand", collapse: "collapse", link: "link", list: "bullet-list", edit: "edit", more: "outline-dots",
            help: "help", bubble: "speech-bubble", text: "outline-text", branch: "branch",
            cursor: "select-element", pen: "pencil-line", task: "checklist", appearance: "sliders", fit: "outline-maximize",
            undo: "outline-undo", reverse: "refresh", template: "notes-kanban", rect: "canvas-round",
        };
        function icon(name, label, action, opts = {}) {
            const disabled = opts.disabled || (s.saving && !opts.camera);
            const press = disabled ? undefined : action;
            return ui.frame({
                key: "btn-" + name, w: opts.w || size, h: opts.h || size, radius: 8, align: "center", justify: "center",
                role: "button", focusable: !disabled, label, help: opts.help || label, shrink: false,
                cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.35 : 1,
                hover: disabled ? undefined : "surface-hover", hoverTransition: reduced() ? 0 : 0.12,
                fill: opts.active || name === s.tool ? "surface-selected" : undefined, onPress: press,
                keys: ["Enter", "Space"], onKey: press,
            }, [opts.content || ui.icon(toolbarIcons[name] || "canvas-" + name, { size: opts.iconSize || (size === 28 ? 16 : 18),
                color: opts.color || (opts.active ? "accent" : opts.danger ? "status-danger" : "text-base") })]);
        }
        const rule = () => ui.box({ w: 1, h: 18, fill: "border-weak", shrink: false });
        const tool = (name, label, shortcut) => icon(name, label, () => setTool(name), {
            active: s.tool === name, help: label + "  ·  " + shortcut,
        });
        const flyout = kind => () => showMenu({ x: size + 28, y: Math.max(58, center.y - 92) }, kind);
        const tools = [
            icon("cursor", "Курсор", () => setTool("select"), { active: s.tool === "select", help: "Курсор  ·  V" }),
            tool("hand", "Рука", "H"),
            tool("lasso", "Лассо", "Выделить контуром"),
            icon("sticky", "+ Стикер", () => add("sticky"), { help: "Стикер  ·  N" }),
            icon("text", "Текст", () => add("text"), { help: "Текст  ·  T" }),
            icon("shapes", "Фигуры", flyout("shapes"), { active: ["rect", "circle"].includes(s.tool) }),
            icon("arrow", "Стрелка", flyout("arrows"), { help: "Стрелка · A" }),
            tool("pen", "Перо", "P"),
            icon("frame", "Рамка", () => add("frame"), { help: "Рамка · перемещение группы" }),
            icon("task", "+ Задача", () => add("task"), { disabled: !tasks.length, help: tasks.length ? "Задача из Kanban" : "В этой области нет задач" }),
            icon("template", "Kanban", kanban, { active: s.tool === "kanban" }),
            icon("branch", "Mind Flow", mindFlow),
            icon("layers", "Слои", () => { s.layers = !s.layers; s.help = false; fire(); }, { active: s.layers }),
            icon("map", "Мини-карта", () => { s.map = !s.map; fire(); }, { active: s.map }),
        ];
        const railHeight = Math.min(Math.max(62, height - 116), tools.length * (size + 2) + 8);
        layers.push(ui.col({ ...panel, key: "canvas-tools", pin: { left: 12, top: Math.max(56, (height - railHeight) / 2) },
            w: size + 10, h: railHeight, pad: 5, gap: 2, scrollY: true }, tools));
        const title = scope ? projectTitle(scope) : "Global";
        const boardActivity = toolOverlay("canvas-board", identity, undefined, 38);
        if (width >= 330) layers.push(ui.row({
            ...panel, key: "canvas-title", pin: { top: 12, left: 12 }, h: 38, px: 12, align: "center", gap: 8,
            maxW: Math.min(width - 156, 330),
        }, [
            ...boardActivity,
            ui.icon("notes-board", { size: 17, color: "accent" }),
            ui.text(title, { size: 13, weight: "semibold", truncate: true, minW: 0 }),
            ...(!narrow ? [rule(), ui.text(s.saving ? "Сохранение…" : boardActivity.length ? "ИИ · Canvas" : nodes.size + " на холсте", { size: 11, color: "text-weak" })] : []),
        ]));
        layers.push(ui.row({ ...panel, key: "canvas-history", pin: { top: 12, right: 12 }, align: "center", gap: 3, pad: 4 }, [
            icon("undo", "Отменить", undo, { disabled: !s.undo.length, help: "Отменить  ·  Ctrl Z" }),
            icon("redo", "Повторить", redo, { disabled: !s.redo.length, help: "Повторить  ·  Ctrl Shift Z" }),
            rule(), icon(focused ? "collapse" : "expand", focused ? "Показать вкладки" : "Режим фокуса", toggleFocus, { camera: true }),
        ]));
        layers.push(ui.row({ ...panel, key: "canvas-zoom", pin: { bottom: 12, right: 12 }, pad: 4, gap: 2, align: "center" }, [
            icon("fit", "Вписать", () => fit(), { help: "Вписать в окно  ·  F", camera: true }),
            rule(), icon("minus", "Уменьшить", () => zoomAt(center, zoom() / 1.2), { camera: true, disabled: zoom() <= 0.2 }),
            button(Math.round(s.zoom * 100) + "%", () => zoomAt(center, 1), { key: "canvas-scale", variant: "ghost", help: "Сбросить масштаб" }),
            icon("plus", "Увеличить", () => zoomAt(center, zoom() * 1.2), { camera: true, disabled: zoom() >= 3 }),
            ...(width > 320 ? [rule(), icon("help", "Подсказки", () => { s.help = !s.help; fire(); }, { active: s.help, camera: true })] : []),
        ]));
        if (s.help) layers.push(ui.col({ ...panel, key: "canvas-help", pin: { bottom: 66, right: 12 }, w: 250, pad: 14, gap: 9 }, [
            ui.text("Управление холстом", { size: 14, weight: "semibold" }),
            ...["ЛКМ · выделение, ПКМ · меню", "Тяните ПКМ или пробел · обзор", "Колесо · масштаб у курсора", "Двойной клик · текст", "Tab / Enter · ветка / сосед",
                "V  Курсор     N  Стикер     T  Текст", "A  Стрелка     P  Перо     F  Вписать", "Ctrl D  Копия     Del  Убрать", "Esc  Снять выделение / выйти"].map((text) => ui.text(text, { size: 12, color: "text-weak" })),
        ]));
        if (!all.length && s.tool === "select" && !s.help && !s.drag && !s.menu) {
            const w = Math.max(130, Math.min(330, width - 88));
            layers.push(ui.col({ key: "canvas-start", pin: { left: (width - w + 44) / 2, top: Math.max(60, center.y - 58) },
                w, align: "center", gap: 10, raise: true }, [
                ui.icon("notes-board", { size: 28, color: "accent" }),
                ui.text("С чего начнём?", { size: narrow ? 15 : 19, weight: "semibold" }),
                ui.row({ align: "center", justify: "center", gap: 6, wrap: true, w: "full" }, [
                    button("Kanban", kanban, { variant: "primary", icon: "notes-kanban" }),
                    button("Mind Flow", mindFlow, { variant: "neutral", icon: "branch" }),
                    button("Стикер", () => add("sticky"), { variant: "neutral", icon: "canvas-sticky" }),
                ]),
            ]));
        }
        const fragment = single && s.fragment?.id === single.id && s.fragment.text === single.text ? s.fragment : null;
        if (!s.help && !s.drag && !s.menu && !s.edit && !locked && ((selected && s.tool === "select") || s.tool === "pen")) {
            const hasNode = single && isNode(single);
            const controls = [];
            const patch = attrs => update(s.ids, attrs);
            const menu = kind => () => showMenu({ x: Math.max(left, Math.min(left + w - 196, pos.x)), y: top + size + 10 }, kind);
            const toolButton = (name, label, kind, opts) => icon(name, label, menu(kind), opts);
            const paint = (kind, label, color, ring) => icon(kind, label, menu(kind), { content: ui.box({
                w: 19, h: 19, radius: 10, fill: ring ? undefined : color, border: ring ? color : "border-base", borderWidth: ring ? 3 : 1,
            }) });
            const textButton = (kind, label, value, w = size) => icon(kind, label, menu(kind), { w,
                content: ui.text(value, { size: 12, weight: "medium", truncate: true }) });
            const convert = () => toolButton("convert", "Преобразовать", "convert");
            const arrow = single?.type === "arrow";
            if (arrow) {
                const { startTip, endTip } = tips(single);
                const tip = (kind, label, value) => textButton(kind, label, ({ none: "Нет", dot: "●", diamond: "◇" })[value] || (kind === "startTip" ? "←" : "→"), 40);
                controls.push(tip("startTip", "Начало линии", startTip),
                    icon("reverse", "Поменять наконечники", () => patch({ startTip: endTip, endTip: startTip })),
                    tip("endTip", "Конец линии", endTip), rule(),
                    toolButton(single.style || (single.mind ? "elbow" : "straight"), "Строение стрелки", "route"),
                    toolButton("appearance", "Вид стрелки", "arrowAppearance"),
                    paint("stroke", "Цвет линии", inkOf(single)), rule());
                if (!single.mind) controls.push(toolButton("insert", "Вставить фигуру", "insert"));
                controls.push(icon("label", "Подпись", () => edit(single)), toolButton("highlight", "Оформление подписи", "paint"),
                    rule(), convert());
            } else if (hasNode) {
                if (single.type === "task") controls.push(icon("edit", "Открыть", () => edit(single)));
                else {
                    if (!single.kanban && !single.mind && single.type !== "frame") {
                        controls.push(toolButton(single.shape || (single.type === "circle" ? "circle" : "square"), "Форма", "replace"), convert(), rule());
                    }
                    controls.push(textButton("fontFace", "Шрифт", Theme.Font(single.mono ? "mono" : "sans") || "Rune", 86),
                        textButton("fontSize", "Размер шрифта", String(single.font || (single.type === "text" ? 20 : 15))),
                        toolButton("bold", "Начертание", "fontStyle", { active: single.bold || single.italic || single.underline }),
                        toolButton("align", "Выравнивание", "align"), toolButton("valign", "По вертикали", "valign"));
                    if (!single.kanban) controls.push(toolButton("list", "Список", "list"));
                    controls.push(toolButton("link", "Ссылка", "link", { active: !!single.url }), rule(),
                        toolButton("text", "Цвет текста", "ink", { color: single.ink && ui.hex(single.ink) }),
                        toolButton("highlight", "Подсветка", "highlight"));
                }
                controls.push(paint("stroke", "Граница", single.stroke ? ui.hex(single.stroke) : inkOf(single), true),
                    paint("fill", "Заливка", single.transparent ? undefined : single.fill ? ui.hex(single.fill)
                        : single.type === "sticky" ? ui.hex(colors[single.color]) : "bg-base"),
                    rule(), toolButton("bubble", "Комментарий", "comment", { active: !!single.comment }));
                if (!single.kanban) controls.push(icon("branch", "Добавить ветку", () => addBranch(single)));
            }
            if (selected) controls.push(icon("lock", "Заблокировать", () => patch({ locked: true })),
                icon("more", "Действия", () => showMenu({ x: left, y: top })), icon("trash", "Убрать", remove, { danger: true }));
            const swatches = hasNode || arrow ? [] : colors.map((hex, i) => {
                const active = (selected?.color ?? s.color) === i;
                const paint = () => {
                    if (s.saving) return;
                    s.color = i;
                    if (selected) return update(s.ids, { color: i, ...(selected.type === "arrow" ? { stroke: null } : {}) });
                    fire();
                };
                return ui.frame({ key: "ink-" + i, w: 20, h: 20, radius: 10, fill: ui.hex(hex), help: names[i],
                    border: "accent", borderWidth: active ? 2 : 0, role: "button", focusable: true, label: names[i],
                    cursor: "pointer", align: "center", justify: "center", keys: ["Enter", "Space"], onKey: paint, onPress: paint,
                }, active ? [ui.icon("check", { size: 12, color: accent })] : []);
            });
            const w = Math.min(width - 80, (swatches.length ? 166 : 16) + controls.length * (size + 2));
            const pos = hasNode ? screen(selected) : arrowPoints.length ? screen(G.onPath(arrowPoints)) : selectedBox ? screen(selectedBox) : { x: center.x, y: 120 };
            const left = Math.max(66, Math.min(width - w - 10, pos.x + (hasNode ? selected.w * s.zoom / 2 : 0) - w / 2));
            const below = hasNode ? pos.y + selected.h * s.zoom + 36 : 62;
            const top = Math.max(58, Math.min(height - 112, pos.y > 146 ? pos.y - 86 : below));
            layers.push(ui.row({ ...panel, key: "canvas-selection", pin: { left, top }, w, pad: 6, align: "center", justify: "center",
                wrap: true, gap: 2, opacity: 0.6 + ease * 0.4, offset: { x: 0, y: 5 * (1 - ease) } }, [
                ...swatches, ...controls,
            ]));
        }
        const hint = image == null ? "Поверхность недоступна" : placing ? defaults[s.tool] + " · клик или протяжка"
            : s.tool === "arrow" ? (s.pending ? "Выберите конец стрелки" : "Выберите начало стрелки") : "";
        if (hint) layers.push(ui.row({ ...panel, key: "canvas-tip", pin: { top: 64, left: Math.max(64, center.x - 90) },
            align: "center", px: 10, gap: 4 }, [
            ui.text(hint, { size: 12 }), icon("close", "Отмена", () => setTool("select")),
        ]));
        if (s.map && !s.help && !s.layers && width > 280) {
            const viewport = { ...world({ x: 0, y: 0 }), w: width / s.zoom, h: height / s.zoom };
            const b = G.bounds([...items, viewport]);
            const scale = Math.min(164 / b.w, 94 / b.h);
            const mx = 88 - (b.x + b.w / 2) * scale, my = 53 - (b.y + b.h / 2) * scale;
            const miniature = (n, active) => ui.box({ pin: { left: mx + n.x * scale, top: my + n.y * scale },
                w: Math.max(2, n.w * scale), h: Math.max(2, n.h * scale), radius: 2,
                fill: active ? ui.hex("#558AEA22") : inkOf(n), opacity: n.type === "frame" ? 0.25 : 1,
                border: active ? "accent" : undefined, borderWidth: active ? 1 : 0 });
            const jump = (e) => camera({ x: center.x - (e.x - mx) * s.zoom / scale,
                y: center.y - (e.y - my) * s.zoom / scale, zoom: s.zoom }, 160);
            layers.push(ui.frame({ ...panel, key: "minimap", direction: "box", w: 176, h: 106, pin: { bottom: 68, right: 12 } }, [
                ...[...nodes.values()].map((n) => miniature(n, false)), miniature(viewport, true),
                ui.surface({ key: "map-input", image, fit: "fill", pin: { left: 0, top: 0, right: 0, bottom: 0 },
                    cursor: "pointer", onPointerDown: (e) => { jump(e); fire(); },
                    onPointerMove: (e) => { if (e.buttons & 1) { jump(e); fire(); } } }),
            ]));
        }
        if (s.layers && !s.help) {
            layers.push(ui.col({ ...panel, key: "layers", pin: { right: 12, top: 64, bottom: 64 },
                w: Math.min(248, width - 80), pad: 8, gap: 4 }, [
                ui.row({ w: "full", align: "center" }, [
                    ui.text("Слои · " + all.length, { weight: "semibold", size: 13, grow: 1 }),
                    icon("close", "Закрыть слои", () => { s.layers = false; fire(); }),
                ]),
                ui.col({ w: "full", minH: 0, grow: 1, scrollY: true, gap: 3 }, [...s.items].reverse().map((n) => {
                    const ids = new Set([n.id]);
                    const name = n.type === "task" ? tasksById.get(n.taskId)?.title : n.text;
                    const pick = () => { select(n.id); fire(); };
                    return ui.row({ key: "layer-" + n.id, w: "full", shrink: false, align: "center", gap: 2,
                        fill: s.ids.has(n.id) ? "surface-selected" : undefined, radius: 5 }, [
                        ui.frame({ grow: 1, minW: 0, py: 6, px: 4, role: "button", focusable: true,
                            label: name || defaults[n.type], onPress: pick, keys: ["Enter"], onKey: pick,
                            onContextMenu: () => { pick(); showMenu({ x: width - 420, y: 76 }); } }, [
                            ui.text(name || defaults[n.type], { size: 11, truncate: true, opacity: n.hidden ? 0.5 : 1 }),
                        ]),
                        ...toolOverlay("canvas", target(n.id), undefined, 28),
                        button(n.hidden ? "○" : "●", () => update(ids, { hidden: !n.hidden }), { variant: "ghost", help: n.hidden ? "Показать" : "Скрыть" }),
                        button(n.locked ? "◆" : "◇", () => update(ids, { locked: !n.locked }), { variant: "ghost", help: n.locked ? "Разблокировать" : "Заблокировать" }),
                        button("↑", () => { pick(); return arrange("forward"); }, { variant: "ghost", help: "Слоем выше", disabled: !!n.locked }),
                        button("↓", () => { pick(); return arrange("backward"); }, { variant: "ghost", help: "Слоем ниже", disabled: !!n.locked }),
                    ]);
                })),
            ]));
        }
        if (s.menu) {
            const entries = [], swatchAt = s.menu, location = world(s.menu);
            let extraHeight = 0;
            const entry = (title, fn, color, active = false) => {
                const run = () => { s.menu = null; fire(); return fn(); };
                entries.push(ui.frame({ key: "menu-" + entries.length, role: "button", label: title, focusable: true,
                    keys: ["Enter", "Space"], onKey: run, onPress: run, w: "full", shrink: false, h: 28, px: 9,
                    justify: "center", cursor: "pointer", radius: 5, hover: "surface-hover", hoverTransition: 0.1 }, [
                    ...(color ? [ui.box({ pin: { right: 10, top: 6 }, w: 16, h: 16, radius: 8, fill: ui.hex(color), border: "border-base", borderWidth: 1 })] : []),
                    ui.text((active ? "✓ " : "") + title, { size: 12, truncate: true, color: title === "Убрать" ? "status-danger" : "text-base" }),
                ]));
            };
            const toggle = (title, key) => entry((s[key] ? "✓ " : "") + title, () => { s[key] = !s[key]; fire(); });
            const patch = (attrs) => update(s.ids, attrs);
            const section = title => entries.push(ui.row({ h: 28, px: 9, align: "center", shrink: false }, [
                ui.text(title, { size: 11, color: "text-weak", weight: "semibold" }),
            ]));
            const iconRow = (cells, h = 40) => {
                extraHeight += h - 28;
                entries.push(ui.row({ gap: 6, w: "full", h, align: "center", justify: "center", shrink: false }, cells));
            };
            const menuIcon = (name, label, action, opts = {}, keepOpen = false) => icon(name, label, () => {
                if (!keepOpen) { s.menu = null; fire(); }
                return action();
            }, opts);
            const arrows = (apply, active, keepOpen = false) => iconRow([
                ["straight", "Прямая"], ["curve", "Кривая"], ["elbow", "Ступенчатая"],
            ].map(([style, label]) => menuIcon(style, label, () => apply(style), {
                active: style === active, w: 60, h: 52, iconSize: 22,
            }, keepOpen)), 60);
            const appearance = () => {
                const bridges = single.jumps !== false && s.jumps;
                return iconRow([
                    menuIcon("dash", single.dashed ? "Сплошная линия" : "Пунктир", () => patch({ dashed: !single.dashed }), { active: single.dashed }),
                    menuIcon("weight", "Толщина · " + (single.thickness || 2) + " px", () => showMenu(swatchAt, "weight")),
                    menuIcon("bridge", bridges ? "Отключить мостики" : "Включить мостики", () => {
                        if (!bridges) s.jumps = true;
                        return patch({ jumps: !bridges });
                    }, { active: bridges }),
                    menuIcon("appearance", "Цвет линии", () => showMenu(swatchAt, "stroke"), {
                        content: ui.box({ w: 19, h: 19, radius: 10, fill: inkOf(single), border: "border-base", borderWidth: 1 }),
                    }),
                ], 44);
            };
            const paints = { fill: "Заливка", stroke: single?.type === "arrow" ? "Линия" : "Граница", paper: "Фон текста", ink: "Цвет текста", highlight: "Подсветка" };
            const kind = s.menu.kind;
            const startLine = (style, end = "arrow") => {
                s.arrowStyle = style;
                s.arrowEnd = end;
                const menu = s.menu;
                setTool("arrow");
                if (menu) { s.menu = menu; fire(); }
            };
            const shapeGrid = ["shapes", "replace", "insert"].includes(kind);
            const shapeChoice = ([shape, text, radius]) => {
                const type = shape === "circle" ? "circle" : "rect";
                const attrs = { shape, radius, type };
                if (kind === "replace") {
                    s.menu = null;
                    if (!single.marks?.length && shapes.some(([, name]) => name === single.text)) attrs.text = text;
                    return patch(attrs);
                }
                if (kind === "insert") return splitLine(single, { ...attrs, text });
                s.shape = { ...attrs, text };
                setTool(type);
            };
            if (shapeGrid) {
                const row = cells => entries.push(ui.row({ gap: 5, w: "full", h: 40, align: "center", justify: "center", shrink: false }, cells));
                if (kind === "shapes") row([
                    icon("plain", "Линия", () => startLine("straight", "none")),
                    icon("straight", "Прямая стрелка", () => startLine("straight")),
                    icon("elbow", "Ступенчатая стрелка", () => startLine("elbow")),
                    icon("curve", "Кривая стрелка", () => startLine("curve")),
                ]);
                const count = s.menu.expanded ? shapes.length : 8;
                for (let i = 0; i < count; i += 4) {
                    row(shapes.slice(i, i + 4).map(shape => icon(shape[0], shape[1], () => shapeChoice(shape), {
                        active: (kind === "replace" ? single : s.shape)?.shape === shape[0],
                    })));
                }
                if (!s.menu.expanded) entry("Ещё фигуры", () => { s.menu = { ...swatchAt, expanded: true }; fire(); });
                if (kind === "shapes") entry("Создать диаграмму", diagram);
            } else if (kind === "startTip" || kind === "endTip") {
                section(kind === "startTip" ? "Начало линии" : "Конец линии");
                for (const [id, name] of Object.entries({ none: "Нет", arrow: "Стрелка", dot: "Точка", diamond: "Ромб" }))
                    entry((tips(single)[kind] === id ? "✓ " : "") + name, () => patch({ [kind]: id }));
            } else if (kind === "convert") {
                if (single.type === "arrow") {
                    entry("Линия", () => patch({ startTip: "none", endTip: "none" }));
                    entry("Стрелка", () => patch({ startTip: "none", endTip: "arrow" }));
                    entry("Двусторонняя стрелка", () => patch({ startTip: "arrow", endTip: "arrow" }));
                } else {
                    entry("Фигура", () => showMenu(swatchAt, "replace"));
                    for (const type of ["text", "sticky"]) entry(defaults[type], () => patch({ type, shape: null, radius: null }));
                }
            } else if (kind === "fontFace") {
                entry(Theme.Font("sans") || "Rune", () => patch({ mono: false }));
                entry(Theme.Font("mono") || "Моноширинный", () => patch({ mono: true }));
            } else if (kind === "fontSize") {
                for (const font of [10, 12, 14, 15, 16, 18, 20, 24, 32, 48, 64]) entry(String(font), () => patch({ font }));
            } else if (kind === "fontStyle") {
                for (const [key, name] of Object.entries({ bold: "Полужирный", italic: "Курсив", underline: "Подчёркнутый" }))
                    entry((single[key] ? "✓ " : "") + name, () => patch({ [key]: !single[key] }));
            } else if (kind === "align" || kind === "valign") {
                const labels = kind === "align" ? ["Слева", "По центру", "Справа"] : ["Сверху", "Посередине", "Снизу"];
                ["start", "center", "end"].forEach((value, i) => entry(labels[i], () => patch({ [kind]: value })));
            } else if (kind === "list") {
                for (const [i, label] of ["Без списка", "Маркеры", "Нумерация"].entries()) entry(label, () => {
                    const text = (single.text || "").split("\n").map((line, j) =>
                        (i === 1 ? "• " : i === 2 ? (j + 1) + ". " : "") + line.replace(/^(• |\d+\. )/, "")).join("\n");
                    return patch({ text, marks: rebase(single, text) });
                });
            } else if (kind === "link" || kind === "comment") {
                const link = kind === "link", field = link ? "url" : "comment";
                const value = single[field];
                if (value && link && /^https?:\/\/\S+$/i.test(value)) entry("Открыть ссылку", () => System.OpenExternal(value));
                if (value && !link) section(value);
                entry(value ? "Изменить" : link ? "Добавить ссылку" : "Добавить комментарий", async () => {
                    const answer = await Dialog.PromptAsync({ title: link ? "Ссылка (https://)" : "Комментарий", initial: value || "" });
                    if (answer == null) return;
                    if (link && answer && !/^https?:\/\/\S+$/i.test(answer.trim())) return showStorageError(new Error("Нужна ссылка http:// или https://"));
                    return update(new Set([single.id]), { [field]: answer.trim() || null });
                });
                if (value) entry("Удалить", () => patch({ [field]: null }));
            } else if (kind === "paint") {
                if (single.type !== "arrow") entry(paints.fill, () => showMenu(swatchAt, "fill"));
                entry(paints.stroke, () => showMenu(swatchAt, "stroke"));
                entry(paints.paper, () => showMenu(swatchAt, "paper"));
                section(fragment ? "«" + single.text.slice(fragment.start, fragment.end) + "»" : "Весь текст");
                entry(paints.ink, () => showMenu(swatchAt, "ink"));
                entry(paints.highlight, () => showMenu(swatchAt, "highlight"));
                if (fragment) entry("Весь текст", () => { s.fragment = null; showMenu(swatchAt, "paint"); });
            } else if (paints[kind]) {
                section(paints[kind]);
                const apply = value => {
                    if (kind === "fill") return patch({ fill: value, transparent: false });
                    if (kind === "stroke" && single.type !== "arrow") return patch({ stroke: value, borderWidth: single.borderWidth || undefined });
                    if (kind !== "ink" && kind !== "highlight") return patch({ [kind]: value });
                    if (fragment) {
                        const marks = runs(single, single.text, { start: fragment.start, end: fragment.end, [kind]: value });
                        return patch({ marks: marks.filter(m => m.ink || m.highlight) });
                    }
                    return patch({ [kind]: value, marks: single.marks?.map(m => ({ ...m, [kind]: undefined })) });
                };
                const palette = ["fill", "highlight", "paper"].includes(kind) ? colors : inkColors;
                [...palette, "#262A34", "#FFFFFF"].forEach((color, i) => entry(names[i] || (i === 6 ? "Чёрный" : "Белый"), () => apply(color), color));
                if (kind === "stroke") {
                    entry("Толщина", () => showMenu(swatchAt, "weight"));
                    if (single.type !== "arrow") entry("Без границы", () => patch({ borderWidth: 0 }));
                }
                if (kind === "fill") {
                    entry("Без заливки", () => patch({ transparent: true }));
                    entry("Непрозрачность", () => showMenu(swatchAt, "opacity"));
                }
                entry("Сбросить", () => apply(null));
            } else if (kind === "route") {
                section("Строение стрелки");
                arrows(style => patch({ style }), single.style || (single.mind ? "elbow" : "straight"), true);
                if (G.bends(single).length) entry("Сбросить изгибы", () => patch({ bend: null, bends: [] }));
            } else if (kind === "arrowAppearance") {
                section("Вид стрелки");
                appearance();
            } else if (kind === "weight") {
                for (const px of [1, 2, 3, 4, 6, 8]) entry(px + " px", () => patch({ [single.type === "arrow" ? "thickness" : "borderWidth"]: px }));
            } else if (kind === "opacity") {
                for (const opacity of [1, 0.75, 0.5, 0.25]) entry(Math.round(opacity * 100) + "%", () => patch({ opacity }));
            } else if (kind === "arrows") {
                section("Строение стрелки");
                arrows(style => startLine(style), s.arrowStyle || "straight", true);
            } else if (!selection.length) {
                section("Добавить");
                if (s.clipboard?.length) entry("Вставить", () => paste(location));
                entry("Добавить стикер", () => place(createNode("sticky", location, s.color)));
                entry("Добавить текст", () => place(createNode("text", location, s.color)));
                section("Холст");
                entry("Вписать всё", () => fit());
                toggle("Направляющие", "guides");
                toggle("Умное рисование", "smart");
                toggle("Мостики на пересечениях", "jumps");
                toggle("Мини-карта", "map");
                toggle("Слои", "layers");
            } else if (locked) {
                entry("Разблокировать", () => patch({ locked: false }));
            } else {
                section(single ? (single.kanban ? "Kanban" : defaults[single.type]) : "Выделение");
                if (single && single.type !== "pen") entry(single.type === "task" ? "Открыть задачу" : "Изменить текст", () => edit(single));
                if (single && single.type !== "pen") entry("Оформление", () => showMenu(swatchAt, "paint"));
                if (single?.type === "arrow") {
                    section("Строение стрелки");
                    arrows(style => patch({ style }), single.style || (single.mind ? "elbow" : "straight"), true);
                    if (G.bends(single).length) entry("Сбросить изгибы", () => patch({ bend: null, bends: [] }));
                    section("Вид стрелки");
                    appearance();
                    section("Наконечники");
                    entry("Начало линии", () => showMenu(swatchAt, "startTip"));
                    entry("Конец линии", () => showMenu(swatchAt, "endTip"));
                }
                if (single && isNode(single)) {
                    entry("Добавить ветку", () => addBranch(single));
                    if (single.mind) {
                        entry(single.collapsed ? "Развернуть ветку" : "Свернуть ветку", () => patch({ collapsed: !single.collapsed }));
                        entry("Расположить ветки", () => commit(layoutMind(s.items, single.id)));
                        entry(single.autoLayout === false ? "Включить авторазметку" : "Отключить авторазметку", () => patch({ autoLayout: single.autoLayout === false }));
                    }
                    section("Текст");
                    entry(single.bold ? "Обычный шрифт" : "Полужирный", () => patch({ bold: !single.bold }));
                    entry("Размер текста · " + (single.font || 15), () => patch({ font: ({ 12: 15, 15: 18, 18: 24, 24: 32 })[single.font || 15] || 12 }));
                    entry("Выравнивание текста", () => patch({ align: single.align === "start" ? "center" : single.align === "center" ? "end" : "start" }));
                }
                if (selection.length > 1) {
                    entry("Сгруппировать", () => patch({ group: uid() }));
                    if (selection.some((n) => n.group)) entry("Разгруппировать", () => patch({ group: null }));
                    if (selectedBox) entry("Создать рамку", () => place(createNode("frame", location, s.color, {
                        x: selectedBox.x - 22, y: selectedBox.y - 48, w: selectedBox.w + 44, h: selectedBox.h + 70,
                    })));
                    for (const [cmd, title] of Object.entries({ startx: "По левому краю", midx: "По центру X", endx: "По правому краю",
                        starty: "По верхнему краю", midy: "По центру Y", endy: "По нижнему краю", gapx: "Распределить по X", gapy: "Распределить по Y" })) {
                        entry(title, () => align(cmd));
                    }
                    for (const type of new Set(selection.map((n) => n.type))) {
                        entry("Только: " + defaults[type], () => { choose(selection.filter((n) => n.type === type).map((n) => n.id)); fire(); });
                    }
                }
                section("Объект");
                entry("Копировать", () => { s.clipboard = objects(s.ids); });
                entry("Дублировать", duplicate);
                section("Слои");
                entry("На передний план", () => arrange("front"));
                entry("Слоем выше", () => arrange("forward"));
                entry("Слоем ниже", () => arrange("backward"));
                entry("На задний план", () => arrange("back"));
                section("Доступ");
                entry("Заблокировать", () => patch({ locked: true }));
                entry("Скрыть", () => {
                    s.layers = true;
                    const ids = s.ids;
                    select(null);
                    return update(ids, { hidden: true });
                });
                entry("Убрать", remove);
            }
            const rows = shapeGrid ? (s.menu.expanded ? 3 : 2) + (kind === "shapes" ? 1 : 0) : 0;
            const w = Math.min(width - 12, shapeGrid ? 188 : ["route", "arrows", "arrowAppearance"].includes(kind) ? 248 : 224);
            const h = Math.min(height - 12, 434, entries.length * 28 + rows * 12 + extraHeight + 12);
            layers.push(ui.col({ ...panel, key: "canvas-menu", pad: 5, gap: 0, w, h, scrollY: true,
                pin: { left: G.clamp(s.menu.x, 6, width - w - 6), top: G.clamp(s.menu.y, 6, height - h - 6) } }, entries));
        }
        return ui.frame({ key: "canvas-viewport", direction: "box", w: "full", h: "full", minH: 0,
            clip: true, fill: "bg-weak", layout: false }, layers);
    };
}

module.exports = { createCanvas, canvasIdentity, createNode, rebase, isNode, shapes, tips, descendants };
