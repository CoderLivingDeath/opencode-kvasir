const { inScope } = require("./model");

function linkId(value) {
    try {
        return decodeURIComponent(value);
    } catch {
        return null;
    }
}

function maskCode(text) {
    text = String(text || "");
    if (!text.includes("`") && !text.includes("~~~")) return text;
    let masked = text.replace(/```[\s\S]*?```/g, (match) => match.replace(/[^\n]+/g, line => " ".repeat(line.length)));
    masked = masked.replace(/~~~[\s\S]*?~~~/g, (match) => match.replace(/[^\n]+/g, line => " ".repeat(line.length)));
    masked = masked.replace(/`[^`\n]*`/g, (match) => " ".repeat(match.length));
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

function finish(steps) {
    let step;
    do { step = steps.next(); } while (!step.done);
    return step.value;
}

// The UI resumes the same iterator after yielding to Rune; synchronous callers drain it directly.
async function runSlices(steps, pause, current, progress, batchLimit = 256) {
    let count = 0;
    while (current()) {
        const until = Date.now() + 8;
        let batch = 0;
        do {
            const step = steps.next();
            if (step.done) return step.value;
            if (step.value) count = step.value;
        } while (++batch < batchLimit && Date.now() < until);
        if (progress) progress(count);
        await pause();
    }
}

function linkLookup(notes, scope) {
    return finish(lookupSteps(graphNotes(notes, scope)));
}

function graphNotes(notes, scope) {
    const includeAll = scope === "*" || scope === undefined;
    return notes.filter(note => isLinkableNote(note) && (includeAll || inScope(note, scope)));
}

function* lookupSteps(list) {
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
        yield;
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

function resolveMarkdownTargetWithLookup(lookup, rawTarget, fromNote) {
    let target = String(rawTarget || "").trim().replace(/^<|>$/g, "");
    try { target = decodeURIComponent(target); } catch {}
    target = target.split("#")[0].trim();
    if (!target || /^(?:https?|mailto|data|file):/i.test(target) || /^(?:kvasir|notes):/.test(target)) return null;
    if (!/\.md$/i.test(target)) return null;
    const normalized = target.replace(/\\/g, "/").toLowerCase();
    const dir = fromNote && notePathOf(fromNote) ? notePathOf(fromNote).split("/").slice(0, -1).join("/") : "";
    const relative = (dir ? dir + "/" + normalized : normalized).split("/").reduce((segments, segment) => {
        if (!segment || segment === ".") return segments;
        if (segment === "..") { segments.pop(); return segments; }
        segments.push(segment);
        return segments;
    }, []).join("/");
    const key = relative.toLowerCase();
    const matches = (lookup.byPath.get(key) || []).filter((note) => notePathOf(note).toLowerCase() === key);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return { ambiguous: matches.map((note) => ({ id: note.id, title: note.title, path: notePathOf(note) })) };
    return null;
}

function resolveMarkdownTarget(notes, rawTarget, fromNote, scope) {
    return resolveMarkdownTargetWithLookup(linkLookup(notes, scope), rawTarget, fromNote);
}

function resolveWiki(notes, rawTarget, fromNote, scope) {
    return resolveWikiWithLookup(linkLookup(notes, scope), rawTarget, fromNote);
}

function collectBodyLinksWithLookup(lookup, fromNote) {
    const outgoing = [];
    const ambiguous = [];
    const unresolvedWiki = [];
    const seen = new Set();
    const body = String(fromNote?.body || "");
    // Image-only Markdown cannot link to a note. Keep encoded .md paths eligible.
    const wikiLinks = body.includes("[[");
    const markdownLinks = body.includes("](") && /\]\([^\s)]*(?:%|\.md)/i.test(body);
    const directLinks = body.includes("notes:") || body.includes("kvasir:");
    if (!wikiLinks && !markdownLinks && !directLinks) return { outgoing, ambiguous, unresolvedWiki };
    const masked = maskCode(body);
    let match;
    const wiki = /!?\[\[([^\]\n]+)\]\]/g;
    while (wikiLinks && (match = wiki.exec(masked))) {
        const inner = match[1];
        const targetRaw = inner.split("|")[0].split("#")[0].trim();
        if (!targetRaw) continue;
        if (/\.(png|jpe?g|gif|webp|svg|pdf|mp4|mov|zip|docx?|xlsx?|pptx?)$/i.test(targetRaw)) continue;
        const ghostEligible = !match[0].startsWith("!") || /\.md$/i.test(targetRaw) || lookup.byTitle.has(targetRaw.toLowerCase()) || lookup.byAlias.has(targetRaw.toLowerCase()) || lookup.byPath.has(targetRaw.toLowerCase().replace(/\.md$/i, ""));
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
        } else if (ghostEligible) unresolvedWiki.push(targetRaw);
    }
    const md = /(!?)\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    while (markdownLinks && (match = md.exec(masked))) {
        if (match[1] === "!") continue;
        const href = match[3];
        const anchor = href.includes("#") ? href.slice(href.indexOf("#") + 1) : "";
        const resolved = resolveMarkdownTargetWithLookup(lookup, href, fromNote);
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
    while (directLinks && (match = direct.exec(masked))) {
        const rawId = match[1].split("#")[0];
        const id = linkId(rawId);
        const note = id ? lookup.byId.get(id) : null;
        if (note && !seen.has(note.id)) {
            seen.add(note.id);
            outgoing.push({ id: note.id, title: note.title, path: notePathOf(note), label: note.title, anchor: match[1].includes("#") ? match[1].slice(match[1].indexOf("#") + 1) : "", raw: match[0] });
        }
    }
    return { outgoing, ambiguous, unresolvedWiki };
}

function createLinkCache() {
    return { state: null };
}

function* linkContext(notes, scope, cache) {
    const list = graphNotes(notes, scope);
    const keys = [];
    if (cache) for (const note of list) {
        yield;
        keys.push(JSON.stringify([note.id, note.title, notePathOf(note), noteAliasesOf(note)]));
    }
    const stamp = keys.join("\n");
    let state = cache?.state;
    if (!state || state.scope !== scope || state.stamp !== stamp) {
        state = { scope, stamp, list, lookup: yield* lookupSteps(list), parsed: new Map(), backlinks: null };
        if (cache) cache.state = state;
    } else if (list.some((note, i) => state.list[i] !== note)) {
        // Storage replaces records on edits and read receipts. Keep parsed bodies when targets are unchanged.
        const lookup = yield* lookupSteps(list);
        state.list = list;
        state.lookup = lookup;
    }
    if (state.backlinks && state.list.some((note) => {
        const entry = state.parsed.get(note.id);
        return !entry || entry.body !== String(note.body || "") || entry.path !== notePathOf(note);
    })) state.backlinks = null;
    const linksFor = (note) => {
        if (!note) return { outgoing: [], ambiguous: [], unresolvedWiki: [] };
        const body = String(note.body || "");
        const path = notePathOf(note);
        let entry = state.parsed.get(note.id);
        if (!entry || entry.body !== body || entry.path !== path) {
            state.backlinks = null;
            entry = { body, path, links: collectBodyLinksWithLookup(state.lookup, note) };
            state.parsed.set(note.id, entry);
        }
        return entry.links;
    };
    function* backlinksFor(id) {
        if (!state.backlinks) {
            const backlinks = new Map();
            for (const other of state.list) {
                yield;
                for (const hit of linksFor(other).outgoing) {
                    const bucket = backlinks.get(hit.id) || [];
                    bucket.push({ id: other.id, title: other.title, path: notePathOf(other), raw: hit.raw });
                    backlinks.set(hit.id, bucket);
                }
            }
            state.backlinks = backlinks;
        }
        return state.backlinks.get(id) || [];
    }
    return { lookup: state.lookup, linksFor, backlinksFor };
}

function collectLinks(notes, note, scope, cache) {
    return finish(collectLinksSteps(notes, note, scope, cache));
}

function* collectLinksSteps(notes, note, scope = "*", cache) {
    const context = yield* linkContext(notes, scope, cache);
    const own = context.linksFor(note);
    return {
        outgoing: own.outgoing.map((link) => ({ ...link })),
        backlinks: note ? (yield* context.backlinksFor(note.id)).filter((link) => link.id !== note.id).map((link) => ({ ...link })) : [],
        ambiguous: own.ambiguous.map((item) => ({ ...item, candidates: item.candidates.map((candidate) => ({ ...candidate })) })),
    };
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
        const resolved = resolveMarkdownTargetWithLookup(lookup, href, fromNote);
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

function parseGraph(notes, scope, showGhosts, anchorId, cache) {
    return finish(parseGraphSteps(notes, scope, showGhosts, anchorId, cache));
}

function* parseGraphSteps(notes, scope, showGhosts, anchorId, cache, includeSignature = true) {
    const context = yield* linkContext(notes, scope, cache);
    const lookup = context.lookup;
    const nodeInfo = new Map();
    const ambiguous = new Map();
    for (const note of lookup.list) {
        yield;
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
    let processed = 0;
    for (const note of lookup.list) {
        yield processed++;
        const links = context.linksFor(note);
        for (const link of links.outgoing) addEdge(note.id, link.id);
        for (const item of links.ambiguous) {
            const key = item.target.toLowerCase();
            if (!ambiguous.has(key)) ambiguous.set(key, item.candidates);
        }
        for (const target of links.unresolvedWiki) addGhostEdge(note.id, target);
    }
    const localNodes = new Set();
    if (anchorId && nodeInfo.has(anchorId)) {
        localNodes.add(anchorId);
        for (const edge of edges) {
            if (edge.from === anchorId) localNodes.add(edge.to);
            if (edge.to === anchorId) localNodes.add(edge.from);
        }
    }
    const signature = includeSignature ? JSON.stringify([[...nodeInfo.keys()], edges, [...localNodes], [...ambiguous.keys()]]) : undefined;
    return { scope, showGhosts, anchorId, nodeInfo, edges, degrees, localNodes, ambiguous, signature };
}

// Bound each cell around its center of mass so nearby points always interact directly.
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
    const group = { x: x / count, y: y / count, count, size, vx: 0, vy: 0, points, children: null };
    group.radius = Math.hypot(Math.max(right - group.x, group.x - left), Math.max(bottom - group.y, group.y - top));
    if (count <= 4 || size < 0.01 || depth >= 24) return group;
    const quadrants = [[], [], [], []];
    for (const p of points) {
        const index = (p.x > (left + right) / 2 ? 1 : 0) + (p.y > (top + bottom) / 2 ? 2 : 0);
        quadrants[index].push(p);
    }
    group.children = quadrants.filter((q) => q.length).map((q) => cell(q, depth + 1));
    group.points = null;
    return group;
}

// Numeric keys keep the per-frame collision and sleep lookups allocation-free.
function graphCell(x, y) {
    return Math.abs(x) < 524288 && Math.abs(y) < 524288 ? (y + 524288) * 1048576 + x + 524288 : x + "," + y;
}

// Sleeping nodes remain in the render map and can wake on contact.
// Correct one-sided drift with a force; branches carry more mass than leaves.
function balanceNeighbors(hub, nodes, strength) {
    let x = 0, y = 0;
    for (const node of nodes) {
        x += node.x - hub.x;
        y += node.y - hub.y;
    }
    const k = strength / nodes.length;
    for (const node of nodes) {
        if (node.fixed || node.sleepCell) continue;
        node.vx -= x * k / node.links.length;
        node.vy -= y * k / node.links.length;
    }
}

function graphActivity(nodes) {
    const active = new Set();
    const cells = new Map();
    const size = 100;
    const clouds = new Map();
    const state = { active, wake, wakeNear, settle, sleep, relax, balance, clouds };
    function relax(hub, byId) {
        if (hub.links.length < 3) return;
        const leaves = [];
        let x = 0, y = 0, xx = 0, xy = 0;
        for (const { otherId } of hub.links) {
            const node = byId.get(otherId);
            if (node.links.length !== 1) continue;
            leaves.push(node);
            const dx = node.x - hub.x, dy = node.y - hub.y;
            const r = Math.hypot(dx, dy) || 1;
            x += dx / r;
            y += dy / r;
            xx += (dx * dx - dy * dy) / (r * r);
            xy += 2 * dx * dy / (r * r);
        }
        // The first two angular moments detect one-sided tails and narrow lines.
        const n = leaves.length;
        if (n < 3) return;
        if (Math.max(Math.hypot(x, y), Math.hypot(xx, xy)) < n * 0.35) return;
        clouds.set(hub.id, leaves);
        // Collinear springs cannot generate transverse motion on their own.
        const narrow = Math.hypot(xx, xy) > n * 0.98;
        const axis = Math.atan2(xy, xx) / 2;
        for (let i = 0; i < n; i++) {
            const node = leaves[i];
            wake(node);
            if (narrow) {
                const kick = Math.sin(i * 2.4 + 1) * Math.min(36, 5 * Math.sqrt(n));
                node.vx -= Math.sin(axis) * kick;
                node.vy += Math.cos(axis) * kick;
            }
        }
    }
    function balance(byId, alpha) {
        for (const [id, leaves] of clouds) balanceNeighbors(byId.get(id), leaves, 0.035 * alpha);
    }
    function sleep(node) {
        if (node.sleepCell) return;
        if (state.pull) removeGraphCell(state.pull, node);
        active.delete(node);
        node.vx = node.vy = 0;
        const key = graphCell(Math.floor(node.x / size), Math.floor(node.y / size));
        const bucket = cells.get(key) || new Set();
        bucket.add(node);
        cells.set(key, bucket);
        node.sleepCell = key;
    }
    function wake(node) {
        if (node.sleepCell) {
            state.pull?.impulses.delete(node.id);
            const bucket = cells.get(node.sleepCell);
            bucket.delete(node);
            if (!bucket.size) cells.delete(node.sleepCell);
            node.sleepCell = null;
        }
        node.still = 0;
        active.add(node);
    }
    function wakeNear(node, radius) {
        if (!cells.size) return;
        const left = Math.floor((node.x - radius) / size), right = Math.floor((node.x + radius) / size);
        const top = Math.floor((node.y - radius) / size), bottom = Math.floor((node.y + radius) / size);
        for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) {
            const bucket = cells.get(graphCell(x, y));
            if (!bucket) continue;
            for (const other of bucket) {
                const dx = other.x - node.x, dy = other.y - node.y;
                if (other === node || dx * dx + dy * dy >= radius * radius || clouds.has(other.id)) continue;
                if (node.sleepCell) wake(node);
                wake(other);
            }
        }
    }
    function settle(node) {
        if (node.fixed) return;
        // Require six consecutive slow frames; a momentary reversal is not rest.
        node.still = node.vx * node.vx + node.vy * node.vy < 0.9 ** 2 ? node.still + 1 : 0;
        if (node.still >= 6) sleep(node);
    }
    for (const node of nodes) {
        if (node.restored && !node.displaced) sleep(node);
        else wake(node);
    }
    if (cells.size) for (const node of [...active]) wakeNear(node, size);
    return state;
}

// Capture the starting shape only for nodes touched by the drag.
function beginGraphPull(node, activity, byId) {
    // A grab interrupts relaxation; do not carry its velocities into the drag springs.
    for (const leaves of activity.clouds.values()) for (const leaf of leaves) {
        if (!leaf.sleepCell && !leaf.fixed) activity.sleep(leaf);
    }
    activity.clouds.clear();
    activity.pull = { id: node.id, cells: new Map(), impulses: new Map(), rest: new Map([[node.id, { x: node.x, y: node.y }]]) };
    activity.wake(node);
    node.vx = node.vy = 0;
    if (!byId || node.links.length < 3) return;
    activity.pull.neighbors = node.links.map(link => byId.get(link.otherId));
    activity.pull.lastX = node.x;
    activity.pull.lastY = node.y;
}

function removeGraphCell(pull, node) {
    const start = pull.rest.get(node.id);
    if (start?.cell === undefined) return;
    const bucket = pull.cells.get(start.cell);
    bucket.delete(node);
    if (!bucket.size) pull.cells.delete(start.cell);
    start.cell = undefined;
}

// Keep the drag grid between frames. Dense piles use the bounded layout solver.
function* dragCollisionSteps(nodes, pull, degrees, forces, dt, cooling) {
    const size = pull.neighbors ? 94 : forces.collision + 10;
    const cells = pull.cells;
    let dense = false;
    for (let i = 0; i < nodes.length; i++) {
        if (i % 256 === 255) yield;
        const node = nodes[i];
        const start = pull.rest.get(node.id);
        const key = graphCell(Math.floor(node.x / size), Math.floor(node.y / size));
        if (key !== start.cell) {
            removeGraphCell(pull, node);
            let bucket = cells.get(key);
            if (!bucket) cells.set(key, bucket = new Set());
            bucket.add(node);
            start.cell = key;
        }
        if (cells.get(key).size > 12) dense = true;
    }
    if (dense) return yield* graphCollisionSteps(nodes, degrees, forces.collision, forces.collisionStrength, dt);
    for (let i = 0; i < nodes.length; i++) {
        if (i % 64 === 0) yield;
        const a = nodes[i];
        const cx = Math.floor(a.x / size), cy = Math.floor(a.y / size);
        // Same cell and four forward neighbors cover every unordered pair once.
        for (let x = cx; x <= cx + 1; x++) for (let y = x === cx ? cy : cy - 1; y <= cy + 1; y++) {
            const bucket = cells.get(graphCell(x, y));
            if (!bucket) continue;
            for (const b of bucket) {
                if (x === cx && y === cy && a.id >= b.id) continue;
                let dx = a.x - b.x, dy = a.y - b.y;
                const d2 = dx * dx + dy * dy;
                if (d2 >= size * size) continue;
                const gap = forces.collision + Math.min(10, ((degrees.get(a.id) || 1) + (degrees.get(b.id) || 1)) * 0.8);
                if (!pull.neighbors && d2 >= gap * gap) continue;
                const distance = Math.sqrt(d2) || 1;
                if (!d2) dx = 1;
                const repel = pull.neighbors ? (forces.repel ?? 3195) * cooling * (1 - distance / size) / Math.max(400, d2) : 0;
                const push = (repel + Math.max(0, gap - distance) * 0.5 * forces.collisionStrength) * dt / distance;
                if (!a.fixed && !(pull.neighbors && a.id === pull.id)) { a.vx += dx * push; a.vy += dy * push; }
                if (!b.fixed && !(pull.neighbors && b.id === pull.id)) { b.vx -= dx * push; b.vy -= dy * push; }
            }
        }
    }
}

function* stepGraphPull(activity, byId, degrees, forces, stiffness, dt = 1, zoom = 1) {
    const { active, wake, wakeNear, sleep, pull } = activity;
    const root = byId.get(pull.id);
    if (pull.neighbors && stiffness && (root.x !== pull.lastX || root.y !== pull.lastY)) {
        pull.idle = 0;
        pull.lastX = root.x;
        pull.lastY = root.y;
        for (const node of pull.neighbors) if (node.sleepCell) wake(node);
    }
    const nodes = [...active];
    for (const node of nodes) {
        if (!pull.rest.has(node.id)) pull.rest.set(node.id, { x: node.x, y: node.y });
    }
    if (!root.fixed && !pull.neighbors && !pull.released) {
        pull.released = true;
        pull.impulses.clear();
        for (const [id, start] of pull.rest) {
            const node = byId.get(id);
            start.x = node.x;
            start.y = node.y;
        }
    }
    // Cool after the pointer stops, even when it is still held down.
    if (pull.neighbors) pull.idle = (pull.idle || 0) + dt;
    const cooling = pull.neighbors ? Math.max(0, Math.min(1, (75 - pull.idle) / 50)) : 1;
    const damping = (pull.neighbors ? 0.62 : 0.74) ** dt;
    const limit = pull.neighbors ? Math.max(80, 56 / zoom) : 48;
    let links = 0;
    for (const a of nodes) {
        if (pull.neighbors && a === root) continue;
        const start = pull.rest.get(a.id);
        for (const { otherId, target } of a.links) {
            if (++links % 256 === 0) {
                yield;
                if (activity.pull !== pull) return;
            }
            const b = byId.get(otherId);
            if (!(pull.neighbors && b === root) && !b.sleepCell && a.id > b.id) continue;
            const dx = b.x - a.x, dy = b.y - a.y;
            const length = Math.sqrt(dx * dx + dy * dy) || 0.01;
            if (pull.neighbors && b === root) {
                // Only the grabbed point follows the pointer. Each neighbor responds to tension.
                const rest = (forces.distance ?? 122) + (target || 0);
                const reach = rest + 38 * Math.sqrt(root.links.length);
                const k = 0.075 * stiffness * dt * cooling / (1 + Math.sqrt(a.links.length));
                const tension = Math.min(0, length - rest) * 0.45
                    + Math.max(0, length - rest) * Math.min(1, 16 / root.links.length)
                    + Math.max(0, length - reach);
                a.vx += dx * k * tension / length;
                a.vy += dy * k * tension / length;
                continue;
            }
            const end = pull.rest.get(b.id) || b;
            const rx = end.x - start.x, ry = end.y - start.y;
            const rest = Math.sqrt(rx * rx + ry * ry);
            // A small transverse force carries nearby nodes while leaving the angle free.
            const radial = (length - rest) / length;
            const k = stiffness * dt * 0.22 / (1 + rest / 1400);
            const fx = k * (0.92 * dx * radial + 0.08 * (dx - rx));
            const fy = k * (0.92 * dy * radial + 0.08 * (dy - ry));

            if (!a.fixed) {
                a.vx += fx / a.links.length;
                a.vy += fy / a.links.length;
            }
            if (b.fixed) continue;
            if (b.sleepCell) {
                // Accumulate the impulse after accounting for the mass of a well-connected hub.
                let impulse = pull.impulses.get(otherId);
                if (!impulse) pull.impulses.set(otherId, impulse = { x: 0, y: 0 });
                impulse.x = impulse.x * damping - fx / b.links.length;
                impulse.y = impulse.y * damping - fy / b.links.length;
                if (impulse.x ** 2 + impulse.y ** 2 < 0.1 ** 2) continue;
                wake(b);
                b.vx = impulse.x;
                b.vy = impulse.y;
            } else {
                b.vx -= fx / b.links.length;
                b.vy -= fy / b.links.length;
            }
        }
    }
    // Relax the reference shape after transmitting tension, so links can bend and stretch.
    if (root.fixed && !pull.neighbors) {
        const blend = 1 - 0.8 ** dt;
        for (const node of nodes) {
            const start = pull.rest.get(node.id);
            start.x += (node.x - start.x) * blend;
            start.y += (node.y - start.y) * blend;
        }
    }
    if (pull.neighbors && stiffness) balanceNeighbors(root, pull.neighbors, 0.18 * stiffness * dt * cooling);
    yield* dragCollisionSteps(nodes, pull, degrees, forces, dt, cooling);
    if (activity.pull !== pull) return;
    let moving = active.size > nodes.length;
    for (const node of nodes) {
        if (node.fixed) continue;
        const speed2 = node.vx * node.vx + node.vy * node.vy;
        const decay = speed2 > limit * limit ? damping * limit / Math.sqrt(speed2) : damping;
        node.vx *= decay;
        node.vy *= decay;
        node.x += node.vx * dt;
        node.y += node.vy * dt;
        node.still = node.vx ** 2 + node.vy ** 2 < (pull.neighbors ? 0.6 : 0.08) ** 2 ? node.still + dt : 0;
        if (node.still >= 6) sleep(node);
        else {
            moving = true;
            if (!node.still) wakeNear(node, 40);
        }
    }
    return moving;
}

function repel(nodes, strength, alpha) {
    finish(repelSteps(nodes, strength, alpha));
}

function* repelSteps(nodes, strength, alpha, degrees, forces) {
    function push(a, b) {
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distance = Math.sqrt(dx * dx + dy * dy);
        if (distance < 0.01) {
            dx = a.id < b.id ? 1 : -1;
            dy = dx;
            distance = Math.SQRT2;
        }
        let extra = distance < 74 ? (74 - distance) * 0.06 : 0;
        if (forces && distance < forces.collision + 10) {
            const degree = (degrees.get(a.id) || 1) + (degrees.get(b.id) || 1);
            const gap = forces.collision + Math.min(10, degree * 0.8) - distance;
            if (gap > 0) extra += gap * 0.5 * forces.collisionStrength;
        }
        const force = (strength / Math.max(100, distance * distance) + extra) * alpha / distance;
        if (!a.fixed) { a.vx -= dx * force; a.vy -= dy * force; }
        if (!b.fixed) { b.vx += dx * force; b.vy += dy * force; }
    }
    if (nodes.length < 80) {
        for (let i = 0; i < nodes.length; i++) {
            yield;
            for (let j = i + 1; j < nodes.length; j++) push(nodes[i], nodes[j]);
        }
        return;
    }
    // Visit each pair once. Distant cells share one acceleration per side.
    const root = cell(nodes);
    const stack = [root, root];
    let work = 0;
    while (stack.length) {
        if (++work % 64 === 0) yield;
        const b = stack.pop(), a = stack.pop();
        const dx = b.x - a.x, dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        const radius = a.radius + b.radius;
        const limit = Math.max(74 + radius, 1.6 * radius);
        if (d2 > limit * limit) {
            const force = strength * alpha / (d2 * Math.sqrt(d2));
            a.vx -= dx * force * b.count;
            a.vy -= dy * force * b.count;
            b.vx += dx * force * a.count;
            b.vy += dy * force * a.count;
        } else if (a === b && a.children) {
            for (let i = 0; i < a.children.length; i++) {
                for (let j = 0; j <= i; j++) stack.push(a.children[i], a.children[j]);
            }
        } else if (a.children && (!b.children || a.size >= b.size)) {
            for (const child of a.children) stack.push(child, b);
        } else if (b.children) {
            for (const child of b.children) stack.push(a, child);
        } else {
            for (let i = 0; i < a.points.length; i++) {
                if (a.points.length > 64) yield;
                for (let j = a === b ? i + 1 : 0; j < b.points.length; j++) push(a.points[i], b.points[j]);
            }
        }
    }
    function apply(group, vx, vy) {
        vx += group.vx;
        vy += group.vy;
        if (group.children) {
            for (const child of group.children) apply(child, vx, vy);
        } else {
            for (const node of group.points) if (!node.fixed) {
                node.vx += vx;
                node.vy += vy;
            }
        }
    }
    apply(root, 0, 0);
}

function* graphCollisionSteps(nodes, degrees, collision, strength, alpha) {
    const cellSize = collision + 10;
    const cells = new Map();
    for (const node of nodes) {
        yield;
        if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) continue;
        const key = graphCell(Math.floor(node.x / cellSize), Math.floor(node.y / cellSize));
        const bucket = cells.get(key) || { nodes: [], x: 0, y: 0 };
        bucket.nodes.push(node);
        bucket.x += node.x;
        bucket.y += node.y;
        cells.set(key, bucket);
    }
    let overlaps = 0;
    const maxPush = cellSize * alpha;
    const angleFor = value => {
        let hash = 2166136261;
        for (const char of String(value)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
        return (hash >>> 0) / 4294967296 * Math.PI * 2;
    };
    for (let i = 0; i < nodes.length; i++) {
        yield;
        const node = nodes[i];
        if (node.fixed || !Number.isFinite(node.x) || !Number.isFinite(node.y)) continue;
        const cx = Math.floor(node.x / cellSize);
        const cy = Math.floor(node.y / cellSize);
        let pushX = 0, pushY = 0, hits = 0;
        for (let x = cx - 1; x <= cx + 1 && hits < 12; x++) for (let y = cy - 1; y <= cy + 1 && hits < 12; y++) {
            const key = graphCell(x, y);
            const bucket = cells.get(key);
            if (!bucket) continue;
            if (bucket.nodes.length > 12) {
                const count = bucket.nodes.length - (x === cx && y === cy ? 1 : 0);
                if (!count) continue;
                const centerX = (bucket.x - (x === cx && y === cy ? node.x : 0)) / count;
                const centerY = (bucket.y - (x === cx && y === cy ? node.y : 0)) / count;
                let dx = node.x - centerX, dy = node.y - centerY;
                let distance = Math.hypot(dx, dy);
                const minDistance = collision + Math.min(10, ((degrees.get(node.id) || 1) + 1) * 0.8);
                if (distance >= minDistance) continue;
                overlaps++;
                if (distance < 0.01) {
                    const angle = angleFor(`${node.id}|${key}`);
                    dx = Math.cos(angle);
                    dy = Math.sin(angle);
                    distance = 1;
                }
                const push = (minDistance - distance) * 0.5 * alpha * strength;
                pushX += dx / distance * push;
                pushY += dy / distance * push;
                hits++;
                continue;
            }
            for (const other of bucket.nodes) {
                if (hits >= 12) break;
                if (other === node) continue;
                let dx = node.x - other.x;
                let dy = node.y - other.y;
                let distance = Math.hypot(dx, dy);
                const minDistance = collision + Math.min(10, ((degrees.get(node.id) || 1) + (degrees.get(other.id) || 1)) * 0.8);
                if (distance >= minDistance) continue;
                overlaps++;
                if (distance < 0.01) {
                    const first = String(node.id) < String(other.id) ? String(node.id) : String(other.id);
                    const direction = String(node.id) < String(other.id) ? 1 : -1;
                    const angle = angleFor(`${first}|${String(node.id) < String(other.id) ? other.id : node.id}`);
                    dx = Math.cos(angle) * direction;
                    dy = Math.sin(angle) * direction;
                    distance = 1;
                }
                const push = (minDistance - distance) * 0.5 * alpha * strength;
                pushX += dx / distance * push;
                pushY += dy / distance * push;
                hits++;
            }
        }
        const pushLength = Math.hypot(pushX, pushY);
        if (pushLength > maxPush) { pushX *= maxPush / pushLength; pushY *= maxPush / pushLength; }
        node.vx += pushX;
        node.vy += pushY;
    }
    return overlaps;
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
function* communities(neighbors) {
    const ids = [...neighbors.keys()].sort();
    ids.sort((a, b) => neighbors.get(a).length - neighbors.get(b).length);
    const group = new Map(ids.map(id => [id, id]));
    const volume = new Map(ids.map(id => [id, neighbors.get(id).length]));
    const total = [...volume.values()].reduce((sum, n) => sum + n, 0);
    for (let pass = 0; pass < 12; pass++) {
        let moved = false;
        for (const id of ids) {
            yield;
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

function graphClusters(graph, manual) {
    return finish(graphClustersSteps(graph, manual));
}

function* graphClustersSteps({ nodeInfo, edges }, manual = new Map(), autoColors = true) {
    const neighbors = new Map();
    for (const { from, to } of edges) {
        yield;
        if (nodeInfo.get(from).missing || nodeInfo.get(to).missing) continue;
        if (!neighbors.has(from)) neighbors.set(from, []);
        if (!neighbors.has(to)) neighbors.set(to, []);
        neighbors.get(from).push(to);
        neighbors.get(to).push(from);
    }
    for (const links of neighbors.values()) links.sort();
    const group = yield* communities(neighbors);
    const layoutGroups = manual.size ? new Map(group) : group;
    const colors = new Map();
    const base = new Map();
    for (const [id, rule] of manual) {
        group.set(id, rule.id);
        colors.set(id, rule.color);
        base.set(rule.id, rgb(rule.color));
    }
    if (!autoColors) return { group, colors, layoutGroups };
    const adjacent = new Map();
    for (const [id, key] of group) {
        yield;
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
        yield;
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
        yield;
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
    return { group, colors, layoutGroups };
}

// A link becomes drawable only after both endpoints. Cap links separately for late hubs.
function graphPages(nodes, edges, previous = []) {
    const size = Math.max(128, Math.min(512, Math.ceil(nodes.length / 512) * 32));
    const pageOf = new Map(), pages = [];
    if (edges.length) {
        for (let i = 0; i < nodes.length; i++) pageOf.set(nodes[i].id, Math.floor(i / size));
        for (const edge of edges) {
            const page = Math.max(pageOf.get(edge.from), pageOf.get(edge.to));
            if (!Number.isFinite(page)) throw new Error("Связь графа указывает на отсутствующий узел");
            if (!pages[page]) pages[page] = [];
            pages[page].push(edge);
        }
    }
    // Keep already painted dots until their final degree and color are ready.
    const shown = previous.every((node, i) => node.id === nodes[i]?.id) ? previous : [];
    const links = [];
    let cursor = 0, page = 0, linkPage = 0, offset = 0;
    return {
        nodes: shown, edges: links,
        next() {
            if (cursor >= nodes.length && links.length === edges.length) return false;
            const end = Math.min(nodes.length, cursor + size);
            while (cursor < end) {
                shown[cursor] = nodes[cursor];
                cursor++;
            }
            page++;
            const limit = links.length + size;
            while (linkPage < page && links.length < limit) {
                const batch = pages[linkPage];
                if (batch && offset < batch.length) links.push(batch[offset++]);
                else { linkPage++; offset = 0; }
            }
            return true;
        },
    };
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

// Keep independent communities apart even when a single hub has hundreds of links.
function* clusterLayoutSteps(nodes, degrees) {
    const groups = new Map();
    for (const node of nodes) {
        yield;
        let group = groups.get(node.group);
        if (!group) {
            group = { x: 0, y: 0, placed: 0, nodes: [] };
            groups.set(node.group, group);
        }
        group.nodes.push(node);
        if (Number.isFinite(node.x) && Number.isFinite(node.y)) {
            group.x += node.x;
            group.y += node.y;
            group.placed++;
        }
    }
    let extent = 0;
    const fresh = [];
    for (const group of groups.values()) {
        group.radius = 40 * Math.sqrt(group.nodes.length);
        if (!group.placed) {
            fresh.push(group);
            continue;
        }
        group.x /= group.placed;
        group.y /= group.placed;
        extent = Math.max(extent, Math.hypot(group.x, group.y) + group.radius);
    }
    // Pack successively smaller disks on rings outside the restored layout.
    fresh.sort((a, b) => b.radius - a.radius);
    let angle = 0, orbit = 0;
    for (const group of fresh) {
        yield;
        const width = group.radius + 100;
        if (!extent) {
            extent = group.radius;
            continue;
        }
        if (!orbit || angle + 2 * Math.asin(width / orbit) > 2 * Math.PI) {
            orbit = extent + width + 100;
            extent = orbit + group.radius;
            angle = 0;
        }
        const half = Math.asin(width / orbit);
        group.x = orbit * Math.cos(angle + half);
        group.y = orbit * Math.sin(angle + half);
        angle += 2 * half;
    }
    for (const group of groups.values()) {
        const { x, y, radius } = group;
        const home = { x, y, radius };
        if (!group.placed) group.nodes.sort((a, b) => (degrees.get(b.id) || 0) - (degrees.get(a.id) || 0));
        let index = group.placed;
        for (const node of group.nodes) {
            yield;
            node.home = home;
            if (Number.isFinite(node.x) && Number.isFinite(node.y)) continue;
            const distance = 40 * Math.sqrt(index);
            const theta = index++ * 2.399963229728653;
            node.x = x + distance * Math.cos(theta);
            node.y = y + distance * Math.sin(theta);
        }
    }
}

function graphSpawnPositions(nodes, placed, spacing) {
    return finish(graphSpawnPositionsSteps(nodes, placed, spacing));
}

function* graphSpawnPositionsSteps(nodes, placed, spacing) {
    const anchors = placed.filter(node => Number.isFinite(node.x) && Number.isFinite(node.y));
    if (!nodes.length || !anchors.length) return new Map();
    const groups = new Map();
    const keyOf = node => node.group ? `group:${node.group}` : `node:${node.id}`;
    let right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const node of anchors) {
        yield;
        right = Math.max(right, node.x);
        top = Math.min(top, node.y);
        bottom = Math.max(bottom, node.y);
        if (!node.group) continue;
        const key = keyOf(node);
        const group = groups.get(key) || { placed: [], nodes: [] };
        group.placed.push(node);
        groups.set(key, group);
    }
    for (const node of nodes) {
        yield;
        const key = keyOf(node);
        const group = groups.get(key) || { placed: [], nodes: [] };
        group.nodes.push(node);
        groups.set(key, group);
    }
    const fresh = [...groups.values()].filter(group => group.nodes.length && !group.placed.length);

    const positions = new Map();
    function* place(group, x, y, startRadius) {
        for (let index = 0; index < group.nodes.length; index++) {
            yield;
            const node = group.nodes[index];
            const seed = [...node.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 628 / 100;
            const angle = index * 2.399963229728653 + seed * 0.12;
            const radius = startRadius + spacing * Math.sqrt(index + 0.6);
            positions.set(node.id, { x: x + Math.cos(angle) * radius, y: y + Math.sin(angle) * radius * 0.85 });
        }
    };
    let x = right + spacing * 2;
    const centerY = (top + bottom) / 2;
    for (const group of fresh) {
        yield;
        const radius = spacing * Math.sqrt(group.nodes.length + 0.6);
        const centerX = x + radius;
        yield* place(group, centerX, centerY, 0);
        x = centerX + radius + spacing * 2;
    }
    for (const group of groups.values()) {
        yield;
        if (!group.placed.length || !group.nodes.length) continue;
        const center = { x: 0, y: 0 };
        for (const node of group.placed) {
            yield;
            center.x += node.x;
            center.y += node.y;
        }
        center.x /= group.placed.length;
        center.y /= group.placed.length;
        let radius = 0;
        for (const node of group.placed) {
            yield;
            radius = Math.max(radius, Math.hypot(node.x - center.x, node.y - center.y));
        }
        yield* place(group, center.x, center.y, radius + spacing * 0.7);
    }
    return positions;
}

function graphHit(hits, x, y) {
    let hit = null, best = Infinity;
    for (const node of hits) {
        const d = (x - node.x) ** 2 + (y - node.y) ** 2;
        if (d <= node.radius ** 2 && d < best) {
            best = d;
            hit = node;
        }
    }
    return hit;
}

function graphNeighborhood(edges, ids, depth) {
    for (let level = 1; level < depth; level++) {
        const next = new Set(ids);
        for (const { from, to } of edges) {
            if (ids.has(from)) next.add(to);
            if (ids.has(to)) next.add(from);
        }
        if (next.size === ids.size) break;
        ids = next;
    }
    return ids;
}

// Reserve all grid cells touched by a dot or caption, including across boundaries.
function graphLabelSpace() {
    const cells = new Set();
    return (x, y, w, h, reserve = false) => {
        const left = Math.floor(x / 12), right = Math.floor((x + w) / 12);
        const top = Math.floor(y / 6), bottom = Math.floor((y + h) / 6);
        if (!reserve) for (let row = top; row <= bottom; row++) {
            for (let col = left; col <= right; col++) if (cells.has(row * 65536 + col)) return false;
        }
        for (let row = top; row <= bottom; row++) {
            for (let col = left; col <= right; col++) cells.add(row * 65536 + col);
        }
        return true;
    };
}

function graphNodeRadius(degree, size, perLink, zoom = 1, missing = false) {
    // shortcut: radius caps at 24px before zoom; raise only if high-degree hubs need more emphasis.
    return Math.round((missing ? 5 : Math.min(24, size + degree * perLink)) * zoom);
}

module.exports = {
    graphNotes, graphPages, graphHit, graphNeighborhood, graphLabelSpace, runSlices, graphActivity, beginGraphPull, stepGraphPull, repelSteps, clusterLayoutSteps, graphCollisionSteps, parseGraphSteps, collectLinksSteps, graphClustersSteps,
    linkId, parseGraph, createLinkCache, repel, attractGroups, graphClusters, graphPosition, graphPositions, graphSpawnPositions, graphSpawnPositionsSteps, graphNodeRadius, resolveWiki, resolveWikiWithLookup, resolveMarkdownTarget,
    noteAliasesOf, maskCode, collectLinks, linkifyNotes, normalizeTitleKey, linkLookup,
};
