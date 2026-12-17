import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { registerKvasirTools } = require("../rune/opencode-kvasir/tools.js");
const { createNotesStorage, initialStorageSettings } = require("../rune/opencode-kvasir/storage.js");
const { createNotesEmbeddings } = require("../rune/opencode-kvasir/embeddings.js");

const SETTINGS_KEY = "storage-settings";
const RUNTIME = Symbol.for("opencode-kvasir.runtime.v2");

function createProcess() {
    return {
        Spawn(spec) {
            const child = spawn(spec.program, spec.args || [], { cwd: spec.cwd, stdio: ["pipe", "pipe", "pipe"] });
            const outputHandlers = [];
            const exitHandlers = [];
            let running = true;
            let exited = false;
            const finish = (info) => {
                if (exited) return;
                exited = true;
                running = false;
                for (const handler of [...exitHandlers]) handler(info);
            };
            child.stdout.on("data", (data) => { for (const handler of [...outputHandlers]) handler("stdout", data.toString()); });
            child.stderr.on("data", (data) => { for (const handler of [...outputHandlers]) handler("stderr", data.toString()); });
            child.on("error", (error) => finish({ error: error.message }));
            child.on("exit", (code) => finish({ code: code ?? 0 }));
            return {
                Running: () => running,
                Write: (text) => { try { child.stdin.write(text); return true; } catch { return false; } },
                Kill: () => { try { child.kill(); } catch {} },
                WaitAsync: () => new Promise((resolve) => child.on("exit", (code) => resolve({ code }))),
                Output: { Connect: (handler) => outputHandlers.push(handler) },
                Exited: { Connect: (handler) => exitHandlers.push(handler) },
            };
        },
        RunAsync(spec) {
            return new Promise((resolve) => {
                let stdout = "";
                let stderr = "";
                let settled = false;
                let timer = null;
                const done = (value) => {
                    if (settled) return;
                    settled = true;
                    if (timer) clearTimeout(timer);
                    resolve(value);
                };
                let child;
                try {
                    child = spawn(spec.program, spec.args || [], { cwd: spec.cwd, stdio: ["ignore", "pipe", "pipe"] });
                } catch (error) {
                    done({ ok: false, error: error.message, stdout, stderr });
                    return;
                }
                child.stdout.on("data", (data) => { stdout += data.toString(); });
                child.stderr.on("data", (data) => { stderr += data.toString(); });
                child.on("error", (error) => done({ ok: false, error: error.message, stdout, stderr }));
                child.on("close", (code) => done({
                    ok: code === 0, code: code ?? 1, stdout, stderr,
                    error: code === 0 ? undefined : (stderr.trim() || ("exit code " + code)),
                }));
                if (spec.timeout) {
                    timer = setTimeout(() => {
                        try { child.kill(); } catch {}
                        done({ ok: false, error: "Timed out.", stdout, stderr });
                    }, spec.timeout * 1000);
                }
            });
        },
    };
}

function createDisposer() {
    const handlers = [];
    return {
        Connect(handler) { handlers.push(handler); return () => { const i = handlers.indexOf(handler); if (i >= 0) handlers.splice(i, 1); }; },
        Fire() {
            for (const handler of [...handlers].reverse()) {
                try { handler(); } catch {}
            }
            handlers.length = 0;
        },
    };
}

function defaultVaultPath(ctx) {
    const configured = (ctx.options && typeof ctx.options.vaultPath === "string" && ctx.options.vaultPath.trim())
        || (process.env.NOTES_VAULT && process.env.NOTES_VAULT.trim());
    if (configured) return configured;
    return path.join(os.homedir(), "Documents", "Rune Notes");
}

function createSettingsStore(ctx, saved) {
    let value = { ...initialStorageSettings(), ...(saved && typeof saved === "object" ? saved : {}) };
    value.embeddingProvider = process.env.KVASIR_EMBED_PROVIDER === "openrouter" ? "openrouter" : "local";
    if (!value.vaultPath) value.vaultPath = defaultVaultPath(ctx);
    const listeners = new Set();
    let version = 0;
    const persist = (next) => {
        try {
            Promise.resolve(ctx.storage.set(SETTINGS_KEY, next)).catch(() => {});
        } catch {}
    };
    const store = {
        Get: () => value,
        Set: (next) => {
            value = next;
            version++;
            persist(next);
            for (const listener of [...listeners]) { try { listener(); } catch {} }
        },
        Version: () => version,
        Changed: { Connect: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } },
    };
    const toolsEnabled = {
        Get: () => value.agentTools !== false,
        Set: (next) => store.Set({ ...value, agentTools: !!next }),
        Version: () => version,
        Changed: store.Changed,
    };
    return { store, toolsEnabled };
}

function createRuntime(ctx) {
    const disposing = createDisposer();
    const registered = new Map();
    const services = {
        System: { RandomId: () => randomUUID() },
        Workspace: {
            ReadFileAsync: async (file, maxChars) => {
                try {
                    const stat = await fs.stat(file);
                    if (stat.isDirectory()) {
                        const listing = (await fs.readdir(file)).join("\n");
                        return { text: Number.isInteger(maxChars) && maxChars > 0 ? listing.slice(0, maxChars) : listing };
                    }
                    if (!Number.isInteger(maxChars) || maxChars <= 0 || stat.size <= maxChars) return { text: await fs.readFile(file, "utf8") };
                    const handle = await fs.open(file, "r");
                    try {
                        const buffer = Buffer.alloc(65536);
                        const decoder = new TextDecoder();
                        let text = "";
                        let position = 0;
                        while (text.length <= maxChars) {
                            const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
                            if (!bytesRead) break;
                            position += bytesRead;
                            text += decoder.decode(buffer.subarray(0, bytesRead), { stream: true });
                        }
                        text += decoder.decode();
                        return { text: text.slice(0, maxChars) };
                    } finally {
                        await handle.close();
                    }
                } catch (error) {
                    return { error: error.message };
                }
            },
        },
        Http: {
            FetchAsync: async ({ url, timeout, maxChars }) => {
                try {
                    const response = await fetch(url, { signal: AbortSignal.timeout((timeout || 20) * 1000) });
                    if (!response.ok || !Number.isInteger(maxChars) || maxChars <= 0 || !response.body) {
                        const text = response.body && response.ok ? await response.text() : "";
                        return { ok: response.ok, status: response.status, text };
                    }
                    const reader = response.body.getReader();
                    const decoder = new TextDecoder();
                    let text = "";
                    try {
                        while (text.length <= maxChars) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            text += decoder.decode(value, { stream: true });
                        }
                        text += decoder.decode();
                    } finally {
                        try { await reader.cancel(); } catch {}
                    }
                    return { ok: true, status: response.status, text: text.slice(0, maxChars) };
                } catch (error) {
                    return { ok: false, status: 0, text: "", error: error.message };
                }
            },
        },
        Process: createProcess(),
    };
    services.Workspace.ReadFileLimitedAsync = services.Workspace.ReadFileAsync;
    services.Http.FetchLimitedAsync = services.Http.FetchAsync;
    const shim = {
        services,
        Disposing: disposing,
        AddMcpTool: (spec) => {
            registered.set(spec.name, spec);
            return { Withdraw: () => { registered.delete(spec.name); } };
        },
    };
    return (async () => {
        let saved;
        try { saved = await ctx.storage.get(SETTINGS_KEY); } catch {}
        const { store, toolsEnabled } = createSettingsStore(ctx, saved);
        const storage = createNotesStorage(shim, { toolsEnabled, storageSettings: store, openRouterKey: process.env.OPENROUTER_API_KEY });
        const embeddings = createNotesEmbeddings(shim, storage.notes);
        storage.attachEmbeddings(embeddings);
        registerKvasirTools(shim, {
            storage, notes: storage.notes, toolsEnabled, storageSettings: store, embeddings,
        });
        await storage.start();
        return { disposing, registered };
    })();
}

export default {
    id: "opencode-kvasir",
    async setup(ctx) {
        // The server loads a plugin instance per location; keep one sidecar and vault storage per process.
        let runtime = globalThis[RUNTIME];
        if (!runtime) {
            runtime = { refs: 0, ready: null };
            globalThis[RUNTIME] = runtime;
            runtime.ready = createRuntime(ctx).catch((error) => {
                if (globalThis[RUNTIME] === runtime) delete globalThis[RUNTIME];
                throw error;
            });
        }
        runtime.refs++;
        let ready;
        try {
            ready = await runtime.ready;
        } catch (error) {
            runtime.refs--;
            throw error;
        }
        const directory = ctx.location && ctx.location.directory ? ctx.location.directory : process.cwd();
        await ctx.tool.transform((editor) => {
            editor.namespace({
                name: "kvasir",
                description: "Kvasir Vault: list for notes, list with is_task=true for Board cards, semantic_search for concepts, sources for files and URLs, canvas_get for diagrams, index_status for DB health. Read with get before updating.",
            });
            for (const [fullName, spec] of ready.registered) {
                const name = fullName.replace(/^kvasir_/, "");
                editor.add({
                    name,
                    description: spec.description.replaceAll("kvasir_", "kvasir."),
                    input: spec.inputSchema,
                    options: { namespace: "kvasir" },
                    execute: async (input) => {
                        try {
                            const result = await spec.call(input || {}, { directory });
                            return { content: typeof result === "string" ? result : JSON.stringify(result) };
                        } catch (error) {
                            return { content: "Error: " + (error && error.message ? error.message : String(error)) };
                        }
                    },
                });
            }
        });

        return () => {
            runtime.refs--;
            if (runtime.refs > 0 || globalThis[RUNTIME] !== runtime) return;
            delete globalThis[RUNTIME];
            try { ready.disposing.Fire(); } catch {}
        };
    },
};
