import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.NOTES_EMBED_FAKE = "1";
const previousTable = process.env.NOTES_EMBED_TABLE;
process.env.NOTES_EMBED_TABLE = "note_chunks_v1";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "notes-index-v2-"));
const vaultId = "v2-check";
const { setIndexConfig, closeIndexConnections, status, searchNotes, syncNotes, reindexNotes, verifyNotes, overview, legacyTableName, tableName, INDEX_VERSION } = await import("../src/store");
const lancedb = await import("@lancedb/lancedb");

setIndexConfig({ rootDir: root, vaultId });

afterAll(async () => {
    if (previousTable === undefined) delete process.env.NOTES_EMBED_TABLE;
    else process.env.NOTES_EMBED_TABLE = previousTable;
    setIndexConfig(null);
    await closeIndexConnections();
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
});

test("v1 stays readable until an explicit sync creates a separate v2 table", async () => {
    expect(INDEX_VERSION).toBe(2);
    expect(tableName()).toBe("note_chunks_v2");
    expect(legacyTableName()).toBe("note_chunks_v1");
    const dir = path.join(root, vaultId, "scopes", "global");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "scope.json"), JSON.stringify({ scope: "global" }), "utf8");
    const legacyDb = await lancedb.connect(dir);
    await legacyDb.createTable(legacyTableName(), [{
        chunk_id: "legacy-note:0", note_id: "legacy-note", title: "Legacy", scope_key: "global",
        folder_id: "", is_task: 0, status: "", chunk_index: 0, chunk_text: "old legacy passage",
        content_hash: "legacy", updated_at: 1, indexed_at: 1, model: "fake-bag-of-words", dim: 64,
        vector: Array(64).fill(0.125),
    }]);
    await legacyDb.close();

    const before = await status();
    expect(before.indexVersion).toBe(1);
    expect(before.table).toBe("note_chunks_v1");
    expect(before.legacyTable).toBe("note_chunks_v1");
    expect(before.rows).toBe(1);
    expect(before.hasTable).toBe(true);
    expect(before.legacyAvailable).toBe(true);
    const legacy = await searchNotes({ query: "old legacy passage", scope_keys: ["global"] });
    expect(legacy.indexMissing).not.toBe(true);
    expect(legacy.results[0].note_id).toBe("legacy-note");
    const legacyView = await overview({ scope_key: "global", limit: 10 });
    expect(legacyView.chunks[0].text).toBe("old legacy passage");

    const inspect = async () => {
        const db = await lancedb.connect(dir);
        try {
            const names = await db.tableNames();
            const legacy = names.includes(legacyTableName()) ? await db.openTable(legacyTableName()) : null;
            return { names, legacyRows: legacy ? await legacy.countRows() : 0 };
        } finally {
            await db.close();
        }
    };
    let tables = await inspect();
    expect(tables.names).not.toContain(tableName());
    expect(tables.legacyRows).toBe(1);

    const manual = {
        id: "source:manual-1", title: "Manual source", indexChunks: ["Alpha manual passage", "Beta manual passage"],
        updatedAt: 5,
    };
    const synced = await syncNotes([manual]);
    expect(synced.chunks).toBe(2);
    const view = await overview({ scope_key: "global", limit: 10 });
    expect(view.chunks.map((chunk: any) => chunk.chunk_id)).toEqual(["source:manual-1:0", "source:manual-1:1"]);
    expect(view.chunks.map((chunk: any) => chunk.text)).toEqual(manual.indexChunks);
    expect(view.chunks.every((chunk: any) => chunk.manual === true)).toBe(true);
    tables = await inspect();
    expect(tables.names).toContain(tableName());
    expect(tables.names).toContain(legacyTableName());
    expect(tables.legacyRows).toBe(1);
    expect((await status()).legacyAvailable).toBe(true);
    expect((await status({ scope_key: "global" })).notes).toBe(0);
    expect((await status({ scope_key: "global" })).sources).toBe(1);
}, 30000);

test("per-chunk vectors and IDs are reused across edits, reorder and metadata updates", async () => {
    const project = "C:\\repos\\reuse-scope";
    const secA = "# Alpha\n\n" + "alpha ".repeat(160).trim();
    const secB = "# Beta\n\n" + "beta ".repeat(160).trim();
    const note = { id: "reuse-1", title: "Reuse note", body: secA + "\n\n" + secB, project, updatedAt: 1 };
    const first = await syncNotes([note]);
    expect(first.added).toBe(1);
    expect(first.chunks).toBeGreaterThanOrEqual(2);
    expect(first.reusedVectors).toBe(0);
    const originalView = await overview({ scope_key: project, limit: 20 });
    const originalByHeading = new Map(originalView.chunks.map((chunk: any) => [chunk.heading_path[0], chunk]));
    const alpha = originalByHeading.get("Alpha") as any;
    const beta = originalByHeading.get("Beta") as any;
    expect(alpha).toBeTruthy();
    expect(beta).toBeTruthy();
    expect(alpha.chunk_id).not.toBe(beta.chunk_id);
    expect(alpha.embedding_hash).not.toBe(beta.embedding_hash);

    const edited = { ...note, body: secA + "\n\n# Beta\n\n" + "beta ".repeat(160).trim() + " changedtail", updatedAt: 2 };
    const editResult = await syncNotes([edited]);
    expect(editResult.updated).toBe(1);
    expect(editResult.reusedVectors).toBeGreaterThanOrEqual(1);
    const editView = await overview({ scope_key: project, limit: 20 });
    const editedAlpha = editView.chunks.find((chunk: any) => chunk.heading_path[0] === "Alpha") as any;
    const editedBeta = editView.chunks.find((chunk: any) => chunk.heading_path[0] === "Beta") as any;
    expect(editedAlpha.chunk_id).toBe(alpha.chunk_id);
    expect(editedAlpha.embedding_hash).toBe(alpha.embedding_hash);
    expect(editedBeta.embedding_hash).not.toBe(beta.embedding_hash);

    const reorderedNote = { ...edited, body: "# Beta\n\n" + "beta ".repeat(160).trim() + " changedtail\n\n" + secA, updatedAt: 3 };
    const reorderResult = await syncNotes([reorderedNote]);
    expect(reorderResult.updated).toBe(1);
    expect(reorderResult.reusedVectors).toBeGreaterThanOrEqual(2);
    const reorderView = await overview({ scope_key: project, limit: 20 });
    const alphaAfter = reorderView.chunks.find((chunk: any) => chunk.heading_path[0] === "Alpha") as any;
    const betaAfter = reorderView.chunks.find((chunk: any) => chunk.heading_path[0] === "Beta") as any;
    expect(alphaAfter.chunk_id).toBe(alpha.chunk_id);
    expect(betaAfter.chunk_id).toBe(editedBeta.chunk_id);
    expect(alphaAfter.chunk_index).not.toBe(alpha.chunk_index);

    const metadataOnly = { ...reorderedNote, folderId: "folder-new", status: "done", isTask: true, updatedAt: 4 };
    const metaResult = await syncNotes([metadataOnly]);
    expect(metaResult.chunks).toBe(0);
    expect(metaResult.updated).toBe(1);
    expect(metaResult.reusedVectors).toBe(0);
    const metaView = await overview({ scope_key: project, limit: 20 });
    const alphaMeta = metaView.chunks.find((chunk: any) => chunk.heading_path[0] === "Alpha") as any;
    expect(alphaMeta.chunk_id).toBe(alpha.chunk_id);
    expect(alphaMeta.embedding_hash).toBe(alpha.embedding_hash);
    expect(alphaMeta.folder_id).toBe("folder-new");
    expect(alphaMeta.status).toBe("done");
}, 30000);

test("embedding input hash changes with title while unchanged chunk reuse remains available", async () => {
    const project = "C:\\repos\\title-scope";
    const body = "# Heading\n\n" + "content ".repeat(120).trim();
    const note = { id: "title-1", title: "Old title", body, project, updatedAt: 1 };
    await syncNotes([note]);
    const before = (await overview({ scope_key: project })).chunks[0] as any;
    const result = await syncNotes([{ ...note, title: "New title", updatedAt: 2 }]);
    expect(result.updated).toBe(1);
    expect(result.reusedVectors).toBe(0);
    const after = (await overview({ scope_key: project })).chunks[0] as any;
    expect(after.embedding_hash).not.toBe(before.embedding_hash);
    expect(after.chunk_id).not.toBe(before.chunk_id);
    expect(after.text).toBe(before.text);
}, 30000);

test("verify is read-only and rebuild reuses vectors; full regeneration does not", async () => {
    const project = "C:\\repos\\verify-rebuild";
    const note = { id: "verify-note", title: "Verify", body: "A stable passage to embed.", project, updatedAt: 1 };
    await syncNotes([note]);
    expect(await verifyNotes([note], [project])).toMatchObject({ valid: true, indexed: 1 });
    expect(await verifyNotes([{ ...note, body: "Changed passage", updatedAt: 2 }], [project])).toMatchObject({ valid: false, changed: [project + ":verify-note"] });
    const rebuilt = await reindexNotes([note]);
    expect(rebuilt.reusedVectors).toBeGreaterThan(0);
    const regenerated = await reindexNotes([note], undefined, { forceEmbeddings: true });
    expect(regenerated.reusedVectors).toBe(0);
    expect((await searchNotes({ query: "stable passage", scope_keys: [project] })).results[0].note_id).toBe("verify-note");
}, 30000);

test("scoped rebuild leaves other projects and index:false removes only its own record", async () => {
    const a = "C:\\repos\\scoped-a";
    const b = "C:\\repos\\scoped-b";
    const noteA = { id: "same-id", title: "A", body: "alpha passage", project: a, updatedAt: 1 };
    const noteB = { id: "same-id", title: "B", body: "beta passage", project: b, updatedAt: 1 };
    await syncNotes([noteA, noteB]);
    await reindexNotes([noteA], undefined, { scopeKeys: [a] });
    expect((await searchNotes({ query: "beta passage", scope_keys: [b] })).results[0].scope).toBe(b);
    await syncNotes([{ ...noteA, indexAllowed: false }], false, { delta: true });
    expect((await searchNotes({ query: "alpha passage", scope_keys: [a] })).results).toEqual([]);
    expect((await searchNotes({ query: "beta passage", scope_keys: [b] })).results.length).toBeGreaterThan(0);
}, 30000);

test("moving a note between projects reuses matching vectors", async () => {
    const from = "C:\\repos\\move-from";
    const to = "C:\\repos\\move-to";
    const note = { id: "move-note", title: "Move", body: "A passage that remains unchanged.", project: from, updatedAt: 1 };
    await syncNotes([note]);
    const moved = await syncNotes([{ ...note, project: to, updatedAt: 2 }], false, {
        delta: true, removed: [{ id: note.id, project: from }],
    });
    expect(moved.reusedVectors).toBeGreaterThan(0);
    expect((await searchNotes({ query: "unchanged passage", scope_keys: [from] })).results).toEqual([]);
    expect((await searchNotes({ query: "unchanged passage", scope_keys: [to] })).results[0].note_id).toBe(note.id);
}, 30000);

test("search context stays within one note section and adjacent chunks", async () => {
    const project = "C:\\repos\\context-scope";
    const body = "prefix words ".repeat(180) + " needleunique " + "suffix words ".repeat(180);
    await syncNotes([{ id: "context-note", title: "Context", body, project, updatedAt: 1 }]);
    const result = await searchNotes({ query: "needleunique", scope_keys: [project], k: 1 });
    const hit = result.results[0] as any;
    expect(hit.note_id).toBe("context-note");
    expect(hit.context_chunks.length).toBeGreaterThan(0);
    expect(hit.context_chunks.every((chunk: any) => chunk.note_id === hit.note_id && chunk.scope === hit.scope
        && Math.abs(chunk.chunk_index - hit.chunk_index) === 1)).toBe(true);
}, 30000);

test("short child chunks inherit bounded context from their own parent heading", async () => {
    const project = "C:\\repos\\parent-context";
    const body = "# Parent\n\nParent-only background gives the short child section useful context.\n\n## Child\n\nuniquechildterm is the specific value.";
    await syncNotes([
        { id: "parent-note", title: "Parent context", body, project, updatedAt: 1 },
        { id: "other-note", title: "Other", body: "# Parent\n\nPRIVATE_OTHER_PROJECT_CONTEXT\n\n## Child\n\nuniquechildterm unrelated.", project: project + "-other", updatedAt: 1 },
    ]);
    const result = await searchNotes({ query: "uniquechildterm", scope_keys: [project], k: 1 });
    const hit = result.results[0] as any;
    expect(hit.note_id).toBe("parent-note");
    expect(hit.heading_path).toEqual(["Parent", "Child"]);
    expect(hit.context_chunks.some((chunk: any) => chunk.context_kind === "parent"
        && chunk.note_id === hit.note_id && chunk.scope === project
        && chunk.text.includes("Parent-only background"))).toBe(true);
    expect(hit.context).not.toContain("PRIVATE_OTHER_PROJECT_CONTEXT");
}, 30000);

test("near-identical note and source passages deduplicate while retaining alternate references", async () => {
    const project = "C:\\repos\\duplicate-source";
    const passage = "Partners can view only their own clients and payment totals in the isolated dashboard.";
    await syncNotes([
        { id: "primary-note", title: "Partner access", body: "# Access\n\n" + passage, project, updatedAt: 1 },
        { id: "source:alternate", title: "Access reference", indexChunks: [passage], project, updatedAt: 1 },
    ]);
    const result = await searchNotes({ query: "partners own clients payment dashboard", scope_keys: [project], k: 5 });
    const matches = result.results.filter((row: any) => row.note_id === "primary-note" || row.source_id === "alternate");
    expect(matches).toHaveLength(1);
    expect(matches[0].alternatives).toHaveLength(1);
    expect(matches[0].alternatives[0].scope).toBe(project);
    expect(matches[0].alternatives[0].source_id || matches[0].alternatives[0].note_id)
        .toBe(matches[0].source_id ? "primary-note" : "alternate");
}, 30000);

test("deduplication keeps passages with opposite access conditions separate", async () => {
    const project = "C:\\repos\\condition-dedupe";
    await syncNotes([
        { id: "allow", title: "Allow", body: "Partners can view their client records and payment summaries in the dashboard.", project, updatedAt: 1 },
        { id: "deny", title: "Deny", indexChunks: ["Partners cannot view their client records and payment summaries in the dashboard."], project, updatedAt: 1 },
    ]);
    const result = await searchNotes({ query: "partners client records payment summaries dashboard", scope_keys: [project], k: 5 });
    expect(result.results.filter((row: any) => row.note_id === "allow" || row.note_id === "deny")).toHaveLength(2);
}, 30000);
