// Maximum RRF score: one chunk ranked first in both vector (2) and FTS (0.6) lists.
const maxRrfScore = 2.6 / 61;

module.exports = function createDbView(deps) {
    const {
        ui, button, weak, formatBytes, toggleDbDetails, I18n, storage, getState,
        loadDbOverview, searchEditor, embeddings, changed, runDbIndex, toolOverlay, visitRead, toolReads,
        readGlow, readFade, readTint, readOverlay, chooseDbPageSize, chooseDbSearchLimit,
    } = deps;
    const expandedChunks = new Set();
    let groupChunks = false;
    let searchLimit = 10;

    let search = null;
    searchEditor.Changed.Connect(() => {
        search = null;
        changed.Fire();
    });

    function clearSearch() {
        search = null;
        searchEditor.SetText("");
        changed.Fire();
    }

    async function changeSearchLimit() {
        const selected = await chooseDbSearchLimit(searchLimit);
        if (![5, 10, 20, 30].includes(selected) || selected === searchLimit) return;
        searchLimit = selected;
        changed.Fire();
    }

    async function submitSearch() {
        const query = searchEditor.Text().trim();
        const { dbOverview: info, dbOverviewLoading } = getState();
        if (!query || !info?.rows || dbOverviewLoading || search?.loading) return;
        const request = { loading: true, results: [] };
        search = request;
        changed.Fire();
        try {
            const result = await embeddings.search({ query, scope_keys: [info.scope], k: searchLimit });
            if (search !== request) return;
            request.results = result.results;
            request.warning = result.rerankerError ? "Local reranker unavailable; standard ranking used. " + result.rerankerError
                : result.indexError || (result.indexMissing ? "Index missing. Run Sync." :
                    result.partial ? "Partial results. Search again after indexing finishes." : "");
        } catch (error) {
            request.warning = String(error.message || error);
        } finally {
            request.loading = false;
            if (search === request) changed.Fire();
        }
    }

    function renderDbDetails(info) {
        const properties = [
            ["Scope", info.scope === "global" ? "Global" : info.scope],
            ["Model", info.model], ["Dimensions", info.dim], ["Precision", info.dtype],
            ["Table", info.table], ["Storage", info.dbDir],
        ];
        return ui.col({ key: "db-details", w: "full", h: "full", minH: 0, scrollY: true, gap: 12, pad: 12 }, [
            ui.row({ w: "full", align: "center" }, [
                ui.text("Index details", { size: 13, weight: "semibold", grow: 1 }),
                button("×", toggleDbDetails, { key: "close-db-details", label: "Hide index details", variant: "ghost" }),
            ]),
            ...properties.map(([label, value]) => ui.col({ key: label, w: "full", gap: 3, shrink: false }, [
                weak(label),
                ui.text(String(value ?? "—"), { size: 12, w: "full", wrap: true }),
            ])),
            ui.divider(),
            ui.text("Databases", { size: 12, weight: "medium" }),
            ...(info.databases || []).map((db) => ui.col({ key: db.scope, w: "full", gap: 3, shrink: false }, [
                ui.text(db.scope === "global" ? "Global" : db.scope, { size: 11, w: "full", wrap: true }),
                weak(db.rows + " chunks · " + (db.tasks || 0) + " tasks · " + formatBytes(db.sizeBytes)),
            ])),
        ]);
    }

    function renderIndexProgress(p) {
        const percent = p.total ? Math.floor(100 * p.done / p.total) : 0;
        const scope = p.scope === "global" ? "Global" : p.scope?.split(/[\\/]/).pop();
        const title = p.waiting ? "Waiting for index…" : p.done === p.total ? "Finalizing" : "Indexing";
        return ui.col({ key: "index-progress", w: "full", minW: 0, gap: 5, shrink: false }, [
            ui.row({ w: "full", align: "center", gap: 6 }, [
                ui.text(scope ? title + " · " + scope : title, { size: 12, weight: "medium", grow: 1, minW: 0, truncate: true, help: p.scope }),
                ...(p.total ? [ui.text(percent + "%", { size: 12, weight: "medium" })] : []),
            ]),
            ui.row({ w: "full", h: 4, radius: 2, clip: true, fill: "bg-weak" }, [
                ui.box({ w: percent + "%", h: 4, radius: 2, fill: "accent" }),
            ]),
            ...(!p.waiting ? [ui.text(`${p.done}/${p.total} records · ${p.chunks} chunks written` +
                (p.batch ? ` · Embedding ${p.pending}/${p.batch}` : ""), { size: 11, color: "text-weak", wrap: true })] : []),
        ]);
    }

    function renderDbOverview(width) {
        const { dbOverview, dbOverviewLoading, dbOverviewError, dbReindexing, dbDetailsOpen, indexProgress } = getState();
        const busy = dbReindexing || !!indexProgress;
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
        const offset = info.offset || 0;
        const pageSize = Number(info.pageSize) || 20;
        const chunks = search
            ? [...search.results].sort((a, b) => Number(b.score || 0) - Number(a.score || 0))
            : (info.chunks || []);
        const reads = storage.recentChunks();
        function renderChunkRow(chunk, nested = false) {
            const id = String(chunk.chunk_id || chunk.note_id);
            const text = String(chunk.text || "");
            const score = Number(chunk.score);
            const relevance = Math.round(Math.max(0, Math.min(1, score / maxRrfScore)) * 100);
            const relevanceColor = relevance <= 20 ? "#ef4444" : relevance <= 50 ? "#f59e0b"
                : relevance <= 80 ? "#a3e635" : "#22c55e";
            const quality = relevance <= 20 ? "Not a fit" : relevance <= 50 ? "Possible match"
                : relevance <= 80 ? "Good match" : "Excellent match";
            const expanded = expandedChunks.has(id);
            const hit = reads.get(id);
            const readAt = chunk.source_id && toolReads.get("indexed:" + chunk.source_id);
            const read = hit && hit.scope === chunk.scope && hit.updated_at === chunk.updated_at && hit.readAt > (readAt || 0)
                ? hit : { readAt };
            const glow = readGlow(read);
            return ui.col({ key: "db-chunk-" + id, w: "full", shrink: false, gap: expanded ? 6 : 0 }, [
                ...readTint(read),
                ui.row({ key: "db-chunk-head-" + id, align: "center", gap: 8, w: "full", minW: 0, pl: nested ? 18 : 10, pr: 6, py: 4,
                    outline: glow, outlineWidth: glow ? 1 : undefined }, [
                    ...(!nested ? [ui.text(chunk.title || "Untitled note", {
                        size: 13, weight: "medium", grow: 1, minW: 0, truncate: true,
                    })] : [ui.spacer()]),
                    ui.text(String((Number(chunk.chunk_index) || 0) + 1).padStart(2, "0"), {
                        size: 11, color: "text-weaker", tabular: true, shrink: false,
                    }),
                    ...(search && Number.isFinite(score) ? [ui.text("Relevance: " +
                        relevance + "%", {
                        size: 11, color: ui.hex(relevanceColor), shrink: false,
                        help: quality + "; relative to max RRF score, not a probability.",
                    })] : []),
                    ...(glow ? [ui.box({ w: 6, h: 6, radius: 3, fill: "accent", opacity: readFade(read), shrink: false })] : []),
                    button(chunk.source_id ? "Source" : "Note", () => visitRead({
                        id: chunk.source_id || chunk.note_id, source: !!chunk.source_id,
                    }), { variant: "ghost", label: chunk.source_id ? "Open source" : "Open note" }),
                    button(expanded ? "⌄" : "›", () => {
                        if (expanded) expandedChunks.delete(id); else expandedChunks.add(id);
                        changed.Fire();
                    }, { variant: "ghost", label: expanded ? "Collapse chunk" : "Read full chunk" }),
                ]),
                ...(expanded ? [ui.col({ key: "db-chunk-content-" + id, w: "full", minW: 0, maxH: 520, scrollY: true, pl: nested ? 18 : 10, pr: 10 }, [
                    ui.markdown({ source: text, size: 12, w: "full" }),
                    ...(search && chunk.alternatives?.length ? [ui.row({ gap: 6, w: "full", wrap: true },
                        chunk.alternatives.slice(0, 5).map((alternate) => button("Also: " + (alternate.title || "Untitled"),
                            () => visitRead({ id: alternate.source_id || alternate.note_id, source: !!alternate.source_id }),
                            { variant: "ghost", label: "Open alternate: " + (alternate.title || "Untitled") })))] : []),
                ])] : []),
                ...readOverlay(read, width),
                ui.divider(),
            ]);
        }
        // shortcut: grouping covers the loaded page; upgrade to note-paged queries if a note spans pages.
        const groups = new Map();
        for (const [rank, chunk] of chunks.entries()) {
            const key = chunk.source_id ? "source:" + chunk.source_id : chunk.note_id ? "note:" + chunk.note_id : "title:" + chunk.title;
            if (!groups.has(key)) groups.set(key, { key, title: chunk.title || "Untitled note", chunks: [] });
            groups.get(key).chunks.push(chunk);
        }
        for (const group of groups.values()) group.chunks.sort(search
            ? (a, b) => Number(b.score || 0) - Number(a.score || 0)
            : (a, b) => Number(a.chunk_index) - Number(b.chunk_index));
        const chunkRows = groupChunks
            ? [...groups.values()].map((group) => ui.col({ key: "db-group-" + group.key, w: "full", shrink: false, gap: 2, py: 5 }, [
                ui.row({ align: "center", gap: 8, w: "full", px: 10, py: 4 }, [
                    ui.text(group.title, { size: 13, weight: "semibold", grow: 1, minW: 0, truncate: true }),
                    weak(group.chunks.length + (group.chunks.length === 1 ? " chunk" : " chunks")),
                ]),
                ...group.chunks.map((chunk) => renderChunkRow(chunk, true)),
            ]))
            : chunks.map((chunk) => renderChunkRow(chunk));
        return ui.col({ key: "db-overview", w: "full", grow: 1, minH: 0 }, [
            ui.row({ key: "db-command-row", align: "center", gap: 6, w: "full", wrap: true, pad: 6 }, [
                button("Refresh", () => loadDbOverview(offset, info.focusChunk), { label: "Refresh overview", variant: "ghost" }),
                button("Sync", () => runDbIndex("sync"), { label: "Sync the selected scope", disabled: busy, variant: "ghost" }),
                button("Verify", () => runDbIndex("verify"), { label: "Verify the selected scope without writing", disabled: busy, variant: "ghost" }),
                button("Rebuild", () => runDbIndex("rebuild"), { label: "Rebuild using reusable vectors", disabled: busy, variant: "ghost" }),
                button("Regenerate", () => runDbIndex("regenerate"), { label: "Regenerate all embeddings; may incur charges", disabled: busy, variant: "ghost" }),
                ui.row({
                    key: "db-search-expanded", align: "center", gap: 6, grow: 1, minW: 220, wrap: true,
                }, [
                    ...(searchEditor.Text() ? [button("Clear", clearSearch, { variant: "ghost" })] : []),
                    ui.field({ key: "db-query", editor: searchEditor, label: "Semantic search", icon: "magnifying-glass",
                        placeholder: "Search by meaning…", grow: 1, minW: 180, onSubmit: submitSearch }),
                    ui.iconButton({
                        key: "db-search-settings", icon: "settings-gear",
                        label: "Search settings, " + searchLimit + " results", variant: "ghost", menuTrigger: true,
                        disabled: !!search?.loading, onPress: changeSearchLimit,
                    }),
                ]),
                ...toolOverlay("db", "header", width, 38),
                ui.iconButton({
                    key: "db-toggle-details", icon: "bullet-list",
                    label: dbDetailsOpen ? "Hide index details" : "Show index details",
                    pressed: dbDetailsOpen, variant: dbDetailsOpen ? "primary" : "ghost", onPress: toggleDbDetails,
                }),
            ]),
            ...(search?.warning ? [ui.text(search.warning, { size: 11, color: "status-warning", px: 10, w: "full", wrap: true })] : []),
            ...(indexProgress ? [ui.col({ w: "full", px: 10, py: 6 }, [renderIndexProgress(indexProgress)])] : []),
            ui.divider(),
            ui.row({ w: "full", gap: 8, px: 10, py: 6, align: "center", wrap: true }, [
                weak((info.notes || 0) + " notes · " + (info.sources || 0) + " sources · " + (info.tasks || 0) + " tasks · " + (info.rows || 0) + " chunks · " + formatBytes(info.sizeBytes)),
                ui.spacer(),
                button("Group", () => { groupChunks = !groupChunks; changed.Fire(); }, {
                    pressed: groupChunks, label: "Group chunks by note", variant: groupChunks ? "primary" : "ghost",
                }),
                ...(!search && !info.focusChunk && info.total > 0 ? [button(pageSize + " / page", chooseDbPageSize, {
                    key: "db-page-size", label: "Choose chunks per page", variant: "ghost", menuTrigger: true,
                })] : []),
                ...(search ? [weak(search.loading ? "Searching…" : chunks.length + " matches")] : info.focusChunk ? [
                    button("Все чанки", () => loadDbOverview(), { variant: "ghost" }),
                    button(info.focusChunk.source ? "Открыть источник" : "Открыть заметку", () => visitRead(info.focusChunk), { variant: "ghost" }),
                ] : info.total > pageSize ? [ui.row({ align: "center", justify: "end", gap: 4, shrink: false }, [
                    button("‹", () => loadDbOverview(Math.max(0, offset - pageSize)), {
                        label: "Previous chunks", w: 24, h: 24, disabled: offset === 0,
                    }),
                    weak((offset + 1) + "–" + (offset + chunks.length) + " / " + info.total),
                    button("›", () => loadDbOverview(offset + pageSize), {
                        label: "Next chunks", w: 24, h: 24, disabled: offset + pageSize >= info.total,
                    }),
                ])] : []),
            ]),
            ...((dbOverviewError || info.error) ? [ui.text(dbOverviewError || info.error, { size: 11, color: "status-danger", w: "full", wrap: true })] : []),
            ui.divider(),
            ...(chunks.length ? [ui.col({
                key: "db-chunks-" + (search ? "results" : info.focusChunk?.chunkId || offset), w: "full", grow: 1, minH: 0, scrollY: true,
            }, chunkRows)] : search ? [ui.col({ pad: 10 }, [weak(search.loading ? "Searching this index…" : search.warning ? "No results available." : "No matches. Try another query or run Sync.")])] : [ui.col({
                key: "db-empty", w: "full", grow: 1, minH: 0, align: "center", justify: "center", gap: 8,
            }, [
                weak(info.legacyAvailable ? "Showing the read-only legacy index. Sync creates a separate v2 index; legacy data is kept." : "The embedding database is empty."),
                button("Sync this scope", () => runDbIndex("sync"), { variant: "primary", disabled: busy }),
            ])]),
        ]);
    }

    return { renderDbDetails, renderDbOverview, renderIndexProgress, clearSearch };
};
