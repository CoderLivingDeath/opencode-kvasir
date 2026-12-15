const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const { columnColors, columnsOf, fieldsOf, inScope, noteColumn, noteParts, notePreview, notesStores, normProject, noteTemplate, projectTitle, nextOrder, nextTimestamp, setNoteProp } = require("./model");
const { registerNotesTools } = require("./tools");
const { createNotesEmbeddings } = require("./embeddings");

const version = "0.1.0";
const button = (text, onPress, props) => ui.button({ text, onPress, size: "small", ...props });
const weak = (text) => ui.text(text, { size: 12, color: "text-weak" });

module.exports = plugin.defineWindow((ctx) => {
    const { App, Dialog, I18n, Images, Layout, Menu, Sessions, System, Tabs, Theme } = ctx.services;
    const { notes, toolsEnabled } = notesStores(ctx);
    const embeddings = createNotesEmbeddings(ctx, notes);
    const changed = ctx.CreateSignal();
    const search = ctx.CreateEditor();
    const dateTick = ctx.CreateSignal();
    const valuesTick = ctx.CreateSignal();
    const noteTitle = ctx.CreateEditor();
    const noteBody = ctx.CreateEditor();
    const sourceTitle = ctx.CreateEditor();
    const sourceValue = ctx.CreateEditor();
    const graphGroupQuery = ctx.CreateEditor();

    let scope;
    let view = "notes";
    let preview = false;
    let detailMode = "note";
    let overlay = false;
    let sidebarAnim = 0;
    let sidebarTarget = 0;
    let sidebarClock;
    let sidebarNote = null;
    let sidebarWidth = 360;
    let wideSidebarWidth = null;
    let overlayResize;
    let settingsResize;
    let boardMode = "kanban";
    let tableSort;
    let tableSettings = false;
    let tableGroup = "status";
    let groupFadeAt = 0;
    let groupFadeClock;
    const collapsedGroups = new Set();
    const collapsedNoteGroups = new Set();
    const collapsedSourceGroups = new Set();
    const collapsedFolders = new Set();
    let noteDrag = null;
    let folderHits = [];
    let lastEmptyMenuAt = 0;
    let lastBoardMenuAt = 0;
    let roadmapZoom = "month";
    let roadmapDate = new Date();
    let roadmapCustom = null;
    let picker = null;
    let valueEditor = null;
    const tableWidths = {};
    let columnResize;
    let kanbanResize;
    let kanbanGesture = null;
    let kanbanColumnGesture = null;
    let columnSnap = null;
    let columnSnapClock;
    let kanbanColumnPreview = 0;
    let kanbanColumnPreviewTarget = 0;
    let kanbanColumnPreviewClock;
    let kanbanScrollX = 0;
    const kanbanScrollY = new Map();
    let kanbanLanes = [];
    let kanbanPreview = { x: 0, y: 0 };
    let kanbanPreviewTarget = { x: 0, y: 0 };
    let kanbanPreviewClock;
    let kanbanSnapClock;
    let kanbanLayoutLockUntil = 0;
    let graphSimNodes = [];
    let graphSimEdges = [];
    let graphSimMap = new Map();
    let graphSignature = "";
    let graphHeat = 0;
    let graphClock;
    let graphDrag = null;
    let graphPanDrag = null;
    let graphZoom = 1;
    let graphPanX = 0;
    let graphPanY = 0;
    let graphShowLabels = true;
    let graphShowGhosts = true;
    let graphShowArrows = false;
    let graphLocalOnly = false;
    let graphSettingsOpen = false;
    let graphGravity = 6;
    let graphRepulsion = 15;
    let graphGroupColor = "accent";
    let graphSurfaceId;
    let graphViewport = { width: 320, height: 400 };
    let graphNodeHits = [];
    let graphPointerDrag = null;
    let kanbanReflow = { status: null, at: 0 };
    let kanbanSlotShift = null;
    const kanbanShiftTracks = new Map();
    let kanbanShiftClock;
    let kanbanSlotProgress = 1;
    let kanbanSlotKey = "";
    let kanbanDrop = { x: 0, y: 0, w: 0, h: 0, opacity: 0 };
    const moveFlashes = new Map();
    let moveFlashClock;
    const moveFlashTtl = 2200;
    let manualMove = null;
    let moveFlight = null;
    const moveFlights = [];
    let moveFlightClock;
    let previousNotes = notes.Get().notes;
    let kanbanPreviewW = 204;
    let kanbanPreviewH = 50;
    let lastResizePress;
    let tableFit;
    let noteId;
    let sourceId;
    let pending;
    let saveTask;
    let dbOverview = null;
    let dbOverviewError = "";
    let dbOverviewLoading = false;
    let dbReindexing = false;
    let appliedReading = Math.max(0, ...notes.Get().notes.map((item) => item.readAt || 0));
    let readPhase = 0;
    let readClock;
    const readTtl = 8000;

    function cleanStoredProjects() {
        const data = notes.Get();
        const list = Array.isArray(data.projects) ? data.projects : [];
        const cleaned = [...new Set(list
            .filter((item) => typeof item === "string" && item.trim())
            .map((item) => normProject(item))
            .filter((item) => item && item !== "null" && item !== "undefined"))];
        if (cleaned.length !== list.length) notes.Set({ ...data, projects: cleaned });
    }
    cleanStoredProjects();

    registerNotesTools(ctx, { notes, toolsEnabled, embeddings });

    for (const [editor, hasSelection, write] of [
        [noteTitle, () => !!noteId, writeNote],
        [noteBody, () => !!noteId, writeNote],
        [sourceTitle, () => !!sourceId, writeSource],
        [sourceValue, () => !!sourceId, writeSource],
    ]) {
        editor.Changed.Connect(() => { if (hasSelection()) schedule(write); });
        editor.FocusChanged.Connect((focused) => { if (!focused) flush(); });
    }
    for (const [editor, close] of [
        [noteTitle, () => selectNote(undefined)],
        [noteBody, () => selectNote(undefined)],
        [sourceTitle, () => selectSource(undefined)],
        [sourceValue, () => selectSource(undefined)],
    ]) {
        editor.KeyPressed.Connect((key) => { if (key === "Escape") close(); });
    }
    search.Changed.Connect(() => changed.Fire());
    notes.Changed.Connect(() => {
        refreshReadClock();
        const currentNotes = notes.Get().notes;
        const previousById = new Map(previousNotes.map((item) => [item.id, item]));
        for (const item of currentNotes) {
            const before = previousById.get(item.id);
            if (!before) continue;
            if (manualMove && manualMove.id === item.id && manualMove.status === item.status && Date.now() - manualMove.at < 2000) {
                manualMove = null;
                continue;
            }
            if (before.status !== item.status) {
                const sourceList = previousNotes
                    .filter((entry) => entry.status === before.status)
                    .sort((a, b) => (a.order || 0) - (b.order || 0));
                const sourceIndex = sourceList.findIndex((entry) => entry.id === item.id);
                const destinationIndex = currentNotes
                    .filter((entry) => entry.status === item.status)
                    .sort((a, b) => (a.order || 0) - (b.order || 0))
                    .findIndex((entry) => entry.id === item.id);
                const height = cardInfo(item).height;
                startMoveFlash(item.id);
                const fromLane = kanbanLanes.find((lane) => lane.column.id === before.status);
                const toLane = kanbanLanes.find((lane) => lane.column.id === item.status);
                if (fromLane && toLane) {
                    const fromItem = fromLane.items.find((entry) => entry.note.id === item.id)
                        || fromLane.items[Math.max(0, sourceIndex)];
                    const toItem = toLane.items[Math.max(0, destinationIndex)];
                    const toLast = toLane.items[toLane.items.length - 1];
                    for (const other of sourceList.slice(sourceIndex + 1)) startKanbanShift(other.id, height + 6);
                    const flight = {
                        note: item, id: item.id, status: item.status, height,
                        width: toLane.width - 18, fromWidth: fromLane.width - 18,
                        toIndex: destinationIndex,
                        from: {
                            x: fromLane.x + 9 - kanbanScrollX,
                            y: fromLane.cardsTop + (fromItem ? fromItem.y : 0),
                        },
                        to: {
                            x: toLane.x + 9 - kanbanScrollX,
                            y: toLane.cardsTop + (toItem
                                ? toItem.y
                                : (toLast ? toLast.y + toLast.height + 6 : 0)),
                        },
                        prepare: 0, start: Date.now(), end: Date.now() + 600,
                    };
                    moveFlights.push(flight);
                    moveFlight = flight;
                    if (!moveFlightClock) {
                        moveFlightClock = task.spawn(async () => {
                            while (moveFlights.length) {
                                const now = Date.now();
                                const finished = moveFlights.filter((entry) => now >= entry.end);
                                for (const entry of finished) {
                                    moveFlights.splice(moveFlights.indexOf(entry), 1);
                                    startMoveFlash(entry.note.id);
                                }
                                if (finished.length) kanbanLayoutLockUntil = now + 60;
                                moveFlight = moveFlights[moveFlights.length - 1] || null;
                                changed.Fire();
                                await task.wait(1 / 60);
                            }
                            moveFlight = null;
                            moveFlightClock = undefined;
                            changed.Fire();
                        });
                    }
                } else {
                    startMoveFlash(item.id);
                }
                continue;
            }
            if ((before.order || 0) === (item.order || 0) || before.updatedAt === item.updatedAt) continue;
            const lane = kanbanLanes.find((entry) => entry.column.id === item.status);
            if (!lane) { startMoveFlash(item.id); continue; }
            const oldList = previousNotes
                .filter((entry) => entry.status === before.status)
                .sort((a, b) => (a.order || 0) - (b.order || 0));
            const newList = currentNotes
                .filter((entry) => entry.status === item.status)
                .sort((a, b) => (a.order || 0) - (b.order || 0));
            const oldIndex = oldList.findIndex((entry) => entry.id === item.id);
            const newIndex = newList.findIndex((entry) => entry.id === item.id);
            if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) continue;
            const heightOf = (id) => lane.items.find((entry) => entry.note.id === id)?.height || 51;
            const slot = heightOf(item.id) + 6;
            let newY = lane.cardsTop;
            for (let i = 0; i < newIndex; i++) newY += heightOf(newList[i].id) + 6;
            const oldItem = lane.items.find((entry) => entry.note.id === item.id);
            const oldY = lane.cardsTop + (oldItem?.y || 0);
            startKanbanShift(item.id, oldY - newY);
            startMoveFlash(item.id);
            for (const other of oldList) {
                if (other.id === item.id) continue;
                const otherOld = oldList.findIndex((entry) => entry.id === other.id);
                const otherNew = newList.findIndex((entry) => entry.id === other.id);
                if (otherOld === otherNew) continue;
                startKanbanShift(other.id, (otherOld - otherNew) * slot);
            }
            continue;
        }
        previousNotes = currentNotes;
        refreshReadClock();
        const target = notes.Get().notes.reduce((best, item) => (item.readAt || 0) > (best.readAt || 0) ? item : best, {});
        if ((target.readAt || 0) > appliedReading) {
            appliedReading = target.readAt;
            if (view !== "graph" && !inScope(target, scope)) scope = target.project || null;
            refreshReadClock();
        }
        const note = currentNote();
        if (note && !noteTitle.Focused() && !noteBody.Focused() &&
            (note.title !== noteTitle.Text() || note.body !== noteBody.Text())) {
            noteTitle.SetText(note.title);
            noteBody.SetText(note.body);
        }
        const source = currentSource();
        if (source && !sourceTitle.Focused() && !sourceValue.Focused() &&
            (source.title !== sourceTitle.Text() || source.value !== sourceValue.Text())) {
            sourceTitle.SetText(source.title);
            sourceValue.SetText(source.value);
        }
        changed.Fire();
    });
    Tabs.Changed.Connect(() => changed.Fire());
    ctx.Disposing.Connect(flush);
    ctx.Disposing.Connect(stopReadClock);

    function freshRead() {
        const now = Date.now();
        return freshFlash() || notes.Get().notes.some((item) => item.readAt && now - item.readAt < readTtl);
    }

    function readPanelVisible() {
        const panel = Layout.PanelState("main");
        return panel === "visible" || panel === "selected";
    }

    function stopReadClock() {
        if (readClock) {
            task.cancel(readClock);
            readClock = undefined;
        }
    }

    function refreshReadClock() {
        if (readClock || !freshRead() || !readPanelVisible()) return;
        readClock = task.spawn(async () => {
            while (freshRead() && readPanelVisible()) {
                const reduced = App.ReducedMotion();
                const dt = await task.wait(reduced ? 0.1 : 1 / 60);
                if (!freshRead() || !readPanelVisible()) break;
                if (!reduced) readPhase = (readPhase + dt / 5) % 1;
                changed.Fire();
            }
            changed.Fire();
            readClock = undefined;
        });
    }

    function readBorder(width, height, base = "accent", bright = "text-strong") {
        const perimeter = 2 * (width + height);
        if (perimeter <= 0) return [];
        // Same running border as the Board plugin: a short comet that stays visible on every edge.
        const tail = Math.min(70, perimeter / 6);
        const head = readPhase * perimeter;
        const clear = ui.hex("#00000000");
        const edges = [
            { key: "top", start: 0, length: width, pin: { top: 0, left: 0 }, alongX: true, forward: true, angle: 90 },
            { key: "right", start: width, length: height, pin: { top: 0, right: 0 }, alongX: false, forward: true, angle: 180 },
            { key: "bottom", start: width + height, length: width, pin: { bottom: 0, left: 0 }, alongX: true, forward: false, angle: 270 },
            { key: "left", start: width * 2 + height, length: height, pin: { top: 0, left: 0 }, alongX: false, forward: false, angle: 0 },
        ];
        return edges.map(({ key, start: edgeStart, length, pin, alongX, forward, angle }) => {
            let local = head - edgeStart;
            if (local < 0) local += perimeter;
            if (local > length + tail) return null;
            const offset = forward ? local - tail : length - local;
            return ui.box({
                key: "read-" + key, pin, w: alongX ? length : 2, h: alongX ? 2 : length, clip: true,
            }, [ui.box({
                key: "read-beam",
                pin: alongX ? { left: offset, top: 0 } : { left: 0, top: offset },
                w: alongX ? tail : 2, h: alongX ? 2 : tail,
                gradient: [clear, base, "accent", bright, clear], angle,
            })]);
        }).filter(Boolean);
    }

    function schedule(write) {
        pending = write;
        if (saveTask) return;
        saveTask = task.spawn(async () => {
            await task.wait(0.35);
            saveTask = undefined;
            const run = pending;
            pending = undefined;
            if (run) run();
        });
    }

    function flush() {
        const run = pending;
        pending = undefined;
        if (saveTask) {
            task.cancel(saveTask);
            saveTask = undefined;
        }
        if (run) run();
    }

    function hasNote(note) {
        return noteParts(note.body).content.trim().length > 0;
    }

    function noteIsTask(note) {
        if (typeof note.isTask === "boolean") return note.isTask;
        // Legacy notes: a filled task field means it was being used as a task.
        const props = noteParts(note.body).props || {};
        return fieldsOf(notes.Get()).some((field) => String(props[field.key] || "").trim());
    }

    function readFade(note) {
        if (!note.readAt) return 0;
        const age = Date.now() - note.readAt;
        if (age >= readTtl) return 0;
        return Math.max(0, Math.min(1, age / 200, (readTtl - age) / 1200));
    }

    function readGlow(note) {
        const fade = readFade(note);
        if (!fade) return undefined;
        const accent = Theme.Resolve("accent").slice(0, 7);
        return ui.hex(accent + Math.round(fade * 255).toString(16).padStart(2, "0"));
    }

    function readOverlay(note, width, height) {
        const fade = readFade(note);
        if (!fade) return [];
        return [ui.box({
            key: "read-beam", pin: { left: 0, top: 0, right: 0, bottom: 0 }, opacity: fade,
        }, App.ReducedMotion() ? [] : readBorder(width, height))];
    }

    function readTint(note) {
        const fade = readFade(note);
        if (!fade) return [];
        return [ui.box({
            key: "read-tint", pin: { left: 0, top: 0, right: 0, bottom: 0 },
            fill: ui.hex("#00000026"), opacity: fade,
        })];
    }

    function flashInfo(note) {
        const now = Date.now();
        if (note.deletedAt) {
            const age = now - note.deletedAt;
            if (age >= 900) return null;
            return { kind: "remove", fade: Math.max(0, Math.min(1, age / 120, (900 - age) / 400)) };
        }
        const born = note.highlightAt || note.createdAt;
        if (born) {
            const age = now - born;
            if (age >= 1400) return null;
            return { kind: "add", fade: Math.max(0, Math.min(1, age / 120, (1400 - age) / 500)) };
        }
        return null;
    }

    function noteFlash(note) {
        const info = flashInfo(note);
        if (!info) return undefined;
        const color = Theme.Resolve(info.kind === "add" ? "status-success" : "status-danger").slice(0, 7);
        return ui.hex(color + Math.round(info.fade * 255).toString(16).padStart(2, "0"));
    }

    function flashOverlay(note, width, height) {
        const info = flashInfo(note);
        if (!info) return [];
        const token = info.kind === "add" ? "status-success" : "status-danger";
        const tint = ui.hex(Theme.Resolve(token).slice(0, 7) + "33");
        return [
            ui.box({ key: "flash-tint", pin: { left: 0, top: 0, right: 0, bottom: 0 }, fill: tint, opacity: info.fade, radius: 6 }),
            ui.box({
                key: "flash-beam", pin: { left: 0, top: 0, right: 0, bottom: 0 }, opacity: info.fade,
            }, App.ReducedMotion() ? [] : readBorder(width, height, token, "text-strong")),
        ];
    }

    function startMoveFlash(noteId) {
        moveFlashes.set(noteId, Date.now());
        if (moveFlashClock) return;
        moveFlashClock = task.spawn(async () => {
            while (moveFlashes.size) {
                const now = Date.now();
                for (const [id, at] of moveFlashes) {
                    if (now - at >= moveFlashTtl) moveFlashes.delete(id);
                }
                changed.Fire();
                await task.wait(1 / 60);
            }
            moveFlashClock = undefined;
        });
    }

    function moveFade(note) {
        const at = moveFlashes.get(note.id);
        if (!at) return 0;
        const age = Date.now() - at;
        if (age >= moveFlashTtl) return 0;
        return Math.max(0, Math.min(1, (moveFlashTtl - age) / 500));
    }

    function moveOverlay(note, width, height) {
        const fade = moveFade(note);
        if (!fade) return [];
        return [
            ui.box({
                key: "move-frame", pin: { left: 0, top: 0, right: 0, bottom: 0 },
                border: "accent", borderWidth: 1, radius: 6, opacity: fade,
            }),
            ui.box({
                key: "move-beam", pin: { left: 0, top: 0, right: 0, bottom: 0 }, opacity: fade,
            }, App.ReducedMotion() ? [] : readBorder(width, height, "accent", "text-strong")),
        ];
    }

    function freshFlash() {
        const now = Date.now();
        return moveFlights.some((flight) => now < flight.end)
            || Array.from(moveFlashes.values()).some((at) => now - at < moveFlashTtl)
            || notes.Get().notes.some((note) =>
            (note.deletedAt && now - note.deletedAt < 900) ||
            ((note.highlightAt || note.createdAt) && now - (note.highlightAt || note.createdAt) < 1400));
    }

    function createNoteFor(note) {
        if (hasNote(note)) return openNote(note.id);
        const body = (note.body.endsWith("\n") ? note.body : note.body + "\n") + "\n## Description\n";
        updateNote(note.id, { body, highlightAt: Date.now() });
        openNote(note.id, "note");
    }

    function writeNote() {
        const note = currentNote();
        if (!note) return;
        const title = noteTitle.Text();
        const body = noteBody.Text();
        if (title === note.title && body === note.body) return;
        updateNote(note.id, { title, body });
    }

    function writeSource() {
        const source = currentSource();
        if (!source) return;
        const title = sourceTitle.Text();
        const value = sourceValue.Text();
        if (title === source.title && value === source.value) return;
        updateSource(source.id, { title, value });
    }

    function updateNote(id, patch) {
        const data = notes.Get();
        notes.Set({
            ...data,
            notes: data.notes.map((item) => item.id === id ? { ...item, ...patch, updatedAt: nextTimestamp(item) } : item),
        });
    }

    function updateSource(id, patch) {
        const data = notes.Get();
        notes.Set({ ...data, sources: data.sources.map((item) => item.id === id ? { ...item, ...patch } : item) });
    }

    function currentNote() {
        return notes.Get().notes.find((item) => item.id === noteId);
    }

    function currentSource() {
        return notes.Get().sources.find((item) => item.id === sourceId);
    }

    function activeScope() {
        if (scope === undefined) scope = normProject(Sessions.Routed()?.directory);
        return scope;
    }

    function scopes() {
        const seen = new Set();
        const paths = [];
        for (const tab of Tabs.List()) {
            const directory = normProject(tab.directory);
            if (directory && !seen.has(directory)) {
                seen.add(directory);
                paths.push(directory);
            }
        }
        for (const item of [...notes.Get().notes, ...notes.Get().sources]) {
            if (item.project && !seen.has(item.project)) {
                seen.add(item.project);
                paths.push(item.project);
            }
        }
        const stored = Array.isArray(notes.Get().projects) ? notes.Get().projects : [];
        for (const item of stored) {
            if (typeof item !== "string") continue;
            const directory = normProject(item);
            if (directory && directory !== "null" && directory !== "undefined" && !seen.has(directory)) {
                seen.add(directory);
                paths.push(directory);
            }
        }
        const names = {};
        for (const path of paths) names[projectTitle(path)] = (names[projectTitle(path)] || 0) + 1;
        return [
            { value: "global", label: "Global" },
            ...paths.map((path) => ({ value: path, label: names[projectTitle(path)] > 1 ? path : projectTitle(path) })),
        ];
    }

    const folderKind = () => (view === "sources" ? "source" : "note");
    const foldersKey = (kind) => (kind === "source" ? "sourceFolders" : "folders");

    function foldersOf(kind = "note", data = notes.Get()) {
        const list = data[foldersKey(kind)];
        return Array.isArray(list) ? list : [];
    }

    function setFolders(kind, list) {
        const data = notes.Get();
        notes.Set({ ...data, [foldersKey(kind)]: list });
    }

    function folderOptions(kind = "note", excludeId) {
        const folders = foldersOf(kind);
        const rows = [];
        const walk = (parentId, depth) => {
            const children = folders
                .filter((folder) => (folder.parentId || null) === (parentId || null) && folder.id !== excludeId)
                .sort((a, b) => a.title.localeCompare(b.title));
            for (const folder of children) {
                rows.push({ value: folder.id, label: "  ".repeat(depth) + folder.title });
                walk(folder.id, depth + 1);
            }
        };
        walk(null, 0);
        return rows;
    }

    async function addFolder(parentId, kind = folderKind()) {
        const title = (await Dialog.PromptAsync({
            title: parentId ? "New subfolder" : "New folder",
            placeholder: "Folder name",
        }))?.trim();
        if (!title) return;
        setFolders(kind, [...foldersOf(kind), { id: System.RandomId(), title, parentId: parentId || null }]);
    }

    async function renameFolder(folder, kind = folderKind()) {
        const title = (await Dialog.PromptAsync({ title: "Rename folder", initial: folder.title }))?.trim();
        if (!title) return;
        setFolders(kind, foldersOf(kind).map((item) => item.id === folder.id ? { ...item, title } : item));
    }

    async function removeFolder(folder, kind = folderKind()) {
        const confirmed = await Dialog.ConfirmAsync({
            title: "Delete folder?", body: folder.title, destructive: true, confirmLabel: "Delete",
        });
        if (!confirmed) return;
        const parent = folder.parentId || null;
        const data = notes.Get();
        const itemKey = kind === "source" ? "sources" : "notes";
        notes.Set({
            ...data,
            [foldersKey(kind)]: foldersOf(kind, data)
                .filter((item) => item.id !== folder.id)
                .map((item) => item.parentId === folder.id ? { ...item, parentId: parent } : item),
            [itemKey]: data[itemKey].map((item) => item.folderId === folder.id ? { ...item, folderId: parent } : item),
        });
    }

    function menuAt(at, fallbackKey) {
        return at && Number.isFinite(at.x) && Number.isFinite(at.y)
            ? { x: at.x, y: at.y }
            : { anchorKey: fallbackKey };
    }

    async function folderMenu(folder, at) {
        const sourceMode = view === "sources";
        const kind = sourceMode ? "source" : "note";
        const choice = await Menu.OpenAsync({
            ...menuAt(at, "folder-menu-" + folder.id), label: folder.title,
            items: [
                { id: "rename", title: "Rename" },
                { id: "delete", title: "Delete", danger: true },
                { kind: "separator" },
                { id: "new", title: sourceMode ? "New source" : "New note" },
                { id: "sub", title: "New subfolder" },
            ],
        });
        if (choice === "new") {
            collapsedFolders.delete(folder.id);
            if (sourceMode) createSource(folder.id);
            else createNote(folder.id);
        } else if (choice === "sub") addFolder(folder.id, kind);
        else if (choice === "rename") renameFolder(folder, kind);
        else if (choice === "delete") removeFolder(folder, kind);
    }

    function treeDrag(event, item) {
        if (event.phase === "down") {
            noteDrag = {
                kind: item.kind, id: item.id, top: item.top, label: item.label, width: item.width,
                dy: 0, target: null, active: false,
            };
            return;
        }
        if (!noteDrag || noteDrag.id !== item.id) return;
        if (event.cancelled) {
            noteDrag = null;
            changed.Fire();
            return;
        }
        if (event.phase === "up") {
            const target = noteDrag.target;
            const wasActive = noteDrag.active;
            noteDrag = null;
            if (!wasActive) {
                if (item.kind === "source") selectSource(item.id);
                else {
                    overlay = true;
                    detailMode = "note";
                    selectNote(item.id);
                }
                changed.Fire();
                return;
            }
            if (target) {
                if (item.kind === "source") updateSource(item.id, { folderId: target });
                else updateNote(item.id, { folderId: target });
            }
            changed.Fire();
            return;
        }
        const dy = event.dy || 0;
        if (!noteDrag.active && Math.abs(dy) < 4) return;
        noteDrag.active = true;
        noteDrag.dy = dy;
        const pointerY = item.top + 12 + dy;
        const hit = folderHits.find((entry) => pointerY >= entry.top && pointerY <= entry.top + entry.height);
        noteDrag.target = hit ? hit.id : null;
        changed.Fire();
    }

    function setScope(value) {
        flush();
        scope = value === "global" ? null : value;
        if (noteId && !inScope(currentNote(), scope)) selectNote(undefined);
        if (sourceId && !inScope(currentSource(), scope)) selectSource(undefined);
        changed.Fire();
        if (view === "db") loadDbOverview();
    }

    async function addProject() {
        let picked;
        const Workspace = ctx.services.Workspace;
        if (Workspace && typeof Workspace.PickDirectoryAsync === "function") {
            try {
                picked = await Workspace.PickDirectoryAsync({ title: "Add project folder" });
            } catch {}
        }
        if (picked === undefined) {
            const answer = await Dialog.PromptAsync({
                title: "Add project",
                placeholder: "C:\\path\\to\\project",
            });
            picked = answer;
        }
        if (typeof picked !== "string" || picked === null) return;
        const cleaned = picked.trim().replace(/^["']+|["']+$/g, "");
        if (!cleaned) return;
        const directory = normProject(cleaned);
        if (!directory || directory === "null" || directory === "undefined") return;
        const data = notes.Get();
        const stored = Array.isArray(data.projects) ? data.projects : [];
        if (!stored.includes(directory)) {
            notes.Set({ ...data, projects: [...stored, directory] });
        }
        setScope(directory);
    }

    function setPreview(value) {
        if (value === preview) return;
        flush();
        preview = value;
        changed.Fire();
    }

    function setView(next) {
        if (next === view || (next !== "notes" && next !== "board" && next !== "sources" && next !== "graph" && next !== "db")) return;
        flush();
        view = next;
        const item = next === "sources"
            ? currentSource()
            : ((next === "notes" || next === "board" || next === "graph") && overlay ? currentNote() : null);
        setSidebarOpen(!!item);
        if (next === "db") loadDbOverview();
        changed.Fire();
    }

    async function loadDbOverview() {
        if (dbOverviewLoading) return;
        dbOverviewLoading = true;
        dbOverviewError = "";
        changed.Fire();
        try {
            dbOverview = await embeddings.overview({ limit: 200, scope_key: activeScope() || "global" });
        } catch (error) {
            dbOverviewError = String((error && error.message) || error);
        }
        dbOverviewLoading = false;
        changed.Fire();
    }

    async function reindexFromDb() {
        if (dbReindexing) return;
        flush();
        dbReindexing = true;
        dbOverviewError = "";
        changed.Fire();
        try {
            await embeddings.reindex();
            dbOverview = await embeddings.overview({ limit: 200, scope_key: activeScope() || "global" });
        } catch (error) {
            dbOverviewError = String((error && error.message) || error);
        }
        dbReindexing = false;
        changed.Fire();
    }

    function toggleFieldSettings() {
        if (!tableSettings) {
            overlay = false;
            setSidebarOpen(false);
        }
        tableSettings = !tableSettings;
        changed.Fire();
    }

    function setBoardMode(next) {
        if (next === boardMode || (next !== "kanban" && next !== "table" && next !== "roadmap")) return;
        boardMode = next;
        changed.Fire();
    }

    async function groupMenu() {
        const allFields = fieldsOf(notes.Get());
        const choice = await Menu.OpenAsync({
            anchorKey: "table-group", label: "Group by",
            items: [
                { id: "", title: "None", checked: !tableGroup },
                { id: "status", title: "Status", checked: tableGroup === "status" },
                ...allFields.map((field) => ({ id: field.key, title: field.label, checked: tableGroup === field.key })),
            ],
        });
        if (choice === undefined || choice === null) return;
        tableGroup = choice;
        groupFadeAt = Date.now();
        if (!groupFadeClock) {
            groupFadeClock = task.spawn(async () => {
                while (Date.now() - groupFadeAt < 200) {
                    changed.Fire();
                    await task.wait(1 / 60);
                }
                groupFadeAt = 0;
                groupFadeClock = undefined;
                changed.Fire();
            });
        }
        changed.Fire();
    }

    function toggleSort(key) {
        tableSort = tableSort?.key === key ? { key, desc: !tableSort.desc } : { key, desc: false };
        changed.Fire();
    }

    function setSidebarOpen(open) {
        const target = open ? 1 : 0;
        if (sidebarTarget === target && sidebarClock) return;
        sidebarTarget = target;
        if (sidebarClock) {
            task.cancel(sidebarClock);
            sidebarClock = undefined;
        }
        if (App.ReducedMotion()) {
            sidebarAnim = target;
            if (!target) sidebarNote = null;
            changed.Fire();
            return;
        }
        const from = sidebarAnim;
        const start = Date.now();
        sidebarClock = task.spawn(async () => {
            while (true) {
                const p = Math.min(1, (Date.now() - start) / 320);
                const eased = 0.5 - Math.cos(Math.PI * p) / 2;
                sidebarAnim = from + (sidebarTarget - from) * eased;
                changed.Fire();
                if (p >= 1) break;
                await task.wait(1 / 60);
            }
            sidebarAnim = sidebarTarget;
            sidebarClock = undefined;
            if (sidebarTarget === 0) sidebarNote = null;
            changed.Fire();
        });
    }

    function selectNote(id) {
        flush();
        noteId = id;
        const note = notes.Get().notes.find((item) => item.id === id);
        if (note?.deletedAt) return;
        if (id === undefined) {
            overlay = false;
            setSidebarOpen(false);
        } else {
            overlay = true;
            sidebarNote = note;
            setSidebarOpen(true);
        }
        noteTitle.SetText(note?.title ?? "");
        noteBody.SetText(note?.body ?? "");
        changed.Fire();
    }

    function selectSource(id) {
        flush();
        sourceId = id;
        const source = notes.Get().sources.find((item) => item.id === id);
        if (id === undefined) setSidebarOpen(false);
        else if (source) setSidebarOpen(true);
        sourceTitle.SetText(source?.title ?? "");
        sourceValue.SetText(source?.value ?? "");
        changed.Fire();
    }

    function create() {
        if (view === "sources") createSource();
        else if (view === "board") createTask();
        else createNote();
    }

    async function boardMenu(event, anchor = "kanban-workspace") {
        const now = Date.now();
        if (now - lastBoardMenuAt < 150) return;
        lastBoardMenuAt = now;
        const items = view === "sources"
            ? [{ id: "new-source", title: "New source" }, { id: "new-folder", title: "New folder" }]
            : view === "board"
                ? [{ id: "new-task", title: "New task" }, { id: "new-column", title: "New column" }]
                : view === "db"
                    ? [{ id: "db-refresh", title: "Refresh" }, { id: "db-reindex", title: "Reindex" }]
                    : [{ id: "new-note", title: "New note" }, { id: "new-folder", title: "New folder" }];
        const choice = await Menu.OpenAsync({ ...menuAt(event, anchor), label: "Notes", items });
        if (choice === "new-note") createNote();
        else if (choice === "new-source") createSource();
        else if (choice === "new-folder") addFolder(null, view === "sources" ? "source" : "note");
        else if (choice === "new-task") createTask();
        else if (choice === "new-column") addColumn();
        else if (choice === "db-refresh") loadDbOverview();
        else if (choice === "db-reindex") reindexFromDb();
    }

    async function emptyListMenu(event) {
        const now = Date.now();
        if (now - lastEmptyMenuAt < 150) return;
        lastEmptyMenuAt = now;
        const sourceMode = view === "sources";
        const choice = await Menu.OpenAsync({
            ...menuAt(event, "notes-list-empty"), label: sourceMode ? "Sources" : "Notes",
            items: [
                { id: "new", title: sourceMode ? "New source" : "New note" },
                { id: "folder", title: "New folder" },
            ],
        });
        if (choice === "new") create();
        else if (choice === "folder") addFolder(null);
    }

    async function createTask(status) {
        const title = (await Dialog.PromptAsync({ title: "New task", placeholder: "Task title" }))?.trim();
        if (!title) return;
        const data = notes.Get();
        const columns = columnsOf(data);
        const column = status || columns[0].id;
        const now = Date.now();
        const task = {
            id: System.RandomId(), title, body: noteTemplate(fieldsOf(data)), project: activeScope(),
            sourceIds: [], status: column, order: nextOrder(data.notes, column), isTask: true,
            createdAt: now, updatedAt: now, highlightAt: now,
        };
        notes.Set({ ...data, notes: [...data.notes, task] });
    }

    function createNote(folderId = null) {
        flush();
        const data = notes.Get();
        const columns = columnsOf(data);
        const column = columns[0].id;
        const now = Date.now();
        const note = {
            id: System.RandomId(), title: "", body: noteTemplate(fieldsOf(data)), project: activeScope(),
            sourceIds: [], status: column, order: nextOrder(data.notes, column), isTask: false,
            folderId: folderId || null,
            createdAt: now, updatedAt: now, highlightAt: now,
        };
        notes.Set({ ...data, notes: [...data.notes, note] });
        view = "notes";
        overlay = false;
        detailMode = "note";
        selectNote(note.id);
        noteTitle.Focus();
    }

    function createSource(folderId = null) {
        flush();
        const source = {
            id: System.RandomId(), title: "", kind: "url", value: "", project: activeScope(),
            folderId: folderId || null, createdAt: Date.now(),
        };
        const data = notes.Get();
        notes.Set({ ...data, sources: [...data.sources, source] });
        view = "sources";
        selectSource(source.id);
        sourceTitle.Focus();
    }

    async function removeNoteById(note) {
        const confirmed = await Dialog.ConfirmAsync({
            title: "Remove note?", body: note.title || "Untitled note", destructive: true, confirmLabel: "Remove",
        });
        if (!confirmed) return;
        const data = notes.Get();
        notes.Set({ ...data, notes: data.notes.map((item) => item.id === note.id ? { ...item, deletedAt: Date.now() } : item) });
        if (noteId === note.id) selectNote(undefined);
        task.spawn(async () => {
            await task.wait(0.9);
            notes.Set({ ...notes.Get(), notes: notes.Get().notes.filter((item) => item.id !== note.id) });
        });
    }

    async function removeNote() {
        const note = currentNote();
        if (note) await removeNoteById(note);
    }

    async function removeSourceById(source) {
        const confirmed = await Dialog.ConfirmAsync({
            title: "Remove source?", body: source.title || source.value, destructive: true, confirmLabel: "Remove",
        });
        if (!confirmed) return;
        const data = notes.Get();
        notes.Set({
            ...data,
            notes: data.notes.map((note) => (note.sourceIds || []).includes(source.id)
                ? { ...note, sourceIds: note.sourceIds.filter((id) => id !== source.id) }
                : note),
            sources: data.sources.filter((item) => item.id !== source.id),
        });
        if (sourceId === source.id) selectSource(undefined);
    }

    async function removeSource() {
        const source = currentSource();
        if (source) await removeSourceById(source);
    }

    async function moveToFolderMenu(item, kind, at) {
        const choice = await Menu.OpenAsync({
            ...menuAt(at, (kind === "note" ? "note-" : "source-") + item.id),
            label: "Move to folder",
            items: [
                { id: "", title: "Root", checked: !item.folderId },
                ...folderOptions(kind).map((option) => ({
                    id: option.value, title: option.label, checked: item.folderId === option.value,
                })),
            ],
        });
        if (choice === undefined || choice === null) return;
        if (kind === "note") updateNote(item.id, { folderId: choice || null });
        else updateSource(item.id, { folderId: choice || null });
    }

    async function noteContext(note, at) {
        const choice = await Menu.OpenAsync({
            ...menuAt(at, "note-" + note.id), label: note.title || "Note",
            items: [
                { id: "open", title: "Open" },
                { id: "rename", title: "Rename" },
                { id: "move", title: "Move to folder" },
                { id: "delete", title: "Delete", danger: true },
                { kind: "separator" },
                { id: "new-note", title: "New note" },
                { id: "new-folder", title: "New folder" },
            ],
        });
        if (choice === undefined || choice === null) return;
        if (choice === "new-note") createNote(note.folderId || null);
        else if (choice === "new-folder") addFolder(note.folderId || null, "note");
        else if (choice === "open") selectNote(note.id);
        else if (choice === "rename") {
            const title = await Dialog.PromptAsync({ title: "Rename note", initial: note.title });
            if (title === undefined) return;
            updateNote(note.id, { title: title.trim() });
        } else if (choice === "move") moveToFolderMenu(note, "note", at);
        else if (choice === "delete") removeNoteById(note);
    }

    async function sourceContext(source, at) {
        const choice = await Menu.OpenAsync({
            ...menuAt(at, "source-" + source.id), label: source.title || source.value || "Source",
            items: [
                { id: "open", title: "Open" },
                { id: "rename", title: "Rename" },
                { id: "move", title: "Move to folder" },
                { id: "delete", title: "Delete", danger: true },
                { kind: "separator" },
                { id: "new-source", title: "New source" },
                { id: "new-folder", title: "New folder" },
            ],
        });
        if (choice === undefined || choice === null) return;
        if (choice === "new-source") createSource(source.folderId || null);
        else if (choice === "new-folder") addFolder(source.folderId || null, "source");
        else if (choice === "open") selectSource(source.id);
        else if (choice === "rename") {
            const title = await Dialog.PromptAsync({ title: "Rename source", initial: source.title });
            if (title === undefined) return;
            updateSource(source.id, { title: title.trim() });
        } else if (choice === "move") moveToFolderMenu(source, "source", at);
        else if (choice === "delete") removeSourceById(source);
    }

    function toggleSource(note, id, checked) {
        const ids = new Set(note.sourceIds || []);
        if (checked) ids.add(id);
        else ids.delete(id);
        updateNote(note.id, { sourceIds: [...ids] });
    }

    function query() {
        return search.Text().trim().toLowerCase();
    }

    function visibleNotesFrom(list) {
        const text = query();
        return list
            .filter((note) => inScope(note, activeScope()))
            .filter((note) => !text || (note.title + " " + note.body).toLowerCase().includes(text))
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    function visibleNotes() {
        return visibleNotesFrom(notes.Get().notes);
    }

    function boardPendingMove() {
        for (const item of notes.Get().notes) {
            const before = previousNotes.find((entry) => entry.id === item.id);
            if (!before) continue;
            if (before.status !== item.status) return true;
            if ((before.order || 0) !== (item.order || 0) && before.updatedAt !== item.updatedAt) return true;
        }
        return false;
    }

    function visibleSources() {
        const text = query();
        return notes.Get().sources
            .filter((source) => inScope(source, activeScope()))
            .filter((source) => !text || (source.title + " " + source.value).toLowerCase().includes(text));
    }

    function openNote(id, mode = "task") {
        const target = notes.Get().notes.find((item) => item.id === id);
        if (!target || target.deletedAt) return;
        detailMode = mode;
        tableSettings = false;
        overlay = true;
        selectNote(id);
    }

    function setDetailMode(next) {
        if (next === detailMode || (next !== "task" && next !== "note")) return;
        detailMode = next;
        changed.Fire();
    }

    function resizeFieldSettings(event, limit) {
        if (event.cancelled) {
            settingsResize = undefined;
            return;
        }
        if (event.phase === "down") {
            settingsResize = { start: event.dx || 0, width: sidebarWidth };
            return;
        }
        if (event.phase === "up") {
            settingsResize = undefined;
            return;
        }
        if (!settingsResize) return;
        sidebarWidth = Math.max(280, Math.min(limit, settingsResize.width - ((event.dx || 0) - settingsResize.start)));
        changed.Fire();
    }

    function resizeOverlay(event, current, min, limit, wide) {
        if (event.phase === "down") {
            overlayResize = { start: event.dx || 0, width: current };
            return;
        }
        if (!overlayResize) return;
        if (event.cancelled) {
            overlayResize = undefined;
            return;
        }
        const next = Math.max(min, Math.min(limit, overlayResize.width - ((event.dx || 0) - overlayResize.start)));
        if (wide) wideSidebarWidth = next;
        else sidebarWidth = next;
        if (event.phase === "up") overlayResize = undefined;
        changed.Fire();
    }

    function moveTask(id, status, anchorId, after) {
        const data = notes.Get();
        const columns = columnsOf(data);
        if (!columns.some((column) => column.id === status)) return;
        const moving = data.notes.find((note) => note.id === id);
        if (!moving) return;
        const grouped = new Map(columns.map((column) => [column.id, []]));
        for (const note of data.notes) {
            if (note.id === id) continue;
            grouped.get(noteColumn(note, columns)).push(note);
        }
        for (const list of grouped.values()) list.sort((a, b) => (a.order || 0) - (b.order || 0));
        const target = grouped.get(status);
        const anchor = anchorId ? target.findIndex((note) => note.id === anchorId) : -1;
        const position = anchor < 0 ? target.length : anchor + (after ? 1 : 0);
        target.splice(position, 0, moving);
        const order = new Map();
        for (const list of grouped.values()) list.forEach((note, index) => order.set(note.id, index + 1));
        manualMove = { id, status, at: Date.now() };
        notes.Set({
            ...data,
            notes: data.notes.map((note) => {
                if (note.id === id) return { ...note, status, order: order.get(id), updatedAt: nextTimestamp(note) };
                if (order.has(note.id) && order.get(note.id) !== note.order) return { ...note, order: order.get(note.id) };
                return note;
            }),
        });
    }

    function moveNote(id, status) {
        moveTask(id, status);
    }

    function moveColumnTo(id, index) {
        const columns = columnsOf(notes.Get());
        const moving = columns.find((column) => column.id === id);
        if (!moving) return;
        const rest = columns.filter((column) => column.id !== id);
        rest.splice(Math.max(0, Math.min(index, rest.length)), 0, moving);
        setColumns(rest);
    }

    function resizeKanbanColumn(column, event) {
        if (event.cancelled) {
            kanbanResize = undefined;
            return;
        }
        if (event.phase === "down") {
            kanbanResize = { id: column.id, start: event.dx || 0, width: column.width || 220 };
            return;
        }
        if (!kanbanResize || kanbanResize.id !== column.id) return;
        const width = Math.max(160, Math.min(600, kanbanResize.width + (event.dx || 0) - kanbanResize.start));
        if (event.phase === "up") kanbanResize = undefined;
        setColumns(columnsOf(notes.Get()).map((item) => item.id === column.id ? { ...item, width } : item));
    }

    function setColumns(columns) {
        notes.Set({ ...notes.Get(), columns });
    }

    function moveColumn(id, step) {
        const columns = columnsOf(notes.Get());
        const index = columns.findIndex((column) => column.id === id);
        const target = index + step;
        if (index < 0 || target < 0 || target >= columns.length) return;
        const next = [...columns];
        const item = next[index];
        next[index] = next[target];
        next[target] = item;
        setColumns(next);
    }

    async function addColumn() {
        const title = (await Dialog.PromptAsync({ title: "New column", placeholder: "Column name" }))?.trim();
        if (!title) return;
        const columns = columnsOf(notes.Get());
        setColumns([...columns, {
            id: System.RandomId(), title,
            color: columnColors[columns.length % columnColors.length],
        }]);
    }

    async function removeColumn(column, columns) {
        if (columns.length < 2) return;
        const rest = columns.filter((item) => item.id !== column.id);
        const data = notes.Get();
        const affected = data.notes.filter((note) => noteColumn(note, columns) === column.id);
        let destination;
        if (affected.length) {
            destination = await Dialog.SelectAsync({
                title: "Remove " + column.title, body: "Choose where to move its notes.",
                options: rest.map((item) => ({ value: item.id, label: item.title })),
            });
            if (!destination) return;
        } else if (!await Dialog.ConfirmAsync({
            title: "Remove " + column.title + "?", destructive: true, confirmLabel: "Remove",
        })) {
            return;
        }
        let order = Math.max(0, ...data.notes.filter((note) => note.status === destination).map((note) => note.order || 0));
        const ids = new Set(affected.map((note) => note.id));
        notes.Set({
            ...data, columns: rest,
            notes: data.notes.map((note) => ids.has(note.id)
                ? { ...note, status: destination, order: ++order, updatedAt: nextTimestamp(note) }
                : note),
        });
    }

    async function columnMenu(column, index, count) {
        const choice = await Menu.OpenAsync({
            anchorKey: "kanban-menu-" + column.id, label: column.title,
            items: [
                { id: "rename", title: "Rename column" },
                { id: "color", title: "Change color" },
                { id: "left", title: "Move left", enabled: index > 0 },
                { id: "right", title: "Move right", enabled: index < count - 1 },
                { id: "remove", title: "Remove column", enabled: count > 1, danger: true },
                { kind: "separator" },
                { id: "new-task", title: "New task" },
                { id: "new-column", title: "New column" },
            ],
        });
        if (!choice) return;
        if (choice === "left") return moveColumn(column.id, -1);
        if (choice === "right") return moveColumn(column.id, 1);
        if (choice === "remove") return removeColumn(column, columnsOf(notes.Get()));
        if (choice === "new-task") return createTask(column.id);
        if (choice === "new-column") return addColumn();
        if (choice === "rename") {
            const title = (await Dialog.PromptAsync({ title: "Rename column", initial: column.title }))?.trim();
            if (title) setColumns(columnsOf(notes.Get()).map((item) => item.id === column.id ? { ...item, title } : item));
        }
        if (choice === "color") {
            const color = await Dialog.SelectAsync({
                title: "Column color", value: column.color,
                options: columnColors.map((value, i) => ({
                    value, label: ["Gray", "Blue", "Amber", "Accent", "Green", "Red"][i],
                })),
            });
            if (color) setColumns(columnsOf(notes.Get()).map((item) => item.id === column.id ? { ...item, color } : item));
        }
    }

    function cardFieldValues(note) {
        const props = noteParts(note.body).props || {};
        return fieldsOf(notes.Get())
            .filter((field) => field.show !== false)
            .map((field) => ({ field, value: props[field.key] || "" }))
            .filter((entry) => entry.value);
    }

    function cardDescription(body) {
        const source = noteParts(body).content || "";
        if (!source
            .replace(/^#{1,6}[ \t]+.*$/gm, " ")
            .replace(/```[\s\S]*?```/g, " ")
            .replace(/[#>*\-\s]+/g, "")
            .trim()) return "";
        return source
            .replace(/```[\s\S]*?```/g, " ")
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/\x60([^\x60]*)\x60/g, "$1")
            .replace(/\*\*(.*?)\*\*/g, "$1")
            .replace(/\*(.*?)\*/g, "$1")
            .replace(/~~(.*?)~~/g, "$1")
            .replace(/^[#>*\-\s]+/gm, " ")
            .replace(/\[[ xX]\]\s*/g, "")
            .replace(/\s+/g, " ")
            .trim();
    }

    function cardInfo(note) {
        const description = cardDescription(note.body);
        const values = cardFieldValues(note);
        const children = 1 + (description ? 1 : 0) + (values.length ? 1 : 0);
        return {
            description,
            values,
            height: 16 + 18 + (description ? 75 : 0) + (values.length ? values.length * 17 : 0) + 3 * (children - 1),
        };
    }

    function cardPriorityColor(field, value) {
        if (field.colors && field.colors[value]) return field.colors[value];
        if (field.key !== "priority" && field.label.toLowerCase() !== "priority") return null;
        const text = value.toLowerCase();
        if (/high|urgent|critical/.test(text)) return "status-danger";
        if (/low|later/.test(text)) return "status-success";
        if (/normal|medium|med/.test(text)) return "status-warning";
        return "accent";
    }

    function cardPropBlock(values) {
        const rows = [];
        values.forEach(({ field, value }, index) => {
            if (index > 0) {
                rows.push(ui.box({
                    key: "card-prop-rule-" + field.key, w: "full", h: 1, shrink: false, fill: "border-weak",
                }));
            }
            const color = cardPriorityColor(field, value);
            rows.push(ui.row({
                key: "card-prop-" + field.key, align: "center", gap: 4, w: "full", minW: 0, h: 16, shrink: false,
            }, [
                ui.text(field.label + ":", { size: 11, color: "text-base", truncate: true }),
                ui.text(value, { size: 11, color: valueColor(color), weight: "medium", grow: 1, minW: 0, truncate: true }),
            ]));
        });
        return ui.col({ key: "card-props", w: "full", gap: 0, shrink: false }, [
            ui.box({ key: "card-props-rule", w: "full", h: 1, shrink: false, fill: "border-weak" }),
            ...rows,
        ]);
    }

    function cardPreviewContent(note) {
        const info = cardInfo(note);
        return [
            ui.text(note.title || "Untitled note", { size: 12, weight: "medium", w: "full", truncate: true }),
            ...(info.description ? [ui.col({
                key: "card-desc", w: "full", h: 75, shrink: false, clip: true,
            }, [ui.text(info.description, {
                size: 11, color: "text-weak", lineHeight: 15, maxLines: 5, wrap: true, w: "full",
            })])] : []),
            ...(info.values.length ? [cardPropBlock(info.values)] : []),
        ];
    }

    function columnPreviewContent(lane) {
        return [
            ui.row({ align: "center", gap: 2, w: "full" }, [
                ui.box({ w: 7, h: 7, radius: 4, fill: lane.column.color }),
                ui.text(lane.column.title, { size: 12, weight: "medium", grow: 1, minW: 0, truncate: true }),
                ui.text(String(lane.cards.length), { size: 11, color: "text-weaker", tabular: true }),
            ]),
            ui.col({ key: "column-preview-cards", w: "full", grow: 1, minH: 0, gap: 6 }, lane.cards.map((note) =>
                ui.col({ key: "column-preview-card-" + note.id, w: "full", pad: 8, radius: 6, fill: "bg-base" }, [
                    ui.text(note.title || "Untitled note", { size: 12, w: "full", truncate: true }),
                ]))),
        ];
    }

    function moveKanbanPreview(x, y) {
        kanbanPreviewTarget = { x, y };
        if (kanbanPreviewClock) return;
        kanbanPreviewClock = task.spawn(async () => {
            while (kanbanGesture?.active) {
                const dx = kanbanPreviewTarget.x - kanbanPreview.x;
                const dy = kanbanPreviewTarget.y - kanbanPreview.y;
                if (Math.abs(dx) < 0.2 && Math.abs(dy) < 0.2) {
                    kanbanPreview = { ...kanbanPreviewTarget };
                } else {
                    kanbanPreview = { x: kanbanPreview.x + dx * 0.24, y: kanbanPreview.y + dy * 0.24 };
                }
                const target = kanbanGesture?.target;
                updateKanbanReflow(target);
                // Grow the slot only when entering another column; within a column it should slide between slots.
                const key = target ? target.status : "";
                if (key !== kanbanSlotKey) {
                    kanbanSlotKey = key;
                    kanbanSlotProgress = 0.08;
                }
                kanbanSlotProgress = Math.min(1, kanbanSlotProgress + 0.11);
                let drop = null;
                if (target) {
                    const lane = kanbanLanes.find((item) => item.column.id === target.status);
                    if (lane) {
                        const index = target.anchor ? lane.items.findIndex((item) => item.note.id === target.anchor) : -1;
                        const at = index < 0 ? lane.items.length : index;
                        const last = lane.items[lane.items.length - 1];
                        drop = {
                            x: lane.x + 8 - kanbanScrollX,
                            y: lane.cardsTop + (lane.items[at]?.y ?? (last ? last.y + last.height + 6 : 0))
                                - (kanbanScrollY.get(lane.column.id) || 0),
                            w: lane.width - 16,
                            h: kanbanGesture.height || 44,
                        };
                    }
                }
                if (drop) {
                    const k = 0.26;
                    kanbanDrop.x += (drop.x - kanbanDrop.x) * k;
                    kanbanDrop.y += (drop.y - kanbanDrop.y) * k;
                    kanbanDrop.w += (drop.w - kanbanDrop.w) * k;
                    kanbanDrop.h += (drop.h - kanbanDrop.h) * k;
                    kanbanDrop.opacity = Math.min(1, kanbanDrop.opacity + 0.18);
                    kanbanPreviewW += (drop.w - kanbanPreviewW) * k;
                    kanbanPreviewH += ((kanbanGesture.height || 44) - kanbanPreviewH) * k;
                } else {
                    kanbanDrop.opacity = Math.max(0, kanbanDrop.opacity - 0.18);
                }
                changed.Fire();
                await task.wait(1 / 60);
            }
            kanbanPreviewClock = undefined;
        });
    }

    function stopKanbanPreview() {
        if (kanbanPreviewClock) {
            task.cancel(kanbanPreviewClock);
            kanbanPreviewClock = undefined;
        }
    }

    function stopColumnSnap() {
        if (columnSnapClock) {
            task.cancel(columnSnapClock);
            columnSnapClock = undefined;
        }
        columnSnap = null;
    }

    function stopColumnPreview() {
        if (kanbanColumnPreviewClock) {
            task.cancel(kanbanColumnPreviewClock);
            kanbanColumnPreviewClock = undefined;
        }
    }

    function moveColumnPreview(x) {
        kanbanColumnPreviewTarget = x;
        if (kanbanColumnPreviewClock) return;
        kanbanColumnPreviewClock = task.spawn(async () => {
            while (kanbanColumnGesture?.active && !columnSnap) {
                const delta = kanbanColumnPreviewTarget - kanbanColumnPreview;
                if (Math.abs(delta) < 0.3) kanbanColumnPreview = kanbanColumnPreviewTarget;
                else kanbanColumnPreview += delta * 0.3;
                changed.Fire();
                await task.wait(1 / 60);
            }
            kanbanColumnPreviewClock = undefined;
        });
    }

    function columnPreviewX() {
        if (!columnSnap) return kanbanColumnPreview;
        const p = Math.min(1, (Date.now() - columnSnap.start) / (columnSnap.end - columnSnap.start));
        const ease = 0.5 - Math.cos(Math.PI * p) / 2;
        return columnSnap.from + (columnSnap.to - columnSnap.from) * ease;
    }

    function columnDragOrder(columns, drag) {
        if (!drag?.active) return columns;
        const moving = columns.find((column) => column.id === drag.id);
        if (!moving) return columns;
        const rest = columns.filter((column) => column.id !== drag.id);
        rest.splice(Math.max(0, Math.min(drag.target ?? 0, rest.length)), 0, moving);
        return rest;
    }

    function columnSlotX(columns, drag, target) {
        const order = columnDragOrder(columns, { ...drag, target });
        let x = 0;
        for (const column of order) {
            if (column.id === drag.id) break;
            x += (column.width || 220) + 6;
        }
        return x - kanbanScrollX;
    }

    function snapColumnTo(drag, target) {
        stopColumnSnap();
        stopColumnPreview();
        const columns = columnsOf(notes.Get());
        const to = columnSlotX(columns, drag, target);
        const from = kanbanColumnPreview;
        const start = Date.now();
        columnSnap = { from, to, start, end: start + 240 };
        columnSnapClock = task.spawn(async () => {
            while (columnSnap) {
                if (Date.now() >= columnSnap.end) {
                    columnSnap = null;
                    columnSnapClock = undefined;
                    kanbanColumnGesture = null;
                    moveColumnTo(drag.id, target);
                    changed.Fire();
                    return;
                }
                changed.Fire();
                await task.wait(1 / 60);
            }
            columnSnapClock = undefined;
        });
    }

    function stopKanbanSnap() {
        if (kanbanSnapClock) {
            task.cancel(kanbanSnapClock);
            kanbanSnapClock = undefined;
        }
    }

    function startKanbanShift(id, from) {
        if (Math.abs(from) < 0.5) return;
        kanbanShiftTracks.set(id, { from, at: Date.now(), duration: 240 });
        if (kanbanShiftClock) return;
        kanbanShiftClock = task.spawn(async () => {
            while (kanbanShiftTracks.size) {
                const now = Date.now();
                for (const [key, track] of kanbanShiftTracks) {
                    if (now - track.at >= track.duration) kanbanShiftTracks.delete(key);
                }
                changed.Fire();
                await task.wait(1 / 60);
            }
            kanbanShiftClock = undefined;
        });
    }

    function kanbanShiftValue(id) {
        const track = kanbanShiftTracks.get(id);
        if (!track) return 0;
        const p = Math.min(1, (Date.now() - track.at) / track.duration);
        const back = 1.2;
        const ease = 1 + (back + 1) * Math.pow(p - 1, 3) + back * Math.pow(p - 1, 2);
        return track.from * (1 - ease);
    }

    function kanbanSlotOffset() {
        if (!kanbanSlotShift) return 0;
        const p = Math.min(1, (Date.now() - kanbanSlotShift.at) / 240);
        if (p >= 1) { kanbanSlotShift = null; return 0; }
        const back = 1.2;
        const ease = 1 + (back + 1) * Math.pow(p - 1, 3) + back * Math.pow(p - 1, 2);
        return kanbanSlotShift.from * (1 - ease);
    }

    function clearKanbanShifts() {
        kanbanShiftTracks.clear();
        kanbanSlotShift = null;
        kanbanReflow = { status: null, at: 0 };
        if (kanbanShiftClock) {
            task.cancel(kanbanShiftClock);
            kanbanShiftClock = undefined;
        }
    }

    function kanbanSlotTop(lane, at) {
        const last = lane.items[lane.items.length - 1];
        return lane.cardsTop + (lane.items[at]?.y ?? (last ? last.y + last.height + 6 : 0));
    }

    function updateKanbanReflow(target) {
        const gesture = kanbanGesture;
        if (!gesture || !target) return;
        const lane = kanbanLanes.find((item) => item.column.id === target.status);
        if (!lane) return;
        const index = target.anchor ? lane.items.findIndex((item) => item.note.id === target.anchor) : -1;
        const at = index < 0 ? lane.items.length : index;
        const slot = (gesture.height || 44) * kanbanSlotProgress + 6;
        if (kanbanReflow.status === target.status) {
            if (kanbanReflow.at === at) return;
            for (let i = 0; i < lane.items.length; i++) {
                const delta = (i >= kanbanReflow.at ? slot : 0) - (i >= at ? slot : 0);
                if (delta) startKanbanShift(lane.items[i].note.id, delta);
            }
            kanbanSlotShift = { from: kanbanSlotTop(lane, kanbanReflow.at) - kanbanSlotTop(lane, at), at: Date.now() };
            kanbanReflow.at = at;
            return;
        }
        if (kanbanReflow.status) {
            const oldLane = kanbanLanes.find((item) => item.column.id === kanbanReflow.status);
            if (oldLane) {
                for (let i = 0; i < oldLane.items.length; i++) {
                    if (i >= kanbanReflow.at) startKanbanShift(oldLane.items[i].note.id, slot);
                }
            }
        }
        kanbanSlotShift = null;
        kanbanReflow = { status: target.status, at };
    }

    function snapKanbanPreviewTo(x, y, width, height, done) {
        stopKanbanPreview();
        stopKanbanSnap();
        const fromX = kanbanPreview.x;
        const fromY = kanbanPreview.y;
        const fromW = kanbanPreviewW;
        const fromH = kanbanPreviewH;
        const dropFrom = { x: kanbanDrop.x, y: kanbanDrop.y, w: kanbanDrop.w, h: kanbanDrop.h, opacity: kanbanDrop.opacity };
        const start = Date.now();
        const duration = 340;
        kanbanSnapClock = task.spawn(async () => {
            while (kanbanGesture?.active) {
                const p = Math.max(0, Math.min(1, (Date.now() - start) / duration));
                const back = 1.2;
                const ease = 1 + (back + 1) * Math.pow(p - 1, 3) + back * Math.pow(p - 1, 2);
                kanbanPreview = {
                    x: fromX + (x - fromX) * ease,
                    y: fromY + (y - fromY) * ease,
                };
                const sizeEase = p * p * (3 - 2 * p);
                kanbanPreviewW = fromW + (width - fromW) * sizeEase;
                kanbanPreviewH = fromH + (height - fromH) * sizeEase;
                kanbanDrop.x = dropFrom.x + (x - dropFrom.x) * ease;
                kanbanDrop.y = dropFrom.y + (y - dropFrom.y) * ease;
                kanbanDrop.w = dropFrom.w + ((width + 2) - dropFrom.w) * sizeEase;
                kanbanDrop.h = dropFrom.h + (height - dropFrom.h) * sizeEase;
                kanbanDrop.opacity = Math.min(1, dropFrom.opacity + 0.2);
                kanbanSlotProgress = Math.min(1, kanbanSlotProgress + 0.14);
                changed.Fire();
                if (p >= 1) break;
                await task.wait(1 / 60);
            }
            if (!kanbanGesture?.active) {
                kanbanSnapClock = undefined;
                return;
            }
            kanbanPreview = { x, y };
            kanbanPreviewW = width;
            kanbanPreviewH = height;
            kanbanDrop = { x, y, w: width + 2, h: height, opacity: 1 };
            kanbanSnapClock = undefined;
            changed.Fire();
            if (done) done();
        });
    }

    function cardGesture(event, note) {
        if (event.phase === "down") {
            const lane = kanbanLanes.find((item) => item.items.some((entry) => entry.note.id === note.id));
            const item = lane?.items.find((entry) => entry.note.id === note.id);
            if (!lane || !item) return;
            const startY = lane.cardsTop + item.y - (kanbanScrollY.get(lane.column.id) || 0);
            kanbanGesture = {
                id: note.id, note,
                x: lane.x + 8 - kanbanScrollX, y: startY,
                pressX: event.x || 0, pressY: event.y || 0, dx: 0, dy: 0,
                active: false, target: null, width: Math.min(204, lane.width - 16), height: item.height,
            };
            stopKanbanPreview();
            kanbanPreview = { x: lane.x + 8 - kanbanScrollX, y: startY };
            kanbanPreviewTarget = { ...kanbanPreview };
            kanbanPreviewW = Math.min(204, lane.width - 16);
            kanbanPreviewH = item.height;
            kanbanSlotProgress = 1;
            kanbanSlotKey = "";
            kanbanDrop = {
                x: lane.x + 8 - kanbanScrollX, y: startY,
                w: Math.min(204, lane.width - 16), h: item.height, opacity: 0,
            };
            clearKanbanShifts();
            return;
        }
        const drag = kanbanGesture;
        if (!drag || drag.id !== note.id) return;
        if (event.cancelled) { kanbanGesture = null; stopKanbanPreview(); changed.Fire(); return; }
        const dx = event.dx || 0;
        const dy = event.dy || 0;
        const moved = dx * dx + dy * dy >= 25;
        if (event.phase === "up") {
            const target = drag.active ? drag.target : null;
            if (target) {
                const lane = kanbanLanes.find((item) => item.column.id === target.status);
                if (lane) {
                    const index = target.anchor ? lane.items.findIndex((item) => item.note.id === target.anchor) : -1;
                    const at = index < 0 ? lane.items.length : index;
                    const last = lane.items[lane.items.length - 1];
                    const y = lane.cardsTop + (lane.items[at]?.y ?? (last ? last.y + last.height + 6 : 0))
                        - (kanbanScrollY.get(lane.column.id) || 0);
                    snapKanbanPreviewTo(
                        lane.x + 8 - kanbanScrollX, y,
                        Math.max(1, lane.width - 18), drag.height || 44,
                        () => {
                            moveTask(drag.id, target.status, target.anchor);
                            kanbanGesture = null;
                            clearKanbanShifts();
                            kanbanDrop.opacity = 0;
                            changed.Fire();
                        },
                    );
                    changed.Fire();
                    return;
                }
                task.spawn(async () => {
                    await task.wait(0.3);
                    moveTask(drag.id, target.status, target.anchor);
                    kanbanGesture = null;
                    stopKanbanPreview();
                    clearKanbanShifts();
                    kanbanDrop.opacity = 0;
                    changed.Fire();
                });
                changed.Fire();
                return;
            }
            kanbanGesture = null;
            stopKanbanPreview();
            clearKanbanShifts();
            kanbanSlotProgress = 1;
            kanbanSlotKey = "";
            kanbanDrop.opacity = 0;
            if (!drag.active && !moved) openNote(note.id);
            changed.Fire();
            return;
        }
        if (!drag.active && !moved) return;
        const wasActive = drag.active;
        drag.active = true;
        drag.dx = dx;
        drag.dy = dy;
        if (!wasActive) {
            // Close the source gap smoothly: the card is pinned out of flow on activation.
            const sourceLane = kanbanLanes.find((lane) => lane.items.some((entry) => entry.note.id === note.id));
            if (sourceLane) {
                const at = sourceLane.items.findIndex((entry) => entry.note.id === note.id);
                const slot = (drag.height || 44) + 6;
                for (const entry of sourceLane.items.slice(at + 1)) startKanbanShift(entry.note.id, slot);
            }
        }
        moveKanbanPreview(drag.x + dx, drag.y + dy);
        const pointerX = drag.x + drag.pressX + dx + kanbanScrollX;
        const pointerY = drag.y + drag.pressY + dy;
        const lane = kanbanLanes.find((item) => pointerX >= item.x && pointerX < item.x + item.width) ||
            kanbanLanes[kanbanLanes.length - 1];
        if (!lane) return;
        const laneScroll = kanbanScrollY.get(lane.column.id) || 0;
        let index = lane.items.length;
        for (let i = 0; i < lane.items.length; i++) {
            const top = lane.cardsTop + lane.items[i].y - laneScroll;
            if (pointerY < top + lane.items[i].height / 2) { index = i; break; }
        }
        let anchor = lane.items[index]?.note.id || null;
        if (anchor === drag.id) anchor = lane.items[index + 1]?.note.id || null;
        drag.target = { status: lane.column.id, anchor };
        changed.Fire();
    }

    function columnGesture(event, column) {
        if (event.phase === "down") {
            const lane = kanbanLanes.find((item) => item.column.id === column.id);
            if (!lane) return;
            stopColumnSnap();
            stopColumnPreview();
            kanbanColumnPreview = lane.x - kanbanScrollX;
            kanbanColumnPreviewTarget = kanbanColumnPreview;
            kanbanColumnGesture = {
                id: column.id, x: lane.x - kanbanScrollX, width: lane.width,
                pressX: event.x || 0, dx: 0, active: false, target: lane.index,
            };
            return;
        }
        const drag = kanbanColumnGesture;
        if (!drag || drag.id !== column.id) return;
        if (event.cancelled) {
            stopColumnPreview();
            kanbanColumnGesture = null;
            stopColumnSnap();
            changed.Fire();
            return;
        }
        const dx = event.dx || 0;
        const moved = Math.abs(dx) >= 8;
        if (event.phase === "up") {
            const target = drag.active ? drag.target : null;
            if (target !== null && target !== undefined) {
                snapColumnTo(drag, target);
                changed.Fire();
                return;
            }
            stopColumnPreview();
            kanbanColumnGesture = null;
            changed.Fire();
            return;
        }
        if (!drag.active && !moved) return;
        drag.active = true;
        drag.dx = dx;
        const pointerX = drag.x + drag.pressX + dx + kanbanScrollX;
        const others = kanbanLanes.filter((lane) => lane.column.id !== drag.id);
        let target = 0;
        for (const lane of others) if (pointerX > lane.x + lane.width / 2) target++;
        drag.target = target;
        moveColumnPreview(drag.x + dx);
        changed.Fire();
    }

    function cancelKanbanDrag() {
        if (!kanbanGesture && !kanbanColumnGesture) return;
        stopKanbanSnap();
        stopColumnSnap();
        stopColumnPreview();
        clearKanbanShifts();
        kanbanGesture = null;
        kanbanColumnGesture = null;
        changed.Fire();
    }

    function renderMoveFlights() {
        return moveFlights.flatMap((flight) => {
            const p = Math.max(0, Math.min(1, (Date.now() - flight.start) / (flight.end - flight.start)));
            const ease = 0.5 - Math.cos(Math.PI * p) / 2;
            const x = flight.from.x + (flight.to.x - flight.from.x) * ease;
            const y = flight.from.y + (flight.to.y - flight.from.y) * ease;
            const scale = 1 + Math.sin(Math.PI * p) * 0.025;
            const widthEase = p * p * (3 - 2 * p);
            const flightWidth = flight.fromWidth + (flight.width - flight.fromWidth) * widthEase;
            const sourceFade = 0.38 * Math.max(0, Math.min(1, (1 - p) / 0.12));
            return [
                ui.col({
                    key: "move-source-" + flight.id, pin: { left: flight.from.x, top: flight.from.y },
                    w: flight.fromWidth, h: flight.height, opacity: sourceFade, radius: 6,
                    fill: "surface-selected", border: "border-base", borderWidth: 1,
                    pad: 8, gap: 3, clip: 6,
                }, cardPreviewContent(flight.note)),
                ui.col({
                    key: "move-flight-" + flight.id, pin: { left: x, top: y }, w: flightWidth, h: flight.height,
                    opacity: 0.97, radius: 6, fill: "bg-base", border: "border-base", borderWidth: 1,
                    shadow: "floating", raise: true, pad: 8, gap: 3, clip: 6, scale,
                }, cardPreviewContent(flight.note)),
            ];
        });
    }

    function cardNote(note, cardWidth, shift) {
        const info = cardInfo(note);
        const cardSize = { width: cardWidth || 204, height: info.height };
        const selectedCard = note.id === noteId;
        const glow = noteFlash(note) || readGlow(note);
        const dragging = kanbanGesture?.active && kanbanGesture.id === note.id;
        const flying = moveFlights.some((flight) => flight.id === note.id);
        return ui.frame({
            key: "card-" + note.id, w: "full", h: cardSize.height, shrink: false, cursor: "grab",
            opacity: dragging || flying ? 0 : 1,
            pin: dragging || flying ? { left: 0, right: 0, top: 0 } : undefined,
            offset: shift ? { x: 0, y: shift } : undefined,
            role: "button", focusable: true, label: note.title || "Untitled note",
            keys: ["Enter", "Space"], onKey: () => openNote(note.id), onPress: () => openNote(note.id),
        }, [
            ui.col({
            key: "card-gesture-" + note.id, w: "full",
            onDrag: (event) => cardGesture(event, note),
        }, [ui.col({
            key: "card-body-" + note.id, w: "full", pad: 8, gap: 3, radius: 6,
            selected: selectedCard, fill: selectedCard ? undefined : "bg-base",
            border: selectedCard ? "accent" : "border-weak", borderWidth: selectedCard ? 2 : 1,
            hover: selectedCard ? "surface-selected" : "surface-hover", hoverTransition: 0.12,
            outline: glow,
            outlineWidth: glow ? (noteFlash(note) ? 3 : 1) : undefined,
            clip: 6,
        }, [
            ...readTint(note),
            ui.row({ align: "center", gap: 6, w: "full", minW: 0 }, [
                ui.text(note.title || "Untitled note", { size: 12, weight: "medium", grow: 1, minW: 0, truncate: true }),
                ...(readFade(note) > 0 ? [ui.box({
                    key: "read-dot-" + note.id, w: 5, h: 5, radius: 3, fill: "accent", opacity: readFade(note),
                })] : []),
            ]),
            ...(info.description ? [ui.col({
                key: "card-desc", w: "full", h: 75, shrink: false, clip: true,
            }, [ui.text(info.description, {
                size: 11, color: "text-weak", lineHeight: 15, maxLines: 5, wrap: true, w: "full",
            })])] : []),
            ...(info.values.length ? [cardPropBlock(info.values)] : []),
            ...readOverlay(note, cardSize.width, cardSize.height),
            ...flashOverlay(note, cardSize.width, cardSize.height),
            ...moveOverlay(note, cardSize.width, cardSize.height),
        ])])]);
    }

    function renderColumn(column, index, columns, items) {
        const allCards = items.filter((note) => noteColumn(note, columns) === column.id)
            .sort((a, b) => (a.order || 0) - (b.order || 0));
        const cards = allCards.filter((note) => !moveFlights.some((flight) => flight.id === note.id));
        const width = column.width || 220;
        const dragging = kanbanColumnGesture?.active && kanbanColumnGesture.id === column.id;
        const dropTarget = kanbanGesture?.active && kanbanGesture.target?.status === column.id ? kanbanGesture.target : null;
        const rows = cards.map((note) => cardNote(note, width - 18, kanbanShiftValue(note.id)));
        if (moveFlight && moveFlight.status === column.id) {
            const spreadP = Math.max(0, Math.min(1, (Date.now() - moveFlight.start) / 320));
            const progress = 0.08 + 0.92 * (0.5 - Math.cos(Math.PI * spreadP) / 2);
            if (progress > 0.02) {
                const at = Math.min(moveFlight.toIndex, rows.length);
                rows.splice(at, 0, ui.box({
                    key: "kanban-landing-spacer-" + column.id, w: "full", shrink: false,
                    h: Math.max(2, moveFlight.height * progress),
                    radius: 6, border: "accent", borderWidth: 1,
                    fill: "surface-selected", opacity: 0.7,
                }));
            }
        }
        if (dropTarget && kanbanSlotProgress > 0.02) {
            const at = dropTarget.anchor ? cards.findIndex((note) => note.id === dropTarget.anchor) : -1;
            rows.splice(at < 0 ? rows.length : at, 0, ui.box({
                key: "kanban-placeholder-" + column.id, w: "full", shrink: false,
                h: Math.max(2, (kanbanGesture.height || 44) * kanbanSlotProgress),
            }));
        }
        return ui.col({
            key: "kanban-column-" + column.id, w: width, shrink: false, h: "full", gap: 6, pad: 8,
            fill: "bg-weak", border: dropTarget ? "accent" : "border-weak", borderWidth: 1, radius: 8, clip: true,
            opacity: dragging ? 0.2 : 1, layout: !App.ReducedMotion(),
        }, [
            ui.row({ align: "center", gap: 2, w: "full", shrink: false }, [
                ui.row({
                    key: "title-" + column.id, align: "center", gap: 2, grow: 1, minW: 0, cursor: "grab",
                    onDrag: (event) => columnGesture(event, column),
                }, [
                    ui.box({ w: 7, h: 7, radius: 4, fill: column.color }),
                    ui.text(column.title, { size: 12, weight: "medium", grow: 1, minW: 0, truncate: true }),
                    ui.text(String(allCards.length), { size: 11, color: "text-weaker", tabular: true }),
                ]),
                button("+", () => createTask(column.id), { label: "New task in " + column.title, help: "New task", variant: "ghost" }),
                button("⋯", () => columnMenu(column, index, columns.length), {
                    key: "kanban-menu-" + column.id, label: column.title + " options", menuTrigger: true, variant: "ghost",
                }),
            ]),
            ui.col({
                key: "kanban-cards-" + column.id, w: "full", grow: 1, minH: 0, gap: 6, scrollY: true,
                onScroll: (event) => { kanbanScrollY.set(column.id, event.y || 0); },
                layout: !App.ReducedMotion() && !kanbanGesture?.active && !kanbanShiftTracks.size && !moveFlight && Date.now() >= kanbanLayoutLockUntil,
            },
                rows.length ? rows : [weak("Drop tasks here")]),
            ui.box({
                key: "kanban-resize-" + column.id, pin: { right: 0, top: 0, bottom: 0 }, w: 6,
                cursor: "col-resize", help: "Drag to resize", hover: "surface-hover",
                onDrag: (event) => resizeKanbanColumn(column, event),
            }),
        ]);
    }

    function renderKanban() {
        const columns = columnsOf(notes.Get());
        const items = boardPendingMove() ? visibleNotesFrom(previousNotes) : visibleNotes();
        const gap = 6;
        let x = 0;
        kanbanLanes = columns.map((column, index) => {
            const width = column.width || 220;
            const cards = items.filter((note) => noteColumn(note, columns) === column.id)
                .sort((a, b) => (a.order || 0) - (b.order || 0))
                .filter((note) => !(kanbanGesture?.active && kanbanGesture.id === note.id));
            let y = 0;
            const laneItems = cards.map((note) => {
                const info = cardInfo(note);
                const item = { note, y, height: info.height };
                y += info.height + gap;
                return item;
            });
            const lane = { index, column, x, width, cardsTop: 8 + 24 + gap, items: laneItems, cards };
            x += width + gap;
            return lane;
        });
        const cardDrag = kanbanGesture;
        const columnDrag = kanbanColumnGesture;
        const draggedLane = columnDrag ? kanbanLanes.find((lane) => lane.column.id === columnDrag.id) : null;
        const displayColumns = columnDragOrder(columns, columnDrag);
        return ui.frame({
            key: "kanban-workspace", direction: "box", w: "full", grow: 1, minH: 0, clip: true,
            keys: ["Escape"], onKey: cancelKanbanDrag,
            onContextMenu: (event) => boardMenu(event),
            onPress: (event) => { if (event.button === "right") boardMenu(event); },
        }, [
            ui.row({
                key: "kanban", w: "full", h: "full", minH: 0, gap, scrollX: true, layout: !App.ReducedMotion(),
                onScroll: (event) => { kanbanScrollX = event.x || 0; },
            }, displayColumns.map((column, index) => renderColumn(column, index, columns, items))),
            ...(kanbanDrop.opacity > 0.02 ? [ui.col({
                key: "kanban-drop-indicator",
                pin: { left: kanbanDrop.x, top: kanbanDrop.y },
                w: Math.max(2, kanbanDrop.w), h: Math.max(2, kanbanDrop.h),
                radius: 6, border: "accent", borderWidth: 1, fill: "surface-selected",
                opacity: kanbanDrop.opacity,
            })] : []),
            ...renderMoveFlights(),
            ...(cardDrag?.active ? [ui.col({
                key: "card-preview", pin: { left: kanbanPreview.x, top: kanbanPreview.y },
                w: kanbanPreviewW, h: kanbanPreviewH, opacity: 0.97, radius: 6, fill: "bg-base", border: "border-base",
                shadow: "floating", raise: true, pad: 8, gap: 3, clip: 6,
            }, cardPreviewContent(cardDrag.note))] : []),
            ...(columnDrag?.active && draggedLane ? [ui.col({
                key: "column-preview", pin: { left: columnPreviewX(), top: 0 },
                w: columnDrag.width, h: "full", opacity: 0.94, radius: 8, fill: "bg-weak",
                border: "border-base", shadow: "overlay", raise: true, pad: 8, gap: 6, clip: true,
            }, columnPreviewContent(draggedLane))] : []),
        ]);
    }

    function setProp(note, field, value) {
        const data = notes.Get();
        const body = setNoteProp(note.body, field.key, field.label, value);
        notes.Set({
            ...data,
            notes: data.notes.map((item) => item.id === note.id ? { ...item, body, updatedAt: nextTimestamp(item) } : item),
        });
    }

    function iso(date) {
        return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
    }

    function openDatePicker(mode, title, value, onApply) {
        const single = dateValue(value);
        let start = null;
        let end = null;
        if (mode === "daterange") {
            const parts = String(value || "").split("..");
            start = dateValue(parts[0]);
            end = dateValue(parts[1]);
        } else {
            start = single;
        }
        picker = {
            mode, title, value: single ? iso(single) : "",
            start, end, cursor: single || start || new Date(), onApply,
        };
        Dialog.Open("date-picker");
        dateTick.Fire();
    }

    function pickDay(day) {
        if (!picker) return;
        if (picker.mode === "date") picker.value = iso(day);
        else if (!picker.start || (picker.start && picker.end)) {
            picker.start = day;
            picker.end = null;
        } else if (day < picker.start) {
            picker.end = picker.start;
            picker.start = day;
        } else {
            picker.end = day;
        }
        dateTick.Fire();
    }

    function quickDates() {
        const now = new Date();
        const shift = (months, days) => months
            ? new Date(now.getFullYear(), now.getMonth() + months, now.getDate())
            : addDays(now, days);
        return [
            { label: "Today", date: shift(0, 0) },
            { label: "Tomorrow", date: shift(0, 1) },
            { label: "In 2 days", date: shift(0, 2) },
            { label: "+1 week", date: shift(0, 7) },
            { label: "+1 month", date: shift(1, 0) },
            { label: "+4 months", date: shift(4, 0) },
            { label: "+1 year", date: shift(12, 0) },
        ];
    }

    function applyQuick(date) {
        if (!picker) return;
        if (picker.mode === "date") {
            const onApply = picker.onApply;
            const value = iso(date);
            onApply(value);
            picker = null;
            if (Dialog.IsOpen("date-picker")) Dialog.Close();
            return;
        }
        picker.start = date;
        picker.end = null;
        picker.cursor = date;
        dateTick.Fire();
    }

    function renderDatePicker() {
        if (!picker) return null;
        const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        const weekdays = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
        const year = picker.cursor.getFullYear();
        const month = picker.cursor.getMonth();
        const first = new Date(year, month, 1);
        const offset = (first.getDay() + 6) % 7;
        const total = new Date(year, month + 1, 0).getDate();
        const today = iso(new Date());
        const cells = [];
        for (let index = 0; index < 42; index++) {
            const number = index - offset + 1;
            if (number < 1 || number > total) {
                cells.push(ui.box({ key: "day-blank-" + index, w: 32, h: 28 }));
                continue;
            }
            const day = new Date(year, month, number);
            const key = iso(day);
            const selected = picker.mode === "date" ? picker.value === key
                : (picker.start && iso(picker.start) === key) || (picker.end && iso(picker.end) === key);
            const inRange = picker.mode === "daterange" && picker.start && picker.end && day > picker.start && day < picker.end;
            cells.push(ui.frame({
                key: "day-" + key, w: 32, h: 28, radius: 6, align: "center", justify: "center",
                role: "button", focusable: true, label: key, cursor: "pointer",
                fill: selected ? "accent" : inRange ? "bg-weak" : undefined,
                hover: selected ? undefined : "surface-hover", hoverTransition: 0.08,
                onPress: () => pickDay(day),
            }, [ui.text(String(number), {
                size: 12, tabular: true,
                color: selected ? "text-strong" : key === today ? "accent" : "text-base",
            })]));
        }
        const weeks = [];
        for (let week = 0; week < 6; week++) weeks.push(ui.row({ key: "week-" + week, gap: 2 }, cells.slice(week * 7, week * 7 + 7)));
        const canApply = picker.mode === "date" ? !!picker.value : !!(picker.start && picker.end);
        const summary = picker.mode === "date"
            ? (picker.value || "Pick a date")
            : picker.start
                ? iso(picker.start) + (picker.end ? " – " + iso(picker.end) : " – …")
                : "Pick start and end";
        return ui.col({ w: "full", gap: 8, pad: 4 }, [
            ui.row({ align: "start", gap: 14, w: "full" }, [
                ui.col({ grow: 1, minW: 0, gap: 6 }, [
                    ui.row({ align: "center", gap: 4, w: "full" }, [
                        button("‹", () => { picker.cursor = new Date(year, month - 1, 1); dateTick.Fire(); }, { variant: "ghost", label: "Previous month" }),
                        ui.text(months[month] + " " + year, { size: 12, weight: "medium", grow: 1, minW: 0, truncate: true }),
                        button("›", () => { picker.cursor = new Date(year, month + 1, 1); dateTick.Fire(); }, { variant: "ghost", label: "Next month" }),
                    ]),
                    ui.text(summary, { size: 11, color: canApply ? "text-base" : "text-weak" }),
                    ui.row({ gap: 2 }, weekdays.map((name) => ui.text(name, { key: "wd-" + name, size: 10, color: "text-weaker", w: 32 }))),
                    ...weeks,
                ]),
                ui.col({ w: 132, shrink: false, gap: 2 }, [
                    ui.text("Quick", { size: 10, color: "text-weaker", w: "full" }),
                    ...quickDates().map((item) => button(item.label, () => applyQuick(item.date), {
                        key: "quick-" + item.label, variant: "ghost", w: "full",
                    })),
                ]),
            ]),
            ui.divider(),
            ui.row({ align: "center", gap: 6, w: "full" }, [
                button("Clear", () => {
                    if (picker.mode === "date") picker.value = "";
                    else { picker.start = null; picker.end = null; }
                    dateTick.Fire();
                }, { variant: "ghost" }),
                ui.spacer(),
                button("Cancel", () => Dialog.Close(), { variant: "ghost" }),
                button("Apply", () => {
                    const value = picker.mode === "date" ? picker.value
                        : picker.start && picker.end ? iso(picker.start) + ".." + iso(picker.end) : "";
                    if (!value) return;
                    const onApply = picker.onApply;
                    onApply(value);
                    picker = null;
                    if (Dialog.IsOpen("date-picker")) Dialog.Close();
                }, { variant: "primary", disabled: !canApply }),
            ]),
        ]);
    }

    async function editField(note, field) {
        const current = (noteParts(note.body).props || {})[field.key] || "";
        if (field.type === "bool") return setProp(note, field, /^(yes|true|1)$/i.test(current) ? "" : "yes");
        if (field.type === "date" || field.type === "daterange") {
            openDatePicker(field.type, field.label, current, (value) => setProp(note, field, value));
            return;
        }
        const entered = await Dialog.PromptAsync({
            title: field.label, initial: current,
            placeholder: field.type === "date" ? "YYYY-MM-DD"
                : field.type === "daterange" ? "YYYY-MM-DD..YYYY-MM-DD" : "",
        });
        if (entered === undefined || entered === null) return;
        const value = entered.trim();
        setProp(note, field, value);
    }

    async function fieldMenu(note, field, anchorKey = "cell-" + field.key + "-" + note.id) {
        const current = (noteParts(note.body).props || {})[field.key] || "";
        const choice = await Menu.OpenAsync({
            anchorKey, label: field.label,
            items: [
                ...(field.options || []).map((option) => ({ id: option, title: option, checked: current === option })),
                { id: "", title: "Clear" },
            ],
        });
        if (choice === undefined || choice === null) return;
        setProp(note, field, choice);
    }

    async function statusMenu(note) {
        const columns = columnsOf(notes.Get());
        const choice = await Menu.OpenAsync({
            anchorKey: "cell-status-" + note.id, label: "Move note",
            items: columns.map((column) => ({
                id: column.id, title: column.title, checked: noteColumn(note, columns) === column.id,
            })),
        });
        if (choice) moveNote(note.id, choice);
    }

    function dateValue(text) {
        const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text || ""));
        return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
    }

    function startOfDay(date) {
        return new Date(date.getFullYear(), date.getMonth(), date.getDate());
    }

    function addDays(date, days) {
        return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
    }

    function dayDiff(from, to) {
        return Math.round((startOfDay(to) - startOfDay(from)) / 86400000);
    }

    function daysInMonth(year, month) {
        return new Date(year, month + 1, 0).getDate();
    }

    function roadmapRange() {
        if (roadmapCustom) return roadmapCustom;
        const base = startOfDay(roadmapDate);
        const year = base.getFullYear();
        if (roadmapZoom === "week") {
            const offset = (base.getDay() + 6) % 7;
            return { first: addDays(base, -offset), days: 7 };
        }
        if (roadmapZoom === "quarter") {
            const quarter = Math.floor(base.getMonth() / 3) * 3;
            const first = new Date(year, quarter, 1);
            return { first, days: dayDiff(first, new Date(year, quarter + 3, 1)) };
        }
        if (roadmapZoom === "year") {
            const first = new Date(year, 0, 1);
            return { first, days: dayDiff(first, new Date(year + 1, 0, 1)) };
        }
        return { first: new Date(year, base.getMonth(), 1), days: daysInMonth(year, base.getMonth()) };
    }

    function shiftRoadmap(direction) {
        if (roadmapCustom) {
            roadmapCustom = { ...roadmapCustom, first: addDays(roadmapCustom.first, direction * roadmapCustom.days) };
            changed.Fire();
            return;
        }
        const base = startOfDay(roadmapDate);
        if (roadmapZoom === "week") roadmapDate = addDays(base, direction * 7);
        else if (roadmapZoom === "quarter") roadmapDate = new Date(base.getFullYear(), base.getMonth() + direction * 3, 1);
        else if (roadmapZoom === "year") roadmapDate = new Date(base.getFullYear() + direction, 0, 1);
        else roadmapDate = new Date(base.getFullYear(), base.getMonth() + direction, 1);
        changed.Fire();
    }

    function setRoadmapZoom(next) {
        if (!["week", "month", "quarter", "year"].includes(next)) return;
        if (next === roadmapZoom && !roadmapCustom) return;
        roadmapZoom = next;
        roadmapCustom = null;
        changed.Fire();
    }

    function openRoadmapDate() {
        openDatePicker("date", "Roadmap date", iso(roadmapDate), (value) => {
            const date = dateValue(value);
            if (!date) return;
            roadmapDate = date;
            roadmapCustom = null;
            changed.Fire();
        });
    }

    function openRoadmapRange() {
        const current = roadmapRange();
        const first = current.first;
        const last = addDays(first, current.days - 1);
        openDatePicker("daterange", "Roadmap range", iso(first) + ".." + iso(last), (value) => {
            const parts = value.split("..");
            const from = dateValue(parts[0]);
            const to = dateValue(parts[1]);
            if (!from || !to) return;
            roadmapCustom = { first: from, days: Math.max(1, dayDiff(from, to) + 1) };
            roadmapCustom.first = from;
            roadmapDate = from;
            changed.Fire();
        });
    }

    function renderRoadmap(width) {
        const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        const { first, days } = roadmapRange();
        const last = addDays(first, days - 1);
        const titleWidth = Math.min(220, Math.max(150, Math.floor(width * 0.24)));
        const timelineWidth = Math.max(320, width - 24 - titleWidth);
        const dayWidth = timelineWidth / days;
        const today = startOfDay(new Date());
        const todayIndex = dayDiff(first, today);
        const year = first.getFullYear();
        const label = roadmapCustom
            ? iso(first) + " – " + iso(last)
            : roadmapZoom === "week"
                ? months[first.getMonth()].slice(0, 3) + " " + first.getDate() + " – " + addDays(first, 6).getDate() + ", " + first.getFullYear()
                : roadmapZoom === "month" ? months[first.getMonth()] + " " + first.getFullYear()
                    : roadmapZoom === "quarter" ? "Q" + (Math.floor(first.getMonth() / 3) + 1) + " " + first.getFullYear()
                        : String(first.getFullYear());
        const unit = roadmapCustom
            ? (days <= 62 ? "day" : days <= 200 ? "week" : "month")
            : roadmapZoom === "year" ? "month" : roadmapZoom === "quarter" ? "week" : "day";
        const cells = [];
        if (unit === "month") {
            let cursor = new Date(first.getFullYear(), first.getMonth(), 1);
            while (dayDiff(first, cursor) < days) {
                const next = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
                const startIndex = Math.max(0, dayDiff(first, cursor));
                const endIndex = Math.min(days, dayDiff(first, next));
                if (endIndex > startIndex) {
                    cells.push({
                        label: months[cursor.getMonth()].slice(0, 3),
                        span: endIndex - startIndex,
                        today: todayIndex >= startIndex && todayIndex < endIndex,
                    });
                }
                cursor = next;
            }
        } else if (unit === "week") {
            for (let offset = 0; offset < days; offset += 7) {
                const startDay = addDays(first, offset);
                cells.push({
                    label: startDay.getDate() + " " + months[startDay.getMonth()].slice(0, 3),
                    span: Math.min(7, days - offset),
                    today: todayIndex >= offset && todayIndex < offset + Math.min(7, days - offset),
                });
            }
        } else {
            for (let day = 0; day < days; day++) {
                cells.push({ label: String(addDays(first, day).getDate()), span: 1, today: day === todayIndex });
            }
        }
        const header = ui.frame({ key: "road-header", direction: "row", h: 28, w: "full", shrink: false }, [
            ui.frame({ key: "road-label", w: titleWidth, shrink: false, h: "full", px: 8, align: "start", justify: "center" }, [weak("Note")]),
            ui.row({ key: "road-days", grow: 1, h: "full" }, cells.map((cell, index) =>
                ui.frame({
                    key: "road-day-" + index, w: cell.span * dayWidth, shrink: false, h: "full", align: "center", justify: "center",
                    border: "border-weak", borderSides: { top: 0, right: index === cells.length - 1 ? 0 : 1, bottom: 0, left: 0 },
                }, [ui.text(cell.label, {
                    size: 10, tabular: true, truncate: true,
                    color: cell.today ? "status-danger" : "text-weaker",
                })])
            )),
        ]);
        const entries = visibleNotes().map((note) => {
            const props = noteParts(note.body).props || {};
            return { note, start: dateValue(props.start), due: dateValue(props.due) };
        });
        const rows = entries.flatMap(({ note, start, due }, index) => {
            const from = start || due;
            const to = due || start;
            const startIndex = from ? dayDiff(first, from) : 0;
            const endIndex = to ? dayDiff(first, to) : 0;
            const visible = !!from && endIndex >= 0 && startIndex < days;
            const left = Math.max(0, startIndex) * dayWidth;
            const right = Math.min(days - 1, endIndex);
            const barWidth = Math.max(6, (right - Math.max(0, startIndex) + 1) * dayWidth - 2);
            const glow = readGlow(note) || noteFlash(note);
            const line = ui.frame({
                key: "road-" + note.id, direction: "row", h: 34, w: "full", align: "stretch",
                selected: note.id === noteId,
                hover: note.id === noteId ? "surface-selected" : "surface-hover", hoverTransition: 0.12,
                outline: glow, outlineWidth: glow ? (noteFlash(note) ? 3 : 1) : undefined, radius: 6, clip: 6,
                role: "button", focusable: true, label: note.title || "Untitled note",
            }, [
                ...readTint(note),
                ui.frame({
                    key: "road-title-" + note.id, w: titleWidth, shrink: false, h: "full", px: 8,
                    align: "start", justify: "center", cursor: "pointer", onPress: () => openNote(note.id),
                }, [ui.row({ align: "center", gap: 6, w: "full", minW: 0 }, [
                    ui.text(note.title || "Untitled note", { size: 12, grow: 1, minW: 0, truncate: true }),
                    ...(readFade(note) > 0 ? [ui.box({
                        key: "read-dot-" + note.id, w: 5, h: 5, radius: 3, fill: "accent", opacity: readFade(note),
                    })] : []),
                ])]),
                ui.box({ key: "road-track-" + note.id, grow: 1, h: "full" }, [
                    ...(visible ? [ui.box({
                        key: "road-bar-" + note.id, pin: { left: left + 2, top: 6 }, w: barWidth, h: 22,
                        radius: 4, fill: "accent", opacity: 0.85, clip: true, pad: 4,
                    }, [ui.text(note.title, { size: 10, color: "bg-base", w: "full", truncate: true })])] : []),
                    ...(todayIndex >= 0 && todayIndex < days ? [ui.box({
                        key: "road-today-" + note.id, pin: { left: todayIndex * dayWidth, top: 0, bottom: 0 },
                        w: 1, fill: "status-danger", opacity: 0.5,
                    })] : []),
                ]),
                ...readOverlay(note, width - 24, 34),
                ...flashOverlay(note, width - 24, 34),
            ]);
            return index < entries.length - 1 ? [line, ui.divider({ key: "road-rule-" + note.id })] : [line];
        });
        return ui.col({ key: "roadmap", w: "full", grow: 1, minH: 0, gap: 8 }, [
            ui.row({ align: "center", gap: 6, w: "full", shrink: false, wrap: true }, [
                button("‹", () => shiftRoadmap(-1), { label: "Previous", variant: "ghost" }),
                button(label, openRoadmapDate, { label: "Pick roadmap date", help: "Pick date", variant: "ghost" }),
                button("›", () => shiftRoadmap(1), { label: "Next", variant: "ghost" }),
                button("Today", () => { roadmapDate = new Date(); roadmapCustom = null; changed.Fire(); }, { variant: "ghost" }),
                ui.spacer(),
                button("Week", () => setRoadmapZoom("week"), { pressed: !roadmapCustom && roadmapZoom === "week" }),
                button("Month", () => setRoadmapZoom("month"), { pressed: !roadmapCustom && roadmapZoom === "month" }),
                button("Quarter", () => setRoadmapZoom("quarter"), { pressed: !roadmapCustom && roadmapZoom === "quarter" }),
                button("Year", () => setRoadmapZoom("year"), { pressed: !roadmapCustom && roadmapZoom === "year" }),
                button("Range", openRoadmapRange, { pressed: !!roadmapCustom, help: "Pick a date range" }),
            ]),
            ui.col({ key: "roadmap-body", w: "full", grow: 1, minH: 0, fill: "bg-base", border: "border-weak", radius: 8, clip: true }, [
                header,
                ui.divider({ key: "roadmap-rule" }),
                ui.col({ key: "roadmap-rows", w: "full", grow: 1, minH: 0, scrollY: true },
                    rows.length ? rows : [ui.col({ pad: 16, align: "center" }, [weak("No notes")])]),
            ]),
        ]);
    }

    function renderTable(tableWidth) {
        const data = notes.Get();
        const columns = columnsOf(data);
        const allFields = fieldsOf(data);
        const fields = allFields.filter((field) => field.show !== false);
        const hidden = new Set(Array.isArray(data.hidden) ? data.hidden : []);
        const rows = visibleNotes().map((note) => ({ note, props: noteParts(note.body).props || {} }));
        const today = new Date();
        const date = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");
        const options = (field) => Array.isArray(field.options) ? field.options : [];
        const sortValue = {
            title: (row) => row.note.title.toLowerCase(),
            status: (row) => columns.findIndex((column) => column.id === noteColumn(row.note, columns)),
            updated: (row) => row.note.updatedAt || 0,
        };
        for (const field of fieldsOf(data)) {
            sortValue[field.key] = (row) => {
                const raw = row.props[field.key] || "";
                if (field.type === "select") {
                    const index = options(field).indexOf(raw);
                    return index < 0 ? options(field).length : index;
                }
                if (field.type === "bool") return /^(yes|true|1)$/i.test(raw) ? 1 : 0;
                if (field.type === "daterange") return (/\d{4}-\d{2}-\d{2}/.exec(raw) || [""])[0];
                return raw.toLowerCase();
            };
        }
        if (tableSort) {
            const key = sortValue[tableSort.key] ? tableSort.key : "updated";
            const direction = tableSort.desc ? -1 : 1;
            rows.sort((left, right) => {
                const a = sortValue[key](left);
                const b = sortValue[key](right);
                if (a === b) return 0;
                return (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b))) * direction;
            });
        }
        const defaults = { title: 240, status: 100, updated: 92 };
        for (const field of fieldsOf(data)) {
            defaults[field.key] = field.type === "daterange" ? 150
                : field.type === "bool" ? 64
                    : field.type === "date" ? 96
                        : field.type === "select" ? 104 : 120;
        }
        for (const [key, value] of Object.entries(defaults)) if (tableWidths[key] === undefined) tableWidths[key] = value;
        const keys = [
            ...(hidden.has("title") ? [] : ["title"]),
            ...(hidden.has("status") ? [] : ["status"]),
            ...fields.map((field) => field.key),
            ...(hidden.has("updated") ? [] : ["updated"]),
        ];
        const addWidth = 40;
        const baseTotal = keys.reduce((sum, key) => sum + tableWidths[key], 0) + addWidth;
        const contentWidth = Math.max(320, tableWidth || 320, baseTotal);
        const stretch = contentWidth - baseTotal;
        const addTotal = addWidth + stretch;
        const widthOf = (key) => tableWidths[key];
        const resizer = (key) => ui.box({
            key: "resize-" + key, pin: { right: 0, top: 0, bottom: 0 }, w: 6,
            cursor: "col-resize", help: "Drag to resize; double-click to fit",
            hover: "bg-weak", onDrag: (event) => resizeColumn(key, event),
        });
        const columnMenu = async (key, title) => {
            const choice = await Menu.OpenAsync({
                anchorKey: "col-menu-" + key, label: title + " options",
                items: [
                    { id: "asc", title: "Sort ascending" },
                    { id: "desc", title: "Sort descending" },
                    { id: "fit", title: "Fit width" },
                    { id: "hide", title: "Hide field" },
                ],
            });
            if (choice === "asc") tableSort = { key, desc: false }, changed.Fire();
            if (choice === "desc") tableSort = { key, desc: true }, changed.Fire();
            if (choice === "fit") { autofitColumn(key); changed.Fire(); }
            if (choice === "hide") {
                if (["title", "status", "updated"].includes(key)) setHidden(key, true);
                else setField(key, { show: false });
            }
        };
        const headerCell = (key, title) => {
            const active = tableSort?.key === key;
            return ui.frame({
                key: "th-" + key, w: widthOf(key), shrink: false, minW: 0, h: "full", pl: 10, pr: 4,
                align: "start", justify: "center", border: "border-weak", hover: "surface-hover", hoverTransition: 0.1,
                borderSides: { top: 0, right: 1, bottom: 1, left: 0 },
                onDrag: (event) => resizeColumn(key, event),
            }, [
                ui.row({ align: "center", gap: 2, w: "full", minW: 0 }, [
                    ui.text(active ? title + (tableSort.desc ? " ▼" : " ▲") : title,
                        { size: 11, color: active ? "text-base" : "text-weak", grow: 1, minW: 0, truncate: true }),
                    button("···", () => columnMenu(key, title), {
                        key: "col-menu-" + key, label: title + " options", menuTrigger: true, variant: "ghost",
                    }),
                ]),
                resizer(key),
            ]);
        };
        const cell = (key, width, content, extra) => ui.frame({
            key, w: width, shrink: false, minW: 0, h: "full", px: 10, align: "start", justify: "center",
            border: "border-weak", borderSides: { top: 0, right: 1, bottom: 0, left: 0 }, ...extra,
        }, content);
        const fieldCell = (field, row) => {
            const raw = row.props[field.key] || "";
            if (field.type === "bool") {
                const on = /^(yes|true|1)$/i.test(raw);
                return ui.text(on ? "✓" : "—", { size: 12, color: on ? "accent" : "text-weaker" });
            }
            const late = field.type === "date" && raw && raw < date;
            const rangeLate = field.type === "daterange" && raw.slice(-10) < date;
            return ui.text(raw || "—", {
                size: 11, w: "full", tabular: field.type === "date" || field.type === "daterange", truncate: true,
                color: late || rangeLate ? "status-danger" : raw ? "text-base" : "text-weaker",
            });
        };
        tableFit = { rows, columns };
        const head = ui.row({ key: "table-header", h: 30, gap: 0, align: "stretch", fill: "bg-weak", shrink: false, w: "full" }, [
            ...(hidden.has("title") ? [] : [headerCell("title", "Title")]),
            ...(hidden.has("status") ? [] : [headerCell("status", "Status")]),
            ...fields.map((field) => headerCell(field.key, field.label)),
            ...(hidden.has("updated") ? [] : [headerCell("updated", "Updated")]),
            ui.frame({
                key: "th-add", w: addTotal, shrink: false, h: "full", align: "center", justify: "end", pr: 6,
                border: "border-weak", borderSides: { top: 0, right: 0, bottom: 1, left: 0 },
            }, [button("+", addField, { label: "Add field", variant: "ghost" })]),
        ]);
        const rowLine = (row, divider) => {
            const { note } = row;
            const column = columns.find((item) => item.id === noteColumn(note, columns));
            const glow = readGlow(note) || noteFlash(note);
            const line = ui.frame({
                key: "table-row-" + note.id, direction: "row", h: 30, gap: 0, align: "stretch", px: 0, w: "full",
                role: "button", focusable: true, label: note.title || "Untitled note", cursor: "pointer",
                selected: note.id === noteId,
                hover: note.id === noteId ? "surface-selected" : "surface-hover", hoverTransition: 0.12,
                outline: glow, outlineWidth: glow ? (noteFlash(note) ? 3 : 1) : undefined,
            }, [
                ...readTint(note),
                ...(hidden.has("title") ? [] : [cell("cell-title-" + note.id, widthOf("title"), [
                    ui.row({ align: "center", gap: 6, w: "full", minW: 0 }, [
                        ...(hasNote(note) ? [ui.text("•", { size: 11, shrink: false, color: "text-weaker" })] : [
                            ui.frame({
                                key: "title-add-" + note.id, w: 14, h: 14, align: "center", justify: "center",
                                role: "button", focusable: true, cursor: "pointer", label: "Create note",
                                help: "Create note", onPress: () => createNoteFor(note),
                            }, [ui.text("+", { size: 11, color: "text-weak" })]),
                        ]),
                        ui.text(note.title || "Untitled note", { size: 12, weight: "medium", grow: 1, minW: 0, truncate: true }),
                        ...(readFade(note) > 0 ? [ui.box({
                            key: "read-dot-" + note.id, w: 5, h: 5, radius: 3, fill: "accent", opacity: readFade(note),
                        })] : []),
                    ]),
                ], {
                    role: "button", focusable: true, cursor: "pointer",
                    label: "Open " + (note.title || "task"),
                    onPress: () => openNote(note.id),
                })]),
                ...(hidden.has("status") ? [] : [cell("cell-status-" + note.id, widthOf("status"), [
                    ui.row({ w: "full", gap: 6, align: "center", minW: 0 }, [
                        ui.box({ w: 7, h: 7, radius: 4, fill: column?.color || "text-weaker", shrink: false }),
                        ui.text(column?.title || "—", { size: 11, color: "text-weak", minW: 0, truncate: true }),
                    ]),
                ], {
                    role: "button", focusable: true, cursor: "pointer", label: "Move note", menuTrigger: true,
                    onPress: () => statusMenu(note),
                })]),
                ...fields.map((field) => cell("cell-" + field.key + "-" + note.id, widthOf(field.key), [
                    fieldCell(field, row),
                ], {
                    role: "button", focusable: true, cursor: "pointer", label: "Edit " + field.label,
                    menuTrigger: field.type === "select",
                    onPress: () => field.type === "select"
                    ? fieldMenu(note, field, "task-field-" + field.key)
                    : editField(note, field),
                })),
                ...(hidden.has("updated") ? [] : [cell("cell-updated-" + note.id, widthOf("updated"), [
                    ui.text(note.updatedAt ? I18n.Date(note.updatedAt, "monthDay") : "—",
                        { size: 11, color: "text-weak", w: "full", tabular: true, truncate: true }),
                ])]),
                ui.box({ key: "cell-add-" + note.id, w: addTotal, shrink: false, h: "full" }),
                ...readOverlay(note, contentWidth, 30),
                ...flashOverlay(note, contentWidth, 30),
            ]);
            return divider ? [line, ui.divider({ key: "table-rule-" + note.id })] : [line];
        };
        const groupHeader = (group, count) => {
            const collapsed = collapsedGroups.has(group.id);
            return ui.frame({
                key: "table-group-" + group.id, direction: "row", h: 32, w: "full", align: "center", gap: 6, px: 8,
                fill: "bg-weak", role: "button", focusable: true, hover: "surface-hover", hoverTransition: 0.12,
                label: (collapsed ? "Expand " : "Collapse ") + group.title,
                onPress: () => {
                    if (collapsed) collapsedGroups.delete(group.id);
                    else collapsedGroups.add(group.id);
                    changed.Fire();
                },
            }, [
                ui.text(collapsed ? "▸" : "▾", { size: 10, color: "text-weak" }),
                ui.box({ w: 8, h: 8, radius: 4, fill: valueColor(group.color, "text-weak"), shrink: false }),
                ui.text(group.title, { size: 12, weight: "medium" }),
                ui.text(String(count), { size: 11, color: "text-weaker", tabular: true }),
                ui.spacer(),
            ]);
        };
        const groupField = tableGroup && tableGroup !== "status" ? allFields.find((field) => field.key === tableGroup) : null;
        const groups = [];
        if (tableGroup === "status") {
            for (const column of columns) {
                groups.push({
                    id: column.id, title: column.title, color: column.color,
                    rows: rows.filter((row) => noteColumn(row.note, columns) === column.id),
                });
            }
        } else if (groupField) {
            const map = new Map();
            for (const row of rows) {
                const raw = row.props[groupField.key] || "";
                const on = /^(yes|true|1)$/i.test(raw);
                const title = groupField.type === "bool" ? (on ? "Yes" : "No") : (raw || "—");
                const id = "field:" + groupField.key + ":" + title;
                if (!map.has(id)) {
                    map.set(id, { id, title, color: (groupField.colors && groupField.colors[raw]) || "text-weak", rows: [] });
                }
                map.get(id).rows.push(row);
            }
            groups.push(...map.values());
        }
        const body = [];
        if (tableGroup && groups.length) {
            for (const group of groups) {
                body.push(groupHeader(group, group.rows.length));
                if (collapsedGroups.has(group.id)) continue;
                group.rows.forEach((row, index) => body.push(...rowLine(row, index < group.rows.length - 1)));
            }
        } else {
            rows.forEach((row, index) => body.push(...rowLine(row, index < rows.length - 1)));
        }
        return ui.frame({
            key: "board-table", direction: "col", w: "full", grow: 1, minH: 0, fill: "bg-base",
            border: "border-weak", radius: 8, clip: true,
            onContextMenu: (event) => boardMenu(event, "board-table"),
            onPress: (event) => { if (event.button === "right") boardMenu(event, "board-table"); },
        }, [
            ui.col({ key: "table-scroll", grow: 1, minH: 0, w: "full", scrollX: true, dragAxis: "x" }, [
                ui.col({ key: "table-content", w: contentWidth, shrink: false, h: "full", minH: 0 }, [
                    head,
                    ui.col({
                        key: "table-rows", grow: 1, minH: 0, w: "full", scrollY: true,
                        layout: !App.ReducedMotion(),
                    }, body.length ? body : [ui.col({ pad: 16, align: "center" }, [weak("No notes")])]),
                ]),
            ]),
        ]);
    }

    function resizeColumn(key, event) {
        if (event.cancelled) {
            columnResize = undefined;
            return;
        }
        if (event.phase === "down") {
            const now = Date.now();
            const double = lastResizePress?.key === key && now - lastResizePress.time < 400;
            lastResizePress = double ? undefined : { key, time: now };
            if (double) {
                columnResize = undefined;
                autofitColumn(key);
                changed.Fire();
                return;
            }
            columnResize = { key, start: event.dx || 0, width: tableWidths[key] };
            return;
        }
        if (!columnResize || columnResize.key !== key) return;
        tableWidths[key] = Math.max(key === "title" ? 140 : 40, columnResize.width + (event.dx || 0) - columnResize.start);
        if (event.phase === "up") columnResize = undefined;
        changed.Fire();
    }

    function autofitColumn(key) {
        if (!tableFit) return;
        const { rows, columns } = tableFit;
        const textWidth = (text, size) => Math.ceil(String(text || "").length * size * 0.58);
        const measure = (row) => {
            if (key === "title") return textWidth(row.note.title || "Untitled note", 12) + 40;
            if (key === "status") {
                const column = columns.find((item) => item.id === noteColumn(row.note, columns));
                return textWidth(column?.title, 11) + 40;
            }
            if (key === "updated") return textWidth(I18n.Date(row.note.updatedAt, "monthDay"), 11) + 40;
            return textWidth(row.props[key] || "—", 11) + 40;
        };
        const maximum = key === "title" ? 640 : 360;
        tableWidths[key] = Math.round(Math.max(key === "title" ? 140 : 40, Math.min(maximum, Math.max(...rows.map(measure), 0))));
    }

    function setFields(fields) {
        notes.Set({ ...notes.Get(), fields });
    }

    function setField(key, patch) {
        setFields(fieldsOf(notes.Get()).map((field) => field.key === key ? { ...field, ...patch } : field));
    }

    function setHidden(key, hidden) {
        const data = notes.Get();
        const current = Array.isArray(data.hidden) ? data.hidden : [];
        notes.Set({
            ...data,
            hidden: hidden ? [...new Set([...current, key])] : current.filter((item) => item !== key),
        });
    }

    async function addField() {
        const label = (await Dialog.PromptAsync({ title: "New field", placeholder: "Field name" }))?.trim();
        if (!label) return;
        const key = label.toLowerCase();
        const fields = fieldsOf(notes.Get());
        if (fields.some((field) => field.key === key)) return;
        setFields([...fields, { key, label, type: "text", options: [], show: true }]);
    }

    function removeField(key) {
        setFields(fieldsOf(notes.Get()).filter((field) => field.key !== key));
    }

    async function editColors(field) {
        const options = field.options || [];
        if (!options.length) return;
        const choice = await Menu.OpenAsync({
            anchorKey: "field-colors-" + field.key, label: "Value color",
            items: options.map((option) => ({
                id: option, title: option + (field.colors?.[option] ? "  •" : ""), checked: !!field.colors?.[option],
            })),
        });
        if (!choice) return;
        const palette = [
            { id: "status-danger", title: "Red" },
            { id: "status-warning", title: "Amber" },
            { id: "status-success", title: "Green" },
            { id: "accent", title: "Accent" },
            { id: "text-weak", title: "Gray" },
            { id: "", title: "None" },
        ];
        const color = await Menu.OpenAsync({
            anchorKey: "field-colors-" + field.key, label: "Color for " + choice,
            items: palette.map((item) => ({ ...item, checked: (field.colors?.[choice] || "") === item.id })),
        });
        if (color === undefined || color === null) return;
        const colors = { ...(field.colors || {}) };
        if (color) colors[choice] = color;
        else delete colors[choice];
        setField(field.key, { colors });
    }

    async function editOptions(field) {
        const value = await Dialog.PromptAsync({
            title: field.label + " values", placeholder: "low, normal, high",
            initial: (field.options || []).join(", "),
        });
        if (value === undefined || value === null) return;
        setField(field.key, { options: value.split(",").map((item) => item.trim()).filter(Boolean) });
    }

    const valuePalette = [
        { id: "#ef4444", title: "Red" },
        { id: "#f97316", title: "Orange" },
        { id: "#f59e0b", title: "Amber" },
        { id: "#22c55e", title: "Green" },
        { id: "#14b8a6", title: "Teal" },
        { id: "#3b82f6", title: "Blue" },
        { id: "#8b5cf6", title: "Violet" },
        { id: "#ec4899", title: "Pink" },
        { id: "#94a3b8", title: "Gray" },
        { id: "", title: "None" },
    ];

    function valueColor(value, fallback = "text-strong") {
        if (!value) return fallback;
        return String(value).startsWith("#") ? ui.hex(value) : value;
    }

    function normalizeHex(value) {
        const text = String(value || "").trim().replace(/^#/, "");
        return /^[0-9a-fA-F]{6}$/.test(text) ? "#" + text.toUpperCase() : null;
    }

    function openValueEditor(field) {
        const colors = field.colors || {};
        const rows = (field.options || []).map((value) => {
            const editor = ctx.CreateEditor();
            editor.SetText(value);
            const raw = colors[value] || "";
            const hexEditor = ctx.CreateEditor();
            hexEditor.SetText(raw.startsWith("#") ? raw : (raw ? Theme.Resolve(raw) : ""));
            return { id: System.RandomId(), color: raw, editor, hexEditor };
        });
        valueEditor = { field, rows };
        Dialog.Open("field-values");
        valuesTick.Fire();
    }

    function saveValueEditor() {
        if (!valueEditor) return;
        const options = [];
        const colors = {};
        for (const row of valueEditor.rows) {
            const text = row.editor.Text().trim();
            if (!text || options.includes(text)) continue;
            options.push(text);
            const hex = normalizeHex(row.hexEditor.Text());
            const color = hex || (String(row.color || "").startsWith("#") ? normalizeHex(row.color) : row.color);
            if (color) colors[text] = color;
        }
        setField(valueEditor.field.key, { options, colors });
        valueEditor = null;
        Dialog.Close();
    }

    function renderValueEditor() {
        if (!valueEditor) return null;
        const rows = valueEditor.rows.map((row, index) => ui.col({
            key: "value-row-" + index, w: "full", gap: 6, py: 4,
        }, [
            ui.row({ align: "center", gap: 6, w: "full" }, [
                ui.field({
                    key: "value-field-" + index, editor: row.editor, placeholder: "Value",
                    size: "small", grow: 1, minW: 0,
                }),
                button("×", () => { valueEditor.rows.splice(index, 1); valuesTick.Fire(); }, {
                    label: "Remove value", variant: "ghost",
                }),
            ]),
            ui.row({ align: "center", gap: 4, w: "full", wrap: true }, [
                ...valuePalette.map((item) => ui.frame({
                    key: "value-swatch-" + index + "-" + item.id, w: 18, h: 18, radius: 9,
                    fill: item.id ? ui.hex(item.id) : "bg-weak",
                    border: (row.color || "") === item.id ? "text-strong" : "border-weak",
                    borderWidth: (row.color || "") === item.id ? 2 : 1,
                    cursor: "pointer", role: "button", focusable: true, label: item.title,
                    onPress: () => {
                        row.color = item.id;
                        row.hexEditor.SetText(item.id);
                        valuesTick.Fire();
                    },
                })),
                ui.field({
                    key: "value-hex-" + index, editor: row.hexEditor, placeholder: "#RRGGBB",
                    size: "small", w: 92, shrink: false,
                }),
            ]),
            ui.divider({ key: "value-rule-" + index }),
        ]));
        return ui.col({ w: "full", gap: 8, pad: 4 }, [
            ui.text("Палитра или HEX-код для каждого значения.", { size: 11, color: "text-weak" }),
            ui.col({ key: "value-rows", w: "full", gap: 4, maxH: 400, scrollY: true },
                rows.length ? rows : [ui.text("Пока нет значений.", { size: 11, color: "text-weak" })]),
            button("Add value", () => {
                const editor = ctx.CreateEditor();
                const hexEditor = ctx.CreateEditor();
                valueEditor.rows.push({ id: System.RandomId(), color: "", editor, hexEditor });
                valuesTick.Fire();
            }, { icon: "plus", variant: "ghost" }),
            ui.row({ justify: "end", gap: 6, w: "full" }, [
                button("Cancel", () => Dialog.Close(), { variant: "ghost" }),
                button("Save", saveValueEditor, { variant: "primary" }),
            ]),
        ]);
    }

    function renderFieldSettings() {
        const fields = fieldsOf(notes.Get());
        const types = [
            { value: "text", label: "Text" }, { value: "select", label: "Select" },
            { value: "bool", label: "Bool" }, { value: "date", label: "Date" },
            { value: "daterange", label: "Date range" },
        ];
        const hidden = new Set(Array.isArray(notes.Get().hidden) ? notes.Get().hidden : []);
        const builtins = [
            { key: "title", label: "Title", type: "Text" },
            { key: "status", label: "Status", type: "Select", values: columnsOf(notes.Get()).map((column) => column.title).join(", ") },
            { key: "updated", label: "Updated", type: "Date" },
        ];

        const builtinCards = builtins.map((item) => ui.col({
            key: "builtin-" + item.key, w: "full", py: 6, gap: 6,
        }, [
            ui.row({ align: "center", gap: 6, w: "full" }, [
                ui.text(item.label, { size: 12, weight: "medium", grow: 1, minW: 0, truncate: true }),
                ui.text(item.type, { size: 10, color: "text-weak" }),
                ui.checkbox({
                    text: "Show", checked: !hidden.has(item.key),
                    onChange: (event) => setHidden(item.key, !event.checked),
                }),
            ]),
            ...(item.values ? [ui.text(item.values, { size: 11, color: "text-weak", w: "full", wrap: true })] : []),
            ui.divider({ key: "builtin-rule-" + item.key }),
        ]));

        const customCards = fields.map((field) => {
            const select = field.type === "select";
            return ui.col({
                key: "field-" + field.key, w: "full", py: 6, gap: 6,
            }, [
                ui.row({ align: "center", gap: 6, w: "full" }, [
                    ui.text(field.label, {
                        size: 12, weight: "medium", grow: 1, minW: 0, truncate: true,
                        color: field.show === false ? "text-weak" : "text-strong",
                    }),
                    button("×", () => removeField(field.key), { label: "Remove " + field.label, variant: "ghost" }),
                ]),
                ui.row({ align: "center", gap: 8, w: "full", wrap: true }, [
                    ui.select({
                        label: "Type", maxW: 120, value: field.type, options: types,
                        onChange: (event) => setField(field.key, { type: event.value }),
                    }),
                    ui.checkbox({
                        text: "Show", checked: field.show !== false,
                        onChange: (event) => setField(field.key, { show: !!event.checked }),
                    }),
                ]),
                ...(select ? [
                    ...((field.options || []).length ? [ui.row({
                        align: "center", gap: 6, w: "full", wrap: true,
                    }, (field.options || []).map((option) => ui.text(option, {
                        size: 10, color: valueColor(field.colors?.[option], "text-weak"),
                    })))] : []),
                    ui.row({ align: "center", gap: 4, w: "full" }, [
                        button("Edit values", () => openValueEditor(field), { variant: "ghost" }),
                    ]),
                ] : []),
                ui.divider({ key: "field-rule-" + field.key }),
            ]);
        });

        return ui.col({
            key: "field-settings", w: "full", h: "full", pad: 12, gap: 8,
        }, [
            ui.row({ align: "center", gap: 6, w: "full", shrink: false }, [
                ui.text("Fields", { size: 13, weight: "medium" }),
                ui.spacer(),
                button("Add", addField, { icon: "plus", variant: "primary" }),
                button("×", () => { tableSettings = false; changed.Fire(); }, { label: "Close fields", variant: "ghost" }),
            ]),
            ui.text("Fields shown on cards and in tables.", { size: 11, color: "text-weak", w: "full" }),
            ui.col({ key: "field-list", grow: 1, minH: 0, w: "full", scrollY: true, gap: 8 }, [
                ui.text("Built-in", { size: 10, color: "text-weaker", w: "full" }),
                ...builtinCards,
                ui.text("Custom fields", { size: 10, color: "text-weaker", w: "full", mt: 4 }),
                ...(customCards.length ? customCards : [ui.text("No custom fields yet.", { size: 11, color: "text-weak" })]),
            ]),
        ]);
    }

    function noteRow(note, width, dragEvent, onMenu) {
        const age = note.readAt ? Date.now() - note.readAt : Infinity;
        const read = age < readTtl;
        const fade = note.readAt
            ? Math.max(0, Math.min(1, age / 200, (readTtl - age) / 1200))
            : 0;
        return ui.frame({
            key: "note-" + note.id, w: "full", shrink: false, pad: 0, gap: 0, radius: 6, clip: 6,
            outline: noteFlash(note), outlineWidth: noteFlash(note) ? 3 : undefined,
            selected: note.id === noteId,
            hover: note.id === noteId ? "surface-selected" : "surface-hover", hoverTransition: 0.12,
            role: "button", focusable: true, label: note.title || "Untitled note",
            onContextMenu: (event) => onMenu && onMenu(event),
            onPress: (event) => {
                if (event.button === "right") { if (onMenu) onMenu(event); return; }
                overlay = true;
                detailMode = "note";
                selectNote(note.id);
            },
        }, [
            ...readTint(note),
            ui.col({
                key: "note-gesture-" + note.id, w: "full", pad: 3, gap: 0,
                onDrag: (event) => dragEvent && dragEvent(event),
                onContextMenu: (event) => onMenu && onMenu(event),
                onPress: (event) => { if (event.button === "right" && onMenu) onMenu(event); },
            }, [
                ui.row({ align: "center", gap: 3, w: "full" }, [
                    ui.text(note.title || "Untitled note", { size: 12, weight: "medium", grow: 1, minW: 0, truncate: true }),
                    ...(noteIsTask(note) ? [ui.row({
                        key: "task-badge-" + note.id, align: "center", px: 4, h: 13, radius: 4, shrink: false,
                        fill: "bg-weak", border: "border-weak", borderWidth: 1, help: "Also a task on the board",
                    }, [ui.text("Task", { size: 8, color: "text-weaker", shrink: false })])] : []),
                    ...(read ? [ui.box({ w: 4, h: 4, radius: 2, fill: "accent", opacity: fade, help: "Read by the agent" })] : []),
                ]),
            ]),
            ...(read ? [ui.box({
                key: "read-beam", pin: { left: 0, top: 0, right: 0, bottom: 0 }, opacity: fade,
            }, App.ReducedMotion() ? [] : readBorder(width, 24))] : []),
            ...flashOverlay(note, width, 24),
        ]);
    }

    function sourceRow(source, dragEvent, onMenu) {
        const selected = source.id === sourceId;
        return ui.frame({
            key: "source-" + source.id, w: "full", shrink: false, pad: 0, gap: 0, radius: 6, clip: 6,
            selected,
            hover: selected ? "surface-selected" : "surface-hover", hoverTransition: 0.12,
            role: "button", focusable: true, label: source.title || source.value || "Untitled source",
            onContextMenu: (event) => onMenu && onMenu(event),
            onPress: (event) => {
                if (event.button === "right") { if (onMenu) onMenu(event); return; }
                selectSource(source.id);
            },
        }, [
            ui.col({
                key: "source-gesture-" + source.id, w: "full", pad: 3, gap: 0,
                onDrag: (event) => dragEvent && dragEvent(event),
                onContextMenu: (event) => onMenu && onMenu(event),
                onPress: (event) => { if (event.button === "right" && onMenu) onMenu(event); },
            }, [
                ui.row({ align: "center", gap: 3, w: "full" }, [
                    ui.text(source.title || source.value || "Untitled source", {
                        size: 12, weight: "medium", grow: 1, minW: 0, truncate: true,
                    }),
                    ui.text(source.kind === "url" ? "URL" : "Path", { size: 8, color: "text-weaker" }),
                ]),
            ]),
        ]);
    }

    async function noteMenu() {
        const choice = await Menu.OpenAsync({
            anchorKey: "note-menu", label: "Note options",
            items: [{ id: "remove", title: "Remove note", danger: true }],
        });
        if (choice === "remove") await removeNote();
    }

    async function sourceMenu() {
        const choice = await Menu.OpenAsync({
            anchorKey: "source-menu", label: "Source options",
            items: [{ id: "remove", title: "Remove source", danger: true }],
        });
        if (choice === "remove") await removeSource();
    }

    function localImage(src, base) {
        const clean = src.replace(/^file:\/\//i, "").replace(/\\/g, "/");
        const candidates = [];
        if (/^[A-Za-z]:\//.test(clean) || clean.startsWith("/")) {
            candidates.push(clean);
        } else {
            if (base) candidates.push(base.replace(/\\/g, "/").replace(/\/+$/, "") + "/" + clean.replace(/^\.\//, ""));
            candidates.push(clean);
        }
        for (const path of candidates) {
            const id = Images.LoadWorkspace(path);
            if (id) return id;
        }
        return null;
    }

    function resolveNoteLinks(source) {
        const byTitle = new Map();
        for (const note of notes.Get().notes) {
            if (note.title) byTitle.set(note.title.trim().toLowerCase(), note);
        }
        return String(source || "").replace(/\[\[([^\]\n]+)\]\]/g, (match, title) => {
            const note = byTitle.get(title.trim().toLowerCase());
            if (!note) return match;
            return "[" + title.trim() + "](notes:" + encodeURIComponent(note.id) + ")";
        });
    }

    function renderContent(source, base) {
        source = resolveNoteLinks(source);
        const parts = String(source || "").split(/(^!\[[^\]]*\]\([^)]+\)[ \t]*$)/m).filter((part) => part !== "");
        if (!parts.length) return ui.markdown({ source: "_No content._", w: "full" });
        return ui.col({ key: "note-content", w: "full", gap: 8 }, parts.map((part, index) => {
            const image = /^!\[([^\]]*)\]\(([^)]+)\)[ \t]*$/.exec(part.trim());
            if (!image) return part.trim() ? ui.markdown({ key: "md-" + index, source: part, w: "full" }) : null;
            const src = image[2].trim();
            const remote = /^https?:/i.test(src) || /^data:/i.test(src);
            const id = remote ? Images.Load(src) : localImage(src, base);
            if (!id) {
                return ui.text(image[1] || src, { key: "img-missing-" + index, size: 11, color: "text-weaker" });
            }
            const state = Images.State(id);
            if (state.status === "failed") {
                return ui.text((image[1] || src) + " — не загрузилось" + (state.error ? ": " + state.error : ""),
                    { key: "img-failed-" + index, size: 11, color: "status-danger" });
            }
            return ui.image({
                key: "img-" + index, image: id, w: "full", maxH: 320, fit: "contain", radius: 6,
                label: image[1] || "Image",
            }, [ui.text(image[1] || "Image", { size: 11, color: "text-weaker" })]);
        }).filter(Boolean));
    }

    function renderPreview() {
        const parts = noteParts(noteBody.Text());
        const labels = Object.fromEntries(fieldsOf(notes.Get()).map((field) => [field.key, field.label]));
        const entries = parts.props ? Object.entries(parts.props) : [];
        return ui.col({
            key: "note-preview", w: "full", grow: 1, minH: 140, scrollY: true,
            pad: 10, fill: "bg-base", border: "border-weak", radius: 8, clip: 8, gap: 8,
        }, [
            ...(entries.length ? [
                ui.col({ key: "preview-props", w: "full", gap: 2 }, entries.map(([key, value]) =>
                    ui.row({ key: "preview-" + key, align: "center", gap: 8, w: "full" }, [
                        ui.text(labels[key] || key.charAt(0).toUpperCase() + key.slice(1),
                            { size: 11, color: "text-weak", w: 90, shrink: false }),
                        ui.text(value || "—", { size: 12, w: "full", minW: 0, truncate: true }),
                    ])
                )),
                ui.divider({ key: "preview-rule" }),
            ] : []),
            renderContent(parts.content, currentNote()?.project || activeScope() || normProject(Sessions.Routed()?.directory)),
        ]);
    }

    function detailHeader(note) {
        return ui.row({ align: "center", gap: 4, w: "full" }, [
            ui.row({
                key: "note-title-frame", align: "center", grow: 1, minW: 0,
                border: "border-weak", radius: 8, pad: 3,
            }, [
                ui.field({
                    key: "note-title", editor: noteTitle, label: "Note title", placeholder: "Title",
                    variant: "bare", grow: 1, minW: 0, keys: ["Escape"],
                }),
            ]),
            button("⋯", noteMenu, { key: "note-menu", label: "Note options", help: "Note options", menuTrigger: true, variant: "ghost" }),
            button("Close", () => selectNote(undefined), { label: "Close note", help: "Close note", variant: "ghost" }),
        ]);
    }

    function detailTabs() {
        return ui.row({ align: "center", gap: 6, w: "full" }, [
            button("Task", () => setDetailMode("task"), { pressed: detailMode === "task" }),
            button("Note", () => setDetailMode("note"), { pressed: detailMode === "note" }),
            ui.spacer(),
        ]);
    }

    function renderTask(note, full) {
        const data = notes.Get();
        const columns = columnsOf(data);
        const parts = noteParts(note.body);
        const props = parts.props || {};
        const rows = fieldsOf(data).map((field) => {
            const raw = props[field.key] || "";
            const value = field.type === "bool" ? (/^(yes|true|1)$/i.test(raw) ? "✓" : "—") : (raw || "—");
            const select = field.type === "select";
            return ui.row({
                key: "task-field-" + field.key, align: "center", gap: 8, w: "full", py: 4, px: 6,
            }, [
                ui.text(field.label, { size: 12, color: "text-strong", w: 96, shrink: false }),
                select
                    ? ui.select({
                        key: "task-select-" + field.key, label: field.label, maxW: 180, value: raw,
                        options: [{ value: "", label: "—" }, ...(field.options || []).map((option) => ({ value: option, label: option }))],
                        onChange: (event) => setProp(note, field, event.value),
                    })
                    : ui.frame({
                        key: "task-value-" + field.key, grow: 1, minW: 0, radius: 6, py: 2, px: 4,
                        hover: "surface-hover", hoverTransition: 0.12,
                        role: "button", focusable: true, cursor: "pointer", label: "Edit " + field.label,
                        onPress: () => editField(note, field),
                    }, [ui.text(value, {
                        size: 12, w: "full", truncate: true, color: "text-strong",
                    })]),
            ]);
        });
        return ui.col({ key: "task-detail", grow: 1, minH: 0, minW: 0, w: full ? "full" : undefined, gap: 8 }, [
            detailHeader(note),
            detailTabs(),
            ui.col({ key: "task-scroll", grow: 1, minH: 0, w: "full", scrollY: true, gap: 8 }, [
                ui.row({ align: "center", gap: 8, w: "full", py: 4, px: 6 }, [
                    ui.text("Task", { size: 12, color: "text-strong", w: 96, shrink: false }),
                    ui.checkbox({
                        text: "Task on board", checked: noteIsTask(note),
                        onChange: (event) => updateNote(note.id, { isTask: !!event.checked }),
                    }),
                ]),
                ui.row({ align: "center", gap: 8, w: "full", py: 4, px: 6 }, [
                    ui.text("Status", { size: 12, color: "text-strong", w: 96, shrink: false }),
                    ui.select({
                        label: "Status", maxW: 240, value: noteColumn(note, columns),
                        options: columns.map((column) => ({ value: column.id, label: column.title })),
                        onChange: (event) => moveNote(note.id, event.value),
                    }),
                ]),
                ui.row({ align: "center", gap: 8, w: "full", py: 4, px: 6 }, [
                    ui.text("Folder", { size: 12, color: "text-strong", w: 96, shrink: false }),
                    ui.select({
                        key: "task-folder", label: "Folder", maxW: 220, value: note.folderId || "",
                        options: [{ value: "", label: "Root" }, ...folderOptions("note")],
                        onChange: (event) => updateNote(note.id, { folderId: event.value || null }),
                    }),
                ]),
                ...rows,
                ui.divider(),
                ...(hasNote(note) ? [
                    ui.row({ align: "center", gap: 6, w: "full" }, [
                        weak("Note"), ui.spacer(),
                        button("Edit", () => setDetailMode("note"), { variant: "ghost" }),
                    ]),
                    renderContent(parts.content, note.project || activeScope() || normProject(Sessions.Routed()?.directory)),
                ] : [
                    ui.row({ align: "center", gap: 6, w: "full" }, [
                        weak("Note"), ui.spacer(),
                        button("Create note", () => createNoteFor(note), { variant: "primary" }),
                    ]),
                ]),
            ]),
        ]);
    }

    function renderNote(note, full) {
        const data = notes.Get();
        const attached = new Set(note.sourceIds || []);
        const available = data.sources.filter((source) =>
            attached.has(source.id) || !source.project || source.project === note.project);
        return ui.col({ key: "note-detail", grow: 1, minH: 0, minW: 0, w: full ? "full" : undefined, gap: 8, scrollY: true }, [
            detailHeader(note),
            ...(overlay && view !== "notes" ? [detailTabs()] : []),
            ui.row({ align: "center", gap: 6, w: "full" }, [
                weak("Note"),
                ui.spacer(),
                ...(hasNote(note) ? [] : [button("Create note", () => createNoteFor(note), { variant: "ghost" })]),
                button("Write", () => setPreview(false), { pressed: !preview }),
                button("Preview", () => setPreview(true), { pressed: preview }),
            ]),
            preview
                ? renderPreview()
                : ui.col({
                    key: "note-body-frame", w: "full", pad: 6,
                    fill: "bg-base", border: "border-weak", radius: 8, clip: 8,
                }, [ui.field({
                    key: "note-body", editor: noteBody, label: "Note", placeholder: "Write Markdown…",
                    multiline: true, variant: "bare", w: "full", minH: 120, keys: ["Escape"],
                    onSubmit: () => noteBody.Insert("\n"),
                })]),
            ui.row({ align: "center", gap: 6, w: "full", wrap: true }, [
                weak("Scope"),
                ui.select({
                    label: "Note scope", maxW: 220, value: note.project || "global", options: scopes(),
                    onChange: (event) => updateNote(note.id, { project: event.value === "global" ? null : event.value }),
                }),
                ui.spacer(),
                weak(note.updatedAt ? I18n.Date(note.updatedAt, "monthDay") : ""),
            ]),
            ui.row({ align: "center", gap: 6, w: "full" }, [
                weak("Sources"),
                ui.spacer(),
                weak("the agent reads them with notes_read_source"),
            ]),
            ...(available.length ? [ui.col({ key: "note-sources", w: "full", gap: 2, maxH: 130, scrollY: true },
                available.map((source) => ui.checkbox({
                    key: "note-source-" + source.id,
                    text: source.title || source.value || "Untitled source",
                    checked: attached.has(source.id),
                    onChange: (event) => toggleSource(note, source.id, !!event.checked),
                }))
            )] : [weak("No sources yet. Add file paths or URLs in Sources.")]),
        ]);
    }

    function renderSource(source, full) {
        return ui.col({ key: "source-detail", grow: 1, minH: 0, minW: 0, w: full ? "full" : undefined, gap: 8 }, [
            ui.row({ align: "center", gap: 4, w: "full" }, [
                ui.field({ key: "source-title", editor: sourceTitle, label: "Source name", placeholder: "Source name", size: "small", grow: 1, minW: 0, keys: ["Escape"] }),
                button("⋯", sourceMenu, { key: "source-menu", label: "Source options", help: "Source options", menuTrigger: true, variant: "ghost" }),
                button("Close", () => selectSource(undefined), { label: "Close source", help: "Close source", variant: "ghost" }),
            ]),
            ui.field({
                key: "source-value", editor: sourceValue, label: "Source",
                placeholder: "https://example.com or C:\\path\\to\\notes.md",
                size: "small", mono: true, w: "full", keys: ["Escape"],
            }),
            ui.row({ align: "center", gap: 6, w: "full", wrap: true }, [
                weak("Kind"),
                ui.select({
                    label: "Source kind", maxW: 140, value: source.kind || "url",
                    options: [{ value: "url", label: "URL" }, { value: "path", label: "File path" }],
                    onChange: (event) => updateSource(source.id, { kind: event.value }),
                }),
                weak("Scope"),
                ui.select({
                    label: "Source scope", maxW: 220, value: source.project || "global", options: scopes(),
                    onChange: (event) => updateSource(source.id, { project: event.value === "global" ? null : event.value }),
                }),
                weak("Folder"),
                ui.select({
                    label: "Source folder", maxW: 220, value: source.folderId || "",
                    options: [{ value: "", label: "Root" }, ...folderOptions("source")],
                    onChange: (event) => updateSource(source.id, { folderId: event.value || null }),
                }),
            ]),
            weak("Agents list this source and read it with notes_read_source."),
        ]);
    }

    function graphForces() {
        return { center: graphGravity * 0.001, repel: graphRepulsion * 100, link: 0.022, distance: 118 };
    }

    function graphGroupsOf(data = notes.Get()) {
        return Array.isArray(data.graphGroups) ? data.graphGroups : [];
    }

    function setGraphGroups(groups) {
        notes.Set({ ...notes.Get(), graphGroups: groups });
        changed.Fire();
    }

    function addGraphGroup() {
        const query = String(graphGroupQuery.Text() || "").trim();
        if (!query) return;
        setGraphGroups([...graphGroupsOf(), { id: System.RandomId(), query, color: graphGroupColor }]);
        graphGroupQuery.SetText("");
        changed.Fire();
    }

    function removeGraphGroup(id) {
        setGraphGroups(graphGroupsOf().filter((group) => group.id !== id));
    }

    function graphGroupColorFor(note) {
        if (!note) return null;
        const haystack = (String(note.title || "") + "\n" + String(note.body || "")).toLowerCase();
        const group = graphGroupsOf().find((item) => item.query && haystack.includes(String(item.query).toLowerCase()));
        return group ? group.color : null;
    }

    function stepGraphGravity(delta) {
        graphGravity = Math.max(0, Math.min(20, graphGravity + delta));
        reheatGraph(1);
        changed.Fire();
    }

    function stepGraphRepulsion(delta) {
        graphRepulsion = Math.max(1, Math.min(40, graphRepulsion + delta));
        reheatGraph(1);
        changed.Fire();
    }

    function startGraphSim() {
        if (graphClock || view !== "graph") return;
        graphClock = task.spawn(async () => {
            await task.wait(1 / 60);
            while (view === "graph" && graphHeat > 0.002 && graphSimNodes.length) {
                stepGraphSim();
                changed.Fire();
                await task.wait(1 / 60);
            }
            graphClock = undefined;
        });
    }

    function stepGraphSim() {
        const nodes = graphSimNodes;
        const forces = graphForces();
        const alpha = Math.max(0.1, graphHeat);
        for (const node of nodes) {
            if (node.fixed) { node.vx = 0; node.vy = 0; continue; }
            node.vx -= node.x * forces.center * alpha;
            node.vy -= node.y * forces.center * alpha;
        }
        for (let i = 0; i < nodes.length; i++) {
            for (let j = i + 1; j < nodes.length; j++) {
                const a = nodes[i];
                const b = nodes[j];
                let dx = b.x - a.x;
                let dy = b.y - a.y;
                let dist = Math.hypot(dx, dy);
                if (dist < 0.01) { dx = i - j || 1; dy = 1; dist = Math.hypot(dx, dy); }
                const extra = dist < 74 ? (74 - dist) * 0.06 : 0;
                const force = (forces.repel / (dist * dist) + extra) * alpha;
                const ox = dx / dist * force;
                const oy = dy / dist * force;
                if (!a.fixed) { a.vx -= ox; a.vy -= oy; }
                if (!b.fixed) { b.vx += ox; b.vy += oy; }
            }
        }
        for (const edge of graphSimEdges) {
            const a = graphSimMap.get(edge.from);
            const b = graphSimMap.get(edge.to);
            if (!a || !b) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dist = Math.hypot(dx, dy) + 0.01;
            const force = (dist - forces.distance) * forces.link * alpha;
            const ox = dx / dist * force;
            const oy = dy / dist * force;
            if (!a.fixed) { a.vx += ox; a.vy += oy; }
            if (!b.fixed) { b.vx -= ox; b.vy -= oy; }
        }
        let motion = 0;
        for (const node of nodes) {
            if (node.fixed) continue;
            node.vx *= 0.78;
            node.vy *= 0.78;
            node.x += node.vx;
            node.y += node.vy;
            motion += Math.abs(node.vx) + Math.abs(node.vy);
        }
        graphHeat = Math.max(0, graphHeat * 0.97 - 0.0015);
        if (motion < 0.04 && !graphDrag) graphHeat = 0;
    }

    function reheatGraph(amount = 0.85) {
        graphHeat = Math.max(graphHeat, amount);
        startGraphSim();
    }

    function graphSurfaceImage() {
        if (graphSurfaceId === undefined) {
            try {
                graphSurfaceId = Images.FromRgba(new Uint8Array([0, 0, 0, 0]), 1, 1);
            } catch {
                graphSurfaceId = null;
            }
        }
        return graphSurfaceId;
    }

    function graphPointerDown(event) {
        if (event.button !== "left" && event.button !== "middle") return;
        let hit = null;
        let best = Infinity;
        for (const node of graphNodeHits) {
            const dist = Math.hypot(event.x - node.x, event.y - node.y);
            if (dist <= node.radius && dist < best) {
                best = dist;
                hit = node;
            }
        }
        if (hit && !hit.missing) {
            const node = graphSimMap.get(hit.id);
            if (node) {
                node.fixed = true;
                graphPointerDrag = { kind: "node", id: hit.id, sx: event.x, sy: event.y, nx: node.x, ny: node.y, moved: false };
                changed.Fire();
                return;
            }
        }
        if (event.button === "middle" || event.button === "left") {
            graphPointerDrag = { kind: "pan", sx: event.x, sy: event.y, px: graphPanX, py: graphPanY, moved: false };
        }
    }

    function graphPointerMove(event) {
        const drag = graphPointerDrag;
        if (!drag) return;
        const dx = event.x - drag.sx;
        const dy = event.y - drag.sy;
        if (!drag.moved && Math.hypot(dx, dy) < 3) return;
        drag.moved = true;
        if (drag.kind === "node") {
            const node = graphSimMap.get(drag.id);
            if (!node) return;
            node.fixed = true;
            node.x = drag.nx + dx / graphZoom;
            node.y = drag.ny + dy / graphZoom;
            node.vx = 0;
            node.vy = 0;
            reheatGraph(0.75);
        } else {
            graphPanX = drag.px + dx;
            graphPanY = drag.py + dy;
        }
        changed.Fire();
    }

    function graphPointerUp() {
        const drag = graphPointerDrag;
        graphPointerDrag = null;
        if (!drag) return;
        if (drag.kind === "node") {
            const node = graphSimMap.get(drag.id);
            if (node) node.fixed = false;
            if (!drag.moved) openNote(drag.id, "note");
            else reheatGraph(0.65);
            changed.Fire();
        } else if (drag.moved) {
            changed.Fire();
        }
    }

    function graphWheel(event) {
        const factor = Math.exp((event.dy || 0) * 0.0015);
        if (!Number.isFinite(factor) || factor === 1) return;
        const oldZoom = graphZoom;
        const nextZoom = Math.max(0.35, Math.min(3.2, Math.round(oldZoom * factor * 1000) / 1000));
        if (nextZoom === oldZoom) return;
        const view = graphViewport;
        const wx = (event.x - (view.width / 2 + graphPanX)) / oldZoom;
        const wy = (event.y - (view.height / 2 + graphPanY)) / oldZoom;
        graphZoom = nextZoom;
        graphPanX = event.x - view.width / 2 - wx * nextZoom;
        graphPanY = event.y - view.height / 2 - wy * nextZoom;
        changed.Fire();
    }

    function graphNodeGesture(event, id) {
        const node = graphSimMap.get(id);
        if (!node) return;
        if (event.phase === "down") {
            node.fixed = true;
            graphDrag = { id, startX: node.x, startY: node.y, active: false };
            return;
        }
        if (!graphDrag || graphDrag.id !== id) return;
        if (event.phase === "up") {
            const active = graphDrag.active;
            graphDrag = null;
            node.fixed = false;
            if (!active) openNote(id, "note");
            else reheatGraph(0.65);
            changed.Fire();
            return;
        }
        if (event.cancelled) {
            graphDrag = null;
            node.fixed = false;
            changed.Fire();
            return;
        }
        const dx = (event.dx || 0) / graphZoom;
        const dy = (event.dy || 0) / graphZoom;
        if (!graphDrag.active && Math.abs(dx) + Math.abs(dy) < 4) return;
        graphDrag.active = true;
        node.x = graphDrag.startX + dx;
        node.y = graphDrag.startY + dy;
        node.vx = 0;
        node.vy = 0;
        reheatGraph(0.75);
        changed.Fire();
    }

    function graphPanGesture(event) {
        if (event.phase === "down") {
            graphPanDrag = { x: graphPanX, y: graphPanY, dx: event.dx || 0, dy: event.dy || 0 };
            return;
        }
        if (!graphPanDrag) return;
        if (event.cancelled) { graphPanDrag = null; return; }
        graphPanX = graphPanDrag.x + (event.dx || 0) - graphPanDrag.dx;
        graphPanY = graphPanDrag.y + (event.dy || 0) - graphPanDrag.dy;
        if (event.phase === "up") graphPanDrag = null;
        changed.Fire();
    }

    function zoomGraph(delta) {
        graphZoom = Math.max(0.45, Math.min(2.4, Math.round((graphZoom + delta) * 100) / 100));
        changed.Fire();
    }



    function formatBytes(bytes) {
        const value = Number(bytes) || 0;
        if (value < 1024) return value + " B";
        if (value < 1024 * 1024) return (value / 1024).toFixed(1) + " KB";
        if (value < 1024 * 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + " MB";
        return (value / (1024 * 1024 * 1024)).toFixed(2) + " GB";
    }

    function renderDbOverview() {
        if (!dbOverview && dbOverviewLoading) {
            return ui.col({ key: "db-overview-loading", w: "full", grow: 1, minH: 0, align: "center", justify: "center", pt: 8 }, [
                weak("Loading database overview…"),
            ]);
        }
        if (!dbOverview) {
            return ui.col({ key: "db-overview-error", w: "full", grow: 1, minH: 0, align: "center", justify: "center", gap: 8, pt: 8 }, [
                ui.text("Database overview unavailable", { size: 13, weight: "semibold" }),
                weak(dbOverviewError || "Sidecar did not respond."),
                button("Retry", () => loadDbOverview(), { variant: "primary" }),
            ]);
        }
        const info = dbOverview;
        const chunks = Array.isArray(info.chunks) ? info.chunks : [];
        return ui.col({ key: "db-overview", w: "full", grow: 1, minH: 0, gap: 8, pt: 8 }, [
            ui.col({
                key: "db-head", w: "full", shrink: false, pad: 10, gap: 4,
                border: "border-weak", radius: 8,
            }, [
                ui.row({ key: "db-head-row", align: "center", gap: 6, w: "full", wrap: true }, [
                    ui.text("LanceDB overview", { size: 13, weight: "semibold", grow: 1 }),
                    button("Refresh", () => loadDbOverview(), { label: "Refresh overview", variant: "ghost" }),
                    button(dbReindexing ? "Reindexing…" : "Reindex", () => reindexFromDb(), {
                        label: "Reindex database", variant: dbReindexing ? "ghost" : "neutral",
                    }),
                ]),
                weak((info.scope === "global" ? "Global" : (info.scope || "")) + " · " + (info.model || "model") + " · " + info.dim + " dim · " + (info.dtype || "") + " · " + (info.table || "table")),
                ui.text("DB: " + (info.dbDir || ""), { size: 10, color: "text-weaker", w: "full", wrap: true }),
                weak((info.notes || 0) + (info.notes === 1 ? " note" : " notes") + " · " + (info.rows || 0) + (info.rows === 1 ? " chunk" : " chunks") + " · DB size " + formatBytes(info.sizeBytes)),
                ...(Array.isArray(info.databases) && info.databases.length ? [ui.text("Databases: " + info.databases.map((db) => (db.scope === "global" ? "Global" : db.scope) + " — " + formatBytes(db.sizeBytes) + " (" + db.rows + ")").join(" · "), {
                    size: 10, color: "text-weaker", w: "full", wrap: true,
                })] : []),
                ...(dbOverviewError ? [ui.text("Error: " + dbOverviewError, { size: 11, color: "status-danger", w: "full", wrap: true })] : []),
            ]),
            ...(chunks.length ? [ui.col({
                key: "db-chunks", w: "full", grow: 1, minH: 0, scrollY: true, gap: 6, pr: 1,
            }, chunks.map((chunk) => {
                const id = String(chunk.chunk_id || chunk.note_id);
                return ui.col({
                    key: "db-chunk-" + id, w: "full", shrink: false, gap: 4, pad: 8,
                    border: "border-weak", radius: 6,
                }, [
                    ui.row({ key: "db-chunk-head-" + id, align: "center", gap: 6, w: "full", minW: 0 }, [
                        ui.text(chunk.title || "Untitled note", { size: 12, weight: "medium", grow: 1, minW: 0, truncate: true }),
                        ...(chunk.is_task ? [ui.row({
                            key: "db-task-" + id, align: "center", px: 4, h: 13, radius: 4, shrink: false,
                            fill: "bg-weak", border: "border-weak", borderWidth: 1,
                        }, [ui.text("Task", { size: 8, color: "text-weaker", shrink: false })])] : []),
                        ...(chunk.status ? [ui.text(String(chunk.status), { size: 10, color: "text-weaker", shrink: false })] : []),
                        ui.text("#" + chunk.chunk_index, { size: 10, color: "text-weaker", tabular: true, shrink: false }),
                    ]),
                    ui.row({ key: "db-chunk-meta-" + id, align: "center", gap: 8, w: "full", wrap: true }, [
                        weak(chunk.scope === "global" ? "Global" : (chunk.scope || "")),
                        weak(chunk.folder_id ? "folder " + String(chunk.folder_id).slice(0, 8) : "root"),
                        weak("note " + String(chunk.note_id || "").slice(0, 8)),
                        weak("hash " + String(chunk.content_hash || "").slice(0, 12)),
                        weak(chunk.indexed_at ? I18n.Date(chunk.indexed_at, "monthDayTime") : ""),
                    ]),
                    ui.text(String(chunk.text || ""), { size: 11, color: "text-weak", w: "full", wrap: true, maxLines: 6 }),
                ]);
            }))] : [ui.col({
                key: "db-empty", w: "full", grow: 1, minH: 0, align: "center", justify: "center", gap: 8,
            }, [
                weak("The embedding database is empty."),
                button("Reindex", () => reindexFromDb(), { variant: "primary" }),
            ])]),
        ]);
    }

    function renderGraph(graphWidth, viewHeight) {
        const scopeNow = activeScope();
        const data = notes.Get();
        const allNotes = data.notes.filter((note) => !note.deletedAt);
        const scopeNotes = allNotes.filter((note) => inScope(note, scopeNow));
        const anchor = graphLocalOnly && noteId ? allNotes.find((note) => note.id === noteId) : null;
        const baseNotes = scopeNotes;
        if (!scopeNotes.length) {
            graphSimNodes = [];
            graphSimEdges = [];
            graphSimMap = new Map();
            graphSignature = "";
            return ui.col({ key: "note-graph-empty", w: "full", grow: 1, minH: 0, align: "center", justify: "center" }, [
                weak("No notes in this scope"),
            ]);
        }
        const columns = columnsOf(data);
        const byTitle = new Map();
        const byId = new Map();
        for (const note of baseNotes) {
            const title = String(note.title || "").trim().toLowerCase();
            if (title && !byTitle.has(title)) byTitle.set(title, note.id);
            byId.set(note.id, note);
        }
        let nodeInfo = new Map();
        for (const note of baseNotes) {
            nodeInfo.set(note.id, { id: note.id, note, title: note.title || "Untitled note", missing: false });
        }
        let edges = [];
        const seen = new Set();
        const addEdge = (from, to) => {
            if (!from || !to || from === to) return;
            const key = [from, to].sort().join("|");
            if (seen.has(key)) return;
            seen.add(key);
            edges.push({ from, to });
        };
        for (const note of baseNotes) {
            const text = String(note.body || "");
            const wiki = /\[\[([^\]\n]+)\]\]/g;
            let match;
            while ((match = wiki.exec(text))) {
                const raw = match[1].trim();
                const target = byTitle.get(raw.toLowerCase());
                if (target) addEdge(note.id, target);
                else if (raw && graphShowGhosts) {
                    const id = "missing:" + raw.toLowerCase();
                    if (!nodeInfo.has(id)) nodeInfo.set(id, { id, note: null, title: raw, missing: true });
                    addEdge(note.id, id);
                }
            }
            const direct = /notes:([^)\s]+)/g;
            while ((match = direct.exec(text))) {
                const target = decodeURIComponent(match[1]);
                if (byId.has(target)) addEdge(note.id, target);
            }
        }
        const localNodes = new Set();
        if (graphLocalOnly && anchor && nodeInfo.has(anchor.id)) {
            localNodes.add(anchor.id);
            for (const edge of edges) {
                if (edge.from === anchor.id) localNodes.add(edge.to);
                if (edge.to === anchor.id) localNodes.add(edge.from);
            }
        }
        const hasLocal = localNodes.size > 0;
        const signature = [scopeNow, graphShowGhosts].join("|")
            + "|" + [...nodeInfo.values()].map((node) => node.id + ":" + node.title).join(",")
            + "|" + edges.map((edge) => edge.from + ">" + edge.to).join(",");
        if (signature !== graphSignature) {
            graphSignature = signature;
            const previous = graphSimMap;
            const count = nodeInfo.size;
            const nextNodes = [];
            let index = 0;
            for (const node of nodeInfo.values()) {
                const old = previous.get(node.id);
                if (old) {
                    nextNodes.push({ id: node.id, x: old.x, y: old.y, vx: 0, vy: 0, fixed: false });
                } else {
                    const angle = index * 2.399963 + 0.4;
                    const radius = 70 + Math.sqrt(Math.max(1, count)) * 36;
                    const seed = [...node.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 26;
                    nextNodes.push({
                        id: node.id,
                        x: Math.cos(angle) * (radius + seed),
                        y: Math.sin(angle) * (radius + seed) * 0.72,
                        vx: 0, vy: 0, fixed: false,
                    });
                }
                index++;
            }
            graphSimNodes = nextNodes;
            graphSimEdges = edges.map((edge) => ({ from: edge.from, to: edge.to }));
            graphSimMap = new Map(nextNodes.map((node) => [node.id, node]));
            graphHeat = 1;
            startGraphSim();
        } else {
            graphSimEdges = edges.map((edge) => ({ from: edge.from, to: edge.to }));
            if (graphHeat > 0.002) startGraphSim();
        }
        const degrees = new Map();
        for (const edge of edges) {
            degrees.set(edge.from, (degrees.get(edge.from) || 0) + 1);
            degrees.set(edge.to, (degrees.get(edge.to) || 0) + 1);
        }
        const width = Math.max(260, graphWidth || 320);
        const height = Math.max(260, Math.round((viewHeight || 760) - 124));
        graphViewport = { width, height };
        graphNodeHits = [];
        const centerX = width / 2 + graphPanX;
        const centerY = height / 2 + graphPanY;
        const zoom = graphZoom;
        const nodeScale = Math.max(0.72, Math.min(1.5, Math.sqrt(zoom)));
        const toScreen = (node) => ({ x: centerX + node.x * zoom, y: centerY + node.y * zoom });
        const edgeBoxes = [];
        const arrowSize = 7;
        graphSimEdges.forEach((edge) => {
            const a = graphSimMap.get(edge.from);
            const b = graphSimMap.get(edge.to);
            if (!a || !b) return;
            const pa = toScreen(a);
            const pb = toScreen(b);
            const dx = pb.x - pa.x;
            const dy = pb.y - pa.y;
            const length = Math.hypot(dx, dy);
            if (length < 1) return;
            const angle = Math.atan2(dy, dx);
            const highlighted = edge.from === noteId || edge.to === noteId;
            const localEdge = !hasLocal || (localNodes.has(edge.from) && localNodes.has(edge.to));
            const color = highlighted ? "accent" : "status-info";
            const opacity = highlighted ? 0.8 : localEdge ? 0.38 : 0.1;
            edgeBoxes.push(ui.box({
                key: "graph-edge-" + edge.from + "-" + edge.to,
                pin: { left: (pa.x + pb.x) / 2 - length / 2, top: (pa.y + pb.y) / 2 - 0.5 },
                w: length, h: 1, fill: color, rotate: angle * 180 / Math.PI, opacity,
            }));
            if (graphShowArrows) {
                const ux = dx / length;
                const uy = dy / length;
                for (const side of [-1, 1]) {
                    const a2 = angle + Math.PI + side * 0.45;
                    const ax = pb.x + Math.cos(a2) * arrowSize;
                    const ay = pb.y + Math.sin(a2) * arrowSize;
                    const mx = (pb.x + ax) / 2;
                    const my = (pb.y + ay) / 2;
                    edgeBoxes.push(ui.box({
                        key: "graph-arrow-" + edge.from + "-" + edge.to + "-" + side,
                        pin: { left: mx - arrowSize / 2, top: my - 0.5 },
                        w: arrowSize, h: 1, fill: color, rotate: Math.atan2(ay - pb.y, ax - pb.x) * 180 / Math.PI, opacity,
                    }));
                }
                void ux; void uy;
            }
        });
        const nodeBoxes = [];
        for (const info of nodeInfo.values()) {
            const sim = graphSimMap.get(info.id);
            if (!sim) continue;
            const at = toScreen(sim);
            const degree = degrees.get(info.id) || 0;
            const radius = Math.round((info.missing ? 5 : 7 + Math.min(6, degree * 1.6)) * nodeScale);
            const active = !info.missing && info.id === noteId;
            const dim = hasLocal && !localNodes.has(info.id);
            const read = info.note ? readFade(info.note) : 0;
            const column = info.note ? columns.find((item) => item.id === noteColumn(info.note, columns)) : null;
            const groupColor = info.note ? graphGroupColorFor(info.note) : null;
            const fill = info.missing ? "bg-base" : groupColor || (active ? "accent" : (column && column.color) || "accent");
            const hit = Math.max(radius * 2, 24);
            graphNodeHits.push({ id: info.id, x: at.x, y: at.y, radius: Math.max(10, radius + 6), missing: info.missing });
            if (read > 0.01 && !info.missing) {
                const ring = radius + 6;
                const side = ring * 2;
                const edgeRadius = Math.min(12, Math.round(side * 0.27));
                nodeBoxes.push(ui.box({
                    key: "graph-read-" + info.id, pin: { left: at.x - ring, top: at.y - ring }, w: side, h: side,
                    radius: edgeRadius, clip: edgeRadius, border: "accent", borderWidth: 1,
                    opacity: dim ? read * 0.25 : read,
                }, App.ReducedMotion() ? [] : readBorder(side, side)));
            }
            nodeBoxes.push(ui.col({
                key: "graph-node-" + info.id,
                pin: { left: at.x - hit / 2, top: at.y - hit / 2 }, w: hit, h: hit,
                align: "center", justify: "center",
                cursor: info.missing ? "default" : "grab",
                role: info.missing ? undefined : "button", focusable: !info.missing,
                label: info.missing ? info.title + " (missing)" : info.title,
                keys: info.missing ? undefined : ["Enter", "Space"],
                onKey: info.missing ? undefined : () => openNote(info.id, "note"),
                onDrag: info.missing ? undefined : (event) => graphNodeGesture(event, info.id),
            }, [
                ui.box({
                    key: "graph-dot-" + info.id, w: radius * 2, h: radius * 2,
                    radius, clip: radius, fill,
                    border: info.missing ? "border-weak" : active ? "text-strong" : "border-base", borderWidth: 1,
                    opacity: dim ? 0.22 : info.missing ? 0.65 : 1,
                    hover: info.missing ? undefined : active ? "accent" : "surface-hover", hoverTransition: 0.12,
                }),
            ]));
            if (graphShowLabels) {
                nodeBoxes.push(ui.frame({
                    key: "graph-label-" + info.id, pin: { left: at.x - 70, top: at.y + radius + 3 }, w: 140, h: 16,
                    direction: "row", align: "center", justify: "center", opacity: dim ? 0.25 : 1,
                }, [ui.text(info.title, {
                    size: Math.round(11 * Math.min(1.2, nodeScale)), w: "full", truncate: true,
                    textAlign: "center",
                    color: dim || info.missing ? "text-weaker" : read > 0.01 ? "accent" : active ? "text-strong" : "text-base",
                    weight: active || read > 0.01 ? "medium" : "regular",
                })]));
            }
        }
        return ui.col({ key: "note-graph-wrap", w: "full", grow: 1, minH: 0, gap: 0 }, [
            ui.frame({
                key: "note-graph", direction: "box", w: "full", grow: 1, minH: 220, shrink: false,
                fill: "bg-base", border: "border-weak", radius: 8, clip: true,
            }, [
                ...(nodeInfo.size ? [
                    ui.col({
                        key: "graph-bg", pin: { left: 0, top: 0, right: 0, bottom: 0 },
                        fill: "bg-base", onDrag: graphPanGesture,
                    }, []),
                    ...edgeBoxes,
                    ...nodeBoxes,
                    ...(graphSurfaceImage() ? [ui.surface({
                        key: "graph-surface", image: graphSurfaceImage(), fit: "fill",
                        pin: { left: 0, top: 0, right: 0, bottom: 0 },
                        onScroll: graphWheel,
                        onPointerDown: graphPointerDown,
                        onPointerMove: graphPointerMove,
                        onPointerUp: graphPointerUp,
                    })] : []),
                ] : [
                    ui.col({ key: "graph-local-empty", w: "full", h: "full", align: "center", justify: "center" }, [
                        weak("Open a note to see its local graph"),
                    ]),
                ]),
                ui.text(nodeInfo.size + (nodeInfo.size === 1 ? " node · " : " nodes · ") + edges.length + (edges.length === 1 ? " link" : " links"), {
                    key: "graph-count", pin: { left: 10, top: 10 }, size: 10, color: "text-weaker",
                }),
                ui.row({
                    key: "graph-tools", pin: { right: 8, top: 8 }, align: "center", gap: 2, shrink: false,
                    fill: "bg-weak", border: "border-weak", radius: 6, px: 3, py: 2,
                }, [
                    button("⚙", () => { graphSettingsOpen = !graphSettingsOpen; changed.Fire(); }, {
                        key: "graph-settings", label: "Graph settings", help: "Graph settings", variant: "ghost",
                        pressed: graphSettingsOpen,
                    }),
                    button("−", () => zoomGraph(-0.2), { label: "Zoom out", variant: "ghost" }),
                    ui.text(Math.round(graphZoom * 100) + "%", { size: 10, color: "text-weaker", tabular: true }),
                    button("+", () => zoomGraph(0.2), { label: "Zoom in", variant: "ghost" }),
                    button("Reset", () => { graphZoom = 1; graphPanX = 0; graphPanY = 0; changed.Fire(); }, { variant: "ghost" }),
                ]),
                ...(graphSettingsOpen ? [ui.col({
                    key: "graph-settings-panel", pin: { right: 8, top: 42 }, w: 248, maxH: 430,
                    scrollY: true, fill: "bg-base", border: "border-weak", radius: 8,
                    shadow: "floating", raise: true, pad: 10, gap: 6,
                }, [
                    ui.row({ align: "center", w: "full" }, [
                        ui.text("Graph settings", { size: 12, weight: "semibold", grow: 1, minW: 0, truncate: true }),
                        button("×", () => { graphSettingsOpen = false; changed.Fire(); }, { label: "Close graph settings", variant: "ghost" }),
                    ]),
                    ui.checkbox({
                        text: "Labels", checked: graphShowLabels,
                        onChange: (event) => { graphShowLabels = !!event.checked; changed.Fire(); },
                    }),
                    ui.checkbox({
                        text: "Missing links", checked: graphShowGhosts,
                        onChange: (event) => { graphShowGhosts = !!event.checked; changed.Fire(); },
                    }),
                    ui.checkbox({
                        text: "Arrows", checked: graphShowArrows,
                        onChange: (event) => { graphShowArrows = !!event.checked; changed.Fire(); },
                    }),
                    ui.checkbox({
                        text: "Local graph", checked: graphLocalOnly,
                        onChange: (event) => { graphLocalOnly = !!event.checked; changed.Fire(); },
                    }),
                    ui.divider(),
                    ui.text("Forces", { size: 10, color: "text-weaker", w: "full" }),
                    ui.row({ align: "center", gap: 4, w: "full" }, [
                        ui.text("Gravity", { size: 11, color: "text-base", grow: 1, minW: 0, truncate: true }),
                        button("−", () => stepGraphGravity(-1), { key: "graph-gravity-minus", label: "Less gravity", variant: "ghost" }),
                        ui.text(String(graphGravity), { size: 11, color: "text-weak", w: 22, tabular: true, textAlign: "center" }),
                        button("+", () => stepGraphGravity(1), { key: "graph-gravity-plus", label: "More gravity", variant: "ghost" }),
                    ]),
                    ui.row({ align: "center", gap: 4, w: "full" }, [
                        ui.text("Repulsion", { size: 11, color: "text-base", grow: 1, minW: 0, truncate: true }),
                        button("−", () => stepGraphRepulsion(-1), { key: "graph-repel-minus", label: "Less repulsion", variant: "ghost" }),
                        ui.text(String(graphRepulsion), { size: 11, color: "text-weak", w: 22, tabular: true, textAlign: "center" }),
                        button("+", () => stepGraphRepulsion(1), { key: "graph-repel-plus", label: "More repulsion", variant: "ghost" }),
                    ]),
                    ui.divider(),
                    ui.text("Groups", { size: 10, color: "text-weaker", w: "full" }),
                    ...(graphGroupsOf(data).length ? graphGroupsOf(data).map((group) => ui.row({
                        key: "graph-group-" + group.id, align: "center", gap: 4, w: "full",
                    }, [
                        ui.box({ w: 8, h: 8, radius: 4, fill: group.color || "accent", shrink: false }),
                        ui.text(group.query, { size: 11, color: "text-base", grow: 1, minW: 0, truncate: true }),
                        button("×", () => removeGraphGroup(group.id), { label: "Remove group " + group.query, variant: "ghost" }),
                    ])) : [ui.text("No groups yet.", { size: 10, color: "text-weaker", w: "full" })]),
                    ui.field({
                        key: "graph-group-query", editor: graphGroupQuery, label: "Group query",
                        placeholder: "Text or #tag", size: "small", w: "full", keys: ["Escape"],
                    }),
                    ui.row({ align: "center", gap: 4, w: "full" }, [
                        ui.select({
                            key: "graph-group-color", label: "Group color", maxW: 104, value: graphGroupColor,
                            options: [
                                { value: "accent", label: "Accent" },
                                { value: "status-success", label: "Green" },
                                { value: "status-warning", label: "Amber" },
                                { value: "status-danger", label: "Red" },
                                { value: "status-info", label: "Blue" },
                                { value: "text-weak", label: "Gray" },
                            ],
                            onChange: (event) => { graphGroupColor = event.value; changed.Fire(); },
                        }),
                        ui.spacer(),
                        button("Add", addGraphGroup, { key: "graph-group-add", label: "Add group", icon: "plus", variant: "neutral" }),
                    ]),
                    ui.text("Groups color notes whose title or text contains the query.", {
                        size: 10, color: "text-weaker", w: "full", wrap: true,
                    }),
                ])] : []),
            ]),
        ]);
    }

    function render(appView, props) {
        changed.Version();
        const width = props.width || 420;
        const viewHeight = props.height || 760;
        const narrow = width < 600;
        const listText = query();
        const scopeNow = activeScope();
        const items = view === "sources"
            ? notes.Get().sources
                .filter((source) => inScope(source, scopeNow))
                .filter((source) => !listText || (source.title + " " + source.value).toLowerCase().includes(listText))
            : notes.Get().notes
                .filter((note) => inScope(note, scopeNow))
                .filter((note) => !listText || (note.title + " " + note.body).toLowerCase().includes(listText))
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const sourceMode = view === "sources";
        const activeSource = sourceMode ? currentSource() : null;
        const sidebarItem = sourceMode ? activeSource : sidebarNote;
        const showSidebar = !!sidebarItem && (sidebarTarget === 1 || sidebarAnim > 0.01);
        const sidebarPhase = Math.max(0, Math.min(1, sidebarAnim));
        const wideSidebar = view === "notes" || view === "sources";
        const fullWidth = Math.max(0, width - 24);
        const sidebarMax = Math.max(280, width - 80);
        const sidebarSize = Math.min(Math.max(sidebarWidth, 280), sidebarMax);
        const wideSidebarMin = 200;
        const wideSidebarMax = Math.max(wideSidebarMin, fullWidth - 150);
        const wideSidebarSize = Math.min(Math.max(wideSidebarWidth ?? (fullWidth - 210), wideSidebarMin), wideSidebarMax);
        const wideListTarget = Math.max(140, fullWidth - wideSidebarSize - 10);
        const pageMainWidth = showSidebar
            ? (wideSidebar
                ? Math.max(140, fullWidth - (fullWidth - wideListTarget) * sidebarPhase)
                : Math.max(0, fullWidth - (sidebarSize + 10) * sidebarPhase))
            : fullWidth;
        const sideGap = showSidebar ? 10 * sidebarPhase : 0;
        const sideWidth = showSidebar ? Math.max(0, fullWidth - pageMainWidth - sideGap) : 0;
        const listWidth = wideSidebar ? Math.max(140, pageMainWidth - 2) : fullWidth;
        const rowWidth = Math.max(140, listWidth - 2);
        const treeIndent = (depth) => Math.min(depth * 14, Math.max(0, Math.floor(listWidth * 0.45)));
        const empty = (view === "sources" ? "No sources" : "No notes") + (query() ? " match." : " yet.");
        const folderRow = (folder, depth, count, collapsed, top) => ui.frame({
            key: "folder-" + folder.id, direction: "row", align: "center", gap: 1, w: "full", h: 24,
            pl: 2 + treeIndent(depth), pr: 2, radius: 5, hover: "surface-hover", hoverTransition: 0.12,
            fill: noteDrag?.active && noteDrag.target === folder.id ? "surface-selected" : undefined,
            border: noteDrag?.active && noteDrag.target === folder.id ? "accent" : undefined,
            borderWidth: noteDrag?.active && noteDrag.target === folder.id ? 1 : undefined,
            role: "button", focusable: true, label: folder.title,
            onContextMenu: (event) => folderMenu(folder, event),
            onPress: (event) => {
                if (event.button === "right") { folderMenu(folder, event); return; }
                if (collapsedFolders.has(folder.id)) collapsedFolders.delete(folder.id);
                else collapsedFolders.add(folder.id);
                changed.Fire();
            },
        }, [
            ui.text(collapsed ? "▸" : "▾", { size: 9, color: "text-weak", w: 10, shrink: false }),
            ui.text("📁", { size: 11, shrink: false }),
            ui.text(folder.title, { size: 11, weight: "medium", grow: 1, minW: 0, truncate: true }),
            ui.text(String(count), { size: 9, color: "text-weaker", tabular: true }),
            button("⋯", () => folderMenu(folder), {
                key: "folder-menu-" + folder.id, label: "Folder options", menuTrigger: true, variant: "ghost",
            }),
        ]);
        const fileRow = (item, depth, top) => {
            const kind = view === "sources" ? "source" : "note";
            const indent = treeIndent(depth);
            const drag = (event) => treeDrag(event, {
                kind, id: item.id, top, label: item.title || item.value || "Item", width: rowWidth - indent,
            });
            const onMenu = (event) => view === "sources" ? sourceContext(item, event) : noteContext(item, event);
            const row = view === "sources"
                ? sourceRow(item, drag, onMenu)
                : noteRow(item, Math.max(80, rowWidth - indent), drag, onMenu);
            return ui.col({ key: "file-" + item.id, w: "full", pl: indent }, [row]);
        };
        const groupedRows = () => {
            const folders = foldersOf(sourceMode ? "source" : "note");
            const known = new Set(folders.map((folder) => folder.id));
            const byParent = new Map();
            for (const folder of folders) {
                const key = folder.parentId || "";
                if (!byParent.has(key)) byParent.set(key, []);
                byParent.get(key).push(folder);
            }
            const byFolder = new Map();
            for (const item of items) {
                const key = item.folderId && known.has(item.folderId) ? item.folderId : "";
                if (!byFolder.has(key)) byFolder.set(key, []);
                byFolder.get(key).push(item);
            }
            const countFolder = (folder) => {
                const children = byParent.get(folder.id) || [];
                return (byFolder.get(folder.id) || []).length
                    + children.reduce((sum, child) => sum + countFolder(child), 0);
            };
            const rows = [];
            folderHits = [];
            let rowY = 0;
            const walk = (parentId, depth) => {
                const children = (byParent.get(parentId || "") || [])
                    .slice()
                    .sort((a, b) => a.title.localeCompare(b.title));
                for (const folder of children) {
                    const collapsed = collapsedFolders.has(folder.id);
                    const top = rowY;
                    folderHits.push({ id: folder.id, top: rowY, height: 24 });
                    rowY += 24 + 2;
                    rows.push(folderRow(folder, depth, countFolder(folder), collapsed, top));
                    if (collapsed) continue;
                    walk(folder.id, depth + 1);
                    for (const item of byFolder.get(folder.id) || []) {
                        rows.push(fileRow(item, depth + 1, rowY));
                        rowY += 24 + 2;
                    }
                }
            };
            walk(null, 0);
            for (const item of byFolder.get("") || []) {
                rows.push(fileRow(item, 0, rowY));
                rowY += 24 + 2;
            }
            return rows;
        };
        const listNode = (key, props) => {
            const rows = groupedRows();
            if (noteDrag?.active) {
                rows.push(ui.col({
                    key: "note-drag-ghost", pin: { left: 20, top: noteDrag.top + noteDrag.dy },
                    w: Math.min(220, Math.max(120, noteDrag.width || 180)),
                    pad: 6, radius: 6, fill: "bg-base", border: "accent", borderWidth: 1,
                    shadow: "floating", raise: true, opacity: 0.96,
                }, [ui.text(noteDrag.label || "Item", { size: 12, weight: "medium", w: "full", truncate: true })]));
            }
            const emptyHit = (children) => ui.frame({
                key: "notes-list-empty", direction: "col", w: "full", grow: 1, minH: 120,
                align: children ? "center" : undefined, justify: children ? "center" : undefined,
                fill: "bg-base",
                onPress: (event) => { if (event.button === "right") emptyListMenu(event); },
                onContextMenu: (event) => emptyListMenu(event),
            }, children || []);
            return ui.col({ key, ...props }, rows.length ? [...rows, emptyHit()] : [emptyHit([weak(empty)])]);
        };
        const list = listNode("notes-list", {
            w: "full", grow: 1, minH: 0, scrollY: true, gap: 2, pr: 1, pt: 8,
        });
        const boardWidth = Math.max(240, pageMainWidth);
        const boardMain = boardMode === "table"
            ? renderTable(boardWidth)
            : boardMode === "roadmap"
                ? renderRoadmap(boardWidth)
                : renderKanban();
        const groupOpacity = groupFadeAt ? 0.35 + 0.65 * Math.min(1, (Date.now() - groupFadeAt) / 200) : 1;
        const groupLabel = tableGroup === "status"
            ? "Group: Status"
            : tableGroup
                ? "Group: " + (fieldsOf(notes.Get()).find((field) => field.key === tableGroup)?.label || tableGroup)
                : "Group";
        const sidebarContent = sourceMode
            ? (activeSource ? renderSource(activeSource, true) : null)
            : (sidebarNote ? (detailMode === "task" ? renderTask(sidebarNote, true) : renderNote(sidebarNote, true)) : null);
        const main = view === "board" ? boardMain : view === "graph" ? renderGraph(pageMainWidth, viewHeight) : view === "db" ? renderDbOverview() : list;
        const pageMain = ui.box({ key: "page-main", w: pageMainWidth, shrink: false, minW: 0, h: "full" }, [main]);
        const content = ui.row({ key: "page-docked", w: "full", grow: 1, minH: 0, gap: sideGap }, [
            pageMain,
            ...(showSidebar ? [ui.col({
                key: "note-sidebar", w: sideWidth, shrink: false, h: "full", minH: 0, opacity: sidebarPhase,
                fill: "bg-base", border: "border-weak",
                corners: [12, 0, 0, 12], clip: 12, pad: 12, gap: 8,
            }, [
                sidebarContent,
                ...(sidebarPhase > 0.99 ? [ui.box({
                    key: "note-sidebar-resize", pin: { left: 0, top: 0, bottom: 0 }, w: 7,
                    cursor: "col-resize", help: "Drag to resize",
                    onDrag: (event) => wideSidebar
                        ? resizeOverlay(event, wideSidebarSize, wideSidebarMin, wideSidebarMax, true)
                        : resizeOverlay(event, sidebarSize, 280, sidebarMax, false),
                })] : []),
            ])] : []),
        ]);
        return ui.col({ key: "notes", w: "full", h: "full", pad: 12, gap: 0, fill: "bg-base" }, [
            ui.row({ key: "notes-toolbar", align: "center", gap: 4, w: "full", wrap: true, mb: 8 }, [
                ui.text("Notes", { size: 14, weight: "semibold" }),
                button("⚙", () => Layout.OpenSettings("notes"), { label: "Notes settings", help: "Notes settings", variant: "ghost" }),
                ui.spacer(),
            ]),
            ui.row({ key: "notes-view", align: "center", gap: 6, w: "full", wrap: true, mb: 8 }, [
                button("Notes", () => setView("notes"), { pressed: view === "notes", variant: view === "notes" ? "primary" : "ghost", icon: "note" }),
                button("Sources", () => setView("sources"), { pressed: view === "sources", variant: view === "sources" ? "primary" : "ghost", icon: "folder" }),
                button("Board", () => setView("board"), { pressed: view === "board", variant: view === "board" ? "primary" : "ghost", icon: "board" }),
                button("Graph", () => setView("graph"), { pressed: view === "graph", variant: view === "graph" ? "primary" : "ghost", icon: "kiln-graph" }),
                button("DB", () => setView("db"), { pressed: view === "db", variant: view === "db" ? "primary" : "ghost", icon: "database" }),
                ui.spacer(),
                ui.select({
                    key: "notes-scope", label: "Scope", maxW: 180, value: activeScope() || "global",
                    options: scopes(), onChange: (event) => setScope(event.value),
                }),
                button("+", () => addProject(), { key: "add-project", label: "Add project", help: "Add project folder", variant: "ghost" }),
                button("⋯", (event) => boardMenu(event, "board-menu"), {
                    key: "board-menu", label: "Create", help: "New item", menuTrigger: true, variant: "ghost",
                }),
            ]),
            ui.box({ key: "notes-layout-rule", w: "full", h: 1, shrink: false, fill: "border-weak", mb: view === "board" ? 8 : 0 }),

            ...(view === "board" ? [
                ui.row({ key: "notes-layout", align: "center", gap: 6, w: "full", mb: 8, layout: !App.ReducedMotion() }, [
                button("Kanban", () => setBoardMode("kanban"), { pressed: boardMode === "kanban", variant: boardMode === "kanban" ? "primary" : "ghost", icon: "columns" }),
                button("Table", () => setBoardMode("table"), { pressed: boardMode === "table", variant: boardMode === "table" ? "primary" : "ghost", icon: "bullet-list" }),
                button("Roadmap", () => setBoardMode("roadmap"), { pressed: boardMode === "roadmap", variant: boardMode === "roadmap" ? "primary" : "ghost", icon: "gantt" }),
                ui.spacer(),
                ...(boardMode === "table" ? [
                    ui.row({ key: "table-group-wrap", w: 132, opacity: groupOpacity, align: "center", justify: "end" }, [
                    button(groupLabel, groupMenu, {
                        key: "table-group", pressed: !!tableGroup,
                        variant: tableGroup ? "primary" : "ghost", menuTrigger: true,
                    }),
                ]),
                ] : []),
                ...(boardMode === "table" || boardMode === "kanban" ? [
                    button("Fields", toggleFieldSettings, { pressed: tableSettings, variant: tableSettings ? "primary" : "ghost" }),
                ] : []),
            ])] : []),
            ui.box({ key: "notes-body", w: "full", grow: 1, minH: 0 }, [
                ui.col({ key: "notes-body-content", w: "full", h: "full", minH: 0 }, [content]),
                ...(view === "board" && tableSettings && (boardMode === "table" || boardMode === "kanban") ? [ui.col({
                    key: "field-settings-overlay", pin: { right: 0, top: 0, bottom: 0 },
                    w: sidebarSize,
                    fill: "bg-base", border: "border-base", corners: [10, 0, 0, 10],
                    clip: 10, shadow: "floating", raise: true, onPress: () => {},
                }, [
                    renderFieldSettings(),
                    ui.box({
                        key: "field-settings-resize", pin: { left: 0, top: 0, bottom: 0 }, w: 7,
                        cursor: "col-resize", help: "Drag to resize",
                        onDrag: (event) => resizeFieldSettings(event, sidebarMax),
                    }),
                ])] : []),

            ]),
            ui.box({ key: "notes-footer-rule", w: "full", h: 1, shrink: false, fill: "border-weak", mt: 8 }),
            ui.row({ key: "notes-footer", align: "center", w: "full", mt: 8 }, [
                ui.text("CoderLivingDeath", { size: 10, color: "text-weaker" }),
                ui.spacer(),
                ui.text("v" + version, { size: 10, color: "text-weaker", tabular: true }),
            ]),
        ]);
    }

    const agentSetting = {
        id: "agent-tools", title: "Enable Notes agent tools",
        description: "Let agents list, read and change notes and sources.",
    };
    ctx.AddLinkHandler({
        id: "note",
        priority: 10,
        match: (link) => link.href.startsWith("notes:"),
        open: (link) => {
            const id = decodeURIComponent(link.href.slice("notes:".length));
            const note = notes.Get().notes.find((item) => item.id === id);
            if (!note) return;
            detailMode = "note";
            overlay = true;
            selectNote(id);
            Layout.OpenPanel("main");
        },
    });
    ctx.AddDialog({
        id: "field-values", title: "Select values", size: "normal",
        onDismiss: () => { valueEditor = null; },
        render: (appView) => appView.Memo("field-values", valuesTick.Version(), () => renderValueEditor()),
    });
    ctx.AddDialog({
        id: "date-picker", title: "Pick date", size: "normal",
        onDismiss: () => { picker = null; },
        render: (appView) => appView.Memo("date-picker", dateTick.Version(), () => renderDatePicker()),
    });
    ctx.AddPanel({
        id: "main", title: "Notes", icon: "note", width: 420, render,
        onFocus: refreshReadClock, onClose: () => { flush(); stopReadClock(); },
    });
    ctx.AddCommand({
        id: "open", title: "Notes: Open notes", slash: { name: "notes" }, requiresSession: true,
        run: () => Layout.OpenPanel("main"),
    });
    ctx.AddCommand({
        id: "close", title: "Notes: Close note", requiresSession: true,
        run: () => {
            if (noteId) selectNote(undefined);
            else if (sourceId) selectSource(undefined);
        },
    });
    ctx.AddSettingsPage({
        id: "notes", title: "Notes", icon: "note", entries: [agentSetting],
        render: (appView) => appView.Memo("notes-settings", toolsEnabled.Version(), () => ui.settingsList({}, [
            ui.settingsRow(agentSetting, ui.switch({
                checked: toolsEnabled.Get(), label: agentSetting.title,
                onChange: (event) => toolsEnabled.Set(!!event.checked),
            })),
        ])),
    });
});
