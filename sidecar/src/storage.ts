import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { setIndexConfig } from "./store";

export class StorageError extends Error {
    code: string;
    details?: any;
    constructor(code: string, message: string, details?: any) {
        super(message);
        this.code = code;
        this.details = details;
    }
}

export const IGNORED_DIRS = new Set([".obsidian", ".git", ".rune", ".rune-vault", ".trash", ".rune-trash"]);
const IGNORED_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

export function defaultColumns() {
    return [
        { id: "todo", title: "To do", color: "text-weak" },
        { id: "doing", title: "In progress", color: "status-warning" },
        { id: "done", title: "Done", color: "status-success" },
    ];
}

export function defaultFields() {
    return [
        { key: "assignee", label: "Assignee", type: "text", options: [], show: true },
        { key: "start", label: "Start", type: "date", options: [], show: true },
        { key: "due", label: "Due", type: "date", options: [], show: true },
        { key: "priority", label: "Priority", type: "select", options: ["low", "normal", "high"], show: true },
        { key: "labels", label: "Labels", type: "text", options: [], show: true },
    ];
}

export function defaultBoard() {
    return { version: 1, columns: defaultColumns(), fields: defaultFields(), hidden: [] };
}

const WIN = process.platform === "win32";

export function sha256(data: string | Buffer): string {
    return crypto.createHash("sha256").update(data).digest("hex");
}

export function randomId(): string {
    return crypto.randomUUID();
}

function expandEnv(value: string): string {
    let text = String(value || "").trim();
    if (!text) return text;
    text = text.replace(/%([^%]+)%/g, (match, name) => process.env[name] ?? match);
    if (text === "~" || text.startsWith("~/") || text.startsWith("~\\")) {
        text = path.join(os.homedir(), text.slice(1));
    }
    return text;
}

export function isAbsolutePath(value: string): boolean {
    if (!value) return false;
    if (path.isAbsolute(value)) return true;
    return WIN && /^[A-Za-z]:[\\/]/.test(value);
}

export function isDriveOrFsRoot(value: string): boolean {
    const resolved = path.resolve(value);
    const parsed = path.parse(resolved);
    const withSep = resolved.endsWith(path.sep) ? resolved : resolved + path.sep;
    if (parsed.root.toLowerCase() === withSep.toLowerCase()) return true;
    return parsed.dir === parsed.root && parsed.base === "";
}

export function canonicalPath(input: string): string {
    const expanded = expandEnv(input);
    const resolved = path.resolve(expanded);
    let current = resolved;
    const tail: string[] = [];
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) break;
        tail.unshift(path.basename(current));
        current = parent;
    }
    let base = current;
    try {
        base = fs.realpathSync.native(current);
    } catch {
        try { base = fs.realpathSync(current); } catch {}
    }
    return tail.length ? path.join(base, ...tail) : base;
}

export function normalizeCompare(value: string): string {
    const resolved = path.resolve(value);
    return (WIN ? resolved.toLowerCase() : resolved).replace(/[\\/]+$/, "");
}

export function samePath(a: string, b: string): boolean {
    return normalizeCompare(a) === normalizeCompare(b);
}

export function isInsidePath(parent: string, child: string, allowSame = false): boolean {
    const p = normalizeCompare(parent);
    const c = normalizeCompare(child);
    if (p === c) return allowSame;
    const rel = path.relative(p, c);
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function defaultIndexPath(): string {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_EMBED_DB || path.join(base, "opencode-notes", "lancedb"));
}

export function defaultVaultPath(): string {
    return path.join(os.homedir(), "Documents", "Rune Notes");
}

export function defaultPaths() {
    const vaultPath = defaultVaultPath();
    const indexPath = defaultIndexPath();
    return {
        vaultPath,
        tasksPath: path.join(vaultPath, ".rune"),
        indexPath,
        tasksSetting: null,
        indexSetting: null,
    };
}

export interface ResolvedPaths {
    vaultPath: string;
    tasksPath: string;
    indexPath: string;
    vaultSetting: string | null;
    tasksSetting: string | null;
    indexSetting: string | null;
    tasksRelative: boolean;
    rawVault: string | null;
    rawTasks: string | null;
    rawIndex: string | null;
}

export function resolvePaths(params: any = {}, useDefaults = false): ResolvedPaths {
    const rawVault = params.vaultPath === undefined || params.vaultPath === null ? (useDefaults ? defaultVaultPath() : "") : String(params.vaultPath).trim();
    const rawTasks = params.tasksPath === undefined || params.tasksPath === null ? null : String(params.tasksPath).trim();
    const rawIndex = params.indexPath === undefined || params.indexPath === null ? null : String(params.indexPath).trim();
    if (!rawVault) throw new StorageError("VAULT_PATH_REQUIRED", "Vault folder is required.", { field: "vaultPath" });
    const vaultExpanded = expandEnv(rawVault);
    if (!isAbsolutePath(vaultExpanded)) throw new StorageError("NOT_ABSOLUTE", "Vault path must be absolute: " + rawVault, { field: "vaultPath" });
    const vaultPath = canonicalPath(vaultExpanded);
    if (isDriveOrFsRoot(vaultPath)) throw new StorageError("ROOT_NOT_ALLOWED", "A drive root cannot be used as a working folder: " + vaultPath, { field: "vaultPath" });

    let tasksPath: string;
    let tasksSetting: string | null = null;
    let tasksRelative = false;
    if (!rawTasks || rawTasks === ".rune" || rawTasks === ".\\rune") {
        tasksPath = path.join(vaultPath, ".rune");
        tasksRelative = true;
        tasksSetting = null;
    } else {
        const tasksExpanded = expandEnv(rawTasks);
        if (!isAbsolutePath(tasksExpanded)) {
            const candidate = canonicalPath(path.resolve(vaultPath, tasksExpanded));
            if (!samePath(candidate, path.join(vaultPath, ".rune"))) {
                throw new StorageError("NOT_ABSOLUTE", "Tasks folder must be absolute: " + rawTasks, { field: "tasksPath" });
            }
            tasksPath = candidate;
            tasksRelative = true;
            tasksSetting = null;
        } else {
            tasksPath = canonicalPath(tasksExpanded);
            if (isDriveOrFsRoot(tasksPath)) throw new StorageError("ROOT_NOT_ALLOWED", "A drive root cannot be used as a working folder: " + tasksPath, { field: "tasksPath" });
            if (samePath(tasksPath, path.join(vaultPath, ".rune"))) {
                tasksRelative = true;
                tasksSetting = null;
            } else {
                tasksSetting = tasksPath;
            }
        }
    }

    let indexPath: string;
    let indexSetting: string | null = null;
    if (!rawIndex) {
        indexPath = defaultIndexPath();
        indexSetting = null;
    } else {
        const indexExpanded = expandEnv(rawIndex);
        if (!isAbsolutePath(indexExpanded)) throw new StorageError("NOT_ABSOLUTE", "Index folder must be absolute: " + rawIndex, { field: "indexPath" });
        indexPath = canonicalPath(indexExpanded);
        if (isDriveOrFsRoot(indexPath)) throw new StorageError("ROOT_NOT_ALLOWED", "A drive root cannot be used as a working folder: " + indexPath, { field: "indexPath" });
        indexSetting = indexPath;
    }
    return { vaultPath, tasksPath, indexPath, vaultSetting: vaultPath, tasksSetting, indexSetting, tasksRelative, rawVault, rawTasks, rawIndex };
}

export function validatePathConflicts(paths: ResolvedPaths): { errors: any[]; warnings: any[] } {
    const errors: any[] = [];
    const warnings: any[] = [];
    const { vaultPath, tasksPath, indexPath, tasksRelative } = paths;
    if (!tasksRelative) {
        if (samePath(vaultPath, tasksPath)) {
            errors.push({ field: "tasksPath", code: "SAME_ROOT", message: "Tasks folder must differ from the vault folder." });
        } else if (isInsidePath(vaultPath, tasksPath)) {
            errors.push({ field: "tasksPath", code: "NESTED_ROOT", message: "Only <Vault>\\.rune may be inside the vault; tasks folder is nested inside the vault." });
        } else if (isInsidePath(tasksPath, vaultPath)) {
            errors.push({ field: "tasksPath", code: "NESTED_ROOT", message: "Vault folder cannot be inside the tasks folder." });
        }
    }
    if (samePath(vaultPath, indexPath)) {
        errors.push({ field: "indexPath", code: "SAME_ROOT", message: "Index folder must differ from the vault folder." });
    }
    if (samePath(tasksPath, indexPath)) {
        errors.push({ field: "indexPath", code: "SAME_ROOT", message: "Index folder must differ from the tasks folder." });
    }
    if (isInsidePath(vaultPath, indexPath)) {
        errors.push({ field: "indexPath", code: "NESTED_ROOT", message: "Index folder cannot be inside the vault folder." });
    }
    if (isInsidePath(indexPath, vaultPath)) {
        errors.push({ field: "indexPath", code: "NESTED_ROOT", message: "Vault folder cannot be inside the index folder." });
    }
    if (isInsidePath(tasksPath, indexPath)) {
        errors.push({ field: "indexPath", code: "NESTED_ROOT", message: "Index folder cannot be inside the tasks folder." });
    }
    if (isInsidePath(indexPath, tasksPath)) {
        errors.push({ field: "indexPath", code: "NESTED_ROOT", message: "Tasks folder cannot be inside the index folder." });
    }
    // Index folder inside vault via .rune (tasks inside vault) is caught by isInsidePath(vaultPath, indexPath).
    if (tasksRelative) {
        warnings.push({ field: "tasksPath", code: "TASKS_IN_VAULT", message: "Tasks are stored inside the vault at .rune." });
    }
    return { errors, warnings };
}

function safeTempWriteCheck(dir: string): { ok: boolean; error?: string } {
    const file = path.join(dir, ".rune-check-" + process.pid + "-" + crypto.randomBytes(4).toString("hex") + ".tmp");
    let fd: number | undefined;
    try {
        fd = fs.openSync(file, "wx");
        fs.writeFileSync(fd, "ok");
        fs.closeSync(fd);
        fd = undefined;
        fs.unlinkSync(file);
        return { ok: true };
    } catch (error: any) {
        if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
        try { fs.unlinkSync(file); } catch {}
        return { ok: false, error: String(error?.code || error?.message || error) };
    }
}

function nearestExisting(p: string): string {
    let current = p;
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return current;
}

export function inspectWritable(target: string): { exists: boolean; isDir: boolean; readable: boolean; writable: boolean; ancestorWritable: boolean; error?: string; ancestor?: string } {
    let exists = false;
    let isDir = true;
    let readable = false;
    let writable = false;
    let ancestorWritable = false;
    let error: string | undefined;
    try {
        const stat = fs.statSync(target);
        exists = true;
        isDir = stat.isDirectory();
        if (!isDir) { error = "NOT_DIRECTORY"; return { exists, isDir, readable, writable, ancestorWritable }; }
        try { fs.readdirSync(target); readable = true; } catch (e: any) { error = String(e?.code || e?.message || e); }
        const check = safeTempWriteCheck(target);
        writable = check.ok;
        if (!check.ok) error = error || check.error;
        ancestorWritable = writable;
    } catch (e: any) {
        if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) {
            exists = false;
            const ancestor = nearestExisting(target);
            try {
                const stat = fs.statSync(ancestor);
                isDir = stat.isDirectory();
                readable = true;
                if (isDir) {
                    const check = safeTempWriteCheck(ancestor);
                    ancestorWritable = check.ok;
                    if (!check.ok) error = check.error;
                } else {
                    error = "ANCESTOR_NOT_DIRECTORY";
                }
            } catch (err: any) {
                error = String(err?.code || err?.message || err);
            }
            return { exists, isDir, readable, writable: false, ancestorWritable, error, ancestor };
        }
        error = String(e?.code || e?.message || e);
    }
    return { exists, isDir, readable, writable, ancestorWritable, error };
}

function freeBytes(target: string): number | undefined {
    try {
        const candidate = nearestExisting(target);
        const statfs: any = (fs as any).statfsSync;
        if (typeof statfs === "function") {
            const info = statfs(candidate);
            return Number(info.bavail ?? info.bfree ?? 0) * Number(info.bsize ?? 0);
        }
    } catch {}
    return undefined;
}

function readJsonFile(file: string): { exists: boolean; ok: boolean; data?: any; error?: string } {
    if (!fs.existsSync(file)) return { exists: false, ok: false };
    try {
        const text = fs.readFileSync(file, "utf8");
        return { exists: true, ok: true, data: JSON.parse(text) };
    } catch (error: any) {
        return { exists: true, ok: false, error: String(error?.message || error) };
    }
}

function isIgnoredFile(name: string): boolean {
    if (IGNORED_FILES.has(name)) return true;
    const lower = name.toLowerCase();
    if (lower.endsWith(".tmp") || lower.includes(".tmp.") || lower.endsWith(".temp") || lower.includes(".temp.") || lower.endsWith(".bak") || lower.includes(".bak.") || lower.endsWith("~") || lower.startsWith(".~") || lower.endsWith(".swp")) return true;
    return false;
}

function isIgnoredEntry(name: string): boolean {
    return IGNORED_DIRS.has(name) || isIgnoredFile(name);
}

export function directorySize(dir: string): number {
    let total = 0;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) total += directorySize(full);
        else if (entry.isFile()) { try { total += fs.statSync(full).size; } catch {} }
    }
    return total;
}

function inspectVault(p: string): any {
    const info: any = { exists: false, initialized: false, vaultId: null, markdownCount: 0, attachmentsCount: 0, hasObsidian: false, empty: true, manifestError: null, unreadable: null };
    if (!fs.existsSync(p)) return info;
    info.exists = true;
    try {
        const entries = fs.readdirSync(p, { withFileTypes: true });
        info.empty = entries.filter((e) => e.name !== ".obsidian" && !isIgnoredEntry(e.name)).length === 0;
        info.hasObsidian = entries.some((e) => e.name === ".obsidian" && e.isDirectory());
    } catch (error: any) {
        info.unreadable = String(error?.code || error?.message || error);
        return info;
    }
    const manifest = readJsonFile(path.join(p, ".rune-vault", "manifest.json"));
    if (manifest.exists) {
        info.initialized = true;
        if (!manifest.ok) info.manifestError = "CORRUPT_MANIFEST";
        else if (!manifest.data || typeof manifest.data.vaultId !== "string" || !manifest.data.vaultId) info.manifestError = "INVALID_MANIFEST";
        else if (Number(manifest.data.version || 0) > 1) info.manifestError = "UNSUPPORTED_FORMAT_VERSION";
        else info.vaultId = manifest.data.vaultId;
    }
    let markdownCount = 0;
    let attachmentsCount = 0;
    const walk = (dir: string, depth: number) => {
        if (depth > 40) return;
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            if (dir === p && entry.name === ".obsidian") continue;
            if (isIgnoredEntry(entry.name)) continue;
            const full = path.join(dir, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                walk(full, depth + 1);
            } else if (entry.isFile()) {
                if (entry.name.toLowerCase().endsWith(".md")) markdownCount++;
                else attachmentsCount++;
            }
        }
    };
    walk(p, 0);
    info.markdownCount = markdownCount;
    info.attachmentsCount = attachmentsCount;
    return info;
}

function inspectTasks(p: string, vaultId: string | null): any {
    const info: any = { exists: false, initialized: false, vaultId: null, taskCount: 0, hasBoard: false, manifestError: null, idMismatch: false, foreign: false, unreadable: null };
    if (!fs.existsSync(p)) return info;
    info.exists = true;
    try {
        const entries = fs.readdirSync(p, { withFileTypes: true });
        const tasksDir = path.join(p, "tasks");
        if (fs.existsSync(tasksDir)) {
            try { info.taskCount = fs.readdirSync(tasksDir).filter((name) => name.endsWith(".json")).length; } catch {}
        }
        const manifest = readJsonFile(path.join(p, "manifest.json"));
        if (manifest.exists) {
            info.initialized = true;
            if (!manifest.ok) info.manifestError = "CORRUPT_TASKS_MANIFEST";
            else if (Number(manifest.data?.version || 0) > 1) info.manifestError = "UNSUPPORTED_FORMAT_VERSION";
            else if (typeof manifest.data?.vaultId === "string") {
                info.vaultId = manifest.data.vaultId;
                if (vaultId && manifest.data.vaultId !== vaultId) info.idMismatch = true;
            }
        } else if (info.taskCount > 0 || entries.some((e) => e.name === "board.json")) {
            info.foreign = true;
        }
        info.hasBoard = fs.existsSync(path.join(p, "board.json"));
    } catch (error: any) {
        info.unreadable = String(error?.code || error?.message || error);
    }
    return info;
}

function inspectIndex(p: string): any {
    const info: any = { exists: false, sizeBytes: 0, scopeCount: 0 };
    if (!fs.existsSync(p)) return info;
    info.exists = true;
    try { info.sizeBytes = directorySize(p); } catch {}
    try {
        for (const root of [path.join(p, "scopes"), p]) {
            const projects = path.join(root, "projects");
            if (fs.existsSync(projects)) {
                info.scopeCount += fs.readdirSync(projects, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
            }
            if (fs.existsSync(path.join(root, "global"))) info.scopeCount++;
            if (info.scopeCount > 0) break;
        }
    } catch {}
    return info;
}

export function checkStorage(params: any = {}): any {
    const useDefaults = params.useDefaults === true || params.allowDefaults === true || !params.vaultPath;
    let paths: ResolvedPaths;
    try {
        paths = resolvePaths(params, useDefaults);
    } catch (error: any) {
        if (error instanceof StorageError) {
            return { ok: false, state: "error", errors: [{ field: error.details?.field || "vaultPath", code: error.code, message: error.message }], warnings: [], actions: [] };
        }
        throw error;
    }
    const errors: any[] = [];
    const warnings: any[] = [];
    for (const [field, raw] of [["vaultPath", paths.rawVault], ["tasksPath", paths.rawTasks], ["indexPath", paths.rawIndex]] as const) {
        if (field !== "vaultPath" && !raw) continue;
        if (raw && !isAbsolutePath(expandEnv(raw)) && !(field === "tasksPath" && (raw === ".rune" || raw === ".\\rune"))) {
            errors.push({ field, code: "NOT_ABSOLUTE", message: "Path must be absolute: " + raw });
        }
    }
    const conflicts = validatePathConflicts(paths);
    errors.push(...conflicts.errors);
    warnings.push(...conflicts.warnings);

    const vaultCheck = inspectWritable(paths.vaultPath);
    const vault = inspectVault(paths.vaultPath);
    if (vault.unreadable) errors.push({ field: "vaultPath", code: "UNREADABLE", message: "Cannot read vault folder: " + (vault.unreadable || paths.vaultPath) });
    if (vault.manifestError) {
        errors.push({ field: "vaultPath", code: vault.manifestError, message: "Vault manifest is invalid or damaged: " + path.join(paths.vaultPath, ".rune-vault", "manifest.json") });
    }
    if (vaultCheck.exists && !vaultCheck.isDir) errors.push({ field: "vaultPath", code: "NOT_DIRECTORY", message: "Vault path is not a folder: " + paths.vaultPath });
    if (!vault.exists && !vaultCheck.ancestorWritable) {
        errors.push({ field: "vaultPath", code: "NOT_WRITABLE", message: "Cannot create vault folder at " + paths.vaultPath + ": " + (vaultCheck.error || "access denied") });
    }
    const vaultWritable = vaultCheck.exists ? vaultCheck.writable : vaultCheck.ancestorWritable;
    if (vault.exists && !vaultWritable) {
        warnings.push({ field: "vaultPath", code: "READ_ONLY", message: "Vault is readable but not writable: " + paths.vaultPath });
    }

    const tasksCheck = inspectWritable(paths.tasksPath);
    const tasks = inspectTasks(paths.tasksPath, vault.vaultId);
    if (tasks.unreadable) errors.push({ field: "tasksPath", code: "UNREADABLE", message: "Cannot read tasks folder: " + paths.tasksPath });
    if (tasks.manifestError) errors.push({ field: "tasksPath", code: tasks.manifestError, message: "Tasks manifest is damaged: " + path.join(paths.tasksPath, "manifest.json") });
    if (tasks.idMismatch) errors.push({ field: "tasksPath", code: "VAULT_ID_MISMATCH", message: "Tasks folder belongs to another vault (" + tasks.vaultId + "). Choose a separate import instead of connecting." });
    if (tasks.foreign) errors.push({ field: "tasksPath", code: "FOREIGN_TASKS", message: "Tasks folder has data without manifest.json; migrate or choose another folder: " + paths.tasksPath });
    if (tasksCheck.exists && !tasksCheck.isDir) errors.push({ field: "tasksPath", code: "NOT_DIRECTORY", message: "Tasks path is not a folder: " + paths.tasksPath });
    const tasksWritable = tasksCheck.exists ? tasksCheck.writable : tasksCheck.ancestorWritable;
    const tasksInReadOnlyVault = paths.tasksRelative && vault.exists && !vaultWritable;
    if (!tasksCheck.exists && !tasksCheck.ancestorWritable && !tasksInReadOnlyVault) errors.push({ field: "tasksPath", code: "NOT_WRITABLE", message: "Cannot create tasks folder: " + paths.tasksPath });
    if (tasks.exists && !(tasksCheck.writable || tasksCheck.ancestorWritable) && !tasksInReadOnlyVault) errors.push({ field: "tasksPath", code: "NOT_WRITABLE", message: "Tasks folder is not writable: " + paths.tasksPath });

    const indexCheck = inspectWritable(paths.indexPath);
    const index = inspectIndex(paths.indexPath);
    if (indexCheck.exists && !indexCheck.isDir) errors.push({ field: "indexPath", code: "NOT_DIRECTORY", message: "Index path is not a folder: " + paths.indexPath });
    if (!indexCheck.exists && !indexCheck.ancestorWritable) errors.push({ field: "indexPath", code: "NOT_WRITABLE", message: "Cannot create index folder: " + paths.indexPath });
    if (indexCheck.exists && !indexCheck.writable) errors.push({ field: "indexPath", code: "NOT_WRITABLE", message: "Index folder is not writable: " + paths.indexPath });

    const free = freeBytes(paths.vaultPath);
    const needBytes = vault.markdownCount * 4096 + tasks.taskCount * 1024;
    if (vaultCheck.exists && free !== undefined && free < 1024 * 1024) warnings.push({ field: "vaultPath", code: "LOW_DISK_SPACE", message: "Very little free space on the vault drive." });
    else if (vaultCheck.exists && free !== undefined && free < needBytes) warnings.push({ field: "vaultPath", code: "LOW_DISK_SPACE", message: "Not enough free space may be available for migration." });

    let state = "ready";
    if (errors.some((e) => ["SAME_ROOT", "NESTED_ROOT", "VAULT_ID_MISMATCH", "FOREIGN_TASKS", "CORRUPT_MANIFEST", "INVALID_MANIFEST", "UNSUPPORTED_FORMAT_VERSION"].includes(e.code))) state = "conflict";
    else if (errors.length) state = "unavailable";
    else if (vault.exists && !vaultWritable) state = "read-only";
    else if (vault.exists && vault.initialized) state = "connected";
    else if (vault.exists && !vault.empty) state = "detected";

    const actions: string[] = [];
    if (vault.exists && (vault.markdownCount > 0 || (vault.initialized && !vault.empty))) actions.push("connect");
    if (!vault.exists || vault.empty || vault.markdownCount === 0) actions.push("create");
    actions.push("migrate");
    return {
        ok: errors.length === 0,
        state,
        paths: {
            vaultPath: paths.vaultPath,
            tasksPath: paths.tasksPath,
            indexPath: paths.indexPath,
            tasksRelative: paths.tasksRelative,
            tasksSetting: paths.tasksSetting,
            indexSetting: paths.indexSetting,
        },
        details: {
            vault: { ...vault, ...vaultCheck, writable: vaultWritable, sizeBytes: directorySize(paths.vaultPath), freeBytes: free },
            tasks: { ...tasks, ...tasksCheck, writable: tasksCheck.exists ? tasksCheck.writable : tasksCheck.ancestorWritable },
            index: { ...index, ...indexCheck, writable: indexCheck.exists ? indexCheck.writable : indexCheck.ancestorWritable },
        },
        detected: {
            notes: vault.markdownCount,
            attachments: vault.attachmentsCount,
            tasks: tasks.taskCount,
            hasBoard: tasks.hasBoard,
            vaultInitialized: vault.initialized,
            tasksInitialized: tasks.initialized,
            indexScopes: index.scopeCount,
            indexSizeBytes: index.sizeBytes,
        },
        actions,
        errors,
        warnings,
    };
}

export function safeResolve(root: string, relative: string): string {
    const clean = String(relative || "").replace(/\\/g, "/");
    if (clean.includes("\0")) throw new StorageError("INVALID_PATH", "Path contains a null byte.");
    if (!clean || clean === "." || clean === "/") return root;
    if (clean.startsWith("/") || /^[A-Za-z]:/.test(clean)) throw new StorageError("OUTSIDE_ROOT", "Absolute paths are not allowed inside storage: " + relative);
    const segments = clean.split("/").filter((segment) => segment && segment !== ".");
    if (segments.some((segment) => segment === "..")) throw new StorageError("OUTSIDE_ROOT", "Path traversal is not allowed: " + relative);
    const target = path.resolve(root, ...segments);
    if (!isInsidePath(root, target, true)) throw new StorageError("OUTSIDE_ROOT", "Path escapes root: " + relative);
    let realRoot = root;
    try { realRoot = fs.realpathSync.native(root); } catch { try { realRoot = fs.realpathSync(root); } catch {} }
    let current = target;
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    if (fs.existsSync(current)) {
        let realCurrent = current;
        try { realCurrent = fs.realpathSync.native(current); } catch { try { realCurrent = fs.realpathSync(current); } catch {} }
        if (!isInsidePath(realRoot, realCurrent, true)) throw new StorageError("OUTSIDE_ROOT", "Path resolves outside its root: " + relative);
    }
    return target;
}

export function safeJoin(root: string, relative: string): string {
    return safeResolve(root, relative);
}

export function atomicWriteFile(target: string, data: string | Buffer, encoding: BufferEncoding = "utf8"): void {
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, "." + path.basename(target) + "." + process.pid + "." + crypto.randomBytes(4).toString("hex") + ".tmp");
    let fd: number | undefined;
    try {
        fd = fs.openSync(tmp, "wx");
        if (typeof data === "string") fs.writeFileSync(fd, data, encoding);
        else fs.writeFileSync(fd, data);
        try { fs.fsyncSync(fd); } catch {}
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(tmp, target);
    } catch (error: any) {
        if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
        try { fs.unlinkSync(tmp); } catch {}
        if (error instanceof StorageError) throw error;
        const code = String(error?.code || "");
        throw new StorageError(code === "ENOSPC" ? "NO_SPACE" : code === "EACCES" || code === "EPERM" ? "ACCESS_DENIED" : "WRITE_FAILED",
            "Could not write " + target + ": " + String(error?.message || error), { path: target, cause: code });
    }
}

export function writeJsonAtomic(target: string, value: any): void {
    atomicWriteFile(target, JSON.stringify(value, null, 2) + "\n");
}

export function readJsonSafe(file: string): { exists: boolean; ok: boolean; data?: any; error?: string } {
    return readJsonFile(file);
}

export function ensureDir(dir: string): void {
    fs.mkdirSync(dir, { recursive: true });
}

export function writeJsonIfMissing(target: string, value: any): void {
    if (fs.existsSync(target)) return;
    writeJsonAtomic(target, value);
}

export interface FrontmatterInfo {
    hasFrontmatter: boolean;
    rawHeader: string;
    headerText: string;
    content: string;
    props: Record<string, any>;
    yamlError: boolean;
    aliases: string[];
    tags: string[];
    runeId: string | null;
}

function parseScalar(value: string): any {
    let text = value.trim();
    if (!text) return "";
    if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
        const quote = text[0];
        text = text.slice(1, -1);
        if (quote === '"') text = text.replace(/\\"/g, '"').replace(/\\\\/g, "\\").replace(/\\n/g, "\n");
        return text;
    }
    if (text === "null" || text === "~") return null;
    if (text === "true") return true;
    if (text === "false") return false;
    return text;
}

function splitInlineList(value: string): string[] {
    const inner = value.trim().slice(1, -1);
    const result: string[] = [];
    let current = "";
    let quote: string | null = null;
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (quote) {
            current += ch;
            if (ch === quote && inner[i - 1] !== "\\") quote = null;
        } else if (ch === '"' || ch === "'") {
            quote = ch;
            current += ch;
        } else if (ch === ",") {
            result.push(current);
            current = "";
        } else current += ch;
    }
    result.push(current);
    return result.map((item) => parseScalar(item)).filter((item) => item !== "" && item !== null).map(String);
}

export function parseFrontmatter(rawText: string): FrontmatterInfo {
    const source = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
    const open = /^---[ \t]*\r?\n/.exec(source);
    if (!open) {
        return { hasFrontmatter: false, rawHeader: "", headerText: "", content: source, props: {}, yamlError: false, aliases: [], tags: [], runeId: null };
    }
    const rest = source.slice(open[0].length);
    const close = /(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/.exec(rest);
    if (!close) {
        return { hasFrontmatter: false, rawHeader: "", headerText: "", content: source, props: {}, yamlError: true, aliases: [], tags: [], runeId: null };
    }
    const headerBody = rest.slice(0, close.index);
    const headerEnd = close.index + close[0].length;
    const rawHeader = source.slice(0, open[0].length + headerEnd);
    const content = source.slice(open[0].length + headerEnd);
    const props: Record<string, any> = {};
    const aliases: string[] = [];
    const tags: string[] = [];
    let yamlError = false;
    const lines = headerBody.split(/\r?\n/);
    let currentKey: string | null = null;
    for (const line of lines) {
        if (!line.trim() || /^\s*#/.test(line)) continue;
        if (/^\t/.test(line) || /^\s+\t/.test(line)) { yamlError = true; continue; }
        const listItem = /^\s*-\s+(.*)$/.exec(line);
        if (listItem && currentKey) {
            const value = String(parseScalar(listItem[1]));
            if (currentKey === "aliases") aliases.push(value);
            else if (currentKey === "tags") tags.push(value);
            if (!Array.isArray(props[currentKey])) props[currentKey] = [];
            props[currentKey].push(value);
            continue;
        }
        const item = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
        if (!item) { yamlError = true; currentKey = null; continue; }
        currentKey = item[1].toLowerCase();
        const value = item[2].trim();
        if (!value) {
            props[currentKey] = [];
        } else if (value.startsWith("[") && value.endsWith("]")) {
            const list = splitInlineList(value);
            props[currentKey] = list;
            if (currentKey === "aliases") aliases.push(...list);
            if (currentKey === "tags") tags.push(...list);
        } else {
            const parsed = parseScalar(value);
            props[currentKey] = parsed;
            if (currentKey === "aliases") aliases.push(String(parsed));
            if (currentKey === "tags") tags.push(String(parsed));
        }
    }
    const runeIdRaw = props["rune_id"] ?? props["rune-id"];
    const runeId = typeof runeIdRaw === "string" && runeIdRaw.trim() ? runeIdRaw.trim() : null;
    return { hasFrontmatter: true, rawHeader, headerText: headerBody, content, props, yamlError, aliases, tags, runeId };
}

export function eolOf(text: string): "\n" | "\r\n" {
    return /\r\n/.test(text) ? "\r\n" : "\n";
}

export function addRuneIdToContent(content: string, id: string, eol: "\n" | "\r\n" = "\n"): string {
    const fm = parseFrontmatter(content);
    if (fm.hasFrontmatter) {
        if (fm.runeId) return content;
        if (fm.yamlError) return content;
        const openMatch = /^---[ \t]*\r?\n/.exec(content);
        if (!openMatch) return content;
        const insert = 'rune_id: "' + id + '"' + eol;
        return content.slice(0, openMatch[0].length) + insert + content.slice(openMatch[0].length);
    }
    if (fm.yamlError) return content;
    const trimmed = content.replace(/^\uFEFF/, "");
    return "---" + eol + 'rune_id: "' + id + '"' + eol + "---" + eol + trimmed;
}

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
export function sanitizeFileTitle(title: string, fallback = "Untitled"): string {
    let text = String(title || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
    text = text.replace(/[. ]+$/g, "");
    if (!text) text = fallback;
    if (RESERVED_NAMES.test(text)) text = "_" + text;
    if (text.length > 120) text = text.slice(0, 120).trim();
    return text || fallback;
}

export function uniqueFileName(existing: Set<string>, base: string, ext = ".md"): string {
    const lc = new Set([...existing].map((item) => item.toLowerCase()));
    let candidate = base;
    let index = 2;
    while (lc.has((candidate + ext).toLowerCase())) {
        candidate = base + " (" + index + ")";
        index++;
    }
    return candidate + ext;
}

export function isSafeId(id: string): boolean {
    return /^[A-Za-z0-9._-]{1,120}$/.test(String(id || "")) && id !== "." && id !== "..";
}

export function normalizeRel(p: string): string {
    return String(p || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

export interface IdentityEntry { path: string; hash: string; title?: string; updatedAt?: number; missing?: boolean; previousPaths?: string[]; duplicateId?: string; deletedAt?: number; }
export interface IdentitiesData { version: number; notes: Record<string, IdentityEntry>; paths: Record<string, string>; }

export function emptyIdentities(): IdentitiesData {
    return { version: 1, notes: {}, paths: {} };
}

export function loadIdentities(vaultPath: string): { data: IdentitiesData; exists: boolean; error?: string } {
    const file = path.join(vaultPath, ".rune-vault", "identities.json");
    const parsed = readJsonFile(file);
    if (!parsed.exists) return { data: emptyIdentities(), exists: false };
    if (!parsed.ok || !parsed.data || typeof parsed.data !== "object") return { data: emptyIdentities(), exists: true, error: "CORRUPT_IDENTITIES" };
    const raw = parsed.data;
    return {
        data: {
            version: Number(raw.version || 1),
            notes: raw.notes && typeof raw.notes === "object" ? raw.notes : {},
            paths: raw.paths && typeof raw.paths === "object" ? raw.paths : {},
        },
        exists: true,
    };
}

export function saveIdentities(vaultPath: string, data: IdentitiesData): void {
    writeJsonAtomic(path.join(vaultPath, ".rune-vault", "identities.json"), data);
}

export interface RawNote {
    id: string;
    title: string;
    relPath: string;
    raw: string;
    rawHeader: string;
    body: string;
    props: Record<string, any>;
    aliases: string[];
    tags: string[];
    hash: string;
    eol: "\n" | "\r\n";
    bom: boolean;
    mtimeMs: number;
    birthtimeMs: number;
    updatedAt: number;
    size: number;
    yamlError: boolean;
    projectId: string | null;
    folderId: string | null;
    duplicateId?: string;
    sourceIds: string[];
}

export interface RawTask {
    card: any;
    path: string;
    hash: string;
    mtimeMs: number;
    updatedAt: number;
}

export interface ProjectInfo { id: string; root: string; name: string; }

export interface RawState {
    notes: Map<string, RawNote>;
    tasks: Map<string, RawTask>;
    sourcesData: any;
    boardData: any;
    graphData: any;
    projectsData: ProjectInfo[];
    identities: IdentitiesData;
    identitiesDirty: boolean;
    broken: any[];
    duplicates: string[];
    missingNotes: any[];
    warnings: any[];
    folders: { id: string; title: string; parentId: string | null }[];
    attachments: { path: string; size: number }[];
    folderNames: Set<string>;
}

export interface StorageSession {
    key: string;
    vaultId: string;
    paths: ResolvedPaths;
    projectBindings: Record<string, string>;
    revision: number;
    deltaLog: { revision: number; changes: any }[];
    raw: RawState;
    data: any;
    meta: any;
    status: string;
    readOnly: boolean;
    errors: any[];
    watchers: fs.FSWatcher[];
    watchTimer: any;
    pollTimer: any;
    rescanning: boolean;
    rescanQueued: boolean;
    closed: boolean;
    initialized: boolean;
    previousPublicNotes: Map<string, string>;
    boardCorrupt: boolean;
    tasksUnavailable: boolean;
    vaultUnavailable: boolean;
}

export const sessions = new Map<string, StorageSession>();
export const sessionsById = new Map<string, StorageSession>();

export function sessionFor(params: any): StorageSession {
    const vaultId = params && params.vaultId ? String(params.vaultId) : null;
    if (vaultId && sessionsById.has(vaultId)) return sessionsById.get(vaultId)!;
    if (params && params.vaultPath) {
        const key = canonicalPath(String(params.vaultPath));
        if (sessions.has(key)) return sessions.get(key)!;
    }
    throw new StorageError("VAULT_NOT_OPEN", "Vault is not open. Open storage first.");
}

function projectForPath(projects: ProjectInfo[], relPath: string): string | null {
    const posix = normalizeRel(relPath);
    let best: ProjectInfo | null = null;
    for (const project of projects) {
        const root = normalizeRel(project.root);
        if (!root) continue;
        if (posix === root || posix.startsWith(root + "/")) {
            if (!best || root.length > normalizeRel(best.root).length) best = project;
        }
    }
    return best ? best.id : null;
}

function folderForPath(relPath: string): string | null {
    const posix = normalizeRel(relPath);
    const index = posix.lastIndexOf("/");
    if (index <= 0) return null;
    return posix.slice(0, index);
}

export function scanVaultFiles(vaultPath: string, projects: ProjectInfo[], ignoredRoots: string[] = []): { notes: any[]; folders: { id: string; title: string; parentId: string | null }[]; attachments: { path: string; size: number }[]; unreadable: string | null; folderNames: Set<string> } {
    const notes: any[] = [];
    const folders: { id: string; title: string; parentId: string | null }[] = [];
    const attachments: { path: string; size: number }[] = [];
    const folderNames = new Set<string>();
    const ignoredReal = ignoredRoots.map((root) => { try { return fs.realpathSync.native(root); } catch { return canonicalPath(root); } });
    let unreadable: string | null = null;
    try {
        const rootStat = fs.statSync(vaultPath);
        if (!rootStat.isDirectory()) return { notes, folders, attachments, unreadable: "NOT_DIRECTORY", folderNames };
        fs.readdirSync(vaultPath);
    } catch (error: any) {
        return { notes, folders, attachments, unreadable: String(error?.code || error?.message || error), folderNames };
    }
    const walk = (dir: string, relDir: string, depth: number) => {
        if (depth > 40) return;
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error: any) {
            if (!unreadable) unreadable = String(error?.code || error?.message || error);
            return;
        }
        for (const entry of entries) {
            if (dir === vaultPath && entry.name === ".obsidian") continue;
            if (isIgnoredEntry(entry.name)) continue;
            const full = path.join(dir, entry.name);
            const rel = relDir ? relDir + "/" + entry.name : entry.name;
            if (entry.isSymbolicLink()) {
                try {
                    const real = fs.realpathSync.native(full);
                    if (!isInsidePath(vaultPath, real, true)) continue;
                } catch { continue; }
            }
            if (entry.isDirectory()) {
                let skip = false;
                for (const ignored of ignoredReal) {
                    try {
                        if (samePath(fs.realpathSync.native(full), ignored)) { skip = true; break; }
                    } catch {}
                }
                if (skip) continue;
                folderNames.add(rel);
                folderNames.add(rel.toLowerCase());
                const title = entry.name;
                const parentIndex = rel.lastIndexOf("/");
                folders.push({ id: rel, title, parentId: parentIndex > 0 ? rel.slice(0, parentIndex) : null });
                walk(full, rel, depth + 1);
            } else if (entry.isFile()) {
                if (entry.name.toLowerCase().endsWith(".md")) {
                    try {
                        const stat = fs.statSync(full);
                        const bytes = fs.readFileSync(full);
                        const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
                        const rawFull = bytes.toString("utf8");
                        const raw = bom && rawFull.startsWith("\uFEFF") ? rawFull.slice(1) : rawFull;
                        const fm = parseFrontmatter(raw);
                        notes.push({
                            relPath: rel, title: entry.name.replace(/\.md$/i, ""), raw, rawHeader: fm.rawHeader,
                            body: fm.content, props: fm.props, aliases: fm.aliases, tags: fm.tags,
                            runeId: fm.runeId, yamlError: fm.yamlError, hash: sha256(bytes),
                            eol: eolOf(raw), bom, mtimeMs: stat.mtimeMs, birthtimeMs: stat.birthtimeMs, size: stat.size,
                        });
                    } catch (error: any) {
                        if (!unreadable) unreadable = String(error?.code || error?.message || error);
                    }
                } else {
                    try {
                        const stat = fs.statSync(full);
                        attachments.push({ path: rel, size: stat.size });
                    } catch {}
                }
            }
        }
    };
    walk(vaultPath, "", 0);
    folders.sort((a, b) => a.id.localeCompare(b.id));
    return { notes, folders, attachments, unreadable, folderNames };
}

function loadProjects(vaultPath: string): { projects: ProjectInfo[]; error?: string } {
    const file = path.join(vaultPath, ".rune-vault", "projects.json");
    const parsed = readJsonFile(file);
    if (!parsed.exists) return { projects: [] };
    if (!parsed.ok || !parsed.data) return { projects: [], error: "CORRUPT_PROJECTS" };
    const list = Array.isArray(parsed.data.projects) ? parsed.data.projects : Array.isArray(parsed.data) ? parsed.data : [];
    const projects: ProjectInfo[] = [];
    for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const id = typeof item.id === "string" && item.id ? item.id : randomId();
        const root = normalizeRel(String(item.root || item.path || ""));
        if (!root) continue;
        try { safeResolve(vaultPath, root); } catch { continue; }
        const name = typeof item.name === "string" && item.name ? item.name : root.split("/").pop() || id;
        projects.push({ id, root, name });
    }
    return { projects };
}

function normalizeProjectsFile(projects: ProjectInfo[]) {
    return { version: 1, projects: projects.map((project) => ({ id: project.id, root: project.root, name: project.name })) };
}

function loadSources(vaultPath: string): { data: any; error?: string } {
    const file = path.join(vaultPath, ".rune-vault", "sources.json");
    const parsed = readJsonFile(file);
    if (!parsed.exists) return { data: { version: 1, sources: [], sourceFolders: [], links: {} } };
    if (!parsed.ok || !parsed.data) return { data: { version: 1, sources: [], sourceFolders: [], links: {} }, error: "CORRUPT_SOURCES" };
    const data = parsed.data;
    return {
        data: {
            ...data,
            version: Number(data.version || 1),
            sources: Array.isArray(data.sources) ? data.sources : [],
            sourceFolders: Array.isArray(data.sourceFolders) ? data.sourceFolders : [],
            links: data.links && typeof data.links === "object" ? data.links : {},
        },
    };
}

function loadGraph(vaultPath: string): { data: any; error?: string } {
    const file = path.join(vaultPath, ".rune-vault", "graph.json");
    const parsed = readJsonFile(file);
    if (!parsed.exists) return { data: { version: 1, groups: [] } };
    if (!parsed.ok || !parsed.data) return { data: { version: 1, groups: [] }, error: "CORRUPT_GRAPH" };
    return { data: { ...parsed.data, version: Number(parsed.data.version || 1), groups: Array.isArray(parsed.data.groups) ? parsed.data.groups : [] } };
}

function loadBoard(tasksPath: string, fallback?: any): { data: any; corrupt: boolean; error?: any } {
    const file = path.join(tasksPath, "board.json");
    const parsed = readJsonFile(file);
    if (!parsed.exists) {
        if (fallback) return { data: fallback, corrupt: false };
        return { data: defaultBoard(), corrupt: false };
    }
    if (!parsed.ok || !parsed.data || typeof parsed.data !== "object") {
        return { data: fallback || defaultBoard(), corrupt: true, error: { path: file, code: "CORRUPT_BOARD" } };
    }
    const data = parsed.data;
    const board = {
        ...data,
        version: Number(data.version || 1),
        columns: Array.isArray(data.columns) && data.columns.length ? data.columns : defaultColumns(),
        fields: Array.isArray(data.fields) && data.fields.length ? data.fields : defaultFields(),
        hidden: Array.isArray(data.hidden) ? data.hidden : [],
    };
    return { data: board, corrupt: false };
}

export function publicProject(projectId: string | null, projects: ProjectInfo[], bindings: Record<string, string>): string | null {
    if (!projectId) return null;
    const binding = bindings[projectId];
    if (binding) return binding;
    return projectId;
}

function protectedFolderPaths(session: StorageSession) {
    const vault = session.paths.vaultPath;
    const paths = new Set([normalizeCompare(vault)]);
    for (const root of ["Global", "Projects", ...session.raw.projectsData.map((project) => project.root)]) {
        let dir = path.resolve(vault, root);
        while (isInsidePath(vault, dir)) {
            paths.add(normalizeCompare(dir));
            dir = path.dirname(dir);
        }
    }
    return paths;
}

export function buildPublicData(session: StorageSession): any {
    const raw = session.raw;
    const projects = raw.projectsData;
    const bindings = session.projectBindings || {};
    const taskByNoteId = new Map<string, RawTask>();
    for (const task of raw.tasks.values()) {
        const noteId = task.card.noteId;
        if (!noteId) continue;
        if (!raw.notes.has(noteId)) continue;
        if (!taskByNoteId.has(noteId)) taskByNoteId.set(noteId, task);
    }
    const usedTasks = new Set<string>();
    const notes: any[] = [];
    for (const note of raw.notes.values()) {
        const task = taskByNoteId.get(note.id);
        const project = publicProject(note.projectId, projects, bindings);
        if (task) {
            usedTasks.add(task.card.id);
            const taskProjectId = task.card.projectId ?? null;
            const scopeMismatch = taskProjectId !== note.projectId;
            notes.push({
                id: note.id, noteId: note.id, taskId: task.card.id,
                title: note.title, taskTitle: task.card.title || note.title,
                body: note.body, props: note.props, aliases: note.aliases, tags: note.tags,
                project, projectId: note.projectId, taskProjectId,
                folderId: note.folderId, sourceIds: note.sourceIds.slice(),
                status: task.card.status, order: task.card.order || 0, fields: task.card.fields || {},
                taskFields: task.card.fields || {}, description: task.card.description || "",
                isTask: true, isNote: true, isVault: true,
                path: note.relPath, contentHash: note.hash, hash: note.hash,
                updatedAt: Math.max(note.updatedAt || 0, task.updatedAt || 0),
                createdAt: Math.min(note.birthtimeMs || Date.now(), task.card.createdAt || note.birthtimeMs || Date.now()),
                missing: false, scopeMismatch: scopeMismatch || undefined,
                taskPath: "tasks/" + task.card.id + ".json",
            });
        } else {
            notes.push({
                id: note.id, noteId: note.id, taskId: null,
                title: note.title, taskTitle: null,
                body: note.body, props: note.props, aliases: note.aliases, tags: note.tags,
                project, projectId: note.projectId, folderId: note.folderId, sourceIds: note.sourceIds.slice(),
                isTask: false, isNote: true, isVault: true,
                path: note.relPath, contentHash: note.hash, hash: note.hash,
                updatedAt: note.updatedAt || 0, createdAt: Math.round(note.birthtimeMs || note.mtimeMs || Date.now()),
                missing: false,
            });
        }
    }
    for (const task of raw.tasks.values()) {
        if (usedTasks.has(task.card.id)) continue;
        const card = task.card;
        const missingNote = card.noteId && !raw.notes.has(card.noteId);
        notes.push({
            id: card.id, noteId: missingNote ? card.noteId : null, taskId: card.id,
            title: card.title || "Untitled task", taskTitle: card.title || "Untitled task",
            body: card.description || "", description: card.description || "",
            props: {}, aliases: [], tags: [],
            project: publicProject(card.projectId ?? null, projects, bindings), projectId: card.projectId ?? null,
            folderId: null, sourceIds: [], fields: card.fields || {}, taskFields: card.fields || {},
            status: card.status, order: card.order || 0,
            isTask: true, isNote: false, isVault: true,
            path: "tasks/" + card.id + ".json", contentHash: task.hash, hash: task.hash,
            updatedAt: task.updatedAt || card.updatedAt || 0, createdAt: card.createdAt || 0,
            missing: false, missingNoteId: missingNote ? card.noteId : undefined,
            taskPath: "tasks/" + card.id + ".json",
        });
    }
    notes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const sources = raw.sourcesData.sources.map((source: any) => ({
        ...source,
        project: publicProject(source.projectId ?? null, projects, bindings),
        projectId: source.projectId ?? null,
    }));
    const projectsList = projects.map((project) => ({ ...project, path: bindings[project.id] || null }));
    const boundPaths = projects.map((p) => bindings[p.id]).filter(Boolean);
    const protectedPaths = protectedFolderPaths(session);
    return {
        notes,
        sources,
        columns: raw.boardData.columns || defaultColumns(),
        fields: raw.boardData.fields || defaultFields(),
        hidden: raw.boardData.hidden || [],
        canvases: raw.boardData.canvases || {},
        folders: raw.folders.map((folder) => protectedPaths.has(normalizeCompare(path.join(session.paths.vaultPath, folder.id)))
            ? { ...folder, protected: true } : folder),
        sourceFolders: Array.isArray(raw.sourcesData.sourceFolders) ? raw.sourcesData.sourceFolders : [],
        graphGroups: Array.isArray(raw.graphData.groups) ? raw.graphData.groups : [],
        projects: boundPaths,
        projectList: projectsList,
    };
}

function loadRawState(session: StorageSession, previous?: RawState): { raw: RawState; errors: any[] } {
    const { vaultPath, tasksPath } = session.paths;
    const errors: any[] = [];
    const broken: any[] = [];
    const duplicates: string[] = [];
    const missingNotes: any[] = [];
    const warnings: any[] = [];
    const projectsLoad = loadProjects(vaultPath);
    if (projectsLoad.error) errors.push({ code: projectsLoad.error, path: path.join(vaultPath, ".rune-vault", "projects.json") });
    const projects = projectsLoad.projects;
    const ignoredRoots = [session.paths.indexPath];
    if (!samePath(session.paths.tasksPath, path.join(vaultPath, ".rune"))) ignoredRoots.push(session.paths.tasksPath);
    const scanned = scanVaultFiles(vaultPath, projects, ignoredRoots);
    if (scanned.unreadable) {
        throw new StorageError("VAULT_UNAVAILABLE", "Cannot read vault folder: " + vaultPath + " (" + scanned.unreadable + ")", { path: vaultPath, code: scanned.unreadable });
    }
    const sourcesLoad = loadSources(vaultPath);
    if (sourcesLoad.error) errors.push({ code: sourcesLoad.error, path: path.join(vaultPath, ".rune-vault", "sources.json") });
    const graphLoad = loadGraph(vaultPath);
    if (graphLoad.error) errors.push({ code: graphLoad.error, path: path.join(vaultPath, ".rune-vault", "graph.json") });
    const identLoad = loadIdentities(vaultPath);
    if (identLoad.error) errors.push({ code: identLoad.error, path: path.join(vaultPath, ".rune-vault", "identities.json") });
    const identities = identLoad.data;
    const sourcesData = sourcesLoad.data;

    const previousIdent = identities;
    const previousByHash = new Map<string, string[]>();
    const currentRelPaths = new Set(scanned.notes.map((note) => note.relPath));
    for (const [id, entry] of Object.entries(previousIdent.notes || {})) {
        if (!entry || !entry.hash) continue;
        if (entry.path && currentRelPaths.has(entry.path)) continue;
        const list = previousByHash.get(entry.hash) || [];
        list.push(id);
        previousByHash.set(entry.hash, list);
    }
    const pathToId = new Map<string, string>();
    for (const [p, id] of Object.entries(identities.paths || {})) pathToId.set(normalizeRel(p), id);
    for (const [id, entry] of Object.entries(identities.notes || {})) {
        if (entry && entry.path) pathToId.set(normalizeRel(entry.path), id);
    }
    const usedIds = new Set<string>();
    const rawNotes = new Map<string, RawNote>();
    const newIdentities: IdentitiesData = { version: 1, notes: {}, paths: {} };
    const idForFile = new Map<any, string>();
    for (const file of scanned.notes) {
        let id: string | null = null;
        const fmId = file.runeId && file.runeId.trim() ? file.runeId.trim() : null;
        if (fmId) {
            if (!usedIds.has(fmId)) id = fmId;
        } else {
            const known = pathToId.get(file.relPath);
            if (known && !usedIds.has(known)) id = known;
        }
        if (id) {
            usedIds.add(id);
            idForFile.set(file, id);
        }
    }
    const claimedRenameIds = new Set<string>();
    for (const file of scanned.notes) {
        if (idForFile.has(file)) continue;
        const candidates = (previousByHash.get(file.hash) || []).filter((id) => !usedIds.has(id) && !claimedRenameIds.has(id));
        let id: string | null = null;
        if (candidates.length === 1 && !file.runeId) {
            id = candidates[0];
            claimedRenameIds.add(id);
            warnings.push({ code: "RENAMED", path: file.relPath, noteId: id, from: previousIdent.notes?.[id]?.path });
        }
        if (!id) id = randomId();
        usedIds.add(id);
        idForFile.set(file, id);
        if (candidates.length > 1) warnings.push({ code: "AMBIGUOUS_RENAME", path: file.relPath, candidates });
    }
    for (const file of scanned.notes) {
        const id = idForFile.get(file)!;
        const duplicateId = file.runeId && file.runeId.trim() !== id && usedIds.has(file.runeId.trim()) ? file.runeId.trim() : undefined;
        if (duplicateId) duplicates.push(file.relPath);
        const prevEntry = previousIdent.notes?.[id];
        const updatedAt = Math.max(Math.round(file.mtimeMs), Number(prevEntry?.updatedAt || 0));
        const projectId = projectForPath(projects, file.relPath);
        const note: RawNote = {
            id, title: file.title, relPath: file.relPath, raw: file.raw, rawHeader: file.rawHeader, body: file.body,
            props: file.props, aliases: file.aliases, tags: file.tags, hash: file.hash, eol: file.eol, bom: file.bom,
            mtimeMs: file.mtimeMs, birthtimeMs: file.birthtimeMs, updatedAt, size: file.size,
            yamlError: file.yamlError, projectId, folderId: folderForPath(file.relPath),
            duplicateId, sourceIds: [],
        };
        rawNotes.set(id, note);
        newIdentities.notes[id] = { path: file.relPath, hash: file.hash, title: file.title, updatedAt };
        newIdentities.paths[file.relPath] = id;
        if (prevEntry?.path && normalizeRel(prevEntry.path) !== file.relPath) {
            const prevPaths = new Set(prevEntry.previousPaths || []);
            prevPaths.add(normalizeRel(prevEntry.path));
            newIdentities.notes[id].previousPaths = [...prevPaths];
        }
    }
    for (const [id, entry] of Object.entries(previousIdent.notes || {})) {
        if (rawNotes.has(id)) continue;
        if (!entry) continue;
        newIdentities.notes[id] = { ...entry, missing: true };
    }
    const identitiesDirty = JSON.stringify({ notes: identities.notes, paths: identities.paths })
        !== JSON.stringify({ notes: newIdentities.notes, paths: newIdentities.paths });
    const links = sourcesData.links && typeof sourcesData.links === "object" ? sourcesData.links : {};
    for (const note of rawNotes.values()) {
        const ids = Array.isArray(links[note.id]) ? links[note.id].filter((id: any) => typeof id === "string") : [];
        note.sourceIds = ids;
    }
    const boardLoad = loadBoard(tasksPath, previous?.boardData);
    if (boardLoad.corrupt) {
        session.boardCorrupt = true;
        errors.push(boardLoad.error);
    } else {
        session.boardCorrupt = false;
    }
    const boardData = boardLoad.data;
    const rawTasks = new Map<string, RawTask>();
    const tasksDir = path.join(tasksPath, "tasks");
    let tasksUnavailable = false;
    if (fs.existsSync(tasksPath)) {
        if (!fs.existsSync(tasksDir)) {
            if (previous && previous.tasks.size > 0) {
                tasksUnavailable = true;
                errors.push({ code: "TASKS_UNAVAILABLE", path: tasksDir, message: "Tasks folder disappeared; cards are kept in memory and not deleted." });
            }
        } else {
            let entries: fs.Dirent[] = [];
            try { entries = fs.readdirSync(tasksDir, { withFileTypes: true }); } catch (error: any) {
                if (previous && previous.tasks.size > 0) {
                    tasksUnavailable = true;
                    errors.push({ code: "TASKS_UNAVAILABLE", path: tasksDir, message: String(error?.code || error?.message || error) });
                }
            }
            if (!tasksUnavailable) {
                for (const entry of entries) {
                    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) continue;
                    const full = path.join(tasksDir, entry.name);
                    let bytes: Buffer;
                    let stat: fs.Stats;
                    try {
                        bytes = fs.readFileSync(full);
                        stat = fs.statSync(full);
                    } catch (error: any) {
                        broken.push({ path: "tasks/" + entry.name, error: String(error?.message || error) });
                        continue;
                    }
                    let card: any;
                    try {
                        card = JSON.parse(bytes.toString("utf8"));
                    } catch (error: any) {
                        broken.push({ path: "tasks/" + entry.name, error: String(error?.message || error) });
                        continue;
                    }
                    if (!card || typeof card !== "object") {
                        broken.push({ path: "tasks/" + entry.name, error: "Invalid JSON" });
                        continue;
                    }
                    const id = typeof card.id === "string" && card.id ? card.id : entry.name.replace(/\.json$/i, "");
                    if (!isSafeId(id)) {
                        broken.push({ path: "tasks/" + entry.name, error: "Unsafe task id: " + id });
                        continue;
                    }
                    if (rawTasks.has(id)) {
                        duplicates.push("tasks/" + entry.name);
                        broken.push({ path: "tasks/" + entry.name, error: "Duplicate task id: " + id });
                        continue;
                    }
                    const columns = boardData.columns || defaultColumns();
                    const normalized = {
                        ...card,
                        version: Number(card.version || 1),
                        id,
                        title: typeof card.title === "string" && card.title ? card.title : "Untitled task",
                        projectId: card.projectId ?? null,
                        noteId: card.noteId ?? null,
                        status: columns.some((c: any) => c.id === card.status) ? card.status : columns[0].id,
                        order: Number.isFinite(Number(card.order)) ? Number(card.order) : 0,
                        fields: card.fields && typeof card.fields === "object" && !Array.isArray(card.fields) ? card.fields : {},
                        createdAt: Number(card.createdAt) || 0,
                        updatedAt: Number(card.updatedAt) || 0,
                    };
                    if (normalized.noteId && !rawNotes.has(normalized.noteId)) {
                        missingNotes.push({ taskId: id, noteId: normalized.noteId });
                    }
                    const rawTask: RawTask = {
                        card: normalized,
                        path: "tasks/" + entry.name,
                        hash: sha256(bytes),
                        mtimeMs: stat.mtimeMs,
                        updatedAt: Math.max(normalized.updatedAt || 0, Math.round(stat.mtimeMs)),
                    };
                    rawTasks.set(id, rawTask);
                }
            }
        }
    } else if (previous && previous.tasks.size > 0) {
        tasksUnavailable = true;
        errors.push({ code: "TASKS_UNAVAILABLE", path: tasksPath, message: "Tasks folder is unavailable; cards are kept in memory and not deleted." });
    }
    if (tasksUnavailable && previous) {
        for (const [id, task] of previous.tasks) rawTasks.set(id, task);
    }
    session.tasksUnavailable = tasksUnavailable;
    const linkedByNote = new Map<string, string[]>();
    for (const task of rawTasks.values()) {
        if (!task.card.noteId) continue;
        const list = linkedByNote.get(task.card.noteId) || [];
        list.push(task.card.id);
        linkedByNote.set(task.card.noteId, list);
        const note = rawNotes.get(task.card.noteId);
        if (note && (task.card.projectId ?? null) !== (note.projectId ?? null)) {
            warnings.push({ code: "SCOPE_MISMATCH", taskId: task.card.id, noteId: note.id, taskProjectId: task.card.projectId ?? null, noteProjectId: note.projectId ?? null });
        }
    }
    for (const [noteId, taskIds] of linkedByNote) {
        if (taskIds.length > 1) warnings.push({ code: "DUPLICATE_LINK", noteId, taskIds });
    }
    const raw: RawState = {
        notes: rawNotes, tasks: rawTasks, sourcesData, boardData, graphData: graphLoad.data,
        projectsData: projects, identities: newIdentities, identitiesDirty, broken, duplicates, missingNotes, warnings,
        folders: scanned.folders, attachments: scanned.attachments, folderNames: scanned.folderNames,
    };
    return { raw, errors };
}

export function sessionMeta(session: StorageSession): any {
    return {
        vaultId: session.vaultId,
        revision: session.revision,
        readOnly: session.readOnly,
        status: session.status,
        broken: session.raw?.broken || [],
        duplicates: session.raw?.duplicates || [],
        missingNotes: session.raw?.missingNotes || [],
        warnings: session.raw?.warnings || [],
        errors: session.errors || [],
        projects: (session.raw?.projectsData || []).map((project) => ({ ...project, path: session.projectBindings[project.id] || null })),
        paths: {
            vaultPath: session.paths.vaultPath,
            tasksPath: session.paths.tasksPath,
            indexPath: session.paths.indexPath,
            tasksRelative: session.paths.tasksRelative,
        },
    };
}

function publicDataWithMeta(session: StorageSession): any {
    const data = buildPublicData(session);
    data.meta = sessionMeta(session);
    return data;
}

function computeDelta(session: StorageSession, previousNotes: Map<string, string>, previousData: any, nextData: any): any {
    const changes: any = { notes: [], removedNotes: [], sources: null, removedSources: [], columns: null, fields: null, hidden: null, canvases: null, graphGroups: null, projects: null, folders: null, sourceFolders: null };
    const nextNotes = new Map<string, any>();
    for (const note of nextData.notes) {
        nextNotes.set(note.id, note);
        const before = previousNotes.get(note.id);
        const signature = JSON.stringify(note);
        if (before !== signature) changes.notes.push(note);
    }
    for (const id of previousNotes.keys()) if (!nextNotes.has(id)) changes.removedNotes.push(id);
    const prevSources = new Map((previousData.sources || []).map((s: any) => [s.id, s]));
    const nextSources = new Map((nextData.sources || []).map((s: any) => [s.id, s]));
    if (JSON.stringify(previousData.sources) !== JSON.stringify(nextData.sources)) {
        changes.sources = nextData.sources;
        changes.removedSources = [...prevSources.keys()].filter((id) => !nextSources.has(id));
    }
    for (const key of ["columns", "fields", "hidden", "canvases", "graphGroups", "projects", "folders", "sourceFolders"]) {
        if (JSON.stringify(previousData[key]) !== JSON.stringify(nextData[key])) changes[key] = nextData[key];
    }
    const anyChange = changes.notes.length || changes.removedNotes.length || changes.sources !== null
        || ["columns", "fields", "hidden", "canvases", "graphGroups", "projects", "folders", "sourceFolders"].some((key) => changes[key] !== null);
    return anyChange ? changes : null;
}

function noteSignatures(data: any): Map<string, string> {
    const map = new Map<string, string>();
    for (const note of data.notes || []) map.set(note.id, JSON.stringify(note));
    return map;
}

function updateMeta(session: StorageSession) {
    session.meta = {
        vaultId: session.vaultId, revision: session.revision, readOnly: session.readOnly,
        tasksUnavailable: session.tasksUnavailable, broken: session.raw.broken, duplicates: session.raw.duplicates,
        missingNotes: session.raw.missingNotes, warnings: session.raw.warnings, errors: session.errors,
        projects: session.raw.projectsData.map((project) => ({ ...project, path: session.projectBindings[project.id] || null })),
    };
}

function refreshSessionData(session: StorageSession, raw: RawState, options: { emit?: boolean } = {}): any {
    const previousData = session.data;
    const previousSignatures = session.previousPublicNotes || new Map();
    session.raw = raw;
    const nextData = buildPublicData(session);
    const changes = previousData ? computeDelta(session, previousSignatures, previousData, nextData) : null;
    session.data = nextData;
    updateMeta(session);
    if (changes) {
        session.revision++;
        session.deltaLog.push({ revision: session.revision, changes });
        if (session.deltaLog.length > 100) session.deltaLog.shift();
        session.previousPublicNotes = noteSignatures(nextData);
        if (options.emit !== false) emitEvent(session, changes);
    }
    session.data.meta = sessionMeta(session);
    return session.data;
}

function issueSessionDelta(session: StorageSession): any {
    const previousData = session.data;
    const previousSignatures = session.previousPublicNotes || new Map();
    const nextData = buildPublicData(session);
    const changes = computeDelta(session, previousSignatures, previousData, nextData);
    session.data = nextData;
    updateMeta(session);
    if (changes) {
        session.revision++;
        session.deltaLog.push({ revision: session.revision, changes });
        if (session.deltaLog.length > 100) session.deltaLog.shift();
        session.previousPublicNotes = noteSignatures(nextData);
        emitEvent(session, changes);
    }
    session.data.meta = sessionMeta(session);
    return session.data;
}

function emitEvent(session: StorageSession, changes: any) {
    try {
        const ids = {
            changedIds: (changes.notes || []).map((n: any) => n.id),
            removedIds: changes.removedNotes || [],
        };
        process.stdout.write(JSON.stringify({ event: "storage.changes", vaultId: session.vaultId, revision: session.revision, ...ids }) + "\n");
    } catch {}
}

function withVaultLockSession<T>(session: StorageSession, fn: () => T | Promise<T>): Promise<T> {
    if (session.vaultUnavailable) return Promise.reject(new StorageError("VAULT_UNAVAILABLE", "Vault folder is unavailable: " + session.paths.vaultPath));
    return withVaultLock(session.paths.vaultPath, fn);
}

const processQueues = new Map<string, Promise<any>>();

export async function withVaultLock<T>(vaultPath: string, fn: () => T | Promise<T>): Promise<T> {
    const key = normalizeCompare(vaultPath);
    const previous = processQueues.get(key) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => current, () => current);
    processQueues.set(key, tail);
    await previous.catch(() => undefined);
    const serviceDir = path.join(vaultPath, ".rune-vault");
    let lockAcquired = false;
    try {
        fs.mkdirSync(serviceDir, { recursive: true });
        const lockDir = path.join(serviceDir, ".lock");
        const deadline = Date.now() + 8000;
        while (true) {
            try {
                fs.mkdirSync(lockDir);
                lockAcquired = true;
                break;
            } catch (error: any) {
                if (error?.code !== "EEXIST") break;
                try {
                    const stat = fs.statSync(lockDir);
                    if (Date.now() - stat.mtimeMs > 30000) {
                        try { fs.rmdirSync(lockDir); } catch {}
                        continue;
                    }
                } catch {}
                if (Date.now() > deadline) throw new StorageError("LOCK_TIMEOUT", "Vault is locked by another Rune process.");
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
        }
        return await fn();
    } finally {
        if (lockAcquired) {
            try { fs.rmdirSync(path.join(serviceDir, ".lock")); } catch {}
        }
        release();
    }
}

export function ensureScaffold(paths: ResolvedPaths, options: { create: boolean; vaultId?: string | null; projectBindings?: Record<string, string>; readOnly?: boolean }): { vaultId: string; readOnly: boolean } {
    const { vaultPath, tasksPath } = paths;
    let readOnly = !!options.readOnly;
    const vaultExists = fs.existsSync(vaultPath);
    if (!vaultExists) {
        if (!options.create) throw new StorageError("VAULT_NOT_FOUND", "Vault folder does not exist: " + vaultPath, { path: vaultPath });
        if (isDriveOrFsRoot(vaultPath)) throw new StorageError("ROOT_NOT_ALLOWED", "Drive root is not allowed.");
        fs.mkdirSync(vaultPath, { recursive: true });
    } else {
        const stat = fs.statSync(vaultPath);
        if (!stat.isDirectory()) throw new StorageError("NOT_DIRECTORY", "Vault path is not a folder: " + vaultPath);
    }
    const rootCheck = inspectWritable(vaultPath);
    if (vaultExists && !rootCheck.writable) readOnly = true;
    const serviceDir = path.join(vaultPath, ".rune-vault");
    let canWrite = true;
    try { fs.mkdirSync(serviceDir, { recursive: true }); } catch { canWrite = false; }
    if (!canWrite) readOnly = true;
    let vaultId: string | null = options.vaultId && String(options.vaultId) || null;
    const manifestFile = path.join(serviceDir, "manifest.json");
    if (fs.existsSync(manifestFile)) {
        const parsed = readJsonFile(manifestFile);
        if (!parsed.ok || !parsed.data || typeof parsed.data.vaultId !== "string" || !parsed.data.vaultId) {
            throw new StorageError("CORRUPT_MANIFEST", "Vault manifest is damaged: " + manifestFile, { path: manifestFile });
        }
        if (Number(parsed.data.version || 0) > 1) throw new StorageError("UNSUPPORTED_FORMAT_VERSION", "Unsupported vault format version.", { path: manifestFile });
        if (vaultId && parsed.data.vaultId !== vaultId) throw new StorageError("VAULT_ID_MISMATCH", "Vault ID does not match: expected " + vaultId + ", found " + parsed.data.vaultId, { path: manifestFile });
        vaultId = parsed.data.vaultId;
    } else {
        if (!vaultId) vaultId = randomId();
        if (options.create && !readOnly) {
            try { writeJsonAtomic(manifestFile, { version: 1, vaultId }); } catch { readOnly = true; }
        }
    }
    if (options.create && !readOnly && canWrite) {
        writeJsonIfMissing(path.join(serviceDir, "projects.json"), { version: 1, projects: [] });
        writeJsonIfMissing(path.join(serviceDir, "sources.json"), { version: 1, sources: [], sourceFolders: [], links: {} });
        writeJsonIfMissing(path.join(serviceDir, "graph.json"), { version: 1, groups: [] });
        writeJsonIfMissing(path.join(serviceDir, "identities.json"), emptyIdentities());
    }
    if (!fs.existsSync(tasksPath) && options.create) {
        try { fs.mkdirSync(tasksPath, { recursive: true }); } catch { if (!samePath(tasksPath, path.join(vaultPath, ".rune"))) { /* keep error later */ } }
    }
    if (fs.existsSync(tasksPath)) {
        const taskManifest = path.join(tasksPath, "manifest.json");
        if (fs.existsSync(taskManifest)) {
            const parsed = readJsonFile(taskManifest);
            if (!parsed.ok || !parsed.data || typeof parsed.data.vaultId !== "string") throw new StorageError("CORRUPT_TASKS_MANIFEST", "Tasks manifest is damaged: " + taskManifest, { path: taskManifest });
            if (Number(parsed.data.version || 0) > 1) throw new StorageError("UNSUPPORTED_FORMAT_VERSION", "Unsupported tasks format version.", { path: taskManifest });
            if (parsed.data.vaultId !== vaultId) throw new StorageError("VAULT_ID_MISMATCH", "Tasks folder belongs to another vault (" + parsed.data.vaultId + ").", { path: taskManifest });
        } else {
            const tasksDir = path.join(tasksPath, "tasks");
            const hasTaskFiles = fs.existsSync(tasksDir) && fs.readdirSync(tasksDir).some((name) => name.toLowerCase().endsWith(".json"));
            const hasBoard = fs.existsSync(path.join(tasksPath, "board.json"));
            if (hasTaskFiles || hasBoard) throw new StorageError("FOREIGN_TASKS", "Tasks folder has data without manifest.json: " + tasksPath, { path: tasksPath });
            if (options.create && !readOnly) {
                writeJsonAtomic(taskManifest, { version: 1, vaultId });
                writeJsonIfMissing(path.join(tasksPath, "board.json"), defaultBoard());
                fs.mkdirSync(path.join(tasksPath, "tasks"), { recursive: true });
            }
        }
        if (options.create && !readOnly && fs.existsSync(taskManifest)) {
            writeJsonIfMissing(path.join(tasksPath, "board.json"), defaultBoard());
            fs.mkdirSync(path.join(tasksPath, "tasks"), { recursive: true });
        }
    } else if (options.create && !readOnly) {
        fs.mkdirSync(tasksPath, { recursive: true });
        writeJsonAtomic(path.join(tasksPath, "manifest.json"), { version: 1, vaultId });
        writeJsonAtomic(path.join(tasksPath, "board.json"), defaultBoard());
        fs.mkdirSync(path.join(tasksPath, "tasks"), { recursive: true });
    }
    return { vaultId, readOnly };
}

export function openVault(params: any = {}): any {
    const paths = resolvePaths(params, false);
    const conflicts = validatePathConflicts(paths);
    if (conflicts.errors.length) throw new StorageError(conflicts.errors[0].code, conflicts.errors[0].message, { errors: conflicts.errors });
    const create = params.create !== false;
    const key = normalizeCompare(paths.vaultPath);
    const existing = sessions.get(key);
    const scaffold = ensureScaffold(paths, { create, vaultId: params.vaultId || null, readOnly: params.readOnly === true });
    if (params.expectedVaultId && scaffold.vaultId !== params.expectedVaultId) {
        throw new StorageError("VAULT_ID_MISMATCH", "Vault ID mismatch: expected " + params.expectedVaultId + ", found " + scaffold.vaultId);
    }
    if (existing && existing.vaultId !== scaffold.vaultId) closeSession(existing);
    const session: StorageSession = existing && existing.vaultId === scaffold.vaultId ? existing : {
        key, vaultId: scaffold.vaultId, paths, projectBindings: {}, revision: 1, deltaLog: [], raw: null as any, data: null,
        meta: null, status: "connected", readOnly: scaffold.readOnly, errors: [], watchers: [], watchTimer: null, pollTimer: null,
        rescanning: false, rescanQueued: false, closed: false, initialized: false, previousPublicNotes: new Map(),
        boardCorrupt: false, tasksUnavailable: false, vaultUnavailable: false,
    };
    session.paths = paths;
    session.readOnly = scaffold.readOnly || params.readOnly === true;
    session.projectBindings = params.projectBindings && typeof params.projectBindings === "object"
        ? params.projectBindings
        : (params.bindings && typeof params.bindings === "object" ? params.bindings : (params.projectBindings === null ? {} : session.projectBindings));
    session.status = session.readOnly ? "read-only" : "connected";
    session.errors = [];
    session.data = null;
    let loaded: { raw: RawState; errors: any[] };
    try {
        loaded = loadRawState(session);
    } catch (error: any) {
        if (error instanceof StorageError) throw error;
        throw new StorageError("VAULT_OPEN_FAILED", String(error?.message || error), { path: paths.vaultPath });
    }
    session.raw = loaded.raw;
    session.errors = loaded.errors || [];
    session.data = buildPublicData(session);
    updateMeta(session);
    const wasInitialized = session.initialized;
    session.initialized = true;
    if (loaded.raw.identitiesDirty && !session.readOnly) {
        try { saveIdentities(paths.vaultPath, loaded.raw.identities); loaded.raw.identitiesDirty = false; } catch (error: any) {
            session.errors.push({ code: "IDENTITIES_WRITE_FAILED", path: paths.vaultPath, message: String(error?.message || error) });
        }
    }
    session.previousPublicNotes = noteSignatures(session.data);
    if (!wasInitialized) { session.revision = 1; session.deltaLog = []; }
    session.data.meta = sessionMeta(session);
    sessions.set(key, session);
    sessionsById.set(session.vaultId, session);
    if (existing) {
        for (const watcher of session.watchers) { try { watcher.close(); } catch {} }
        session.watchers = [];
    }
    startWatchers(session);
    try { setIndexConfig({ rootDir: paths.indexPath, vaultId: session.vaultId }); } catch {}
    return {
        vaultId: session.vaultId,
        revision: session.revision,
        status: session.status,
        readOnly: session.readOnly,
        paths: {
            vaultPath: paths.vaultPath, tasksPath: paths.tasksPath, indexPath: paths.indexPath,
            tasksRelative: paths.tasksRelative, tasksSetting: paths.tasksSetting, indexSetting: paths.indexSetting,
            vaultSetting: paths.vaultSetting,
        },
        data: publicDataWithMeta(session),
        meta: sessionMeta(session),
    };
}

function closeSession(session: StorageSession) {
    session.closed = true;
    for (const watcher of session.watchers) { try { watcher.close(); } catch {} }
    session.watchers = [];
    if (session.watchTimer) { clearTimeout(session.watchTimer); session.watchTimer = null; }
    if (session.pollTimer) { clearInterval(session.pollTimer); session.pollTimer = null; }
    sessions.delete(session.key);
    if (sessionsById.get(session.vaultId) === session) sessionsById.delete(session.vaultId);
}

export function closeVault(params: any = {}): any {
    const session = sessionFor(params);
    closeSession(session);
    return { closed: true, vaultId: session.vaultId };
}

function scheduleRescan(session: StorageSession) {
    if (session.closed) return;
    if (session.watchTimer) clearTimeout(session.watchTimer);
    session.watchTimer = setTimeout(() => {
        session.watchTimer = null;
        rescanSession(session);
    }, 180);
}

export function rescanSession(session: StorageSession): void {
    if (session.closed) return;
    if (session.rescanning) { session.rescanQueued = true; return; }
    session.rescanning = true;
    try {
        const previous = session.raw;
        let loaded: { raw: RawState; errors: any[] };
        try {
            loaded = loadRawState(session, previous);
        } catch (error: any) {
            if (error instanceof StorageError && error.code === "VAULT_UNAVAILABLE") {
                session.vaultUnavailable = true;
                session.status = "unavailable";
                const err = { code: "VAULT_UNAVAILABLE", path: session.paths.vaultPath, message: error.message };
                if (!session.errors.some((e) => e.code === "VAULT_UNAVAILABLE")) session.errors.push(err);
                session.data = publicDataWithMeta(session);
                return;
            }
            session.errors.push({ code: "RESCAN_FAILED", message: String(error?.message || error) });
            return;
        }
        session.vaultUnavailable = false;
        session.errors = loaded.errors || [];
        const changedIdentities = previous
            ? JSON.stringify(previous.identities) !== JSON.stringify(loaded.raw.identities)
            : loaded.raw.identitiesDirty;
        if (changedIdentities && !session.readOnly) {
            try { saveIdentities(session.paths.vaultPath, loaded.raw.identities); } catch (error: any) {
                session.errors.push({ code: "IDENTITIES_WRITE_FAILED", message: String(error?.message || error) });
            }
        }
        loaded.raw.identitiesDirty = false;
        session.status = session.readOnly ? "read-only" : (loaded.errors.length ? "error" : "connected");
        refreshSessionData(session, loaded.raw);
        session.data.meta = sessionMeta(session);
    } finally {
        session.rescanning = false;
        if (session.rescanQueued) {
            session.rescanQueued = false;
            setTimeout(() => rescanSession(session), 50);
        }
    }
}

function treeSignature(root: string, blocked?: string): string {
    if (!fs.existsSync(root)) return "MISSING:" + root;
    const parts: string[] = [];
    const walk = (dir: string, rel: string, depth: number) => {
        if (depth > 30) return;
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error: any) { parts.push("ERR:" + rel + ":" + String(error?.code || error)); return; }
        for (const entry of entries) {
            if (isIgnoredEntry(entry.name)) continue;
            const full = path.join(dir, entry.name);
            const relPath = rel ? rel + "/" + entry.name : entry.name;
            if (blocked && samePath(full, blocked)) continue;
            if (entry.isDirectory()) {
                parts.push("D:" + relPath);
                walk(full, relPath, depth + 1);
            } else if (entry.isFile()) {
                try {
                    const stat = fs.statSync(full);
                    parts.push("F:" + relPath + ":" + stat.size + ":" + Math.round(stat.mtimeMs));
                } catch (error: any) {
                    parts.push("FE:" + relPath + ":" + String(error?.code || error));
                }
            }
        }
    };
    walk(root, "", 0);
    return parts.join("|");
}

function startWatchers(session: StorageSession) {
    for (const watcher of session.watchers) { try { watcher.close(); } catch {} }
    session.watchers = [];
    if (session.pollTimer) clearInterval(session.pollTimer);
    const separateTasks = !samePath(session.paths.tasksPath, path.join(session.paths.vaultPath, ".rune"));
    const signatureOf = () => treeSignature(session.paths.vaultPath) + (separateTasks ? "||" + treeSignature(session.paths.tasksPath) : "");
    // Polling keeps directories renamable/unmountable on Windows (fs.watch holds a root handle).
    let lastSignature: string | null = null;
    session.pollTimer = setInterval(() => {
        if (session.closed) return;
        const next = signatureOf();
        if (lastSignature === null) { lastSignature = next; return; }
        if (next !== lastSignature) {
            lastSignature = next;
            scheduleRescan(session);
        }
    }, 400);
    if (typeof session.pollTimer.unref === "function") session.pollTimer.unref();
}

export function storageChanges(params: any = {}): any {
    const session = sessionFor(params);
    if (params.rescan === true || params.refresh === true) rescanSession(session);
    const since = params.since === undefined || params.since === null ? null : Number(params.since);
    if (since === null) {
        return { vaultId: session.vaultId, revision: session.revision, reset: true, snapshot: publicDataWithMeta(session), meta: sessionMeta(session) };
    }
    if (since === session.revision) {
        return { vaultId: session.vaultId, revision: session.revision, reset: false, changes: { notes: [], removedNotes: [], sources: null, removedSources: [], columns: null, fields: null, hidden: null, canvases: null, graphGroups: null, projects: null, folders: null, sourceFolders: null }, meta: sessionMeta(session) };
    }
    const available = session.deltaLog.filter((entry) => entry.revision > since).sort((a, b) => a.revision - b.revision);
    const earliest = session.deltaLog.length ? session.deltaLog[0].revision - 1 : session.revision;
    if (since < earliest || since > session.revision || (since < session.revision && !available.length) || (available.length && available[0].revision > since + 1)) {
        return { vaultId: session.vaultId, revision: session.revision, reset: true, snapshot: publicDataWithMeta(session), meta: sessionMeta(session) };
    }
    const merged: any = { notes: [], removedNotes: new Set<string>(), sources: null, removedSources: new Set<string>(), columns: null, fields: null, hidden: null, canvases: null, graphGroups: null, projects: null, folders: null, sourceFolders: null };
    for (const entry of available) {
        const c = entry.changes;
        for (const note of c.notes || []) {
            const idx = merged.notes.findIndex((n: any) => n.id === note.id);
            if (idx >= 0) merged.notes[idx] = note; else merged.notes.push(note);
            merged.removedNotes.delete(note.id);
        }
        for (const id of c.removedNotes || []) {
            merged.removedNotes.add(id);
            merged.notes = merged.notes.filter((n: any) => n.id !== id);
        }
        if (c.sources !== null && c.sources !== undefined) { merged.sources = c.sources; for (const id of c.removedSources || []) merged.removedSources.add(id); }
        for (const key of ["columns", "fields", "hidden", "canvases", "graphGroups", "projects", "folders", "sourceFolders"]) if (c[key] !== null && c[key] !== undefined) merged[key] = c[key];
    }
    merged.removedNotes = [...merged.removedNotes];
    merged.removedSources = [...merged.removedSources];
    return { vaultId: session.vaultId, revision: session.revision, reset: false, changes: merged, meta: sessionMeta(session) };
}

export function getData(session: StorageSession): any {
    return publicDataWithMeta(session);
}

function ensureWritable(session: StorageSession) {
    if (session.readOnly) throw new StorageError("READ_ONLY", "Storage is read-only: " + session.paths.vaultPath);
    if (session.vaultUnavailable) throw new StorageError("VAULT_UNAVAILABLE", "Vault folder is unavailable: " + session.paths.vaultPath);
}

function persistIdentities(session: StorageSession, identities: IdentitiesData) {
    if (session.readOnly) return;
    try {
        saveIdentities(session.paths.vaultPath, identities);
        session.raw.identities = identities;
        session.raw.identitiesDirty = false;
    } catch (error: any) {
        session.errors.push({ code: "IDENTITIES_WRITE_FAILED", message: String(error?.message || error) });
    }
}

function relativeVaultPath(session: StorageSession, abs: string): string {
    return normalizeRel(path.relative(session.paths.vaultPath, abs));
}

function uniquePathInDir(session: StorageSession, dirAbs: string, title: string, ext = ".md", ignoreAbs?: string): string {
    const existing = new Set<string>();
    try { for (const entry of fs.readdirSync(dirAbs)) existing.add(entry); } catch {}
    if (ignoreAbs) existing.delete(path.basename(ignoreAbs));
    return path.join(dirAbs, uniqueFileName(existing, path.basename(title, ext), ext));
}

function writeNoteBytes(content: string, bom: boolean, pathAbs: string): { hash: string; mtimeMs: number; birthtimeMs: number } {
    const data = Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(content, "utf8")]);
    atomicWriteFile(pathAbs, data);
    const stat = fs.statSync(pathAbs);
    return { hash: sha256(data), mtimeMs: stat.mtimeMs, birthtimeMs: stat.birthtimeMs };
}

function projectById(session: StorageSession, projectId: string | null): ProjectInfo | null {
    if (!projectId) return null;
    return session.raw.projectsData.find((project) => project.id === projectId) || null;
}

function validateProjectId(session: StorageSession, projectId: any): string | null {
    if (projectId === null || projectId === undefined || projectId === "") return null;
    const id = String(projectId);
    if (!projectById(session, id)) throw new StorageError("UNKNOWN_PROJECT", "Unknown project: " + id);
    return id;
}

function noteDirectoryFor(session: StorageSession, projectId: string | null, folderId: string | null, title: string, existingRel?: string): string {
    const root = session.paths.vaultPath;
    if (folderId) {
        const rel = normalizeRel(folderId);
        if (rel) {
            const dirAbs = safeResolve(root, rel);
            const project = projectById(session, projectId);
            if (!project || rel === normalizeRel(project.root) || rel.startsWith(normalizeRel(project.root) + "/")) return dirAbs;
        }
    }
    const project = projectById(session, projectId);
    if (project) return safeResolve(root, project.root);
    return safeResolve(root, "Global");
}

function noteFolderIdForRel(relPath: string): string | null {
    return folderForPath(relPath);
}

function newNotePath(session: StorageSession, title: string, projectId: string | null, folderId: string | null, ignoreAbs?: string): string {
    const dirAbs = noteDirectoryFor(session, projectId, folderId, title);
    return uniquePathInDir(session, dirAbs, sanitizeFileTitle(title), ".md", ignoreAbs);
}

function rebuildNoteFromContent(session: StorageSession, id: string, relPath: string, fullContent: string, opts: { bom?: boolean; previous?: RawNote; identity?: IdentityEntry }): RawNote {
    const fm = parseFrontmatter(fullContent);
    const abs = safeResolve(session.paths.vaultPath, relPath);
    const stat = fs.statSync(abs);
    const bytes = fs.readFileSync(abs);
    const hash = sha256(bytes);
    const title = path.basename(relPath).replace(/\.md$/i, "");
    const previous = opts.previous;
    const updatedAt = Math.max(Number(opts.identity?.updatedAt || 0), previous?.updatedAt || 0, Math.round(stat.mtimeMs));
    return {
        id, title, relPath, raw: fullContent, rawHeader: fm.rawHeader, body: fm.content,
        props: fm.props, aliases: fm.aliases, tags: fm.tags, hash, eol: eolOf(fullContent),
        bom: opts.bom ?? (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf),
        mtimeMs: stat.mtimeMs, birthtimeMs: stat.birthtimeMs, updatedAt, size: stat.size,
        yamlError: fm.yamlError, projectId: previous?.projectId ?? projectForPath(session.raw.projectsData, relPath),
        folderId: noteFolderIdForRel(relPath), duplicateId: previous?.duplicateId,
        sourceIds: previous?.sourceIds ? previous.sourceIds.slice() : (Array.isArray(session.raw.sourcesData.links?.[id]) ? session.raw.sourcesData.links[id].slice() : []),
    };
}

function legacyMapping(session: StorageSession, id: string): any | null {
    try {
        const journalFile = path.join(session.paths.vaultPath, ".rune-vault", "migration-journal.json");
        const parsed = readJsonFile(journalFile);
        if (!parsed.ok || !parsed.data) return null;
        const entries = Array.isArray(parsed.data.entries) ? parsed.data.entries : [];
        const found = entries.find((entry: any) => entry.legacyId === id && entry.status === "verified");
        if (found) return { noteId: found.noteId || null, taskId: found.taskId || null };
        const any = entries.find((entry: any) => entry.legacyId === id || entry.noteId === id || entry.taskId === id);
        return any ? { noteId: any.noteId || null, taskId: any.taskId || null } : null;
    } catch { return null; }
}

function resolveNoteId(session: StorageSession, id: string | undefined | null): RawNote | null {
    if (!id) return null;
    const direct = session.raw.notes.get(String(id));
    if (direct) return direct;
    const legacy = legacyMapping(session, String(id));
    if (legacy?.noteId) {
        const byNote = session.raw.notes.get(legacy.noteId);
        if (byNote) return byNote;
    }
    return null;
}

function resolveTaskId(session: StorageSession, id: string | undefined | null): RawTask | null {
    if (!id) return null;
    const direct = session.raw.tasks.get(String(id));
    if (direct) return direct;
    const legacy = legacyMapping(session, String(id));
    if (legacy?.taskId) {
        const byTask = session.raw.tasks.get(legacy.taskId);
        if (byTask) return byTask;
    }
    return null;
}

export function noteTitleKey(note: any): string {
    return String(note.title || "").trim().toLowerCase();
}

function maskCodeBlocks(text: string): string {
    let masked = text.replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, " "));
    masked = masked.replace(/~~~[\s\S]*?~~~/g, (m) => m.replace(/[^\n]/g, " "));
    masked = masked.replace(/`[^`\n]*`/g, (m) => m.replace(/[^\n]/g, " "));
    return masked;
}

export function resolveWikiTarget(session: StorageSession, targetRaw: string, fromNote?: any): { note?: any; ambiguous?: any[] } {
    let target = String(targetRaw || "").split("|")[0].split("#")[0].trim();
    if (!target) return {};
    target = target.replace(/\\/g, "/");
    const lower = target.toLowerCase();
    const withoutExt = lower.replace(/\.md$/i, "");
    const basename = withoutExt.split("/").pop() || withoutExt;
    const notes = [...session.raw.notes.values()];
    let matches: RawNote[] = [];
    matches = notes.filter((note) => note.relPath.toLowerCase().replace(/\.md$/i, "") === withoutExt);
    if (!matches.length && fromNote?.relPath) {
        const dir = path.posix.dirname(fromNote.relPath);
        const relative = dir === "." ? withoutExt : normalizeRel(path.posix.normalize(dir + "/" + withoutExt));
        matches = notes.filter((note) => note.relPath.toLowerCase().replace(/\.md$/i, "") === relative.toLowerCase());
    }
    if (!matches.length) matches = notes.filter((note) => note.title.toLowerCase() === withoutExt || note.title.toLowerCase() === basename);
    if (!matches.length) matches = notes.filter((note) => note.aliases.some((alias) => alias.toLowerCase() === lower || alias.toLowerCase() === basename));
    if (matches.length === 1) return { note: matches[0] };
    if (matches.length > 1) return { ambiguous: matches.map((note) => ({ id: note.id, title: note.title, path: note.relPath })) };
    return {};
}

function updateInboundLinks(session: StorageSession, target: { oldTitle: string; oldRelPath: string; newTitle: string; newRelPath: string; id: string }, writeFiles: boolean): { affected: any[]; updated: any[]; ambiguous: any[] } {
    const affected: any[] = [];
    const updated: any[] = [];
    const ambiguous: any[] = [];
    const oldTitle = target.oldTitle.toLowerCase();
    const oldRelNoExt = target.oldRelPath.toLowerCase().replace(/\.md$/i, "");
    const oldBase = path.posix.basename(oldRelNoExt);
    for (const note of session.raw.notes.values()) {
        if (note.id === target.id) continue;
        const masked = maskCodeBlocks(note.body);
        const wiki = /\[\[([^\]\n]+)\]\]/g;
        let match: RegExpExecArray | null;
        const edits: { start: number; end: number; text: string }[] = [];
        while ((match = wiki.exec(masked))) {
            const inner = match[1];
            const [linkPart, ...rest] = inner.split("|");
            const [targetPart, ...anchorParts] = linkPart.split("#");
            const rawTarget = targetPart.trim();
            if (!rawTarget) continue;
            const rawLower = rawTarget.replace(/\\/g, "/").toLowerCase();
            const rawNoExt = rawLower.replace(/\.md$/i, "");
            const isOld = rawLower === oldTitle || rawNoExt === oldRelNoExt || rawNoExt === oldBase;
            if (!isOld) continue;
            const resolution = resolveWikiTarget(session, rawTarget, note);
            if (!resolution.note || resolution.note.id !== target.id) continue;
            if (rawLower === oldTitle || rawNoExt === oldBase) {
                const candidates = [...session.raw.notes.values()].filter((candidate) => candidate.id !== target.id && (candidate.title.toLowerCase() === oldTitle || candidate.title.toLowerCase() === oldBase));
                if (candidates.length) {
                    ambiguous.push({ fromId: note.id, fromPath: note.relPath, target: rawTarget, candidates: candidates.map((c) => c.id) });
                    continue;
                }
            }
            affected.push({ fromId: note.id, fromPath: note.relPath, target: rawTarget, count: 1 });
            const prefix = rawTarget.includes("/") ? target.newRelPath.replace(/\.md$/i, "") : target.newTitle;
            const replacement = "[[" + prefix + (anchorParts.length ? "#" + anchorParts.join("#") : "") + (rest.length ? "|" + rest.join("|") : "") + "]]";
            edits.push({ start: match.index, end: match.index + match[0].length, text: replacement });
        }
        if (edits.length && writeFiles) {
            let rebuilt = note.body;
            for (let i = edits.length - 1; i >= 0; i--) {
                rebuilt = rebuilt.slice(0, edits[i].start) + edits[i].text + rebuilt.slice(edits[i].end);
            }
            const newRaw = note.rawHeader ? note.rawHeader + rebuilt : rebuilt;
            writeNoteBytes(newRaw, note.bom, safeResolve(session.paths.vaultPath, note.relPath));
            const refreshed = rebuildNoteFromContent(session, note.id, note.relPath, newRaw, { bom: note.bom, previous: note, identity: session.raw.identities.notes[note.id] });
            refreshed.title = note.title;
            refreshed.updatedAt = Math.max(note.updatedAt + 1, Date.now(), refreshed.updatedAt);
            session.raw.notes.set(note.id, refreshed);
            session.raw.identities.notes[note.id] = { ...(session.raw.identities.notes[note.id] || { path: note.relPath, hash: refreshed.hash }), path: note.relPath, hash: refreshed.hash, title: refreshed.title, updatedAt: refreshed.updatedAt };
            updated.push({ id: note.id, path: note.relPath, count: edits.length });
        }
    }
    return { affected, updated, ambiguous };
}

export async function noteSave(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => noteSaveLocked(params));
}

function noteSaveLocked(params: any): any {
    const session = sessionFor(params);
    ensureWritable(session);
    const wantedId = params.id || params.noteId ? String(params.id || params.noteId) : null;
    const existing = wantedId ? resolveNoteId(session, wantedId) : null;
    if (!existing && wantedId && params.create !== true) throw new StorageError("NOT_FOUND", "Unknown note: " + wantedId);
    if (existing) {
        const currentHash = existing.hash;
        const makeCurrent = () => ({ id: existing.id, noteId: existing.id, title: existing.title, body: existing.body, contentHash: existing.hash, updatedAt: existing.updatedAt, path: existing.relPath });
        if ((params.baseHash && params.baseHash !== currentHash) || (params.expectedHash && params.expectedHash !== currentHash)) {
            throw new StorageError("VERSION_CONFLICT", "Note changed on disk. Read it again before updating.", { noteId: existing.id, current: makeCurrent() });
        }
        if (params.expectedUpdatedAt !== undefined && Number(params.expectedUpdatedAt) !== Number(existing.updatedAt)) {
            throw new StorageError("VERSION_CONFLICT", "Note changed on disk. Read it again before updating.", { noteId: existing.id, current: makeCurrent() });
        }
    }
    let projectId: string | null = existing ? existing.projectId : validateProjectId(session, params.projectId);
    if (params.projectId !== undefined) projectId = validateProjectId(session, params.projectId);
    const folderId = params.folderId !== undefined ? (params.folderId ? normalizeRel(params.folderId) : null) : (existing ? existing.folderId : null);
    const rawTitle = params.title !== undefined ? String(params.title).trim() : (existing ? existing.title : "Untitled");
    if (params.title !== undefined && !rawTitle) throw new StorageError("INVALID_TITLE", "Title is required.");
    if (!existing) {
        const id = wantedId && isSafeId(String(wantedId)) ? String(wantedId) : randomId();
        if (session.raw.notes.has(id)) throw new StorageError("DUPLICATE_ID", "Note ID already exists: " + id);
        if (folderId) safeResolve(session.paths.vaultPath, folderId);
        const targetAbs = newNotePath(session, rawTitle, projectId, folderId);
        const targetRel = relativeVaultPath(session, targetAbs);
        const title = path.basename(targetAbs).replace(/\.md$/i, "");
        const body = params.body !== undefined ? String(params.body) : "";
        const fmInput = parseFrontmatter(body);
        let content: string;
        let eol: "\n" | "\r\n" = "\n";
        if (fmInput.hasFrontmatter) {
            content = fmInput.runeId ? body : addRuneIdToContent(body, id, eolOf(body));
            eol = eolOf(content);
        } else if (fmInput.yamlError) {
            content = body;
            eol = eolOf(content);
        } else {
            eol = eolOf(body) === "\r\n" ? "\r\n" : "\n";
            content = "---" + eol + 'rune_id: "' + id + '"' + eol + "---" + eol + body;
        }
        const abs = safeResolve(session.paths.vaultPath, targetRel);
        const written = writeNoteBytes(content, false, abs);
        const fm = parseFrontmatter(content);
        const projectIdNow = projectForPath(session.raw.projectsData, targetRel);
        const now = Date.now();
        const sourceIds = Array.isArray(params.sourceIds) ? [...new Set(params.sourceIds.map(String))] : [];
        for (const sid of sourceIds) {
            if (!(session.raw.sourcesData.sources || []).some((source: any) => source.id === sid)) throw new StorageError("UNKNOWN_SOURCE", "Unknown source: " + sid);
        }
        const note: RawNote = {
            id, title, relPath: targetRel, raw: content, rawHeader: fm.rawHeader, body: fm.content,
            props: fm.props, aliases: fm.aliases, tags: fm.tags, hash: written.hash, eol, bom: false,
            mtimeMs: written.mtimeMs, birthtimeMs: written.birthtimeMs, updatedAt: now, size: Buffer.byteLength(content, "utf8"),
            yamlError: fm.yamlError, projectId: projectIdNow, folderId: noteFolderIdForRel(targetRel), sourceIds,
        };
        session.raw.notes.set(id, note);
        if (sourceIds.length) {
            session.raw.sourcesData.links = { ...(session.raw.sourcesData.links || {}), [id]: sourceIds };
            try { writeJsonAtomic(path.join(session.paths.vaultPath, ".rune-vault", "sources.json"), session.raw.sourcesData); } catch {}
        }
        session.raw.identities.notes[id] = { path: targetRel, hash: written.hash, title, updatedAt: now };
        session.raw.identities.paths[targetRel] = id;
        persistIdentities(session, session.raw.identities);
        const data = issueSessionDelta(session);
        const record = data.notes.find((n: any) => n.id === id);
        return {
            note_id: id, id, title, body: fm.content, projectId: note.projectId,
            project: publicProject(note.projectId, session.raw.projectsData, session.projectBindings),
            folder_id: note.folderId, updated_at: now, updatedAt: now, content_hash: written.hash, hash: written.hash,
            path: targetRel, created: true, affectedLinks: [], record,
        };
    }
    const id = existing.id;
    const oldTitle = existing.title;
    let newTitle = oldTitle;
    const targetAbs = safeResolve(session.paths.vaultPath, existing.relPath);
    let desiredDir = path.dirname(targetAbs);
    const newProjectId = params.projectId !== undefined ? projectId : existing.projectId;
    if (params.projectId !== undefined || params.folderId !== undefined) {
        desiredDir = noteDirectoryFor(session, newProjectId, folderId, rawTitle, existing.relPath);
    }
    if (params.title !== undefined) newTitle = sanitizeFileTitle(rawTitle);
    const currentBaseNoExt = path.basename(existing.relPath, path.extname(existing.relPath));
    let desiredAbs = path.join(desiredDir, newTitle + ".md");
    let renamed = false;
    if (!samePath(desiredAbs, targetAbs)) {
        desiredAbs = uniquePathInDir(session, path.dirname(desiredAbs), newTitle, ".md", targetAbs);
        newTitle = path.basename(desiredAbs).replace(/\.md$/i, "");
        renamed = true;
    }
    const moving = !samePath(desiredAbs, targetAbs);
    const newProjectForPath = projectForPath(session.raw.projectsData, relativeVaultPath(session, desiredAbs));
    const linkedTask = [...session.raw.tasks.values()].find((task) => task.card.noteId === id);
    if (linkedTask && (newProjectId ?? null) !== (existing.projectId ?? null)) {
        if (params.moveTask !== true && params.unlinkTask !== true) {
            throw new StorageError("PAIR_SCOPE_CONFLICT", "Linked task is in another project scope. Choose movePair or unlink first.", { taskId: linkedTask.card.id, noteId: id, fromProjectId: existing.projectId, toProjectId: newProjectId });
        }
    }
    if (params.projectId !== undefined && newProjectId && newProjectForPath !== newProjectId) {
        const dirAbs = noteDirectoryFor(session, newProjectId, null, rawTitle, existing.relPath);
        desiredAbs = uniquePathInDir(session, dirAbs, newTitle, ".md", moving ? undefined : targetAbs);
        newTitle = path.basename(desiredAbs).replace(/\.md$/i, "");
    }
    let fullContent = existing.raw;
    if (params.body !== undefined) {
        let nextBody = String(params.body);
        if (existing.eol === "\r\n" && !nextBody.includes("\r\n")) nextBody = nextBody.replace(/\n/g, "\r\n");
        if (existing.rawHeader && !existing.yamlError) fullContent = existing.rawHeader + nextBody;
        else fullContent = nextBody;
    }
    const oldRel = existing.relPath;
    const newRel = relativeVaultPath(session, desiredAbs);
    if (moving) {
        fs.mkdirSync(path.dirname(desiredAbs), { recursive: true });
        atomicWriteFile(desiredAbs, Buffer.concat([existing.bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(fullContent, "utf8")]));
        try { fs.unlinkSync(targetAbs); } catch {}
    } else {
        writeNoteBytes(fullContent, existing.bom, desiredAbs);
    }
    let linkResult = { affected: [] as any[], updated: [] as any[], ambiguous: [] as any[] };
    if (moving && params.updateLinks !== false) {
        linkResult = updateInboundLinks(session, { oldTitle: oldTitle, oldRelPath: oldRel, newTitle, newRelPath: newRel, id }, true);
    }
    const now = Math.max(Date.now(), existing.updatedAt + 1);
    const note = rebuildNoteFromContent(session, id, newRel, fullContent, { bom: existing.bom, previous: { ...existing, relPath: newRel, title: newTitle }, identity: session.raw.identities.notes[id] });
    note.title = newTitle;
    note.relPath = newRel;
    note.updatedAt = now;
    note.projectId = projectForPath(session.raw.projectsData, newRel);
    note.folderId = noteFolderIdForRel(newRel);
    if (params.sourceIds !== undefined) {
        if (!Array.isArray(params.sourceIds)) throw new StorageError("INVALID_SOURCES", "sourceIds must be an array.");
        const ids = [...new Set(params.sourceIds.map(String))];
        for (const sid of ids) {
            if (!(session.raw.sourcesData.sources || []).some((source: any) => source.id === sid)) throw new StorageError("UNKNOWN_SOURCE", "Unknown source: " + sid);
        }
        note.sourceIds = ids;
        session.raw.sourcesData.links = { ...(session.raw.sourcesData.links || {}), [id]: ids };
        try { writeJsonAtomic(path.join(session.paths.vaultPath, ".rune-vault", "sources.json"), session.raw.sourcesData); } catch {}
    }
    session.raw.notes.set(id, note);
    const oldIdentity = session.raw.identities.notes[id];
    session.raw.identities.notes[id] = {
        ...(oldIdentity || {}), path: newRel, hash: note.hash, title: newTitle, updatedAt: now,
        ...(oldRel !== newRel ? { previousPaths: [...new Set([...(oldIdentity?.previousPaths || []), oldRel])] } : {}),
    };
    if (oldRel !== newRel) delete session.raw.identities.paths[oldRel];
    session.raw.identities.paths[newRel] = id;
    persistIdentities(session, session.raw.identities);
    if (linkedTask && (note.projectId ?? null) !== (linkedTask.card.projectId ?? null)) {
        if (params.unlinkTask === true) {
            linkedTask.card = { ...linkedTask.card, noteId: null, updatedAt: Date.now() };
            const taskFile = safeResolve(session.paths.tasksPath, path.join("tasks", linkedTask.card.id + ".json"));
            writeJsonAtomic(taskFile, linkedTask.card);
            linkedTask.hash = sha256(fs.readFileSync(taskFile));
            linkedTask.updatedAt = linkedTask.card.updatedAt;
            session.raw.tasks.set(linkedTask.card.id, linkedTask);
        } else if (params.moveTask === true) {
            linkedTask.card = { ...linkedTask.card, projectId: note.projectId, updatedAt: Date.now() };
            const taskFile = safeResolve(session.paths.tasksPath, path.join("tasks", linkedTask.card.id + ".json"));
            writeJsonAtomic(taskFile, linkedTask.card);
            linkedTask.hash = sha256(fs.readFileSync(taskFile));
            linkedTask.updatedAt = linkedTask.card.updatedAt;
            session.raw.tasks.set(linkedTask.card.id, linkedTask);
        }
    }
    const data = issueSessionDelta(session);
    const record = data.notes.find((n: any) => n.id === id);
    return {
        note_id: id, id, title: newTitle, body: record?.body ?? note.body, projectId: note.projectId,
        project: publicProject(note.projectId, session.raw.projectsData, session.projectBindings),
        folder_id: note.folderId, updated_at: now, updatedAt: now, content_hash: note.hash, hash: note.hash,
        path: newRel, renamed, previousPath: oldRel, updatedLinks: linkResult.updated, affectedLinks: linkResult.affected,
        ambiguousLinks: linkResult.ambiguous, created: false, record,
    };
}

export async function noteMove(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        const existing = resolveNoteId(session, params.id || params.noteId);
        if (!existing) throw new StorageError("NOT_FOUND", "Unknown note: " + (params.id || params.noteId));
        const id = existing.id;
        const newTitleRaw = params.title !== undefined ? String(params.title).trim() : existing.title;
        if (!newTitleRaw) throw new StorageError("INVALID_TITLE", "Title is required.");
        const newTitle = sanitizeFileTitle(newTitleRaw);
        const projectId = params.projectId !== undefined ? validateProjectId(session, params.projectId) : existing.projectId;
        const folderId = params.folderId !== undefined ? (params.folderId ? normalizeRel(params.folderId) : null) : existing.folderId;
        const currentAbs = safeResolve(session.paths.vaultPath, existing.relPath);
        let dirAbs = params.projectId !== undefined || params.folderId !== undefined
            ? noteDirectoryFor(session, projectId, folderId, newTitleRaw, existing.relPath)
            : path.dirname(currentAbs);
        if (params.projectId !== undefined && !folderId) {
            const project = projectById(session, projectId);
            dirAbs = project ? safeResolve(session.paths.vaultPath, project.root) : safeResolve(session.paths.vaultPath, "Global");
        }
        let targetAbs = path.join(dirAbs, newTitle + ".md");
        const moving = !samePath(targetAbs, currentAbs);
        if (moving) targetAbs = uniquePathInDir(session, dirAbs, newTitle, ".md", currentAbs);
        const actualTitle = path.basename(targetAbs).replace(/\.md$/i, "");
        const newRel = relativeVaultPath(session, targetAbs);
        const newProjectId = projectForPath(session.raw.projectsData, newRel);
        const linkedTask = [...session.raw.tasks.values()].find((task) => task.card.noteId === id);
        const preview = moving ? updateInboundLinks(session, { oldTitle: existing.title, oldRelPath: existing.relPath, newTitle: actualTitle, newRelPath: newRel, id }, false) : { affected: [], ambiguous: [] };
        if (params.dryRun === true) {
            return {
                dryRun: true, noteId: id, id, title: actualTitle, previousPath: existing.relPath, path: newRel,
                targetPath: newRel, conflicts: moving && fs.existsSync(targetAbs) && !samePath(targetAbs, currentAbs) ? [newRel] : [],
                affectedLinks: preview.affected, ambiguousLinks: preview.ambiguous,
                requiresConfirmation: preview.affected.length > 0,
                linkedTaskId: linkedTask ? linkedTask.card.id : null,
                pairScopeChange: !!linkedTask && (newProjectId ?? null) !== (linkedTask.card.projectId ?? null),
            };
        }
        if (linkedTask && (newProjectId ?? null) !== (linkedTask.card.projectId ?? null)) {
            if (params.moveTask !== true && params.unlinkTask !== true) {
                throw new StorageError("PAIR_SCOPE_CONFLICT", "Linked task is in another project scope. Choose movePair or unlink first.", { taskId: linkedTask.card.id, noteId: id, fromProjectId: linkedTask.card.projectId ?? null, toProjectId: newProjectId });
            }
        }
        if (!moving) {
            return { moved: false, note_id: id, id, title: actualTitle, path: existing.relPath, previousPath: existing.relPath, affectedLinks: [], updatedLinks: [] };
        }
        fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
        atomicWriteFile(targetAbs, fs.readFileSync(currentAbs));
        try { fs.unlinkSync(currentAbs); } catch {}
        let linkResult = { affected: preview.affected || [], updated: [] as any[], ambiguous: preview.ambiguous || [] };
        if (params.updateLinks !== false) {
            linkResult = updateInboundLinks(session, { oldTitle: existing.title, oldRelPath: existing.relPath, newTitle: actualTitle, newRelPath: newRel, id }, true);
        }
        const updatedNote = rebuildNoteFromContent(session, id, newRel, existing.raw, { bom: existing.bom, previous: existing, identity: session.raw.identities.notes[id] });
        updatedNote.title = actualTitle;
        updatedNote.updatedAt = Math.max(Date.now(), existing.updatedAt + 1);
        updatedNote.projectId = newProjectId;
        updatedNote.folderId = noteFolderIdForRel(newRel);
        updatedNote.sourceIds = existing.sourceIds.slice();
        session.raw.notes.set(id, updatedNote);
        const oldRel = existing.relPath;
        const oldIdentity = session.raw.identities.notes[id];
        session.raw.identities.notes[id] = { ...(oldIdentity || {}), path: newRel, hash: updatedNote.hash, title: actualTitle, updatedAt: updatedNote.updatedAt, previousPaths: [...new Set([...(oldIdentity?.previousPaths || []), oldRel])] };
        delete session.raw.identities.paths[oldRel];
        session.raw.identities.paths[newRel] = id;
        persistIdentities(session, session.raw.identities);
        if (linkedTask) {
            const taskFile = safeResolve(session.paths.tasksPath, path.join("tasks", linkedTask.card.id + ".json"));
            if (params.moveTask === true) {
                linkedTask.card = { ...linkedTask.card, projectId: newProjectId, updatedAt: Date.now() };
                writeJsonAtomic(taskFile, linkedTask.card);
                linkedTask.hash = sha256(fs.readFileSync(taskFile));
                linkedTask.updatedAt = linkedTask.card.updatedAt;
                session.raw.tasks.set(linkedTask.card.id, linkedTask);
            } else if (params.unlinkTask === true) {
                linkedTask.card = { ...linkedTask.card, noteId: null, updatedAt: Date.now() };
                writeJsonAtomic(taskFile, linkedTask.card);
                linkedTask.hash = sha256(fs.readFileSync(taskFile));
                linkedTask.updatedAt = linkedTask.card.updatedAt;
                session.raw.tasks.set(linkedTask.card.id, linkedTask);
            }
        }
        const data = issueSessionDelta(session);
        return {
            moved: true, note_id: id, id, title: actualTitle, previousPath: oldRel, path: newRel,
            affectedLinks: linkResult.affected, updatedLinks: linkResult.updated, ambiguousLinks: linkResult.ambiguous,
            taskMoved: !!linkedTask && params.moveTask === true, record: data.notes.find((n: any) => n.id === id),
        };
    });
}

export async function taskSave(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        if (session.tasksUnavailable) throw new StorageError("TASKS_UNAVAILABLE", "Tasks folder is unavailable; changes are blocked.");
        const source = params.task && typeof params.task === "object" ? { ...params.task } : { ...params };
        const wantedId = source.id || source.taskId || params.taskId || null;
        const existing = wantedId ? resolveTaskId(session, wantedId) : null;
        if (!existing && wantedId && params.create === false) throw new StorageError("NOT_FOUND", "Unknown task: " + wantedId);
        if (existing) {
            const cardFile = path.join(session.paths.tasksPath, "tasks", existing.card.id + ".json");
            const currentHash = fs.existsSync(cardFile) ? sha256(fs.readFileSync(cardFile)) : existing.hash;
            if (params.baseHash && params.baseHash !== currentHash) {
                throw new StorageError("VERSION_CONFLICT", "Task changed on disk. Read it again before updating.", { taskId: existing.card.id, current: { ...existing.card, hash: currentHash } });
            }
            if (params.expectedUpdatedAt !== undefined && Number(params.expectedUpdatedAt) !== Number(existing.updatedAt || existing.card.updatedAt)) {
                throw new StorageError("VERSION_CONFLICT", "Task changed on disk. Read it again before updating.", { taskId: existing.card.id, current: { ...existing.card, hash: currentHash } });
            }
        }
        const candidateId = existing ? existing.card.id : (wantedId ? String(wantedId) : randomId());
        if (!isSafeId(candidateId)) throw new StorageError("INVALID_ID", "Unsafe task id: " + candidateId);
        if (!existing && session.raw.broken.some((item: any) => item.path === "tasks/" + candidateId + ".json") && params.repair !== true) {
            throw new StorageError("CORRUPT_CARD", "Task card file is damaged; repair explicitly: " + candidateId, { path: "tasks/" + candidateId + ".json" });
        }
        const columns = session.raw.boardData.columns || defaultColumns();
        const oldCard = existing ? existing.card : null;
        const projectId = source.projectId !== undefined ? validateProjectId(session, source.projectId)
            : (oldCard ? (oldCard.projectId ?? null) : validateProjectId(session, params.projectId));
        if (source.status !== undefined && !columns.some((c: any) => c.id === source.status)) throw new StorageError("UNKNOWN_COLUMN", "Unknown column: " + source.status);
        const status = source.status !== undefined ? String(source.status) : (oldCard?.status && columns.some((c: any) => c.id === oldCard.status) ? oldCard.status : columns[0].id);
        let noteId: string | null = source.noteId !== undefined ? (source.noteId || null) : (oldCard?.noteId ?? null);
        if (noteId !== null) {
            const note = resolveNoteId(session, noteId);
            if (!note) throw new StorageError("UNKNOWN_NOTE", "Unknown linked note: " + noteId);
            noteId = note.id;
            if ((note.projectId ?? null) !== (projectId ?? null) && params.allowCrossScope !== true) {
                throw new StorageError("CROSS_SCOPE", "Task and note belong to different project scopes.", { taskId: candidateId, noteId: note.id, taskProjectId: projectId, noteProjectId: note.projectId ?? null });
            }
            const other = [...session.raw.tasks.values()].find((task) => task.card.id !== oldCard?.id && task.card.noteId === note.id);
            if (other) throw new StorageError("NOTE_ALREADY_LINKED", "Note is already linked to another task.", { noteId: note.id, existingTaskId: other.card.id });
        }
        let order = source.order !== undefined ? Number(source.order) : null;
        if (order === null || !Number.isFinite(order)) {
            if (oldCard && source.status === undefined) order = oldCard.order || 0;
            else {
                const lanes = [...session.raw.tasks.values()].filter((task) => task.card.id !== candidateId && (task.card.projectId ?? null) === projectId && task.card.status === status);
                order = Math.max(0, ...lanes.map((task) => Number(task.card.order) || 0)) + 1;
            }
        }
        const fields: Record<string, any> = {};
        if (oldCard?.fields) Object.assign(fields, oldCard.fields);
        if (source.fields !== undefined) {
            if (!source.fields || typeof source.fields !== "object" || Array.isArray(source.fields)) throw new StorageError("INVALID_FIELDS", "fields must be an object.");
            for (const [key, value] of Object.entries(source.fields)) {
                if (value === null || value === undefined || value === "") delete fields[key];
                else fields[key] = value;
            }
        }
        const now = Math.max(Date.now(), oldCard?.updatedAt ? oldCard.updatedAt + 1 : 0);
        const title = source.title !== undefined ? String(source.title || "").trim() || "Untitled task" : (oldCard?.title || "Untitled task");
        const description = source.description !== undefined ? String(source.description) : (oldCard?.description ?? "");
        const card: any = {
            ...(oldCard || {}), version: 1, id: candidateId, title, projectId: projectId ?? null,
            noteId: noteId ?? null, status, order, fields, createdAt: oldCard?.createdAt || Number(source.createdAt) || now,
            updatedAt: source.updatedAt !== undefined ? Number(source.updatedAt) : now,
        };
        if (description || oldCard?.description !== undefined) card.description = description; else delete card.description;
        const tasksDir = path.join(session.paths.tasksPath, "tasks");
        fs.mkdirSync(tasksDir, { recursive: true });
        const cardFile = safeResolve(session.paths.tasksPath, path.join("tasks", candidateId + ".json"));
        writeJsonAtomic(cardFile, card);
        const bytes = fs.readFileSync(cardFile);
        const stat = fs.statSync(cardFile);
        const hash = sha256(bytes);
        const rawTask: RawTask = { card, path: "tasks/" + candidateId + ".json", hash, mtimeMs: stat.mtimeMs, updatedAt: Math.max(card.updatedAt, Math.round(stat.mtimeMs)) };
        session.raw.tasks.set(candidateId, rawTask);
        const data = issueSessionDelta(session);
        return {
            task_id: candidateId, id: candidateId, note_id: card.noteId, title: card.title, projectId: card.projectId,
            project: publicProject(card.projectId, session.raw.projectsData, session.projectBindings),
            status: card.status, order: card.order, fields: card.fields, description: card.description,
            createdAt: card.createdAt, updated_at: card.updatedAt, updatedAt: card.updatedAt,
            content_hash: hash, hash, path: rawTask.path, created: !oldCard,
            record: data.notes.find((n: any) => n.id === candidateId || n.taskId === candidateId),
        };
    });
}

export async function taskLink(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        if (session.tasksUnavailable) throw new StorageError("TASKS_UNAVAILABLE", "Tasks folder is unavailable; changes are blocked.");
        const taskIdRaw = params.taskId || params.id;
        const unlink = params.unlink === true || params.noteId === null;
        let task = taskIdRaw ? resolveTaskId(session, taskIdRaw) : null;
        if (unlink) {
            if (!task) throw new StorageError("NOT_FOUND", "Unknown task: " + taskIdRaw);
            const previousNote = task.card.noteId || null;
            task.card = { ...task.card, noteId: null, updatedAt: Math.max(Date.now(), task.card.updatedAt + 1) };
            const cardFile = safeResolve(session.paths.tasksPath, path.join("tasks", task.card.id + ".json"));
            writeJsonAtomic(cardFile, task.card);
            task.hash = sha256(fs.readFileSync(cardFile));
            task.updatedAt = task.card.updatedAt;
            session.raw.tasks.set(task.card.id, task);
            const data = issueSessionDelta(session);
            return { task_id: task.card.id, id: task.card.id, note_id: null, previousNoteId: previousNote, record: data.notes.find((n: any) => n.id === task!.card.id || n.taskId === task!.card.id) };
        }
        if (params.createNote === true) {
            if (!task) throw new StorageError("NOT_FOUND", "Unknown task: " + taskIdRaw);
            if (task.card.noteId) {
                const linked = resolveNoteId(session, task.card.noteId);
                if (linked) {
                    const data = getData(session);
                    return { task_id: task.card.id, note_id: linked.id, note: data.notes.find((n: any) => n.id === linked.id), existing: true, record: data.notes.find((n: any) => n.id === linked.id) };
                }
            }
            const created = noteSaveLocked({
                vaultId: params.vaultId, create: true, title: params.title || task.card.title || "Untitled",
                body: params.body !== undefined ? params.body : "", projectId: task.card.projectId ?? null, folderId: null, updateLinks: false,
            });
            task = session.raw.tasks.get(task.card.id)!;
            task.card = { ...task.card, noteId: created.note_id, updatedAt: Math.max(Date.now(), task.card.updatedAt + 1) };
            const cardFile = safeResolve(session.paths.tasksPath, path.join("tasks", task.card.id + ".json"));
            writeJsonAtomic(cardFile, task.card);
            task.hash = sha256(fs.readFileSync(cardFile));
            task.updatedAt = task.card.updatedAt;
            session.raw.tasks.set(task.card.id, task);
            const data = issueSessionDelta(session);
            return { task_id: task.card.id, note_id: created.note_id, note: data.notes.find((n: any) => n.id === created.note_id), record: data.notes.find((n: any) => n.id === created.note_id), createdNote: true };
        }
        if (!task) throw new StorageError("NOT_FOUND", "Unknown task: " + taskIdRaw);
        const noteIdRaw = params.noteId || params.linkNoteId;
        if (!noteIdRaw) throw new StorageError("NOTE_REQUIRED", "noteId is required to link a task.");
        const note = resolveNoteId(session, noteIdRaw);
        if (!note) throw new StorageError("UNKNOWN_NOTE", "Unknown note: " + noteIdRaw);
        if ((task.card.projectId ?? null) !== (note.projectId ?? null) && params.allowCrossScope !== true && params.movePair !== true) {
            throw new StorageError("CROSS_SCOPE", "Task and note belong to different project scopes.", { taskId: task.card.id, noteId: note.id, taskProjectId: task.card.projectId ?? null, noteProjectId: note.projectId ?? null });
        }
        if (task.card.noteId === note.id) {
            const data = getData(session);
            return { task_id: task.card.id, note_id: note.id, existing: true, record: data.notes.find((n: any) => n.id === note.id) };
        }
        if (task.card.noteId && task.card.noteId !== note.id) {
            throw new StorageError("TASK_ALREADY_LINKED", "Task already has a linked note.", { taskId: task.card.id, currentNoteId: task.card.noteId, noteId: note.id });
        }
        const existingTask = [...session.raw.tasks.values()].find((item) => item.card.id !== task!.card.id && item.card.noteId === note.id);
        if (existingTask) {
            const data = getData(session);
            return { task_id: existingTask.card.id, note_id: note.id, existing: true, duplicatePrevented: true, record: data.notes.find((n: any) => n.id === note.id) };
        }
        const projectUpdate = params.movePair === true && task.card.projectId !== note.projectId ? { projectId: note.projectId } : {};
        task.card = { ...task.card, ...projectUpdate, noteId: note.id, updatedAt: Math.max(Date.now(), task.card.updatedAt + 1) };
        const cardFile = safeResolve(session.paths.tasksPath, path.join("tasks", task.card.id + ".json"));
        writeJsonAtomic(cardFile, task.card);
        task.hash = sha256(fs.readFileSync(cardFile));
        task.updatedAt = task.card.updatedAt;
        session.raw.tasks.set(task.card.id, task);
        const data = issueSessionDelta(session);
        return { task_id: task.card.id, note_id: note.id, existing: false, record: data.notes.find((n: any) => n.id === note.id) };
    });
}

export async function storageTrash(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        const kind = params.kind;
        const id = params.id || params.noteId || params.taskId;
        if (!id) throw new StorageError("ID_REQUIRED", "id is required.");
        if (session.tasksUnavailable && (kind === "task" || !!resolveTaskId(session, String(id)))) {
            throw new StorageError("TASKS_UNAVAILABLE", "Tasks folder is unavailable; card changes are blocked.");
        }
        const trashDir = path.join(session.paths.vaultPath, ".rune-vault", "trash");
        fs.mkdirSync(trashDir, { recursive: true });
        const manifestFile = path.join(session.paths.vaultPath, ".rune-vault", "trash.json");
        const manifestParsed = readJsonFile(manifestFile);
        const manifest = manifestParsed.ok && manifestParsed.data ? manifestParsed.data : { version: 1, items: [] };
        if (!Array.isArray(manifest.items)) manifest.items = [];
        const now = Date.now();
        const trashId = "t" + now + "-" + crypto.randomBytes(3).toString("hex");
        const note = resolveNoteId(session, String(id));
        const task = resolveTaskId(session, String(id));
        const doNote = kind === "note" || (kind === undefined && !!note && !task);
        const doTask = !doNote && (kind === "task" || !!task);
        if (doNote && note) {
            const abs = safeResolve(session.paths.vaultPath, note.relPath);
            const trashPath = path.join(trashDir, trashId + "-" + path.basename(note.relPath));
            const bytes = fs.readFileSync(abs);
            atomicWriteFile(trashPath, bytes);
            try { fs.unlinkSync(abs); } catch {}
            const linked = [...session.raw.tasks.values()].filter((item) => item.card.noteId === note.id);
            const unlinked: string[] = [];
            for (const item of linked) {
                item.card = { ...item.card, noteId: null, updatedAt: Math.max(Date.now(), item.card.updatedAt + 1) };
                const cardFile = safeResolve(session.paths.tasksPath, path.join("tasks", item.card.id + ".json"));
                try {
                    writeJsonAtomic(cardFile, item.card);
                    item.hash = sha256(fs.readFileSync(cardFile));
                    item.updatedAt = item.card.updatedAt;
                    session.raw.tasks.set(item.card.id, item);
                    unlinked.push(item.card.id);
                } catch {}
            }
            session.raw.notes.delete(note.id);
            session.raw.identities.notes[note.id] = { ...(session.raw.identities.notes[note.id] || { path: note.relPath, hash: note.hash }), missing: true, deletedAt: now };
            delete session.raw.identities.paths[note.relPath];
            persistIdentities(session, session.raw.identities);
            manifest.items.push({ trashId, kind: "note", originalPath: note.relPath, noteId: note.id, taskId: linked[0]?.card.id || null, deletedAt: now, hash: sha256(bytes) });
            writeJsonAtomic(manifestFile, manifest);
            const data = issueSessionDelta(session);
            return { trashed: true, kind: "note", trash_id: trashId, note_id: note.id, unlinked_task_ids: unlinked, record: data.notes.find((n: any) => n.id === note.id) };
        }
        if (doTask && task) {
            const abs = path.join(session.paths.tasksPath, "tasks", task.card.id + ".json");
            const trashPath = path.join(trashDir, trashId + "-task-" + task.card.id + ".json");
            const bytes = fs.readFileSync(abs);
            atomicWriteFile(trashPath, bytes);
            try { fs.unlinkSync(abs); } catch {}
            session.raw.tasks.delete(task.card.id);
            manifest.items.push({ trashId, kind: "task", originalPath: "tasks/" + task.card.id + ".json", noteId: task.card.noteId || null, taskId: task.card.id, deletedAt: now, hash: sha256(bytes) });
            writeJsonAtomic(manifestFile, manifest);
            const data = issueSessionDelta(session);
            return { trashed: true, kind: "task", trash_id: trashId, task_id: task.card.id, note_id: task.card.noteId || null, note_kept: true, record: data.notes.find((n: any) => n.id === task!.card.id || n.taskId === task!.card.id) };
        }
        throw new StorageError("NOT_FOUND", "Unknown item for trash: " + id);
    });
}

export async function storageRestore(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        const manifestFile = path.join(session.paths.vaultPath, ".rune-vault", "trash.json");
        const parsed = readJsonFile(manifestFile);
        if (!parsed.ok || !parsed.data || !Array.isArray(parsed.data.items)) throw new StorageError("NO_TRASH", "Trash manifest is missing or damaged.");
        const trashId = String(params.trashId || params.trash_id || "");
        const item = parsed.data.items.find((entry: any) => entry.trashId === trashId);
        if (!item) throw new StorageError("NOT_FOUND", "Unknown trash item: " + trashId);
        const trashDir = path.join(session.paths.vaultPath, ".rune-vault", "trash");
        const trashedName = item.kind === "task" ? trashId + "-task-" + item.taskId + ".json" : trashId + "-" + path.basename(item.originalPath);
        const trashPath = path.join(trashDir, trashedName);
        if (!fs.existsSync(trashPath)) throw new StorageError("TRASH_FILE_MISSING", "Trash file is missing: " + trashPath);
        if (item.kind === "note") {
            const targetAbs = safeResolve(session.paths.vaultPath, item.originalPath);
            if (fs.existsSync(targetAbs)) throw new StorageError("TARGET_EXISTS", "Cannot restore, file exists: " + item.originalPath);
            atomicWriteFile(targetAbs, fs.readFileSync(trashPath));
            try { fs.unlinkSync(trashPath); } catch {}
            rescanSession(session);
            return { restored: true, kind: "note", note_id: item.noteId, path: item.originalPath };
        }
        if (item.kind === "task") {
            const targetAbs = path.join(session.paths.tasksPath, "tasks", item.taskId + ".json");
            if (fs.existsSync(targetAbs)) throw new StorageError("TARGET_EXISTS", "Cannot restore, task exists: " + item.taskId);
            atomicWriteFile(targetAbs, fs.readFileSync(trashPath));
            try { fs.unlinkSync(trashPath); } catch {}
            rescanSession(session);
            return { restored: true, kind: "task", task_id: item.taskId, note_id: item.noteId || null };
        }
        throw new StorageError("INVALID_TRASH_ITEM", "Unsupported trash item kind.");
    });
}

export async function boardSave(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        if (session.tasksUnavailable) throw new StorageError("TASKS_UNAVAILABLE", "Tasks folder is unavailable; changes are blocked.");
        if (session.boardCorrupt && params.repair !== true) throw new StorageError("CORRUPT_BOARD", "board.json is damaged; repair explicitly.", { path: path.join(session.paths.tasksPath, "board.json") });
        const input = params.board && typeof params.board === "object" ? params.board : params;
        const next: any = { ...(session.raw.boardData || {}) };
        if (input.canvas !== undefined) {
            const { key, revision, items } = input.canvas || {};
            if (typeof key !== "string" || !key.startsWith("scope:") || !Array.isArray(items)) {
                throw new StorageError("INVALID_CANVAS", "Invalid canvas.");
            }
            if ((next.canvases?.[key]?.revision ?? 0) !== revision) {
                throw new StorageError("CANVAS_CHANGED", "Холст уже изменён. Обновите доску и повторите действие.");
            }
            const ids = new Set<string>();
            const point = (p: any) => Number.isFinite(p?.x) && Number.isFinite(p?.y);
            for (const item of items) {
                if (!item || typeof item.id !== "string" || !item.id || ids.has(item.id)
                    || !["sticky", "text", "rect", "circle", "frame", "task", "pen", "arrow"].includes(item.type)
                    || (item.type === "pen" ? !Array.isArray(item.points) || item.points.length < 2 || !item.points.every(point)
                        : item.type !== "arrow" && (!point(item) || !Number.isFinite(item.w) || !Number.isFinite(item.h) || item.w <= 0 || item.h <= 0))) {
                    throw new StorageError("INVALID_CANVAS", "Invalid canvas object.");
                }
                ids.add(item.id);
            }
            next.canvases = { ...next.canvases, [key]: { revision: revision + 1, items } };
        }
        if (input.columns !== undefined) {
            if (!Array.isArray(input.columns) || !input.columns.length) throw new StorageError("INVALID_COLUMNS", "At least one column is required.");
            const ids = new Set<string>();
            for (const column of input.columns) {
                if (!column || typeof column.id !== "string" || !column.id) throw new StorageError("INVALID_COLUMNS", "Column id is required.");
                if (ids.has(column.id)) throw new StorageError("INVALID_COLUMNS", "Duplicate column id: " + column.id);
                ids.add(column.id);
            }
            next.columns = input.columns;
        }
        if (input.fields !== undefined) {
            if (!Array.isArray(input.fields)) throw new StorageError("INVALID_FIELDS", "fields must be an array.");
            const keys = new Set<string>();
            for (const field of input.fields) {
                if (!field || typeof field.key !== "string" || !field.key) throw new StorageError("INVALID_FIELDS", "Field key is required.");
                if (keys.has(field.key)) throw new StorageError("INVALID_FIELDS", "Duplicate field key: " + field.key);
                keys.add(field.key);
            }
            next.fields = input.fields;
        }
        if (input.hidden !== undefined) {
            if (!Array.isArray(input.hidden)) throw new StorageError("INVALID_HIDDEN", "hidden must be an array.");
            next.hidden = input.hidden.map(String);
        }
        next.version = Number(next.version || 1);
        writeJsonAtomic(path.join(session.paths.tasksPath, "board.json"), next);
        session.raw.boardData = next;
        session.boardCorrupt = false;
        const data = issueSessionDelta(session);
        return { board: next, columns: data.columns, fields: data.fields, hidden: data.hidden };
    });
}

export async function sourceSave(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        const input = params.source && typeof params.source === "object" ? { ...params.source } : { ...params };
        const sourcesData = session.raw.sourcesData;
        const list: any[] = Array.isArray(sourcesData.sources) ? sourcesData.sources : [];
        const id = input.id ? String(input.id) : randomId();
        const index = list.findIndex((source) => source.id === id);
        if (input.remove === true) {
            if (index < 0) throw new StorageError("NOT_FOUND", "Unknown source: " + id);
            const removed = list[index];
            sourcesData.sources = list.filter((source) => source.id !== id);
            const links = sourcesData.links || {};
            for (const noteId of Object.keys(links)) {
                if (Array.isArray(links[noteId])) links[noteId] = links[noteId].filter((sid: string) => sid !== id);
            }
            sourcesData.links = links;
            writeJsonAtomic(path.join(session.paths.vaultPath, ".rune-vault", "sources.json"), sourcesData);
            for (const note of session.raw.notes.values()) note.sourceIds = note.sourceIds.filter((sid) => sid !== id);
            const data = issueSessionDelta(session);
            return { source_id: id, removed: true, source: removed, sources: data.sources };
        }
        const old = index >= 0 ? list[index] : null;
        const value = input.value !== undefined ? String(input.value).trim() : old?.value;
        if (!value) throw new StorageError("INVALID_SOURCE", "Source value is required.");
        const kind = input.kind === "url" || input.kind === "path" ? input.kind : old?.kind || (/^https?:\/\//i.test(value) ? "url" : "path");
        const projectId = input.projectId !== undefined ? validateProjectId(session, input.projectId)
            : (input.project !== undefined ? (input.project ? String(input.project) : null) : (old?.projectId ?? null));
        if (projectId && !projectById(session, projectId)) throw new StorageError("UNKNOWN_PROJECT", "Unknown project: " + projectId);
        const title = input.title !== undefined ? String(input.title).trim() : old?.title || value;
        const folderId = input.folderId !== undefined ? (input.folderId || null) : (old?.folderId ?? null);
        const source = {
            ...(old || {}), id, title, kind, value, projectId: projectId ?? null, folderId,
            description: input.description === undefined ? old?.description || "" : String(input.description).trim(),
            createdAt: old?.createdAt || Number(input.createdAt) || Date.now(),
        };
        if (input.indexChunks !== undefined) {
            if (!old || old.value !== input.expectedValue || (old.indexedAt || 0) !== input.expectedIndexedAt) {
                throw new StorageError("SOURCE_CHANGED", "Source changed. Read its index again.");
            }
            if (!Array.isArray(input.indexChunks) || input.indexChunks.length > 100 ||
                input.indexChunks.some((text: unknown) => typeof text !== "string" || !text.trim() || text.length > 1800)) {
                throw new StorageError("INVALID_CHUNKS", "Expected up to 100 non-empty chunks of up to 1800 characters.");
            }
            source.indexChunks = input.indexChunks;
            source.indexedAt = Math.max(Date.now(), (old.indexedAt || 0) + 1);
        } else if (old && (old.value !== value || old.kind !== kind)) {
            delete source.indexChunks;
            delete source.indexedAt;
        }
        if (folderId) {
            const folders = Array.isArray(sourcesData.sourceFolders) ? sourcesData.sourceFolders : [];
            if (!folders.some((folder: any) => folder.id === folderId)) throw new StorageError("UNKNOWN_FOLDER", "Unknown folder: " + folderId);
        }
        if (index >= 0) list[index] = source; else list.push(source);
        sourcesData.sources = list;
        writeJsonAtomic(path.join(session.paths.vaultPath, ".rune-vault", "sources.json"), sourcesData);
        const data = issueSessionDelta(session);
        return {
            source_id: source.id, id: source.id, title: source.title, description: source.description, kind: source.kind, value: source.value,
            projectId: source.projectId, scope: publicProject(source.projectId, session.raw.projectsData, session.projectBindings) || "global",
            project: publicProject(source.projectId, session.raw.projectsData, session.projectBindings),
            folder_id: source.folderId || null, source: data.sources.find((s: any) => s.id === source.id),
        };
    });
}

export async function folderSave(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        const kind = params.kind === "source" ? "source" : "note";
        const title = String(params.title || "").trim();
        if (kind === "source") {
            const data = session.raw.sourcesData;
            const list: any[] = Array.isArray(data.sourceFolders) ? data.sourceFolders : [];
            if (params.remove === true) {
                const id = String(params.folderId || "");
                const old = list.find((folder) => folder.id === id);
                if (!old) throw new StorageError("NOT_FOUND", "Unknown folder: " + id);
                data.sourceFolders = list.filter((folder) => folder.id !== id).map((folder) => folder.parentId === id ? { ...folder, parentId: old.parentId || null } : folder);
                for (const source of data.sources || []) if (source.folderId === id) source.folderId = old.parentId || null;
                writeJsonAtomic(path.join(session.paths.vaultPath, ".rune-vault", "sources.json"), data);
                issueSessionDelta(session);
                return { folder_id: id, kind, removed: true, parent_id: old.parentId || null };
            }
            if (!title) throw new StorageError("INVALID_TITLE", "Title is required.");
            const id = params.folderId ? String(params.folderId) : randomId();
            const index = list.findIndex((folder) => folder.id === id);
            const old = index >= 0 ? list[index] : null;
            const parentId = params.parentId !== undefined ? (params.parentId || null) : (old?.parentId || null);
            if (parentId && !list.some((folder) => folder.id === parentId)) throw new StorageError("UNKNOWN_FOLDER", "Unknown parent folder: " + parentId);
            let cursor = parentId;
            while (cursor) {
                if (cursor === id) throw new StorageError("FOLDER_CYCLE", "A folder cannot move inside itself.");
                const ancestor = list.find((folder) => folder.id === cursor);
                if (!ancestor) break;
                cursor = ancestor.parentId || null;
            }
            const folder = { ...(old || {}), id, title, parentId: parentId || null };
            if (index >= 0) list[index] = folder; else list.push(folder);
            data.sourceFolders = list;
            writeJsonAtomic(path.join(session.paths.vaultPath, ".rune-vault", "sources.json"), data);
            issueSessionDelta(session);
            return { folder_id: folder.id, title: folder.title, parent_id: folder.parentId || null, kind };
        }
        const parentId = params.parentId !== undefined ? (params.parentId ? normalizeRel(params.parentId) : null) : null;
        const folderId = normalizeRel(String(params.folderId || ""));
        const currentAbs = folderId ? safeResolve(session.paths.vaultPath, folderId) : null;
        if (currentAbs) {
            if (!fs.existsSync(currentAbs) || !fs.statSync(currentAbs).isDirectory()) throw new StorageError("NOT_FOUND", "Unknown folder: " + folderId);
            const protectedPaths = protectedFolderPaths(session);
            if (protectedPaths.has(normalizeCompare(currentAbs)) || protectedPaths.has(normalizeCompare(fs.realpathSync.native(currentAbs)))) {
                throw new StorageError("PROTECTED_FOLDER", "Нельзя удалить, переименовать или переместить системную папку: " + folderId);
            }
        }
        if (params.remove === true) {
            if (!currentAbs) throw new StorageError("INVALID_FOLDER", "Folder id is required.");
            const abs = currentAbs;
            const parentAbs = path.dirname(abs);
            const entries = fs.readdirSync(abs, { withFileTypes: true });
            for (const entry of entries) {
                const src = path.join(abs, entry.name);
                let dest = path.join(parentAbs, entry.name);
                if (fs.existsSync(dest)) {
                    const ext = path.extname(entry.name);
                    const base = entry.name.slice(0, entry.name.length - ext.length);
                    let i = 2;
                    while (fs.existsSync(dest)) { dest = path.join(parentAbs, base + " (" + i + ")" + ext); i++; }
                }
                try { fs.renameSync(src, dest); } catch (error: any) {
                    try {
                        fs.cpSync(src, dest, { recursive: true });
                        fs.rmSync(src, { recursive: true, force: true });
                    } catch {
                        throw new StorageError("FOLDER_MOVE_FAILED", String(error?.message || error), { folderId });
                    }
                }
            }
            try { fs.rmdirSync(abs); } catch {}
            rescanSession(session);
            return { folder_id: folderId, kind, removed: true, parent_id: folderForPath(folderId + "/x") };
        }
        const evenTitle = String(params.title || "").trim();
        if (!evenTitle) throw new StorageError("INVALID_TITLE", "Title is required.");
        if (currentAbs) {
            const newParent = params.parentId !== undefined ? (params.parentId ? normalizeRel(params.parentId) : "") : (folderForPath(folderId) || "");
            const targetParentAbs = newParent ? safeResolve(session.paths.vaultPath, newParent) : session.paths.vaultPath;
            const targetAbs = path.join(targetParentAbs, sanitizeFileTitle(evenTitle));
            if (!samePath(targetAbs, currentAbs)) {
                if (isInsidePath(currentAbs, targetAbs, true)) throw new StorageError("FOLDER_CYCLE", "A folder cannot move inside itself.");
                fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
                if (fs.existsSync(targetAbs)) {
                    // unique rename
                    let candidate = targetAbs;
                    let i = 2;
                    while (fs.existsSync(candidate)) { candidate = targetAbs + " (" + i + ")"; i++; }
                    fs.renameSync(currentAbs, candidate);
                    rescanSession(session);
                    return { folder_id: relativeVaultPath(session, candidate), title: path.basename(candidate), parent_id: folderForPath(relativeVaultPath(session, candidate)), kind };
                }
                try { fs.renameSync(currentAbs, targetAbs); } catch {
                    fs.cpSync(currentAbs, targetAbs, { recursive: true });
                    fs.rmSync(currentAbs, { recursive: true, force: true });
                }
                rescanSession(session);
            }
            const rel = relativeVaultPath(session, targetAbs);
            return { folder_id: rel, title: path.basename(targetAbs), parent_id: folderForPath(rel), kind };
        }
        const parentAbs = parentId ? safeResolve(session.paths.vaultPath, parentId) : session.paths.vaultPath;
        if (parentId && (!fs.existsSync(parentAbs) || !fs.statSync(parentAbs).isDirectory())) throw new StorageError("UNKNOWN_FOLDER", "Unknown parent folder: " + parentId);
        const targetAbs = path.join(parentAbs, sanitizeFileTitle(evenTitle));
        if (fs.existsSync(targetAbs)) throw new StorageError("FOLDER_EXISTS", "Folder already exists: " + relativeVaultPath(session, targetAbs));
        if (!isInsidePath(session.paths.vaultPath, targetAbs)) throw new StorageError("OUTSIDE_ROOT", "Folder path escapes vault.");
        fs.mkdirSync(targetAbs, { recursive: true });
        rescanSession(session);
        const rel = relativeVaultPath(session, targetAbs);
        return { folder_id: rel, title: evenTitle, parent_id: parentId, kind };
    });
}

export async function graphSave(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        if (!Array.isArray(params.groups)) throw new StorageError("INVALID_GROUPS", "groups must be an array.");
        const data = { ...(session.raw.graphData || {}), version: Number(session.raw.graphData?.version || 1), groups: params.groups };
        writeJsonAtomic(path.join(session.paths.vaultPath, ".rune-vault", "graph.json"), data);
        session.raw.graphData = data;
        const view = issueSessionDelta(session);
        return { graphGroups: view.graphGroups };
    });
}

export async function projectSave(params: any = {}): Promise<any> {
    const session = sessionFor(params);
    return withVaultLockSession(session, () => {
        ensureWritable(session);
        const input = params.project && typeof params.project === "object" ? { ...params.project } : { ...params };
        const projects = session.raw.projectsData.slice();
        const id = input.id ? String(input.id) : randomId();
        const index = projects.findIndex((project) => project.id === id);
        const old = index >= 0 ? projects[index] : null;
        let root = input.root !== undefined ? normalizeRel(String(input.root)) : (old?.root || "");
        if (root) safeResolve(session.paths.vaultPath, root);
        const name = input.name !== undefined ? String(input.name).trim() || root.split("/").pop() || id : (old?.name || root.split("/").pop() || id);
        if (!root && input.createFolder === true) {
            const base = "Projects/" + sanitizeFileTitle(name);
            let candidate = base;
            let i = 2;
            while (fs.existsSync(safeResolve(session.paths.vaultPath, candidate))) { candidate = base + " (" + i + ")"; i++; }
            root = candidate;
            fs.mkdirSync(safeResolve(session.paths.vaultPath, root), { recursive: true });
        }
        if (!root) throw new StorageError("INVALID_PROJECT", "Project root is required.");
        if (projects.some((project) => project.id !== id && normalizeRel(project.root).toLowerCase() === root.toLowerCase())) {
            throw new StorageError("PROJECT_ROOT_EXISTS", "Another project already uses root: " + root);
        }
        const project: ProjectInfo = { id, root, name };
        if (index >= 0) projects[index] = project; else projects.push(project);
        writeJsonAtomic(path.join(session.paths.vaultPath, ".rune-vault", "projects.json"), normalizeProjectsFile(projects));
        session.raw.projectsData = projects;
        if (params.bindingPath || input.bindingPath) session.projectBindings[id] = String(params.bindingPath || input.bindingPath);
        rescanSession(session);
        return { project: { ...project, path: session.projectBindings[id] || null }, projectId: id, projects: session.raw.projectsData.map((p) => ({ ...p, path: session.projectBindings[p.id] || null })) };
    });
}

export function storageStatus(params: any = {}): any {
    if ((!params || !params.vaultId) && !(params && params.vaultPath)) {
        return { ok: true, vaults: [...sessionsById.values()].map((session) => ({ vaultId: session.vaultId, vaultPath: session.paths.vaultPath, revision: session.revision, status: session.status, readOnly: session.readOnly })) };
    }
    const session = sessionFor(params);
    return {
        ok: true, vaultId: session.vaultId, status: session.status, readOnly: session.readOnly,
        revision: session.revision, paths: session.paths, errors: session.errors, meta: sessionMeta(session),
    };
}

export function storageDefaults(): any {
    return defaultPaths();
}

export function updateBindings(params: any = {}): any {
    const session = sessionFor(params);
    if (params.projectBindings && typeof params.projectBindings === "object") session.projectBindings = { ...params.projectBindings };
    const previousData = session.data;
    const previousSignatures = session.previousPublicNotes || new Map();
    const nextData = buildPublicData(session);
    const delta = computeDelta(session, previousSignatures, previousData, nextData);
    session.data = nextData;
    if (delta) {
        session.revision++;
        session.deltaLog.push({ revision: session.revision, changes: delta });
        if (session.deltaLog.length > 100) session.deltaLog.shift();
        session.previousPublicNotes = noteSignatures(nextData);
        emitEvent(session, delta);
    }
    session.data.meta = sessionMeta(session);
    return { data: publicDataWithMeta(session), meta: sessionMeta(session), revision: session.revision };
}

export function resolveProjectIdForPath(session: StorageSession, directory: string | null | undefined): string | null {
    if (!directory) return null;
    const norm = normalizeCompare(directory);
    for (const [id, bound] of Object.entries(session.projectBindings)) {
        if (normalizeCompare(bound) === norm) return id;
    }
    return null;
}

export { publicProject as mapProjectPath, projectForPath };
// Local unsaved-draft journal (outside the vault; not part of storage-settings).
function draftsFilePath(): string {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    return path.resolve(process.env.NOTES_DRAFTS_FILE || path.join(base, "opencode-notes", "drafts.json"));
}

function readDraftsFile(): any {
    const parsed = readJsonSafe(draftsFilePath());
    if (!parsed.ok || !parsed.data || typeof parsed.data !== "object" || typeof parsed.data.vaults !== "object") return { version: 1, vaults: {} };
    return parsed.data;
}

export function draftSave(params: any = {}): any {
    const vaultId = String(params.vaultId || "");
    const noteId = String(params.noteId || "");
    if (!vaultId || !noteId) throw new StorageError("INVALID_DRAFT", "vaultId and noteId are required.");
    const data = readDraftsFile();
    if (!data.vaults[vaultId] || typeof data.vaults[vaultId] !== "object") data.vaults[vaultId] = {};
    const draft = {
        noteId, title: String(params.title || ""), body: String(params.body || ""),
        baseHash: params.baseHash || null, savedAt: Number(params.savedAt) || Date.now(),
    };
    data.vaults[vaultId][noteId] = draft;
    atomicWriteFile(draftsFilePath(), JSON.stringify(data, null, 2) + "\n");
    return { saved: true, draft };
}

export function draftList(params: any = {}): any {
    const vaultId = String(params.vaultId || "");
    const data = readDraftsFile();
    return { drafts: vaultId ? Object.values(data.vaults[vaultId] || {}) : [] };
}

export function draftClear(params: any = {}): any {
    const vaultId = String(params.vaultId || "");
    const noteId = String(params.noteId || "");
    const data = readDraftsFile();
    if (vaultId && noteId && data.vaults[vaultId]) {
        delete data.vaults[vaultId][noteId];
        try { atomicWriteFile(draftsFilePath(), JSON.stringify(data, null, 2) + "\n"); } catch {}
    }
    return { cleared: true };
}
