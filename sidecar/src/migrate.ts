import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import {
    StorageError, atomicWriteFile, canonicalPath, defaultBoard, defaultColumns, defaultFields, defaultPaths,
    ensureScaffold, isAbsolutePath, isInsidePath, isSafeId, normalizeRel, parseFrontmatter, randomId,
    readJsonSafe, resolvePaths, safeResolve, samePath, sanitizeFileTitle, scanVaultFiles, sha256,
    uniqueFileName, validatePathConflicts, withVaultLock, writeJsonAtomic, writeJsonIfMissing,
} from "./storage";

interface LegacyRecord {
    id: string;
    title?: string;
    body?: string;
    project?: string | null;
    folderId?: string | null;
    sourceIds?: string[];
    isTask?: boolean;
    isNote?: boolean;
    status?: string;
    order?: number;
    createdAt?: number;
    updatedAt?: number;
    deletedAt?: number;
    [key: string]: any;
}

interface LegacyExport {
    notes?: LegacyRecord[];
    sources?: any[];
    columns?: any[];
    fields?: any[];
    folders?: any[];
    sourceFolders?: any[];
    graphGroups?: any[];
    projects?: any[];
    hidden?: any[];
    [key: string]: any;
}

export interface MigrationRecordPlan {
    legacyId: string;
    legacyTitle: string;
    role: "note" | "task" | "pair";
    noteId: string | null;
    taskId: string | null;
    title: string;
    projectId: string | null;
    projectLegacyPath: string | null;
    notePath: string | null;
    taskPath: string | null;
    noteContent: string;
    noteHash: string;
    card: any | null;
    cardHash: string;
    fields: Record<string, string>;
    status: string | null;
    order: number | null;
    warnings: string[];
    ambiguousFields: string[];
    renamedFrom: string | null;
}

export interface MigrationPlan {
    exportChecksum: string;
    vaultId: string;
    target: { vaultPath: string; tasksPath: string; indexPath: string; tasksRelative: boolean };
    records: MigrationRecordPlan[];
    counts: Record<string, number>;
    roles: Record<string, number>;
    projects: { id: string; name: string; root: string; legacyPath: string }[];
    bindings: Record<string, string>;
    board: any;
    sources: any;
    sourceFolders: any[];
    links: Record<string, string[]>;
    graphGroups: any[];
    conflicts: any[];
    warnings: any[];
    errors: any[];
    ambiguous: any[];
    deleted: string[];
    duplicateIds: string[];
}

function canonicalStringify(value: any): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map((item) => canonicalStringify(item)).join(",") + "]";
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalStringify(value[key])).join(",") + "}";
}

export function exportChecksum(data: any): string {
    return sha256(canonicalStringify(data));
}

function deriveUuid(seed: string): string {
    const hash = crypto.createHash("sha256").update(seed).digest("hex");
    return hash.slice(0, 8) + "-" + hash.slice(8, 12) + "-" + hash.slice(12, 16) + "-" + hash.slice(16, 20) + "-" + hash.slice(20, 32);
}

function projectTitle(value: string): string {
    return String(value || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(value || "");
}

function noteColumn(record: any, columns: any[]): string {
    return columns.some((column) => column && column.id === record.status) ? record.status : columns[0]?.id || "todo";
}

function parseNoteParts(body: string): { props: Record<string, string> | null; content: string; yaml: boolean } {
    const source = String(body || "");
    const yaml = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
    if (yaml) {
        const data: Record<string, string> = {};
        for (const line of yaml[1].split(/\r?\n/)) {
            const item = /^\s*([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
            if (item) {
                let value = item[2].trim();
                if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
                data[item[1].toLowerCase()] = value;
            }
        }
        return { props: data, content: source.slice(yaml[0].length), yaml: true };
    }
    const lines = source.split(/\r?\n/);
    const props: Record<string, string> = {};
    let index = 0;
    while (index < lines.length) {
        const item = /^\s*\*\*([^*\n]+?):\*\*\s*(.*)$/.exec(lines[index]);
        if (!item) break;
        props[item[1].trim().toLowerCase()] = item[2].trim();
        index++;
    }
    if (!index) return { props: null, content: source, yaml: false };
    while (index < lines.length && !lines[index].trim()) index++;
    return { props, content: lines.slice(index).join("\n"), yaml: false };
}

function legacyHasNote(record: LegacyRecord): boolean {
    return !record.isTask || (record.isNote ?? !!parseNoteParts(record.body || "").content.trim());
}

function resolveTarget(params: any) {
    const target = params.target && typeof params.target === "object" ? params.target : params;
    return resolvePaths({
        vaultPath: target.vaultPath ?? params.vaultPath,
        tasksPath: target.tasksPath ?? params.tasksPath,
        indexPath: target.indexPath ?? params.indexPath,
    }, false);
}

function resolveBackupDir(backupDir: string | undefined, paths: { vaultPath: string; tasksPath: string; indexPath: string }): string {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
    const dir = backupDir && String(backupDir).trim()
        ? canonicalPath(String(backupDir).trim())
        : canonicalPath(process.env.NOTES_BACKUP_DIR || path.join(base, "opencode-notes", "backups"));
    for (const [name, root] of [["vaultPath", paths.vaultPath], ["tasksPath", paths.tasksPath], ["indexPath", paths.indexPath]] as const) {
        if (samePath(dir, root) || isInsidePath(root, dir) || isInsidePath(dir, root)) {
            throw new StorageError("BACKUP_INSIDE_TARGET", "Backup folder must be outside the vault, tasks and index folders.", { backupDir: dir, field: name });
        }
    }
    return dir;
}

function readExistingVault(paths: { vaultPath: string; tasksPath: string; indexPath: string }) {
    const existingFiles = new Set<string>();
    const existingNoteIds = new Set<string>();
    const existingTaskIds = new Set<string>();
    const existingFolders = new Set<string>();
    let vaultId: string | null = null;
    let existingProjects: { id: string; name: string; root: string }[] = [];
    let existingBoard: any = null;
    let existingSources: any = null;
    let existingGraph: any = null;
    let existingIdentities: any = null;
    const errors: any[] = [];
    if (fs.existsSync(paths.vaultPath)) {
        try {
            const projectsFile = readJsonSafe(path.join(paths.vaultPath, ".rune-vault", "projects.json"));
            if (projectsFile.exists && projectsFile.ok && projectsFile.data) {
                const list = Array.isArray(projectsFile.data.projects) ? projectsFile.data.projects : [];
                existingProjects = list.filter((item: any) => item && item.root).map((item: any) => ({
                    id: String(item.id), name: String(item.name || item.root.split("/").pop() || item.id), root: normalizeRel(String(item.root)),
                }));
            } else if (projectsFile.exists && !projectsFile.ok) errors.push({ code: "CORRUPT_PROJECTS", path: ".rune-vault/projects.json" });
            const manifest = readJsonSafe(path.join(paths.vaultPath, ".rune-vault", "manifest.json"));
            if (manifest.exists) {
                if (!manifest.ok || typeof manifest.data?.vaultId !== "string") errors.push({ code: "CORRUPT_MANIFEST", path: ".rune-vault/manifest.json" });
                else vaultId = manifest.data.vaultId;
            }
            const ident = readJsonSafe(path.join(paths.vaultPath, ".rune-vault", "identities.json"));
            if (ident.exists && ident.ok) {
                existingIdentities = ident.data;
                for (const id of Object.keys(ident.data.notes || {})) existingNoteIds.add(id);
            }
            const sources = readJsonSafe(path.join(paths.vaultPath, ".rune-vault", "sources.json"));
            if (sources.exists && sources.ok) existingSources = sources.data;
            const graph = readJsonSafe(path.join(paths.vaultPath, ".rune-vault", "graph.json"));
            if (graph.exists && graph.ok) existingGraph = graph.data;
            const scanned = scanVaultFiles(paths.vaultPath, existingProjects, [paths.indexPath]);
            if (scanned.unreadable) errors.push({ code: "VAULT_UNAVAILABLE", path: scanned.unreadable });
            for (const note of scanned.notes) {
                existingFiles.add(note.relPath.toLowerCase());
                if (note.runeId) existingNoteIds.add(note.runeId);
            }
            for (const attachment of scanned.attachments) existingFiles.add(attachment.path.toLowerCase());
            for (const folder of scanned.folders) existingFolders.add(folder.id.toLowerCase());
        } catch (error: any) {
            errors.push({ code: "VAULT_SCAN_FAILED", message: String(error?.message || error) });
        }
    }
    if (fs.existsSync(paths.tasksPath)) {
        try {
            const board = readJsonSafe(path.join(paths.tasksPath, "board.json"));
            if (board.exists) {
                if (board.ok) existingBoard = board.data;
                else errors.push({ code: "CORRUPT_BOARD", path: path.join(paths.tasksPath, "board.json") });
            }
            const manifest = readJsonSafe(path.join(paths.tasksPath, "manifest.json"));
            if (manifest.exists) {
                if (!manifest.ok || typeof manifest.data?.vaultId !== "string") errors.push({ code: "CORRUPT_TASKS_MANIFEST", path: path.join(paths.tasksPath, "manifest.json") });
                else if (vaultId && manifest.data.vaultId !== vaultId) errors.push({ code: "VAULT_ID_MISMATCH", message: "Tasks folder belongs to another vault." });
                else if (!vaultId) vaultId = manifest.data.vaultId;
            }
            const tasksDir = path.join(paths.tasksPath, "tasks");
            if (fs.existsSync(tasksDir)) {
                for (const name of fs.readdirSync(tasksDir)) {
                    if (!name.toLowerCase().endsWith(".json")) continue;
                    const parsed = readJsonSafe(path.join(tasksDir, name));
                    if (parsed.ok && parsed.data && typeof parsed.data.id === "string") existingTaskIds.add(parsed.data.id);
                }
            }
        } catch (error: any) {
            errors.push({ code: "TASKS_SCAN_FAILED", message: String(error?.message || error) });
        }
    }
    return { existingFiles, existingNoteIds, existingTaskIds, existingFolders, vaultId, existingProjects, existingBoard, existingSources, existingGraph, existingIdentities, errors };
}

function fieldLookup(fields: any[]) {
    const byKey = new Map<string, any>();
    const byLabel = new Map<string, any>();
    for (const field of fields) {
        if (!field || typeof field.key !== "string") continue;
        byKey.set(field.key.toLowerCase(), field);
        if (field.label) byLabel.set(String(field.label).trim().toLowerCase(), field);
    }
    return (propKey: string) => byKey.get(propKey.toLowerCase()) || byLabel.get(propKey.toLowerCase()) || null;
}

function stripYamlKeys(rawHeader: string, keys: string[]): string {
    if (!rawHeader || !keys.length) return rawHeader;
    const keySet = new Set(keys.map((key) => key.toLowerCase()));
    const open = /^---[ \t]*\r?\n/.exec(rawHeader);
    if (!open) return rawHeader;
    const closeIndex = rawHeader.lastIndexOf("\n---");
    if (closeIndex < 0) return rawHeader;
    const header = rawHeader.slice(open[0].length, closeIndex + 1);
    const eol = /\r\n/.test(rawHeader) ? "\r\n" : "\n";
    const lines = header.split(/\r?\n/);
    const out: string[] = [];
    let skipping = false;
    for (const line of lines) {
        if (!line.trim()) { out.push(line); continue; }
        const top = /^([A-Za-z_][\w-]*)\s*:/.exec(line);
        if (top) {
            skipping = keySet.has(top[1].toLowerCase());
            if (!skipping) out.push(line);
            continue;
        }
        if (skipping) continue; // nested/list lines of removed key
        out.push(line);
    }
    const closing = rawHeader.slice(closeIndex).replace(/^\n/, eol);
    return rawHeader.slice(0, open[0].length) + out.join(eol).replace(new RegExp(eol + "$"), "") + eol + rawHeader.slice(closeIndex + (rawHeader[closeIndex + 1] === "\n" ? 2 : 1));
}

interface FieldExtraction { fields: Record<string, string>; content: string; yamlHeader: string | null; strippedKeys: string[]; ambiguous: string[]; warnings: string[]; }

function extractTaskFields(body: string, lookup: (key: string) => any): FieldExtraction {
    const fields: Record<string, string> = {};
    const ambiguous: string[] = [];
    const warnings: string[] = [];
    const strippedKeys: string[] = [];
    const fm = parseFrontmatter(body);
    if (fm.hasFrontmatter && !fm.yamlError) {
        let content = fm.content;
        const keysForProps = Object.keys(fm.props || {});
        for (const [key, value] of Object.entries(fm.props || {})) {
            const field = lookup(key);
            if (field) {
                const text = Array.isArray(value) ? value.join(", ") : value === null || value === undefined ? "" : String(value);
                if (text !== "" && key !== "rune_id" && key !== "rune-id") {
                    fields[field.key] = text;
                    strippedKeys.push(key);
                }
            } else if (key !== "rune_id" && key !== "rune-id" && key !== "tags" && key !== "aliases") {
                ambiguous.push(key);
            }
        }
        // Also extract leading markdown fields if present after YAML.
        const md = extractMarkdownFields(content, lookup);
        Object.assign(fields, md.fields);
        content = md.content;
        ambiguous.push(...md.ambiguous);
        warnings.push(...md.warnings);
        const remainingHeader = stripYamlKeys(fm.rawHeader, strippedKeys);
        return { fields, content, yamlHeader: remainingHeader, strippedKeys, ambiguous, warnings };
    }
    if (fm.yamlError) {
        warnings.push("Damaged YAML frontmatter preserved as-is; fields were not extracted from YAML.");
        return { fields, content: body, yamlHeader: null, strippedKeys, ambiguous, warnings };
    }
    const md = extractMarkdownFields(body, lookup);
    return { fields: md.fields, content: md.content, yamlHeader: null, strippedKeys, ambiguous: [...ambiguous, ...md.ambiguous], warnings: [...warnings, ...md.warnings] };
}

function extractMarkdownFields(body: string, lookup: (key: string) => any): { fields: Record<string, string>; content: string; ambiguous: string[]; warnings: string[] } {
    const fields: Record<string, string> = {};
    const ambiguous: string[] = [];
    const warnings: string[] = [];
    const source = String(body || "");
    const lines = source.split(/\r?\n/);
    const kept: string[] = [];
    let index = 0;
    let header = true;
    while (index < lines.length && header) {
        const line = lines[index];
        const item = /^\s*\*\*([^*\n]+?):\*\*\s*(.*)$/.exec(line);
        if (!item) break;
        const label = item[1].trim();
        const value = item[2].trim();
        const field = lookup(label);
        if (field) {
            if (value !== "") {
                if (fields[field.key] && fields[field.key] !== value) {
                    ambiguous.push(label);
                    kept.push(line);
                } else {
                    fields[field.key] = value;
                }
            }
        } else {
            ambiguous.push(label);
            kept.push(line);
        }
        index++;
    }
    while (index < lines.length && !lines[index].trim() && !kept.length) index++;
    const content = kept.length ? kept.join("\n") + (index < lines.length ? "\n" + lines.slice(index).join("\n") : "") : lines.slice(index).join("\n");
    return { fields, content, ambiguous, warnings };
}

function ensureRuneIdContent(content: string, id: string): string {
    const fm = parseFrontmatter(content);
    if (fm.hasFrontmatter) {
        if (fm.yamlError || fm.runeId) return content;
        const open = /^---[ \t]*\r?\n/.exec(content);
        if (!open) return content;
        const eol = /\r\n/.test(content) ? "\r\n" : "\n";
        return content.slice(0, open[0].length) + 'rune_id: "' + id + '"' + eol + content.slice(open[0].length);
    }
    if (fm.yamlError) return content;
    const trimmed = content.replace(/^\uFEFF/, "");
    return "---\n" + 'rune_id: "' + id + '"\n' + "---\n" + trimmed;
}

export function migrationPreview(params: any = {}): any {
    const exportData: LegacyExport = params.data || params.exportData || params.export || params.backup || {};
    const paths = resolveTarget(params);
    const conflictsCheck = validatePathConflicts(paths);
    const errors: any[] = conflictsCheck.errors.slice();
    const warnings: any[] = [];
    const conflicts: any[] = [];
    const checksum = exportChecksum(exportData);
    if (params.expectedChecksum && params.expectedChecksum !== checksum) {
        errors.push({ code: "EXPORT_CHANGED", message: "Export data changed since preview." });
    }
    const existing = readExistingVault(paths);
    errors.push(...existing.errors);
    const vaultId = existing.vaultId || (params.vaultId ? String(params.vaultId) : deriveUuid("vault:" + checksum + ":" + paths.vaultPath.toLowerCase()));

    const columns = Array.isArray(exportData.columns) && exportData.columns.length ? exportData.columns : defaultColumns();
    const fields = Array.isArray(exportData.fields) && exportData.fields.length ? exportData.fields : defaultFields();
    const lookup = fieldLookup(fields);
    const sourceFolders = Array.isArray(exportData.sourceFolders) ? exportData.sourceFolders : [];
    const folderList = Array.isArray(exportData.folders) ? exportData.folders : [];
    const folderMap = new Map<string, string[]>();
    const folderById = new Map<string, any>();
    for (const folder of folderList) if (folder && folder.id) folderById.set(folder.id, folder);
    const folderSegments = (id: string | null | undefined): string[] => {
        if (!id) return [];
        if (folderMap.has(id)) return folderMap.get(id)!;
        const folder = folderById.get(id);
        if (!folder) { warnings.push({ code: "UNKNOWN_FOLDER", folderId: id }); folderMap.set(id, []); return []; }
        const parent = folder.parentId ? folderSegments(folder.parentId) : [];
        const segments = [...parent, sanitizeFileTitle(folder.title || "Folder")];
        folderMap.set(id, segments);
        return segments;
    };
    for (const folder of folderList) if (folder && folder.id) folderSegments(folder.id);

    // Projects: existing plus old absolute project paths from export.projects and items.
    const legacyProjects: string[] = [];
    const addLegacyProject = (value: any) => {
        if (typeof value !== "string") return;
        const cleaned = value.trim().replace(/[\\/]+$/, "");
        if (cleaned && !legacyProjects.includes(cleaned)) legacyProjects.push(cleaned);
    };
    for (const item of Array.isArray(exportData.projects) ? exportData.projects : []) addLegacyProject(item);
    const notesList: LegacyRecord[] = Array.isArray(exportData.notes) ? exportData.notes : [];
    for (const note of notesList) { addLegacyProject(note.project); }
    for (const source of Array.isArray(exportData.sources) ? exportData.sources : []) addLegacyProject(source?.project);
    const projects = existing.existingProjects.map((project) => ({ ...project }));
    const bindings: Record<string, string> = {};
    const projectByLegacy = new Map<string, string>();
    const usedRoots = new Set(projects.map((project) => project.root.toLowerCase()));
    for (const legacyPath of legacyProjects) {
        const id = "project-" + sha256("project:" + legacyPath.toLowerCase()).slice(0, 12);
        const existingProject = projects.find((project) => project.id === id);
        if (existingProject) {
            bindings[legacyPath] = existingProject.id;
            projectByLegacy.set(legacyPath, existingProject.id);
            continue;
        }
        const name = projectTitle(legacyPath);
        const safeName = sanitizeFileTitle(name, "project");
        let root = "Projects/" + safeName;
        let i = 2;
        while (usedRoots.has(root.toLowerCase()) || existing.existingFiles.has((root + "/x.md").toLowerCase()) || existing.existingFolders.has(root.toLowerCase())) {
            root = "Projects/" + safeName + " (" + i + ")";
            i++;
        }
        usedRoots.add(root.toLowerCase());
        const project = { id, name, root };
        projects.push(project);
        bindings[legacyPath] = id;
        projectByLegacy.set(legacyPath, id);
    }
    const projectIdForLegacy = (value: any): string | null => {
        if (typeof value !== "string" || !value.trim()) return null;
        const cleaned = value.trim().replace(/[\\/]+$/, "");
        return projectByLegacy.get(cleaned) || bindings[cleaned] || null;
    };
    const newProjects = projects.filter((project) => !existing.existingProjects.some((old) => old.id === project.id));

    // Board merge (do not overwrite existing board; add missing columns/fields)
    const oldBoard = { version: 1, columns, fields };
    const boardColumns = existing.existingBoard && Array.isArray(existing.existingBoard.columns) && existing.existingBoard.columns.length
        ? existing.existingBoard.columns.slice() : columns.slice();
    const boardFields = existing.existingBoard && Array.isArray(existing.existingBoard.fields) && existing.existingBoard.fields.length
        ? existing.existingBoard.fields.slice() : fields.slice();
    for (const column of columns) {
        if (!boardColumns.some((item: any) => item.id === column.id)) boardColumns.push(column);
    }
    for (const field of fields) {
        if (!boardFields.some((item: any) => item.key === field.key)) boardFields.push(field);
    }
    const board = {
        ...(existing.existingBoard || {}),
        canvases: { ...exportData.canvases, ...existing.existingBoard?.canvases },
        version: 1,
        columns: boardColumns,
        fields: boardFields,
        hidden: Array.isArray(existing.existingBoard?.hidden) || Array.isArray(exportData.hidden) ? [...new Set([...(existing.existingBoard?.hidden || []), ...(exportData.hidden || [])])] : [],
    };

    const plannedPaths = new Set<string>(existing.existingFiles);
    const plannedTaskIds = new Set<string>(existing.existingTaskIds);
    const existingIds = new Set<string>([...existing.existingNoteIds, ...existing.existingTaskIds]);
    const usedLegacyIds = new Set<string>();
    const duplicateIds: string[] = [];
    const records: MigrationRecordPlan[] = [];
    const deleted: string[] = [];
    const roles = { note: 0, task: 0, pair: 0 };
    const ambiguous: any[] = [];
    const sourceLinks: Record<string, string[]> = {};

    // Preserve old folder tree under Global for empty folders and folder listing.
    for (const folder of folderList) {
        if (!folder || !folder.id) continue;
        const segments = folderSegments(folder.id);
        if (!segments.length) continue;
        const rel = "Global/" + segments.join("/");
        if (!existing.existingFolders.has(rel.toLowerCase()) && !plannedPaths.has((rel + "/.keep").toLowerCase())) {
            // ensure parent directories will be created; track in plan? created on run
        }
    }

    let taskIndex = 0;
    for (let recordIndex = 0; recordIndex < notesList.length; recordIndex++) {
        const record = notesList[recordIndex];
        if (!record || typeof record !== "object") continue;
        if (record.deletedAt) { deleted.push(String(record.id || recordIndex)); continue; }
        const warningsFor: string[] = [];
        const legacyIdRaw = typeof record.id === "string" && record.id ? record.id : "legacy-" + recordIndex;
        const isTask = record.isTask === true;
        const parts = parseNoteParts(record.body || "");
        let role: "note" | "task" | "pair";
        if (!isTask) {
            role = "note";
            if (record.isNote === false) warningsFor.push("isNote:false on a non-task record; migrated as a note because isTask !== true.");
        } else if (record.isNote === false) {
            role = "task";
        } else if (record.isNote === true) {
            role = "pair";
        } else {
            role = legacyHasNote(record) ? "pair" : "task";
            warningsFor.push("Legacy task has no isNote flag; role inferred from content after the Markdown header.");
            if ((record.body || "").includes("**") && !parts.props) warningsFor.push("Ambiguous legacy task body; check the migrated record.");
        }
        if (record.isTask === undefined) warningsFor.push("Record has no isTask flag; migrated as a note.");
        roles[role]++;
        const titleRaw = String(record.title || "").trim() || "Untitled";
        const sanitizedTitle = sanitizeFileTitle(titleRaw);
        if (sanitizedTitle !== titleRaw) warningsFor.push("Title was sanitized for a safe Windows file name.");
        const projectLegacyPath = typeof record.project === "string" && record.project.trim() ? record.project.trim().replace(/[\\/]+$/, "") : null;
        const projectId = projectIdForLegacy(projectLegacyPath);
        const rootDir = projectId ? projects.find((project) => project.id === projectId)!.root : "Global";
        const folderParts = folderSegments(record.folderId || null);
        const dir = [rootDir, ...folderParts].join("/");

        // Legacy ID handling
        let legacyId = legacyIdRaw;
        if (usedLegacyIds.has(legacyIdRaw)) {
            duplicateIds.push(legacyIdRaw);
            legacyId = legacyIdRaw + "#" + recordIndex;
            warningsFor.push("Duplicate legacy id; assigned a deterministic unique record key.");
        }
        usedLegacyIds.add(legacyIdRaw);

        let noteId: string | null = null;
        let taskId: string | null = null;
        const wantsNote = role === "note" || role === "pair";
        const wantsTask = role === "task" || role === "pair";
        if (wantsNote) {
            let candidate = isSafeId(legacyIdRaw) && !existingIds.has(legacyIdRaw) ? legacyIdRaw : deriveUuid("note:" + checksum + ":" + legacyId);
            if (existingIds.has(candidate)) {
                candidate = deriveUuid("note-alt:" + checksum + ":" + legacyId + ":" + recordIndex);
                conflicts.push({ legacyId: legacyIdRaw, kind: "duplicate-id", message: "A note with this id already exists; assigned a new id.", assignedId: candidate });
            }
            existingIds.add(candidate);
            noteId = candidate;
        }
        if (wantsTask) {
            let candidate: string;
            if (role === "task") {
                candidate = isSafeId(legacyIdRaw) && !existingIds.has(legacyIdRaw) && !plannedTaskIds.has(legacyIdRaw) ? legacyIdRaw : deriveUuid("task:" + checksum + ":" + legacyId + ":" + recordIndex);
            } else {
                candidate = deriveUuid("task:" + checksum + ":" + legacyId + ":" + recordIndex + ":" + taskIndex);
            }
            if (existingIds.has(candidate) || plannedTaskIds.has(candidate)) {
                candidate = deriveUuid("task-alt:" + checksum + ":" + legacyId + ":" + recordIndex + ":" + taskIndex);
                conflicts.push({ legacyId: legacyIdRaw, kind: "duplicate-id", message: "A task with this id already exists; assigned a new id.", assignedId: candidate });
            }
            existingIds.add(candidate);
            plannedTaskIds.add(candidate);
            taskId = candidate;
            taskIndex++;
        }

        // Fields / content preparation
        let fieldsOut: Record<string, string> = {};
        let ambiguousFields: string[] = [];
        let noteContent = "";
        let taskDescription = "";
        if (wantsTask) {
            const extracted = extractTaskFields(record.body || "", lookup);
            fieldsOut = extracted.fields;
            ambiguousFields = extracted.ambiguous;
            warningsFor.push(...extracted.warnings);
            let content = extracted.content;
            if (extracted.yamlHeader !== null) {
                const header = extracted.yamlHeader;
                const fm = parseFrontmatter(header);
                if (fm.hasFrontmatter) {
                    const withId = fm.runeId ? header : ensureRuneIdContent(header, noteId || taskId || legacyId);
                    noteContent = withId + (content && !withId.endsWith("\n") ? "\n" : "") + content;
                } else {
                    noteContent = ensureRuneIdContent(content, noteId || taskId || legacyId);
                }
            } else {
                noteContent = ensureRuneIdContent(content, noteId || taskId || legacyId);
            }
            if (ambiguousFields.length) {
                ambiguous.push({ legacyId: legacyIdRaw, fields: ambiguousFields });
                warnings.push({ code: "AMBIGUOUS_FIELDS", legacyId: legacyIdRaw, fields: ambiguousFields, message: "Unmatched fields were left in the original text." });
            }
            if (role === "task") {
                // Card-only: preserve hidden text in description; there is no .md.
                taskDescription = extracted.content;
                if (taskDescription.trim()) warningsFor.push("Task text preserved in card.description.");
            }
            if (role === "note") noteContent = ensureRuneIdContent(record.body || "", noteId!);
        } else {
            noteContent = ensureRuneIdContent(record.body || "", noteId!);
        }
        if (role === "note" && (record.body || "").startsWith("---") && parseFrontmatter(record.body || "").yamlError) {
            warningsFor.push("Damaged YAML frontmatter preserved as-is.");
        }

        // Paths
        let notePath: string | null = null;
        let renamedFrom: string | null = null;
        if (wantsNote) {
            let requested = dir + "/" + sanitizedTitle + ".md";
            let candidate = requested;
            if (plannedPaths.has(candidate.toLowerCase())) {
                const existingNames = new Set<string>();
                for (const file of plannedPaths) {
                    if (file.toLowerCase().startsWith(dir.toLowerCase() + "/")) {
                        const rest = file.slice(dir.length + 1);
                        if (!rest.includes("/")) existingNames.add(rest);
                    }
                }
                const unique = uniqueFileName(existingNames, sanitizedTitle, ".md");
                candidate = dir + "/" + unique;
                renamedFrom = requested;
                conflicts.push({ legacyId: legacyIdRaw, kind: "name-conflict", requestedPath: requested, resolvedPath: candidate, message: "File name already exists; planned a new name." });
            }
            plannedPaths.add(candidate.toLowerCase());
            notePath = candidate;
            if (sanitizedTitle !== titleRaw) renamedFrom = renamedFrom || requested;
        }
        let taskPath: string | null = null;
        if (wantsTask) {
            taskPath = "tasks/" + taskId + ".json";
        }
        if (wantsNote && notePath && titleRaw && notePath) {
            const finalTitle = path.posix.basename(notePath, ".md");
            // Keep the original title as an Obsidian/Rune alias when Windows filename sanitization changed it.
            if (finalTitle !== titleRaw && sanitizeFileTitle(titleRaw) !== titleRaw) {
                noteContent = addAliasToContent(noteContent, titleRaw);
            }
        }

        const status = wantsTask ? noteColumn(record, columns) : null;
        let order: number | null = null;
        if (wantsTask) order = Number.isFinite(Number(record.order)) ? Number(record.order) : null;
        const now = Date.now();
        const card = wantsTask ? {
            version: 1,
            id: taskId,
            title: titleRaw,
            projectId: projectId,
            noteId: role === "pair" ? noteId : null,
            status,
            order: order ?? 0,
            fields: fieldsOut,
            ...(role === "task" && taskDescription.trim() ? { description: taskDescription } : {}),
            createdAt: Number(record.createdAt) || now,
            updatedAt: Number(record.updatedAt) || now,
        } : null;
        const noteHash = notePath ? sha256(Buffer.from(noteContent, "utf8")) : "";
        const cardHash = taskPath ? sha256(JSON.stringify(card, null, 2) + "\n") : "";
        const sourceIds = Array.isArray(record.sourceIds) ? record.sourceIds.filter((id: any) => typeof id === "string") : [];
        if (sourceIds.length) {
            if (noteId) sourceLinks[noteId] = sourceIds;
            else warnings.push({ code: "TASK_SOURCES_DROPPED", legacyId: legacyIdRaw, sourceIds, message: "Task without a note has source links; preserved only in the migration report." });
        }
        if (record.title && String(record.title).trim() !== sanitizedTitle && role !== "note" && noteId) {
            // original title is preserved; file name sanitized
        }
        const plan: MigrationRecordPlan = {
            legacyId: legacyIdRaw, legacyTitle: titleRaw, role, noteId, taskId,
            title: role === "pair" && notePath ? path.posix.basename(notePath, ".md") : titleRaw,
            projectId, projectLegacyPath, notePath, taskPath, noteContent, noteHash, card, cardHash,
            fields: fieldsOut, status, order, warnings: warningsFor, ambiguousFields, renamedFrom,
        };
        records.push(plan);
    }

    // Ensure old empty folders are represented (as directories to create under Global).
    const foldersToCreate = new Set<string>();
    for (const folder of folderList) {
        if (!folder || !folder.id) continue;
        const segments = folderSegments(folder.id);
        if (segments.length) foldersToCreate.add("Global/" + segments.join("/"));
    }
    for (const record of records) {
        if (record.notePath) {
            const dir = path.posix.dirname(record.notePath);
            if (dir && dir !== ".") {
                const parts = dir.split("/");
                for (let i = 1; i <= parts.length; i++) foldersToCreate.add(parts.slice(0, i).join("/"));
            }
        }
    }

    const sources = (Array.isArray(exportData.sources) ? exportData.sources : []).map((source: any) => ({
        ...source,
        projectId: projectIdForLegacy(source.project) ?? (source.projectId ?? null),
        ...(source.project !== undefined ? { project: undefined } : {}),
    })).map(({ project: _project, ...rest }: any) => rest);
    const graphGroups = Array.isArray(exportData.graphGroups) ? exportData.graphGroups : [];

    const counts = {
        total: records.length,
        notes: roles.note + roles.pair,
        tasks: roles.task + roles.pair,
        pairs: roles.pair,
        sources: sources.length,
        sourceFolders: sourceFolders.length,
        folders: folderList.length,
        projects: legacyProjects.length,
        fields: fields.length,
        columns: columns.length,
        graphGroups: graphGroups.length,
        deleted: deleted.length,
        duplicates: duplicateIds.length,
        conflicts: conflicts.length,
        ambiguousFields: ambiguous.length,
        newFiles: records.reduce((sum, r) => sum + (r.notePath ? 1 : 0) + (r.taskPath ? 1 : 0), 0),
    };

    const journalInfo = readJournal(paths.vaultPath);
    const alreadyMigrated = !!(journalInfo && journalInfo.exportChecksum === checksum && journalInfo.status === "verified");

    return {
        ok: errors.length === 0,
        exportChecksum: checksum,
        vaultId,
        target: {
            vaultPath: paths.vaultPath, tasksPath: paths.tasksPath, indexPath: paths.indexPath,
            tasksRelative: paths.tasksRelative, tasksSetting: paths.tasksSetting, indexSetting: paths.indexSetting,
        },
        counts,
        roles,
        records,
        plan: {
            records,
            projects,
            newProjects,
            bindings,
            board,
            sources,
            sourceFolders,
            links: sourceLinks,
            graphGroups,
            folders: [...foldersToCreate],
        },
        conflicts,
        warnings,
        errors,
        ambiguous,
        deleted,
        duplicateIds,
        alreadyMigrated,
        journalStatus: journalInfo ? journalInfo.status : null,
        vaultExists: fs.existsSync(paths.vaultPath),
        tasksExists: fs.existsSync(paths.tasksPath),
    };
}

function parseTaskDescription(body: string): string {
    return parseNoteParts(body).content;
}

function readJournal(vaultPath: string): any | null {
    const file = path.join(vaultPath, ".rune-vault", "migration-journal.json");
    const parsed = readJsonSafe(file);
    if (!parsed.exists || !parsed.ok || !parsed.data) return null;
    return parsed.data;
}

export async function migrationExport(params: any = {}): Promise<any> {
    const exportData = params.data || params.exportData || params.export || params.backup || {};
    const target = params.target && typeof params.target === "object" ? params.target : params;
    const paths = resolvePaths({ vaultPath: target.vaultPath, tasksPath: target.tasksPath, indexPath: target.indexPath }, true);
    const backupDir = resolveBackupDir(params.backupDir, paths);
    const checksum = exportChecksum(exportData);
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(backupDir, "notes-export-" + stamp + "-" + checksum.slice(0, 8) + ".json");
    const payload = { version: 1, exportedAt: new Date().toISOString(), checksum, data: exportData };
    atomicWriteFile(file, JSON.stringify(payload, null, 2) + "\n");
    const reread = readJsonSafe(file);
    if (!reread.ok || !reread.data) throw new StorageError("BACKUP_VERIFY_FAILED", "Could not verify backup export.");
    const verifyChecksum = exportChecksum(reread.data.data);
    if (verifyChecksum !== checksum) throw new StorageError("BACKUP_VERIFY_FAILED", "Backup export checksum mismatch.");
    return { path: file, checksum, bytes: fs.statSync(file).size, verified: true, exportedAt: payload.exportedAt, backupDir };
}

function mergeJsonArrays(existing: any, incoming: any, key: string, idKey: string) {
    const base = Array.isArray(existing) ? existing.slice() : [];
    const seen = new Set(base.map((item: any) => String(item?.[idKey])));
    for (const item of incoming) {
        if (!seen.has(String(item?.[idKey]))) { base.push(item); seen.add(String(item?.[idKey])); }
    }
    return base;
}

export async function migrationRun(params: any = {}): Promise<any> {
    const exportData: LegacyExport = params.data || params.exportData || params.export || params.backup || {};
    const checksum = exportChecksum(exportData);
    if (params.expectedChecksum && params.expectedChecksum !== checksum) {
        throw new StorageError("EXPORT_CHANGED", "Export data changed since preview; run preview again.", { expected: params.expectedChecksum, actual: checksum });
    }
    const paths = resolveTarget(params);
    const conflicts = validatePathConflicts(paths);
    if (conflicts.errors.length) throw new StorageError(conflicts.errors[0].code, conflicts.errors[0].message, { errors: conflicts.errors });
    if (isDriveOrFsRootSafe(paths.vaultPath)) throw new StorageError("ROOT_NOT_ALLOWED", "Drive root is not allowed.");
    fs.mkdirSync(paths.vaultPath, { recursive: true });
    const backupDir = resolveBackupDir(params.backupDir, paths);
    let backupPath: string | null = params.backupPath ? canonicalPath(String(params.backupPath)) : null;
    if (backupPath) {
        for (const root of [paths.vaultPath, paths.tasksPath, paths.indexPath]) {
            if (isInsidePath(root, backupPath, true)) throw new StorageError("BACKUP_INSIDE_TARGET", "Backup export must be outside target folders.");
        }
        const parsed = readJsonSafe(backupPath);
        if (!parsed.ok || !parsed.data || exportChecksum(parsed.data.data) !== checksum) {
            throw new StorageError("BACKUP_INVALID", "Backup export is missing or does not match this export.");
        }
    } else {
        const exported = await migrationExport({ exportData, target: { vaultPath: paths.vaultPath, tasksPath: paths.tasksPath, indexPath: paths.indexPath }, backupDir });
        backupPath = exported.path;
    }
    return withVaultLock(paths.vaultPath, async () => {
        const serviceDir = path.join(paths.vaultPath, ".rune-vault");
        const journalFile = path.join(serviceDir, "migration-journal.json");
        const existingJournal = readJsonSafe(journalFile);
        let journal: any = existingJournal.ok ? existingJournal.data : null;
        if (journal && journal.exportChecksum === checksum && journal.status === "verified") {
            // Idempotent rerun: verify journaled files still exist with recorded checksums.
            const entries: any[] = Array.isArray(journal.entries) ? journal.entries : [];
            let allPresent = entries.length > 0;
            for (const entry of entries) {
                if (entry.notePath) {
                    const file = path.join(paths.vaultPath, entry.notePath);
                    if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) !== entry.noteHash) { allPresent = false; break; }
                }
                if (entry.taskPath) {
                    const file = path.join(paths.tasksPath, entry.taskPath);
                    if (!fs.existsSync(file)) { allPresent = false; break; }
                }
            }
            if (allPresent) {
                return {
                    ok: true, verified: true, already: true, exportChecksum: checksum, vaultId: journal.vaultId,
                    backupPath: journal.backupPath || backupPath, target: paths, counts: journal.counts,
                    planSummary: journal.planSummary, journalPath: journalFile, entries, roles: journal.roles,
                    projects: journal.projects || [], bindings: journal.bindings || {}, board: journal.board,
                    sources: journal.sources, sourceFolders: journal.sourceFolders, links: journal.links, graphGroups: journal.graphGroups,
                };
            }
        }
        if (journal && journal.exportChecksum !== checksum && journal.status === "verified" && params.allowNewRun !== true) {
            throw new StorageError("EXPORT_CHANGED", "Another export has already been migrated into this vault. Start a new migration explicitly if needed.");
        }
        const existingManifest = readJsonSafe(path.join(serviceDir, "manifest.json"));
        let vaultId: string;
        if (existingManifest.ok && existingManifest.data?.vaultId) vaultId = existingManifest.data.vaultId;
        else if (journal && journal.exportChecksum === checksum && journal.vaultId) vaultId = journal.vaultId;
        else vaultId = params.vaultId ? String(params.vaultId) : deriveUuid("vault:" + checksum + ":" + paths.vaultPath.toLowerCase());
        // Plan from preview (fresh) or stored plan (resume). Preview's preview includes noteContent/card.
        let plan: MigrationPlan;
        if (journal && journal.exportChecksum === checksum && journal.plan && journal.plan.records) {
            plan = journal.plan;
        } else {
            const preview = migrationPreview({ exportData, target: { vaultPath: paths.vaultPath, tasksPath: paths.tasksPath, indexPath: paths.indexPath }, expectedChecksum: checksum });
            if (!preview.ok) {
                const err = preview.errors[0] || { code: "MIGRATION_PREVIEW_FAILED", message: "Migration preview failed." };
                throw new StorageError(err.code || "MIGRATION_PREVIEW_FAILED", err.message || "Migration preview failed.", { errors: preview.errors });
            }
            plan = {
                exportChecksum: preview.exportChecksum, vaultId, target: preview.target, records: preview.records,
                counts: preview.counts, roles: preview.roles, projects: preview.plan.projects, bindings: preview.plan.bindings,
                board: preview.plan.board, sources: preview.plan.sources, sourceFolders: preview.plan.sourceFolders,
                links: preview.plan.links, graphGroups: preview.plan.graphGroups, conflicts: preview.conflicts,
                warnings: preview.warnings, errors: preview.errors, ambiguous: preview.ambiguous,
                deleted: preview.deleted, duplicateIds: preview.duplicateIds,
            };
        }
        // Ensure scaffold/vault metadata without overwriting existing files.
        ensureScaffold(paths, { create: true, vaultId });
        const entries: any[] = [];
        journal = {
            version: 1,
            exportChecksum: checksum,
            vaultId,
            createdAt: journal?.createdAt || Date.now(),
            updatedAt: Date.now(),
            status: "planned",
            target: { vaultPath: paths.vaultPath, tasksPath: paths.tasksPath, indexPath: paths.indexPath, tasksRelative: paths.tasksRelative },
            backupPath,
            counts: plan.counts,
            roles: plan.roles,
            plan,
            planSummary: {
                records: plan.records.map((record) => ({
                    legacyId: record.legacyId, role: record.role, noteId: record.noteId, taskId: record.taskId,
                    notePath: record.notePath, taskPath: record.taskPath, title: record.title, fields: record.fields,
                    status: record.status, order: record.order, projectId: record.projectId,
                })),
                projects: plan.projects, bindings: plan.bindings,
            },
            entries,
            projects: plan.projects,
            bindings: plan.bindings,
            board: plan.board,
            sources: plan.sources,
            sourceFolders: plan.sourceFolders,
            links: plan.links,
            graphGroups: plan.graphGroups,
        };
        writeJsonAtomic(journalFile, journal);
        try {
            // Write note/card files (resume-safe: skip files matching planned hash).
            const writtenNotes = new Set<string>();
            const writtenTasks = new Set<string>();
            for (const record of plan.records) {
                let entry = entries.find((item) => item.legacyId === record.legacyId && item.role === record.role && item.taskId === record.taskId && item.noteId === record.noteId);
                const createdEntry: any = entry || {
                    legacyId: record.legacyId, role: record.role, noteId: record.noteId, taskId: record.taskId,
                    notePath: record.notePath, taskPath: record.taskPath, noteHash: record.noteHash, cardHash: record.cardHash,
                    checksum: record.role === "pair" ? (record.noteHash + ":" + record.cardHash) : (record.role === "note" ? record.noteHash : record.cardHash),
                    path: record.notePath || record.taskPath, resultId: record.noteId || record.taskId,
                    status: "planned",
                };
                if (!entry) { entries.push(createdEntry); entry = createdEntry; }
                if (record.notePath) {
                    const abs = safeResolve(paths.vaultPath, record.notePath);
                    const exists = fs.existsSync(abs);
                    if (exists) {
                        const hash = sha256(fs.readFileSync(abs));
                        if (hash !== record.noteHash) {
                            if (entry.status === "verified") {
                                throw new StorageError("MIGRATION_CONFLICT", "Target file changed after migration: " + record.notePath, { path: record.notePath });
                            }
                            throw new StorageError("MIGRATION_CONFLICT", "Target file already exists with other content: " + record.notePath, { path: record.notePath });
                        }
                    } else {
                        atomicWriteFile(abs, Buffer.from(record.noteContent, "utf8"));
                    }
                    writtenNotes.add(record.noteId!);
                    entry.status = "written";
                    writtenTasks.add(record.noteId + ":note");
                }
                if (record.taskPath && record.card) {
                    const abs = safeResolve(paths.tasksPath, record.taskPath);
                    const content = JSON.stringify(record.card, null, 2) + "\n";
                    if (fs.existsSync(abs)) {
                        const parsed = readJsonSafe(abs);
                        if (!parsed.ok || JSON.stringify(parsed.data) !== JSON.stringify(record.card)) {
                            throw new StorageError("MIGRATION_CONFLICT", "Task card already exists with other content: " + record.taskPath, { path: record.taskPath });
                        }
                    } else {
                        atomicWriteFile(abs, content);
                    }
                    writtenTasks.add(record.taskId!);
                    entry.status = "written";
                }
                journal.updatedAt = Date.now();
                journal.entries = entries;
                writeJsonAtomic(journalFile, journal);
            }
            // Merge/write metadata files.
            const serviceDirAbs = path.join(paths.vaultPath, ".rune-vault");
            // Projects
            const projectsFile = path.join(serviceDirAbs, "projects.json");
            const projectsParsed = readJsonSafe(projectsFile);
            const existingProjectsList = projectsParsed.ok && Array.isArray(projectsParsed.data?.projects) ? projectsParsed.data.projects : [];
            const mergedProjects = existingProjectsList.slice();
            for (const project of plan.projects) {
                if (!mergedProjects.some((item: any) => item.id === project.id)) {
                    if (mergedProjects.some((item: any) => normalizeRel(String(item.root)).toLowerCase() === normalizeRel(project.root).toLowerCase() && project.id !== item.id)) {
                        // Existing project takes another root; already planned unique unless existing added later.
                        throw new StorageError("PROJECT_ROOT_EXISTS", "Project root conflict: " + project.root);
                    }
                    mergedProjects.push({ id: project.id, root: project.root, name: project.name });
                }
            }
            writeJsonAtomic(projectsFile, { version: 1, projects: mergedProjects });
            // Board
            const boardFile = path.join(paths.tasksPath, "board.json");
            const oldBoard = readJsonSafe(boardFile);
            writeJsonAtomic(boardFile, plan.board);
            // Sources
            const sourcesFile = path.join(serviceDirAbs, "sources.json");
            const oldSources = readJsonSafe(sourcesFile);            const prevSources = oldSources.ok && oldSources.data ? oldSources.data : { version: 1, sources: [], sourceFolders: [], links: {} };
            const mergedSources = {
                ...prevSources,
                version: 1,
                sources: mergeJsonArrays(prevSources.sources, plan.sources, "sources", "id"),
                sourceFolders: mergeJsonArrays(prevSources.sourceFolders, plan.sourceFolders, "sourceFolders", "id"),
                links: { ...(prevSources.links || {}), ...plan.links },
            };
            writeJsonAtomic(sourcesFile, mergedSources);
            // Graph
            const graphFile = path.join(serviceDirAbs, "graph.json");
            const oldGraph = readJsonSafe(graphFile);
            const prevGroups = oldGraph.ok && Array.isArray(oldGraph.data?.groups) ? oldGraph.data.groups : [];
            const groupKey = (group: any) => JSON.stringify(group);
            const mergedGroups = [...prevGroups];
            for (const group of plan.graphGroups) if (!mergedGroups.some((item) => groupKey(item) === groupKey(group))) mergedGroups.push(group);
            writeJsonAtomic(graphFile, { version: 1, groups: mergedGroups });
            // Identities: register migrated notes without overwriting foreign mappings.
            const identitiesFile = path.join(serviceDirAbs, "identities.json");
            const identParsed = readJsonSafe(identitiesFile);
            const identities = identParsed.ok && identParsed.data && typeof identParsed.data === "object"
                ? { version: 1, notes: { ...(identParsed.data.notes || {}) }, paths: { ...(identParsed.data.paths || {}) } }
                : { version: 1, notes: {}, paths: {} };
            for (const record of plan.records) {
                if (record.noteId && record.notePath && !identities.notes[record.noteId]) {
                    identities.notes[record.noteId] = { path: record.notePath, hash: record.noteHash, title: record.title, updatedAt: Date.now() };
                }
                if (record.noteId && record.notePath) identities.paths[record.notePath] = record.noteId;
            }
            writeJsonAtomic(identitiesFile, identities);
            // Create empty folders (physical dirs) for notes parents and old empty folders.
            const folders = new Set<string>();
            for (const record of plan.records) {
                if (!record.notePath) continue;
                const dir = path.posix.dirname(record.notePath);
                if (dir && dir !== ".") {
                    const parts = dir.split("/");
                    for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join("/"));
                }
            }
            const oldFolders = Array.isArray((exportData as any).folders) ? (exportData as any).folders : [];
            const folderById = new Map(oldFolders.map((folder: any) => [folder.id, folder]));
            const segs = (id: string | null | undefined): string[] => {
                if (!id) return [];
                const folder = folderById.get(id);
                if (!folder) return [];
                const parent = folder.parentId ? segs(folder.parentId) : [];
                return [...parent, sanitizeFileTitle(folder.title || "Folder")];
            };
            for (const folder of oldFolders) {
                if (!folder?.id) continue;
                const segments = segs(folder.id);
                if (segments.length) folders.add("Global/" + segments.join("/"));
            }
            for (const rel of folders) {
                const abs = safeResolve(paths.vaultPath, rel);
                fs.mkdirSync(abs, { recursive: true });
            }
            // Verify by reading back.
            const verificationErrors: any[] = [];
            const seenIds = new Set<string>();
            let mdCount = 0;
            let cardCount = 0;
            let pairCount = 0;
            for (const record of plan.records) {
                if (record.noteId && !seenIds.has(record.noteId) && record.notePath) {
                    seenIds.add(record.noteId);
                    mdCount++;
                    const abs = safeResolve(paths.vaultPath, record.notePath);
                    if (!fs.existsSync(abs)) verificationErrors.push({ kind: "missing-note", path: record.notePath });
                    else {
                        const bytes = fs.readFileSync(abs);
                        if (sha256(bytes) !== record.noteHash) verificationErrors.push({ kind: "note-hash", path: record.notePath });
                        const parsed = parseFrontmatter(bytes.toString("utf8"));
                        if (!parsed.runeId && !parsed.yamlError) verificationErrors.push({ kind: "missing-rune-id", path: record.notePath, noteId: record.noteId });
                    }
                }
                if (record.taskId && !seenIds.has("task:" + record.taskId) && record.taskPath && record.card) {
                    seenIds.add("task:" + record.taskId);
                    cardCount++;
                    if (record.role === "pair") pairCount++;
                    const abs = safeResolve(paths.tasksPath, record.taskPath);
                    if (!fs.existsSync(abs)) verificationErrors.push({ kind: "missing-card", path: record.taskPath });
                    else {
                        const parsed = readJsonSafe(abs);
                        if (!parsed.ok) verificationErrors.push({ kind: "card-json", path: record.taskPath });
                        else {
                            const card = parsed.data;
                            for (const key of ["id", "title", "projectId", "noteId", "status", "order", "fields"]) {
                                if (JSON.stringify(card[key]) !== JSON.stringify(record.card[key])) {
                                    verificationErrors.push({ kind: "card-field", path: record.taskPath, field: key });
                                }
                            }
                        }
                    }
                }
            }
            const equation = mdCount + cardCount - pairCount;
            if (equation !== plan.records.length) {
                verificationErrors.push({ kind: "count-equation", mdCount, cardCount, pairCount, expected: plan.records.length, actual: equation });
            }
            const mergedProjectsAfter = readJsonSafe(projectsFile);
            if (!mergedProjectsAfter.ok) verificationErrors.push({ kind: "projects-json" });
            const boardAfter = readJsonSafe(boardFile);
            if (!boardAfter.ok) verificationErrors.push({ kind: "board-json" });
            const sourcesAfter = readJsonSafe(sourcesFile);
            if (!sourcesAfter.ok) verificationErrors.push({ kind: "sources-json" });
            const graphAfter = readJsonSafe(graphFile);
            if (!graphAfter.ok) verificationErrors.push({ kind: "graph-json" });
            const identitiesAfter = readJsonSafe(identitiesFile);
            if (!identitiesAfter.ok) verificationErrors.push({ kind: "identities-json" });
            if (verificationErrors.length) {
                journal.status = "failed";
                journal.verificationErrors = verificationErrors;
                journal.updatedAt = Date.now();
                writeJsonAtomic(journalFile, journal);
                throw new StorageError("MIGRATION_VERIFY_FAILED", "Migration verification failed: " + JSON.stringify(verificationErrors.slice(0, 3)), { errors: verificationErrors, journalPath: journalFile });
            }
            for (const entry of entries) entry.status = "verified";
            journal.status = "verified";
            journal.entries = entries;
            journal.updatedAt = Date.now();
            journal.verification = { mdCount, cardCount, pairCount, equation, records: plan.records.length, verified: true };
            writeJsonAtomic(journalFile, journal);
            return {
                ok: true, verified: true, already: false, exportChecksum: checksum, vaultId,
                backupPath, backupChecksum: checksum,
                target: {
                    vaultPath: paths.vaultPath, tasksPath: paths.tasksPath, indexPath: paths.indexPath,
                    tasksRelative: paths.tasksRelative, tasksSetting: paths.tasksSetting, indexSetting: paths.indexSetting,
                },
                counts: plan.counts, roles: plan.roles, verification: journal.verification,
                journalPath: journalFile, entries, projects: plan.projects, bindings: plan.bindings,
                board: plan.board, sources: plan.sources, sourceFolders: plan.sourceFolders,
                links: plan.links, graphGroups: plan.graphGroups, warnings: plan.warnings, conflicts: plan.conflicts,
                ambiguous: plan.ambiguous,
            };
        } catch (error: any) {
            if (journal && journal.status !== "verified") {
                journal.status = "failed";
                journal.updatedAt = Date.now();
                try { writeJsonAtomic(journalFile, journal); } catch {}
            }
            throw error;
        }
    });
}

function isDriveOrFsRootSafe(value: string): boolean {
    const resolved = path.resolve(value);
    const parsed = path.parse(resolved);
    const withSep = resolved.endsWith(path.sep) ? resolved : resolved + path.sep;
    return parsed.root.toLowerCase() === withSep.toLowerCase();
}

export async function migrationRollback(params: any = {}): Promise<any> {
    const paths = resolveTarget(params);
    const backupDir = resolveBackupDir(params.backupDir, paths);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const snapshotPath = path.join(backupDir, "rollback-" + stamp + "-" + crypto.randomBytes(3).toString("hex"));
    fs.mkdirSync(snapshotPath, { recursive: true });
    let filesCopied = 0;
    const copyTree = (source: string, dest: string) => {
        if (!fs.existsSync(source)) return;
        fs.mkdirSync(dest, { recursive: true });
        const entries = fs.readdirSync(source, { withFileTypes: true });
        for (const entry of entries) {
            const src = path.join(source, entry.name);
            const dst = path.join(dest, entry.name);
            if (entry.isDirectory()) copyTree(src, dst);
            else if (entry.isFile()) {
                fs.copyFileSync(src, dst);
                filesCopied++;
            }
        }
    };
    const vaultSnapshot = path.join(snapshotPath, "vault");
    copyTree(paths.vaultPath, vaultSnapshot);
    let tasksSnapshot: string | null = null;
    if (!samePath(paths.tasksPath, path.join(paths.vaultPath, ".rune")) && !isInsidePath(paths.vaultPath, paths.tasksPath)) {
        tasksSnapshot = path.join(snapshotPath, "tasks");
        copyTree(paths.tasksPath, tasksSnapshot);
    }
    const expectedFiles: string[] = [];
    const walk = (dir: string, rel: string) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === ".rune-vault" || entry.name === ".git" || entry.name === ".obsidian") continue;
            const full = path.join(dir, entry.name);
            const relPath = rel ? rel + "/" + entry.name : entry.name;
            if (entry.isDirectory()) walk(full, relPath);
            else if (entry.isFile()) expectedFiles.push(relPath);
        }
    };
    walk(paths.vaultPath, "");
    let missing = 0;
    for (const rel of expectedFiles) {
        if (!fs.existsSync(path.join(vaultSnapshot, rel))) missing++;
    }
    if (missing) throw new StorageError("ROLLBACK_VERIFY_FAILED", "Could not verify rollback snapshot; " + missing + " files missing.");
    writeJsonAtomic(path.join(snapshotPath, "rollback-report.json"), {
        createdAt: Date.now(), vaultPath: paths.vaultPath, tasksPath: paths.tasksPath,
        filesCopied, vaultSnapshot, tasksSnapshot,
        note: "New files were snapshotted; old Rune Store is unchanged. New changes are not copied back automatically.",
    });
    return {
        ok: true, snapshotPath, vaultSnapshot, tasksSnapshot, filesCopied, verified: true,
        note: "Новые файлы сохранены в отдельном снимке. Прежняя конфигурация возвращается без удаления копий; изменения из файлового режима не попадут в старый Store автоматически.",
    };
}

export function addAliasToContent(content: string, alias: string): string {
    const value = String(alias || "").trim();
    if (!value) return content;
    const fm = parseFrontmatter(content);
    if (!fm.hasFrontmatter || fm.yamlError) return content;
    if (fm.aliases.some((item) => item.trim().toLowerCase() === value.toLowerCase())) return content;
    const open = /^---[ \t]*\r?\n/.exec(content);
    if (!open) return content;
    const rest = content.slice(open[0].length);
    const close = /(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/.exec(rest);
    if (!close) return content;
    const headerText = rest.slice(0, close.index);
    const eol = /\r\n/.test(content) ? "\r\n" : "\n";
    const closeText = close[0].replace(/^\r?\n/, "");
    const tail = rest.slice(close.index + close[0].length);
    const lines = headerText ? headerText.split(/\r?\n/) : [];
    const quoted = JSON.stringify(value);
    let aliasesIndex = -1;
    for (let i = 0; i < lines.length; i++) {
        if (/^aliases\s*:/i.test(lines[i])) { aliasesIndex = i; break; }
    }
    if (aliasesIndex < 0) {
        lines.push("aliases:", "  - " + quoted);
    } else {
        const line = lines[aliasesIndex];
        const match = /^(aliases\s*:\s*)(.*)$/i.exec(line);
        const restValue = match ? match[2].trim() : "";
        if (restValue.startsWith("[") && restValue.endsWith("]")) {
            const inner = restValue.slice(1, -1).trim();
            lines[aliasesIndex] = (match[1] || "aliases: ") + "[" + (inner ? inner + ", " : "") + quoted + "]";
        } else if (!restValue) {
            lines.splice(aliasesIndex + 1, 0, "  - " + quoted);
        } else {
            lines.splice(aliasesIndex, 1, "aliases:", "  - " + restValue, "  - " + quoted);
        }
    }
    const newHeader = lines.join(eol);
    return open[0] + newHeader + eol + closeText + tail;
}
