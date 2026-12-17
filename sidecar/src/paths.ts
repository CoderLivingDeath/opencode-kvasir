import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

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

export function readJsonFile(file: string): { exists: boolean; ok: boolean; data?: any; error?: string } {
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

export function isIgnoredEntry(name: string): boolean {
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
    if (tasks.foreign) errors.push({ field: "tasksPath", code: "FOREIGN_TASKS", message: "Tasks folder has data without manifest.json; choose another folder: " + paths.tasksPath });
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
    else if (vaultCheck.exists && free !== undefined && free < needBytes) warnings.push({ field: "vaultPath", code: "LOW_DISK_SPACE", message: "Not enough free space may be available for the Vault." });

    let state = "ready";
    if (errors.some((e) => ["SAME_ROOT", "NESTED_ROOT", "VAULT_ID_MISMATCH", "FOREIGN_TASKS", "CORRUPT_MANIFEST", "INVALID_MANIFEST", "UNSUPPORTED_FORMAT_VERSION"].includes(e.code))) state = "conflict";
    else if (errors.length) state = "unavailable";
    else if (vault.exists && !vaultWritable) state = "read-only";
    else if (vault.exists && vault.initialized) state = "connected";
    else if (vault.exists && !vault.empty) state = "detected";

    const actions: string[] = [];
    if (vault.exists && (vault.markdownCount > 0 || (vault.initialized && !vault.empty))) actions.push("connect");
    if (!vault.exists || vault.empty || vault.markdownCount === 0) actions.push("create");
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

