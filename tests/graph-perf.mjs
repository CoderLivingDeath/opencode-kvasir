import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const require = createRequire(import.meta.url);
const { collectLinks, createLinkCache, parseGraph } = require("../rune/opencode-kvasir/graph.js");
const ARCHIVES = 66;
const sizes = [1_000, 5_000, 10_000];
const archiveText = Array.from({ length: 160 }, (_, i) =>
    `Archived record ${i}: ${"historical notes and preserved source text ".repeat(3)}`
).join("\n\n");

function makeNotes(count) {
    return Array.from({ length: count }, (_, i) => {
        const title = `Note ${i}`;
        const body = `[[Note ${(i + 1) % count}]]\n\n` + (i < ARCHIVES
            ? `${archiveText}\n\n${Array.from({ length: 12 }, (_, image) =>
                `![scan](images/archive-${i}-${image}.png) ![[images/archive-${i}-${image}.jpg]]`
            ).join("\n")}`
            : "");
        return { id: `note-${i}`, title, path: `notes/note-${i}.md`, body };
    });
}

function measure(run) {
    const start = performance.now();
    const result = run();
    return { result, ms: performance.now() - start };
}

function hasEdge(graph, a, b) {
    return graph.edges.some(({ from, to }) => (from === a && to === b) || (from === b && to === a));
}

for (const count of sizes) {
    const notes = makeNotes(count);
    const graphCache = createLinkCache();
    const backlinksCache = createLinkCache();
    assert.notStrictEqual(graphCache, backlinksCache, "graph and backlinks use separate caches");

    const coldGraph = measure(() => parseGraph(notes, "*", true, "note-0", graphCache));
    assert.equal(coldGraph.result.nodeInfo.size, count);
    assert.equal(coldGraph.result.edges.length, count);
    assert.equal(coldGraph.result.degrees.get("note-0"), 2);
    assert.equal(coldGraph.result.localNodes.size, 3);
    assert.equal([...coldGraph.result.nodeInfo.values()].filter(node => node.missing).length, 0,
        "archive image embeds must not create graph nodes");

    const target = notes[1];
    const coldLinks = measure(() => collectLinks(notes, target, "*", backlinksCache));
    assert.deepEqual(coldLinks.result.outgoing.map(link => link.id), ["note-2"]);
    assert.deepEqual(coldLinks.result.backlinks.map(link => link.id), ["note-0"]);

    const warmGraph = measure(() => parseGraph(notes, "*", true, "note-0", graphCache));
    assert.equal(warmGraph.result.signature, coldGraph.result.signature);
    const warmLinks = measure(() => collectLinks(notes, target, "*", backlinksCache));
    assert.deepEqual(warmLinks.result, coldLinks.result);

    notes[0] = { ...notes[0], body: notes[0].body.replace("[[Note 1]]", "[[Note 4]]") };
    const changedGraph = measure(() => parseGraph(notes, "*", true, "note-0", graphCache));
    assert.equal(changedGraph.result.edges.length, count);
    assert.equal(changedGraph.result.nodeInfo.get("note-0").note, notes[0]);
    assert.equal(hasEdge(changedGraph.result, "note-0", "note-1"), false);
    assert.equal(hasEdge(changedGraph.result, "note-0", "note-4"), true);
    const changedLinks = measure(() => collectLinks(notes, target, "*", backlinksCache));

    const ms = value => `${value.toFixed(2)}ms`;
    console.log(`notes=${count} archives=${ARCHIVES} | graph cold ${ms(coldGraph.ms)}, repeat ${ms(warmGraph.ms)}, edit ${ms(changedGraph.ms)} | backlinks cold ${ms(coldLinks.ms)}, repeat ${ms(warmLinks.ms)}, edit ${ms(changedLinks.ms)}`);
    assert.deepEqual(changedLinks.result.backlinks.map(link => link.id), [],
        "cached backlinks must reflect a changed note body");
}
