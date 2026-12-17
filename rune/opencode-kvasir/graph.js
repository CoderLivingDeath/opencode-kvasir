const { inScope } = require("./model");

function linkId(value) {
    try {
        return decodeURIComponent(value);
    } catch {
        return null;
    }
}

function maskCode(text) {
    let masked = String(text || "").replace(/```[\s\S]*?```/g, (match) => match.replace(/[^\n]/g, " "));
    masked = masked.replace(/~~~[\s\S]*?~~~/g, (match) => match.replace(/[^\n]/g, " "));
    masked = masked.replace(/`[^`\n]*`/g, (match) => match.replace(/[^\n]/g, " "));
    return masked;
}

function notePathOf(note) {
    if (note && typeof note.path === "string" && note.path) return note.path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (note && typeof note.relPath === "string" && note.relPath) return note.relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    return "";
}

function normalizeTitleKey(value) {
    return String(value || "").trim().toLowerCase()
        .replace(/[<>:"\\|?*]/g, " ")
        .replace(/\s+/g, " ")
        .replace(/[. ]+$/g, "");
}

function noteAliasesOf(note) {
    if (!note) return [];
    if (Array.isArray(note.aliases)) return note.aliases.map(String);
    if (note.props && Array.isArray(note.props.aliases)) return note.props.aliases.map(String);
    const body = String(note.body || "");
    const fm = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
    if (!fm) return [];
    const aliases = [];
    const lines = fm[1].split(/\r?\n/);
    let inAliases = false;
    for (const line of lines) {
        const key = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
        if (key) {
            inAliases = key[1].toLowerCase() === "aliases" || key[1].toLowerCase() === "alias";
            if (inAliases) {
                const value = key[2].trim();
                if (value.startsWith("[") && value.endsWith("]")) {
                    for (const item of value.slice(1, -1).split(",")) {
                        const text = item.trim().replace(/^["']|["']$/g, "");
                        if (text) aliases.push(text);
                    }
                    inAliases = false;
                } else if (value) {
                    const text = value.replace(/^["']|["']$/g, "").trim();
                    if (text) aliases.push(text);
                    inAliases = false;
                }
            }
            continue;
        }
        if (inAliases) {
            const item = /^\s*-\s+(.*)$/.exec(line);
            if (item) {
                const text = item[1].trim().replace(/^["']|["']$/g, "");
                if (text) aliases.push(text);
            } else if (line.trim()) inAliases = false;
        }
    }
    return aliases;
}

function isLinkableNote(note) {
    if (!note || note.deletedAt) return false;
    if (note.isVault && note.isTask && !note.isNote) return false;
    return true;
}

function linkLookup(notes, scope) {
    const includeAll = scope === "*" || scope === undefined;
    const list = notes.filter((note) => isLinkableNote(note) && (includeAll || inScope(note, scope)));
    const byId = new Map(list.map((note) => [note.id, note]));
    const byPath = new Map();
    const byTitle = new Map();
    const byAlias = new Map();
    const byNormTitle = new Map();
    const byNormAlias = new Map();
    const byBasename = new Map();
    const add = (map, key, note) => {
        if (!key) return;
        const bucket = map.get(key) || [];
        if (!bucket.includes(note)) bucket.push(note);
        map.set(key, bucket);
    };
    for (const note of list) {
        const rel = notePathOf(note);
        if (rel) {
            add(byPath, rel.toLowerCase(), note);
            add(byPath, rel.toLowerCase().replace(/\.md$/i, ""), note);
            const base = rel.toLowerCase().split("/").pop().replace(/\.md$/i, "");
            add(byPath, base, note);
            add(byBasename, normalizeTitleKey(base), note);
        }
        const title = String(note.title || "").trim().toLowerCase();
        if (title) {
            add(byTitle, title, note);
            add(byNormTitle, normalizeTitleKey(title), note);
        }
        for (const alias of noteAliasesOf(note)) {
            const lowerAlias = alias.trim().toLowerCase();
            add(byAlias, lowerAlias, note);
            add(byNormAlias, normalizeTitleKey(alias), note);
        }
    }
    return { list, byId, byPath, byTitle, byAlias, byNormTitle, byNormAlias, byBasename };
}

function resolveWikiWithLookup(lookup, rawTarget, fromNote) {
    const inner = String(rawTarget || "");
    const targetPart = inner.split("|")[0].split("#")[0].trim();
    if (!targetPart) return {};
    let target = targetPart.replace(/\\/g, "/");
    try { target = decodeURIComponent(target); } catch {}
    const lower = target.toLowerCase();
    const withoutExt = lower.replace(/\.md$/i, "");
    const base = withoutExt.split("/").pop() || withoutExt;
    const isExplicitPath = withoutExt.includes("/");
    let matches = [];
    if (isExplicitPath) {
        matches = (lookup.byPath.get(withoutExt) || []).slice();
        if (!matches.length && fromNote && notePathOf(fromNote)) {
            const dir = notePathOf(fromNote).split("/").slice(0, -1).join("/");
            const relative = (dir ? dir + "/" + withoutExt : withoutExt).split("/").reduce((segments, segment) => {
                if (!segment || segment === ".") return segments;
                if (segment === "..") { segments.pop(); return segments; }
                segments.push(segment);
                return segments;
            }, []).join("/");
            matches = (lookup.byPath.get(relative) || []).slice();
            if (!matches.length) matches = lookup.list.filter((note) => notePathOf(note).toLowerCase().replace(/\.md$/i, "") === relative);
        }
    } else {
        matches = (lookup.byTitle.get(withoutExt) || []).slice();
        if (!matches.length) matches = (lookup.byPath.get(withoutExt) || []).slice();
        if (!matches.length) matches = (lookup.byAlias.get(lower) || []).slice();
        if (!matches.length) matches = (lookup.byBasename.get(normalizeTitleKey(base)) || []).slice();
        if (!matches.length) {
            const normalized = normalizeTitleKey(base);
            matches = [...new Set([...(lookup.byNormTitle.get(normalized) || []), ...(lookup.byNormAlias.get(normalized) || [])])];
        }
    }
    const unique = [...new Set(matches)];
    if (unique.length === 1) return { note: unique[0] };
    if (unique.length > 1) return { ambiguous: unique.map((note) => ({ id: note.id, title: note.title, path: notePathOf(note) })) };
    return {};
}

function resolveMarkdownTarget(notes, rawTarget, fromNote, scope) {
    let target = String(rawTarget || "").trim().replace(/^<|>$/g, "");
    try { target = decodeURIComponent(target); } catch {}
    target = target.split("#")[0].trim();
    if (!target || /^(?:https?|mailto|data|file):/i.test(target) || /^(?:kvasir|notes):/.test(target)) return null;
    if (!/\.md$/i.test(target)) return null;
    const lookup = linkLookup(notes, scope);
    const normalized = target.replace(/\\/g, "/").toLowerCase();
    const dir = fromNote && notePathOf(fromNote) ? notePathOf(fromNote).split("/").slice(0, -1).join("/") : "";
    const relative = (dir ? dir + "/" + normalized : normalized).split("/").reduce((segments, segment) => {
        if (!segment || segment === ".") return segments;
        if (segment === "..") { segments.pop(); return segments; }
        segments.push(segment);
        return segments;
    }, []).join("/");
    const matches = lookup.list.filter((note) => notePathOf(note).toLowerCase() === relative.toLowerCase());
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return { ambiguous: matches.map((note) => ({ id: note.id, title: note.title, path: notePathOf(note) })) };
    return null;
}

function resolveWiki(notes, rawTarget, fromNote, scope) {
    return resolveWikiWithLookup(linkLookup(notes, scope), rawTarget, fromNote);
}

function collectBodyLinks(notes, fromNote, scope) {
    const lookup = linkLookup(notes, scope);
    return collectBodyLinksWithLookup(lookup, fromNote);
}

function collectBodyLinksWithLookup(lookup, fromNote) {
    const outgoing = [];
    const ambiguous = [];
    const seen = new Set();
    if (!fromNote) return { outgoing, ambiguous };
    const masked = maskCode(fromNote.body || "");
    let match;
    const wiki = /!?\[\[([^\]\n]+)\]\]/g;
    while ((match = wiki.exec(masked))) {
        const inner = match[1];
        const targetRaw = inner.split("|")[0].split("#")[0].trim();
        if (!targetRaw) continue;
        if (/\.(png|jpe?g|gif|webp|svg|pdf|mp4|mov|zip|docx?|xlsx?|pptx?)$/i.test(targetRaw)) continue;
        const label = inner.includes("|") ? inner.split("|").slice(1).join("|") : targetRaw;
        const anchor = inner.split("|")[0].includes("#") ? inner.split("|")[0].split("#").slice(1).join("#") : "";
        const resolved = resolveWikiWithLookup(lookup, inner, fromNote);
        if (resolved.ambiguous) {
            ambiguous.push({ raw: match[0], target: targetRaw, label, candidates: resolved.ambiguous });
            continue;
        }
        if (resolved.note) {
            if (!seen.has(resolved.note.id)) {
                seen.add(resolved.note.id);
                outgoing.push({ id: resolved.note.id, title: resolved.note.title, path: notePathOf(resolved.note), label, anchor, raw: match[0] });
            }
        }
    }
    const md = /(!?)\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    while ((match = md.exec(masked))) {
        if (match[1] === "!") continue;
        const href = match[3];
        const anchor = href.includes("#") ? href.slice(href.indexOf("#") + 1) : "";
        const resolved = resolveMarkdownTarget(lookup.list, href, fromNote, "*");
        if (resolved && resolved.ambiguous) {
            ambiguous.push({ raw: match[0], target: href, label: match[2] || href, candidates: resolved.ambiguous });
            continue;
        }
        if (resolved) {
            if (!seen.has(resolved.id)) {
                seen.add(resolved.id);
                outgoing.push({ id: resolved.id, title: resolved.title, path: notePathOf(resolved), label: match[2] || resolved.title, anchor, raw: match[0] });
            }
        }
    }
    const direct = /(?:kvasir|notes):([^)\s]+)/g;
    while ((match = direct.exec(masked))) {
        const rawId = match[1].split("#")[0];
        const id = linkId(rawId);
        const note = id ? lookup.byId.get(id) : null;
        if (note && !seen.has(note.id)) {
            seen.add(note.id);
            outgoing.push({ id: note.id, title: note.title, path: notePathOf(note), label: note.title, anchor: match[1].includes("#") ? match[1].slice(match[1].indexOf("#") + 1) : "", raw: match[0] });
        }
    }
    return { outgoing, ambiguous };
}

function collectLinks(notes, note, scope = "*") {
    const lookup = linkLookup(notes, scope);
    const own = collectBodyLinksWithLookup(lookup, note);
    const backlinks = [];
    const seen = new Set();
    for (const other of lookup.list) {
        if (!note || other.id === note.id) continue;
        const links = collectBodyLinksWithLookup(lookup, other);
        const hit = links.outgoing.find((link) => link.id === note.id);
        if (hit && !seen.has(other.id)) {
            seen.add(other.id);
            backlinks.push({ id: other.id, title: other.title, path: notePathOf(other), raw: hit.raw });
        }
    }
    return { outgoing: own.outgoing, backlinks, ambiguous: own.ambiguous };
}

function linkifyNotes(source, notes, fromNote, scope = "*") {
    const lookup = linkLookup(notes, scope);
    const text = String(source || "");
    const masked = maskCode(text);
    const edits = [];
    const makeHref = (noteId, anchor) => "kvasir:" + encodeURIComponent(noteId) + (anchor ? "#" + anchor : "");
    let match;
    const wiki = /(!?)\[\[([^\]\n]+)\]\]/g;
    while ((match = wiki.exec(masked))) {
        const embed = match[1] === "!";
        const inner = match[2];
        const targetRaw = inner.split("|")[0].split("#")[0].trim();
        if (!targetRaw) continue;
        if (embed && /\.(png|jpe?g|gif|webp|svg|pdf|mp4|mov|zip|docx?|xlsx?|pptx?)$/i.test(targetRaw)) continue;
        if (embed && !/\.md$/i.test(targetRaw) && !lookup.byTitle.has(targetRaw.toLowerCase()) && !lookup.byAlias.has(targetRaw.toLowerCase()) && !lookup.byPath.has(targetRaw.toLowerCase().replace(/\.md$/i, ""))) continue;
        const label = inner.includes("|") ? inner.split("|").slice(1).join("|") : (inner.split("#")[0] || targetRaw);
        const anchor = inner.split("|")[0].includes("#") ? inner.split("|")[0].split("#").slice(1).join("#") : "";
        const resolved = resolveWikiWithLookup(lookup, inner, fromNote);
        if (!resolved.note) continue;
        edits.push({ start: match.index, end: match.index + match[0].length, text: "[" + (label || resolved.note.title) + "](" + makeHref(resolved.note.id, anchor) + ")" });
    }
    const md = /(!?)\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g;
    while ((match = md.exec(masked))) {
        if (match[1] === "!") continue;
        const href = match[3];
        if (/^(?:https?|mailto|data|file|notes):/i.test(href)) continue;
        const anchor = href.includes("#") ? href.slice(href.indexOf("#") + 1) : "";
        const resolved = resolveMarkdownTarget(notes, href, fromNote, scope);
        if (!resolved || resolved.ambiguous) continue;
        edits.push({ start: match.index, end: match.index + match[0].length, text: "[" + (match[2] || resolved.title) + "](" + makeHref(resolved.id, anchor) + ")" });
    }
    let result = text;
    for (let i = edits.length - 1; i >= 0; i--) {
        const edit = edits[i];
        if (edits[i + 1] && edit.end > edits[i + 1].start) continue;
        result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    }
    return result;
}

function parseGraph(notes, scope, showGhosts, anchorId) {
    const lookup = linkLookup(notes, scope);
    const nodeInfo = new Map();
    const ambiguous = new Map();
    for (const note of lookup.list) {
        nodeInfo.set(note.id, { id: note.id, note, title: note.title || "Untitled note", missing: false });
    }
    const edges = [];
    const degrees = new Map();
    const seen = new Set();
    const addEdge = (from, to) => {
        if (!from || !to || from === to) return;
        const key = JSON.stringify([from, to].sort());
        if (seen.has(key)) return;
        seen.add(key);
        edges.push({ from, to });
        degrees.set(from, (degrees.get(from) || 0) + 1);
        degrees.set(to, (degrees.get(to) || 0) + 1);
    };
    const addGhostEdge = (from, raw) => {
        if (!raw || !showGhosts) return;
        const lower = raw.trim().toLowerCase();
        if (!lower) return;
        const id = "missing:" + lower;
        if (!nodeInfo.has(id)) nodeInfo.set(id, { id, note: null, title: raw.trim(), missing: true });
        addEdge(from, id);
    };
    for (const { note } of [...nodeInfo.values()]) {
        if (!note) continue;
        const links = collectBodyLinksWithLookup(lookup, note);
        for (const link of links.outgoing) addEdge(note.id, link.id);
        for (const item of links.ambiguous) {
            const key = item.target.toLowerCase();
            if (!ambiguous.has(key)) ambiguous.set(key, item.candidates);
        }
        const masked = maskCode(note.body || "");
        let match;
        const wiki = /!?\[\[([^\]\n]+)\]\]/g;
        while ((match = wiki.exec(masked))) {
            const targetRaw = match[1].split("|")[0].split("#")[0].trim();
            if (!targetRaw) continue;
            if (/\.(png|jpe?g|gif|webp|svg|pdf|mp4|mov|zip|docx?|xlsx?|pptx?)$/i.test(targetRaw)) continue;
            if (match[0].startsWith("!")) {
                if (!/\.md$/i.test(targetRaw) && !lookup.byTitle.has(targetRaw.toLowerCase()) && !lookup.byAlias.has(targetRaw.toLowerCase()) && !lookup.byPath.has(targetRaw.toLowerCase().replace(/\.md$/i, ""))) continue;
            }
            const resolved = resolveWikiWithLookup(lookup, match[1], note);
            if (resolved.ambiguous) continue;
            if (!resolved.note) addGhostEdge(note.id, targetRaw);
        }
    }
    const localNodes = new Set();
    if (anchorId && nodeInfo.has(anchorId)) {
        localNodes.add(anchorId);
        for (const edge of edges) {
            if (edge.from === anchorId) localNodes.add(edge.to);
            if (edge.to === anchorId) localNodes.add(edge.from);
        }
    }
    const signature = JSON.stringify([[...nodeInfo.keys()], edges, [...localNodes], [...ambiguous.keys()]]);
    return { scope, showGhosts, anchorId, nodeInfo, edges, degrees, localNodes, ambiguous, signature };
}

// Barnes–Hut: approximate distant cells by their center of mass, keep near collisions exact.
function cell(points, depth = 0) {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    let x = 0, y = 0;
    for (const p of points) {
        left = Math.min(left, p.x);
        right = Math.max(right, p.x);
        top = Math.min(top, p.y);
        bottom = Math.max(bottom, p.y);
        x += p.x;
        y += p.y;
    }
    const count = points.length;
    const size = Math.max(right - left, bottom - top);
    const group = { x: x / count, y: y / count, count, size, points, children: null };
    if (count <= 8 || size < 0.01 || depth >= 24) return group;
    const quadrants = [[], [], [], []];
    for (const p of points) {
        const index = (p.x > (left + right) / 2 ? 1 : 0) + (p.y > (top + bottom) / 2 ? 2 : 0);
        quadrants[index].push(p);
    }
    group.children = quadrants.filter((q) => q.length).map((q) => cell(q, depth + 1));
    group.points = null;
    return group;
}

function repel(nodes, strength, alpha) {
    function push(a, b, count, mutual) {
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distance = Math.sqrt(dx * dx + dy * dy);
        if (distance < 0.01) {
            dx = a.id < b.id ? 1 : -1;
            dy = dx;
            distance = Math.SQRT2;
        }
        const extra = distance < 74 ? (74 - distance) * 0.06 : 0;
        const force = (strength / (distance * distance) + extra) * alpha * count / distance;
        if (!a.fixed) { a.vx -= dx * force; a.vy -= dy * force; }
        if (mutual && !b.fixed) { b.vx += dx * force; b.vy += dy * force; }
    }
    if (nodes.length < 256) {
        for (let i = 0; i < nodes.length; i++) {
            for (let j = i + 1; j < nodes.length; j++) push(nodes[i], nodes[j], 1, true);
        }
        return;
    }
    const root = cell(nodes);
    function visit(node, group) {
        const dx = group.x - node.x;
        const dy = group.y - node.y;
        const limit = Math.max(2 * group.size, 74 + 1.5 * group.size);
        if (dx * dx + dy * dy > limit * limit) {
            push(node, group, group.count, false);
        } else if (group.children) {
            for (const child of group.children) visit(node, child);
        } else {
            for (const other of group.points) if (other !== node) push(node, other, 1, false);
        }
    }
    for (const node of nodes) if (!node.fixed) visit(node, root);
    return;
}

function attractGroups(nodes, strength, alpha) {
    const groups = new Map();
    for (const node of nodes) {
        if (!node.group) continue;
        const group = groups.get(node.group) || { x: 0, y: 0, count: 0 };
        group.x += node.x;
        group.y += node.y;
        group.count++;
        groups.set(node.group, group);
    }
    for (const node of nodes) {
        const group = node.group && groups.get(node.group);
        if (!group || node.fixed || group.count < 2) continue;
        node.vx += (group.x / group.count - node.x) * strength * alpha;
        node.vy += (group.y / group.count - node.y) * strength * alpha;
    }
}

// Local modularity moves: prefer communities with more links than their total degree predicts.
function communities(neighbors) {
    const ids = [...neighbors.keys()].sort();
    ids.sort((a, b) => neighbors.get(a).length - neighbors.get(b).length);
    const group = new Map(ids.map(id => [id, id]));
    const volume = new Map(ids.map(id => [id, neighbors.get(id).length]));
    const total = [...volume.values()].reduce((sum, n) => sum + n, 0);
    for (let pass = 0; pass < 12; pass++) {
        let moved = false;
        for (const id of ids) {
            const links = neighbors.get(id);
            const current = group.get(id);
            volume.set(current, volume.get(current) - links.length);
            const counts = new Map([[current, 0]]);
            for (const other of links) {
                const key = group.get(other);
                counts.set(key, (counts.get(key) || 0) + 1);
            }
            let best = current, max = -Infinity;
            for (const [key, count] of counts) {
                const score = count * total - links.length * volume.get(key);
                if (score > max) { best = key; max = score; }
            }
            if (best !== current) moved = true;
            group.set(id, best);
            volume.set(best, volume.get(best) + links.length);
        }
        if (!moved) break;
    }
    return group;
}

const palette = ["#4796F2", "#F39137", "#35BC88", "#C475EF", "#F05977", "#2BBECF", "#C5B039", "#8878F5"];
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const hexColor = channels => "#" + channels.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");

function colorDistance(a, b) {
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

function graphClusters({ nodeInfo, edges }, manual = new Map()) {
    const neighbors = new Map();
    for (const { from, to } of edges) {
        if (nodeInfo.get(from).missing || nodeInfo.get(to).missing) continue;
        if (!neighbors.has(from)) neighbors.set(from, []);
        if (!neighbors.has(to)) neighbors.set(to, []);
        neighbors.get(from).push(to);
        neighbors.get(to).push(from);
    }
    for (const links of neighbors.values()) links.sort();
    const group = communities(neighbors);
    const colors = new Map();
    const base = new Map();
    for (const [id, rule] of manual) {
        group.set(id, rule.id);
        colors.set(id, rule.color);
        base.set(rule.id, rgb(rule.color));
    }
    const adjacent = new Map();
    for (const [id, key] of group) {
        if (!adjacent.has(key)) adjacent.set(key, new Set());
        for (const other of neighbors.get(id) || []) {
            if (group.get(other) !== key) adjacent.get(key).add(group.get(other));
        }
    }
    // Color the most constrained groups first, reusing colors far from their neighbors.
    const keys = [...adjacent.keys()].sort((a, b) => adjacent.get(b).size - adjacent.get(a).size);
    const choices = palette.map(rgb);
    const used = new Set();
    for (const key of keys) {
        if (base.has(key)) continue;
        let best, max = -1;
        for (const color of choices) {
            let distance = Infinity;
            for (const other of adjacent.get(key)) {
                const c = base.get(other);
                if (c) distance = Math.min(distance, colorDistance(c, color));
            }
            if (distance > max || (distance === max && used.has(best) && !used.has(color))) {
                best = color;
                max = distance;
            }
        }
        base.set(key, best);
        used.add(best);
    }
    // Mix from the original colors so traversal order cannot amplify a hub's influence.
    for (const id of [...group.keys()].reverse()) {
        if (manual.has(id)) continue;
        const own = base.get(group.get(id));
        const sum = [0, 0, 0];
        const taken = [];
        let total = 0;
        for (const other of neighbors.get(id)) {
            const weight = neighbors.get(other).length;
            const color = base.get(group.get(other));
            for (let i = 0; i < 3; i++) sum[i] += weight * color[i];
            total += weight;
            if (colors.has(other)) taken.push(rgb(colors.get(other)));
        }
        const mix = own.map((v, i) => 0.65 * v + 0.35 * sum[i] / total);
        let best, max = -1;
        for (const offset of [0, 24, -24, 48, -48]) {
            const shade = hexColor(mix.map(v => v + offset));
            const channels = rgb(shade);
            let distance = Infinity;
            for (const other of taken) distance = Math.min(distance, colorDistance(channels, other));
            if (distance > max) { best = shade; max = distance; }
            if (distance >= 32 ** 2) break;
        }
        colors.set(id, best);
    }
    return { group, colors };
}

function graphPosition(layout, id) {
    const position = layout && typeof layout === "object" ? layout[id] : null;
    return Number.isFinite(position?.x) && Number.isFinite(position?.y)
        ? { x: position.x, y: position.y }
        : null;
}

function graphPositions(nodes) {
    return Object.fromEntries([...nodes]
        .filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y))
        .map((node) => [node.id, { x: node.x, y: node.y }]));
}

function graphNodeRadius(degree, size, perLink, zoom = 1, missing = false) {
    // shortcut: radius caps at 24px before zoom; raise only if high-degree hubs need more emphasis.
    return Math.round((missing ? 5 : Math.min(24, size + degree * perLink)) * zoom);
}

module.exports = {
    linkId, parseGraph, repel, attractGroups, graphClusters, graphPosition, graphPositions, graphNodeRadius, resolveWiki, resolveWikiWithLookup, resolveMarkdownTarget,
    noteAliasesOf, maskCode, collectLinks, linkifyNotes, normalizeTitleKey, linkLookup,
};
