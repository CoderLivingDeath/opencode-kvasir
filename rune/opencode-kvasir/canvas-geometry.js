const node = (n) => n.type !== "pen" && n.type !== "arrow";
const center = (n) => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const shift = (p, x, y) => ({ ...p, x: p.x + x, y: p.y + y });
const corners = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const sides = ["n", "e", "s", "w"];
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function rotate(p, c, degrees) {
    if (!degrees) return p;
    const a = degrees * Math.PI / 180, dx = p.x - c.x, dy = p.y - c.y;
    return { x: c.x + dx * Math.cos(a) - dy * Math.sin(a), y: c.y + dy * Math.cos(a) + dx * Math.sin(a) };
}

function bounds(list) {
    let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
    function include(p) {
        x = Math.min(x, p.x); y = Math.min(y, p.y);
        right = Math.max(right, p.x + (p.w || 0)); bottom = Math.max(bottom, p.y + (p.h || 0));
    }
    for (const n of list) {
        if (node(n)) include(n);
        else if (n.points) n.points.forEach(include);
        else for (const p of [n.fromPoint, n.toPoint, ...bends(n)]) if (p) include(p);
    }
    return x === Infinity ? null : { x, y, w: right - x, h: bottom - y };
}
function box(a, b) {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}
function contains(rect, n) {
    return n.x >= rect.x && n.y >= rect.y && n.x + (n.w || 0) <= rect.x + rect.w && n.y + (n.h || 0) <= rect.y + rect.h;
}
const outlines = {
    diamond: "50,0 100,50 50,100 0,50",
    star: "50,0 62,35 100,37 70,60 81,100 50,76 19,100 30,60 0,37 38,35",
    triangle: "50,0 100,100 0,100",
    bubble: "0,0 100,0 100,80 40,80 18,100 18,80 0,80",
    block: "0,25 55,25 55,0 100,50 55,100 55,75 0,75",
    hexagon: "20,0 80,0 100,50 80,100 20,100 0,50",
    slant: "20,0 100,0 80,100 0,100",
    trapezoid: "20,0 80,0 100,100 0,100",
};
const polygons = new Map(Object.entries(outlines).map(([name, points]) => [name, points.split(" ").map(pair => {
    const [x, y] = pair.split(",").map(Number);
    return { x, y };
})]));
function radius(n) {
    return Math.min(n.w / 2, n.h / 2, n.type === "circle" || n.mind ? Infinity : n.radius ?? (n.type === "sticky" ? 3 : 10));
}
function inside(n, p) {
    const c = center(n), q = rotate(p, c, -n.angle), r = radius(n);
    const points = polygons.get(n.shape);
    if (points) return polygon(points, { x: (q.x - n.x) * 100 / n.w, y: (q.y - n.y) * 100 / n.h });
    return Math.hypot(Math.max(0, Math.abs(q.x - c.x) - n.w / 2 + r),
        Math.max(0, Math.abs(q.y - c.y) - n.h / 2 + r)) <= r;
}
function polygon(points, p) {
    let result = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[i], b = points[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y)) result = !result;
    }
    return result;
}
function handle(n, side, margin = 0) {
    const c = center(n);
    const x = side.includes("e") ? 1 : side.includes("w") ? -1 : 0;
    const y = side.includes("s") ? 1 : side.includes("n") ? -1 : 0;
    return rotate(shift(c, x * (n.w / 2 + margin), y * (n.h / 2 + margin)), c, n.angle);
}
function edge(n, side, target) {
    const c = center(n);
    let p;
    if (["n", "e", "s", "w"].includes(side) && target) {
        const q = rotate(target, c, -n.angle);
        const x = clamp((q.x - c.x) / (n.w / 2 || 1), -1, 1);
        const y = clamp((q.y - c.y) / (n.h / 2 || 1), -1, 1);
        p = { x: c.x + (side === "e" ? n.w / 2 : side === "w" ? -n.w / 2 : x * n.w / 2),
            y: c.y + (side === "s" ? n.h / 2 : side === "n" ? -n.h / 2 : y * n.h / 2) };
    } else p = rotate(side && side !== "auto" ? handle(n, side) : target, c, -n.angle);
    const dx = p.x - c.x, dy = p.y - c.y;
    const k = 2 * Math.max(Math.abs(dx / n.w), Math.abs(dy / n.h));
    if (!k) return handle(n, "e");
    const at = t => rotate(shift(c, dx * t / k, dy * t / k), c, n.angle);
    if (inside(n, at(1))) return at(1);
    let lo = 0, hi = 1;
    for (let i = 0; i < 16; i++) {
        const mid = (lo + hi) / 2;
        if (inside(n, at(mid))) lo = mid;
        else hi = mid;
    }
    return at(lo);
}
function attach(nodes, p, radius, exclude) {
    let best, min = radius, body;
    for (const n of nodes.values()) {
        if (n.id === exclude || n.type === "frame") continue;
        if (inside(n, p)) body = { id: n.id, side: "auto" };
        const d = distance(p, edge(n, "auto", p));
        if (d <= min) { best = { id: n.id, side: "auto" }; min = d; }
    }
    return best || body || { point: p };
}
function endpoint(n, end, link) {
    return { ...n, [end]: link.id, [end + "Side"]: link.side, [end + "Point"]: link.point };
}
function bends(n) {
    return n.bends || (n.bend ? [n.bend] : []);
}
function route(n, nodes) {
    if (n.type === "pen") return n.points;
    const a = nodes.get(n.from), b = nodes.get(n.to);
    const start = a ? center(a) : n.fromPoint, end = b ? center(b) : n.toPoint;
    if (!start || !end) return [];
    const via = bends(n);
    const ortho = n.style === "elbow" || (n.mind && !n.style);
    function port(node, side, origin, target) {
        if (!node) return origin;
        if (ortho && (!side || side === "auto")) {
            const x = target.x - origin.x, y = target.y - origin.y;
            side = n.mind || Math.abs(x) >= Math.abs(y) ? (x < 0 ? "w" : "e") : (y < 0 ? "n" : "s");
        }
        return edge(node, side, target);
    }
    const p = port(a, n.fromSide, start, via[0] || end);
    const q = port(b, n.toSide, end, via[via.length - 1] || start);
    const knots = [p, ...via, q];
    if (ortho) {
        const result = [p];
        const horizontal = (side, u, v) => side && side !== "auto" ? /e|w/.test(side) : n.mind || Math.abs(u.x - v.x) >= Math.abs(u.y - v.y);
        for (let i = 1; i < knots.length; i++) {
            const u = knots[i - 1], v = knots[i];
            const h = horizontal(i === 1 && n.fromSide, u, v);
            const finish = i === knots.length - 1 && n.toSide && n.toSide !== "auto" ? horizontal(n.toSide) : h;
            if (h !== finish) result.push(h ? { x: v.x, y: u.y } : { x: u.x, y: v.y });
            else if (h) result.push({ x: (u.x + v.x) / 2, y: u.y }, { x: (u.x + v.x) / 2, y: v.y });
            else result.push({ x: u.x, y: (u.y + v.y) / 2 }, { x: v.x, y: (u.y + v.y) / 2 });
            result.push(v);
        }
        return result;
    }
    if (n.style !== "curve") return knots;
    if (!via.length) knots.splice(1, 0, { x: (p.x + q.x) / 2 - (q.y - p.y) * 0.2, y: (p.y + q.y) / 2 + (q.x - p.x) * 0.2 });
    const result = [p];
    for (let i = 1; i < knots.length; i++) {
        const a = knots[i - 2] || p, b = knots[i - 1], c = knots[i], d = knots[i + 1] || q;
        for (let j = 1; j < 16; j++) {
            const t = j / 16, u = 1 - t;
            const at = k => b[k] + (c[k] - b[k]) * t * t * (3 - 2 * t)
                + t * u * (u * (c[k] - a[k]) - t * (d[k] - b[k])) / 2;
            result.push({ x: at("x"), y: at("y") });
        }
        result.push(c);
    }
    return result;
}
function onPath(points, t = 0.5) {
    let left = clamp(t, 0, 1) * points.reduce((total, p, i) => i ? total + distance(points[i - 1], p) : 0, 0);
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i], len = distance(a, b);
        if (len && left <= len) return shift(a, (b.x - a.x) * left / len, (b.y - a.y) * left / len);
        left -= len;
    }
    return points[points.length - 1];
}
function project(points, p, via = []) {
    let best = Infinity, length = 0, offset = 0, index = 0, next = 0;
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i], len = distance(a, b);
        if (a === via[next]) next++;
        if (!len) continue;
        const along = clamp(((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len, 0, len);
        const dist = distance(p, onPath([a, b], along / len));
        if (dist < best) { best = dist; offset = length + along; index = next; }
        length += len;
    }
    return { index, t: length ? offset / length : 0.5 };
}
function transform(n, map) {
    if (node(n)) return { ...n, ...map(n) };
    if (n.type === "pen") return { ...n, points: n.points.map(map) };
    const out = { ...n };
    if (n.bends) out.bends = n.bends.map(map);
    for (const key of ["fromPoint", "toPoint", "bend"]) if (n[key]) out[key] = map(n[key]);
    return out;
}
function resized(rect, side, p) {
    const right = rect.x + rect.w, bottom = rect.y + rect.h;
    const x = side.includes("w") ? Math.min(right - 38, p.x) : rect.x;
    const y = side.includes("n") ? Math.min(bottom - 26, p.y) : rect.y;
    return { x, y, w: Math.max(38, (side.includes("e") ? p.x : right) - x), h: Math.max(26, (side.includes("s") ? p.y : bottom) - y) };
}
function snap(rect, others, tolerance, side) {
    const delta = { x: 0, y: 0 }, guides = [];
    for (const axis of ["x", "y"]) {
        const size = axis === "x" ? "w" : "h";
        const parts = !side ? [0, 0.5, 1] : side.includes(axis === "x" ? "w" : "n") ? [0] : side.includes(axis === "x" ? "e" : "s") ? [1] : [];
        let min = tolerance, guide;
        for (const n of others) for (const k of [0, 0.5, 1]) {
            const at = n[axis] + n[size] * k;
            for (const f of parts) {
                const d = at - (rect[axis] + rect[size] * f);
                if (Math.abs(d) < min) { min = Math.abs(d); delta[axis] = d; guide = { axis, at }; }
            }
        }
        if (guide) guides.push(guide);
    }
    return { ...delta, guides };
}
function recognize(stroke) {
    const pts = stroke.points, first = pts[0], last = pts[pts.length - 1], b = bounds([stroke]);
    const size = Math.max(b.w, b.h);
    if (size < 15) return stroke;
    const length = distance(first, last);
    if (length > size * 0.85 && pts.every((p) => Math.abs((p.x - first.x) * (last.y - first.y) - (p.y - first.y) * (last.x - first.x)) < length * size * 0.075))
        return { ...stroke, points: [first, last] };
    if (length > size * 0.25 || Math.min(b.w, b.h) < 12 || pts.length < 5) return stroke;
    const c = center(b);
    const square = corners.filter((side) => side.length === 2).every((side) => pts.some((p) => distance(p, handle(b, side)) < size * 0.13));
    const round = pts.every((p) => Math.abs(Math.hypot((p.x - c.x) / b.w, (p.y - c.y) / b.h) - 0.5) < 0.12);
    return square || round ? { id: stroke.id, type: square ? "rect" : "circle", text: "", color: stroke.color, ...b } : stroke;
}
function crossing(a, b, c, d) {
    const x = b.x - a.x, y = b.y - a.y, u = d.x - c.x, v = d.y - c.y;
    const det = x * v - y * u;
    if (!det) return;
    const t = ((c.x - a.x) * v - (c.y - a.y) * u) / det;
    const k = ((c.x - a.x) * y - (c.y - a.y) * x) / det;
    if (Math.min(t, 1 - t) * distance(a, b) > 8 && Math.min(k, 1 - k) * distance(c, d) > 8)
        return shift(a, x * t, y * t);
}
module.exports = { outlines, center, distance, shift, corners, sides, clamp, rotate, bounds, box, contains, inside, polygon, handle, edge, attach, endpoint, route, bends, project, radius, onPath, transform, resized, snap, recognize, crossing };
