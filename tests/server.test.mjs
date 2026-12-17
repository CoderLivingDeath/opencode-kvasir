import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.NOTES_EMBED_FAKE = "1";
process.env.KVASIR_EMBED_PROVIDER = "local";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "kvasir-server-test-"));
const vaultPath = path.join(base, "Vault");
process.env.LOCALAPPDATA = base;
process.env.NOTES_EMBED_DB = path.join(base, "index");

const plugin = (await import("../server/index.mjs")).default;
assert.equal(plugin.id, "opencode-kvasir");

const registered = new Map();
const namespaces = [];
const saved = new Map();
const ctx = {
    options: { vaultPath },
    location: { directory: "C:/work/app" },
    storage: {
        get: async (key) => saved.get(key),
        set: async (key, value) => { saved.set(key, value); },
        remove: async (key) => { saved.delete(key); },
        scan: async () => ({ entries: [] }),
    },
    tool: {
        transform: async (callback) => {
            callback({
                namespace: (value) => namespaces.push(value),
                add: (tool) => registered.set(tool.options.namespace + "_" + tool.name, tool),
            });
        },
    },
};

const cleanup = await plugin.setup(ctx);
try {
    assert.deepEqual(namespaces.map((item) => item.name), ["kvasir"]);
    assert.ok(registered.has("kvasir_create"));
    assert.match(registered.get("kvasir_list").description, /kvasir\.get/);
    for (const tool of registered.values()) {
        for (const [, name] of tool.description.matchAll(/\bkvasir\.(\w+)/g)) {
            assert.ok(registered.has("kvasir_" + name), "Unknown tool in description: " + name);
        }
    }
    assert.ok(registered.has("kvasir_semantic_search"));
    assert.ok(registered.has("kvasir_canvas_get"));

    const call = async (name, input = {}) => {
        const result = await registered.get("kvasir_" + name).execute(input, {});
        const text = typeof result.content === "string" ? result.content : JSON.stringify(result.content);
        if (text.startsWith("Error: ")) throw new Error(text);
        return JSON.parse(text);
    };

    const created = await call("create", { title: "Server note", body: "hello from server" });
    assert.equal(created.title, "Server note");
    assert.equal(created.scope, "C:/work/app");
    const globalNote = await call("create", { title: "Shared", body: "beta", scope: "global" });
    const listed = await call("list");
    assert.deepEqual(listed.notes.map((note) => note.title).sort(), ["Server note", "Shared"].sort());
    const alternate = await call("list", { scope: "project", project_directory: "c:\\work\\APP\\" });
    assert.deepEqual(alternate.notes.map(note => note.id), [created.note_id]);
    const got = await call("get", { note_id: globalNote.note_id });
    assert.equal(got.body, "beta");
    const updated = await call("update", { note_id: globalNote.note_id, body: "beta 2" });
    assert.equal(updated.body, "beta 2");
    const failed = await registered.get("kvasir_get").execute({ note_id: "missing" }, {});
    assert.match(failed.content, /^Error: /);
    const big = path.join(base, "big.txt");
    fs.writeFileSync(big, "а".repeat(50000) + "😀");
    const added = await call("add_source", { title: "Big", value: big, scope: "global" });
    const page = await call("read_source", { source_id: added.source_id, max_chars: 100 });
    assert.equal(page.content, "а".repeat(100));
    assert.equal(page.next_offset, 100);
    const next = await call("read_source", { source_id: added.source_id, offset: page.next_offset, max_chars: 100 });
    assert.equal(next.content, "а".repeat(100));
    const remote = await call("add_source", { title: "Remote", value: "https://example.test/large", scope: "global" });
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = async () => new Response("r".repeat(50000), { status: 200 });
        const remotePage = await call("read_source", { source_id: remote.source_id, max_chars: 100 });
        assert.equal(remotePage.content, "r".repeat(100));
        assert.equal(remotePage.next_offset, 100);
    } finally { globalThis.fetch = originalFetch; }
    assert.ok(saved.get("storage-settings")?.vaultId);
} finally {
    await cleanup();
    setTimeout(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch {} }, 300);
}
console.log("server plugin: ok");
