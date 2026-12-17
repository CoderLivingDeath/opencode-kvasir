import { expect, test } from "bun:test";
import {
    adaptiveOverlap, chunkEmbeddingHash, chunkNote, CHUNK_INDEX_VERSION, estimateTokens, hashEmbeddingInput, hashNote,
} from "../src/chunk";

test("markdown sections keep boundaries, heading paths, code, lists, tables and context", () => {
    const body = [
        "# Alpha",
        "",
        "Intro paragraph with several words for the first section.",
        "",
        "## Details",
        "",
        "- first item in a list",
        "- second item in a list",
        "",
        "| name | value |",
        "| --- | --- |",
        "| one | two |",
        "",
        "```ts",
        "const answer = 42;",
        "console.log(answer);",
        "```",
        "",
        "### Deep",
        "",
        "Final paragraph below the nested heading.",
    ].join("\n");
    const note = { id: "n1", title: "Document", path: "notes/document.md", body };
    const chunks = chunkNote(note);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks) {
        expect(body.slice(chunk.start, chunk.end)).toBe(chunk.text);
        expect(chunk.embeddingText).toContain(chunk.text);
        expect(chunk.embeddingText).toContain("Document");
        expect(chunk.embeddingText).toContain("notes/document.md");
        expect(chunk.tokens).toBe(estimateTokens(chunk.text));
        expect(chunk.sectionId).toBeTruthy();
        expect(chunk.id.startsWith("n1:")).toBe(true);
    }
    expect(chunks[0].headingPath).toEqual(["Alpha"]);
    expect(chunks[0].embeddingText).toContain("Alpha");
    const details = chunks.find((chunk) => chunk.headingPath.join("/") === "Alpha/Details");
    expect(details).toBeTruthy();
    expect(details!.text).toContain("- first item");
    expect(details!.text).toContain("| one | two |");
    expect(details!.text).toContain("const answer = 42;");
    const deep = chunks.find((chunk) => chunk.headingPath.join("/") === "Alpha/Details/Deep");
    expect(deep).toBeTruthy();
    expect(deep!.headingPath).toEqual(["Alpha", "Details", "Deep"]);
});

test("long markdown uses bounded chunks with adaptive overlap", () => {
    const paragraph = Array.from({ length: 26 }, (_, index) =>
        "Sentence " + index + " has " + "meaningful words ".repeat(10).trim() + ".").join(" ");
    const body = "# Long\n\n" + paragraph + "\n\n" + paragraph;
    const chunks = chunkNote({ id: "long", title: "Long note", body });
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
        expect(chunk.text.length).toBeLessThanOrEqual(1800);
        expect(chunk.tokens).toBeLessThanOrEqual(500);
        expect(chunk.embeddingText).toContain(chunk.text);
    }
    const sameSection = chunks.filter((chunk) => chunk.headingPath.join("/") === "Long");
    expect(sameSection.length).toBeGreaterThan(2);
    let overlaps = 0;
    for (let i = 1; i < sameSection.length; i++) {
        const overlap = sameSection[i - 1].end - sameSection[i].start;
        if (overlap > 0) {
            expect(overlap).toBeLessThanOrEqual(200);
            expect(body.slice(sameSection[i].start, sameSection[i - 1].end))
                .toBe(sameSection[i].text.slice(0, overlap));
            overlaps++;
        }
    }
    expect(overlaps).toBeGreaterThan(0);
    expect(adaptiveOverlap(1800)).toBe(200);
    expect(adaptiveOverlap(1800, "code")).toBeLessThan(adaptiveOverlap(1800));
    expect(adaptiveOverlap(600)).toBeLessThan(adaptiveOverlap(1400));
    expect(adaptiveOverlap(300)).toBe(0);
});

test("oversized code, lists and tables split on structural lines", () => {
    const code = Array.from({ length: 120 }, (_, index) => "const line" + index + " = " + index + ";").join("\n");
    const list = Array.from({ length: 80 }, (_, index) => "- item " + index + " " + "word ".repeat(8)).join("\n");
    const table = ["| id | description |", "| --- | --- |", ...Array.from({ length: 60 }, (_, index) =>
        "| " + index + " | " + "value ".repeat(8) + " |")].join("\n");
    const body = "# Code\n\n```js\n" + code + "\n```\n\n# List\n\n" + list
        + "\n\n# Table\n\n" + table;
    const chunks = chunkNote({ id: "blocks", title: "Blocks", body });
    const byHeading = (name: string) => chunks.filter((chunk) => chunk.headingPath.includes(name));
    expect(byHeading("Code").length).toBeGreaterThan(1);
    expect(byHeading("List").length).toBeGreaterThan(1);
    expect(byHeading("Table").length).toBeGreaterThan(1);
    for (const chunk of chunks) {
        expect(chunk.text.length).toBeLessThanOrEqual(1800);
        expect(body.slice(chunk.start, chunk.end)).toBe(chunk.text);
    }
    const fullCodeText = byHeading("Code").map((chunk) => chunk.text).join("\n");
    expect(fullCodeText).toContain("```js");
    expect(fullCodeText).toContain("```");
    expect(byHeading("Code")[0].text.startsWith("```js")).toBe(true);
});

test("manual source indexChunks are preserved exactly with stable legacy IDs", () => {
    const note = {
        id: "source:abc",
        title: "Manual source",
        indexChunks: ["First prepared passage", "Second prepared passage"],
    };
    const chunks = chunkNote(note);
    expect(chunks.map((chunk) => chunk.id)).toEqual(["source:abc:0", "source:abc:1"]);
    expect(chunks.map((chunk) => chunk.text)).toEqual(note.indexChunks);
    expect(chunks.every((chunk) => chunk.manual && chunk.kind === "manual")).toBe(true);
    expect(chunks[0].embeddingText).toContain("First prepared passage");
    expect(chunks[0].embeddingText).toContain("Manual source");
    expect(chunkNote({ id: "source:empty", indexChunks: [] })).toEqual([]);
    expect(chunkNote({ id: "blank", body: " \n\t " })).toEqual([]);
});

test("short sibling sections merge within their parent and retain exact source ranges", () => {
    const body = [
        "# Theme", "", "Parent introduction.", "",
        "## Install", "", "Install steps stay under this topic.", "",
        "## Configure", "", "Configuration stays under the same topic.", "",
        "## Verify", "", "Verification stays under the same topic.", "",
        "# Unrelated", "", "This section must remain separate.",
    ].join("\n");
    const note = { id: "siblings", title: "Sibling guide", body };
    const chunks = chunkNote(note);
    const grouped = chunks.find((chunk) => chunk.headingPath.join("/") === "Theme/Install");
    expect(CHUNK_INDEX_VERSION).toBe(3);
    expect(grouped).toBeTruthy();
    expect(grouped!.kind).toBe("section-group");
    expect(grouped!.text).toContain("## Install");
    expect(grouped!.text).toContain("## Configure");
    expect(grouped!.text).toContain("## Verify");
    expect(body.slice(grouped!.start, grouped!.end)).toBe(grouped!.text);
    expect(chunks.some((chunk) => chunk.headingPath[0] === "Unrelated" && chunk.kind !== "section-group")).toBe(true);
    expect(chunkNote(note).map((chunk) => chunk.id)).toEqual(chunks.map((chunk) => chunk.id));
    expect(hashNote({ ...note, indexChunks: ["manual"] })).toBe(hashNote({ ...note, body: "changed", indexChunks: ["manual"] }));
});

test("CRLF chunk offsets slice the original source without newline normalization", () => {
    const body = "# Parent\r\n\r\n## Child\r\n\r\n```ts\r\nconst value = 1;\r\n```\r\n";
    const chunks = chunkNote({ id: "crlf", title: "CRLF", body });
    expect(chunks.some((chunk) => chunk.headingPath.join("/") === "Parent/Child" && chunk.text.includes("const value = 1;"))).toBe(true);
    for (const chunk of chunks) expect(body.slice(chunk.start, chunk.end)).toBe(chunk.text);
});

test("per-chunk input hashes include model, version, headings and text; IDs survive edits and reorder", () => {
    const first = { model: "m", modelVersion: "v1", title: "Doc", path: ["Doc", "A"], headingPath: ["A"], text: "body", embeddingText: "Path: Doc > A\n\nbody" };
    const hash = hashEmbeddingInput(first);
    expect(hashEmbeddingInput({ ...first, model: "other" })).not.toBe(hash);
    expect(hashEmbeddingInput({ ...first, modelVersion: "v2" })).not.toBe(hash);
    expect(hashEmbeddingInput({ ...first, title: "Other" })).not.toBe(hash);
    expect(hashEmbeddingInput({ ...first, headingPath: ["B"], path: ["Doc", "B"] })).not.toBe(hash);
    expect(hashEmbeddingInput({ ...first, text: "changed", embeddingText: "Path: Doc > A\n\nchanged" })).not.toBe(hash);

    const secA = "# A\n\n" + "alpha ".repeat(120).trim();
    const secB = "# B\n\n" + "beta ".repeat(120).trim();
    const note = { id: "stable", title: "Doc", body: secA + "\n\n" + secB };
    const original = chunkNote(note);
    const reordered = chunkNote({ ...note, body: secB + "\n\n" + secA });
    for (const heading of ["A", "B"]) {
        const before = original.find((chunk) => chunk.headingPath[0] === heading)!;
        const after = reordered.find((chunk) => chunk.headingPath[0] === heading)!;
        expect(before.id).toBe(after.id);
        expect(before.sectionId).toBe(after.sectionId);
        expect(chunkEmbeddingHash(note, before, "m", "v1")).toBe(chunkEmbeddingHash(note, after, "m", "v1"));
    }
    expect(hashNote(note)).not.toBe(hashNote({ ...note, body: secA }));
});
