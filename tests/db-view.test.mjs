import assert from "node:assert/strict";
import createDbView from "../rune/opencode-kvasir/db-view.js";

const state = { dbOverview: null, dbOverviewLoading: true };
const ui = new Proxy({}, { get: (_, type) => (...args) => ({ type, args }) });
let text = "", onChange, opened, rerankerError = null;
const calls = [];
const pageLoads = [];
let pageSizePickerOpened = 0;
let searchLimitPickerOpened = 0, selectedSearchLimit = 20;
const searchEditor = {
    Text: () => text, SetText(value) { text = value; onChange(); },
    Changed: { Connect(fn) { onChange = fn; } },
};
const view = createDbView({
    searchEditor, changed: { Fire() {} },
    embeddings: { async search(params) {
        calls.push(params);
        return { results: [{ source_id: "s1", chunk_id: "s1:1", title: "Renewal reminder", text: "Renewal reminder details. ".repeat(25), scope: "sample",
            chunk_index: 3, heading_path: ["Billing", "Renewals"], tokens: 175, start_offset: 120, end_offset: 820, score: 0.041,
            alternatives: [{ source_id: "s2", title: "Alternate source" }] },
        { source_id: "s1", chunk_id: "s1:2", title: "Renewal reminder", text: "Second passage", scope: "sample", chunk_index: 4, score: 0.04121 },
        { source_id: "s2", chunk_id: "s2:1", title: "Other result", text: "Third passage", scope: "sample", chunk_index: 0, score: 0.028 },
        { source_id: "s3", chunk_id: "s3:1", title: "Other result", text: "Fourth passage", scope: "sample", chunk_index: 0, score: 0.015 },
        { source_id: "s4", chunk_id: "s4:1", title: "Other result", text: "Fifth passage", scope: "sample", chunk_index: 0, score: 0.005 }], rerankerError };
    } },
    ui,
    button: (...args) => ({ type: "button", args }),
    weak: (text) => ({ type: "weak", text }),
    formatBytes: (bytes) => String(bytes),
    toggleDbDetails() {},
    I18n: { Date: String },
    storage: { recentChunks: () => new Map() },
    getState: () => state,
    loadDbOverview(...args) { pageLoads.push(args); },
    chooseDbPageSize() { pageSizePickerOpened++; },
    chooseDbSearchLimit() { searchLimitPickerOpened++; return selectedSearchLimit; },
    reindexFromDb() {},
    toolOverlay: () => [],
    visitRead(target) { opened = target; },
    toolReads: new Map(),
    readGlow: () => null,
    readFade: () => 0,
    readTint: () => [],
    readOverlay: () => [],
});
const loading = view.renderDbOverview(320);
assert.equal(loading.args[0].key, "db-overview-loading");

state.dbOverviewLoading = false;
state.dbOverview = { offset: 0, pageSize: 20, chunks: [], notes: 1, sources: 0, tasks: 0, rows: 1, sizeBytes: 16, total: 40, legacyAvailable: true, databases: [] };
const overview = view.renderDbOverview(320);
assert.equal(overview.args[0].key, "db-overview");
assert.ok(!JSON.stringify(overview).includes("LanceDB"));
assert.ok(!JSON.stringify(overview).includes("Legacy v1 data is read-only and preserved"));
const dbCommands = flatten(overview).find(node => node.args?.[0]?.key === "db-command-row");
assert.ok(dbCommands);
const commandButtons = dbCommands.args[1].filter(node => node.type === "button" || node.type === "iconButton");
assert.deepEqual(commandButtons.map(node => node.type === "iconButton" ? node.args[0].label : node.args[0]),
    ["Refresh", "Sync", "Verify", "Rebuild", "Regenerate", "Show index details"]);
assert.ok(commandButtons.every(node => (node.type === "iconButton" ? node.args[0].variant : node.args[2].variant) === "ghost"));
assert.equal(commandButtons.at(-1).args[0].key, "db-toggle-details");
assert.equal(commandButtons.at(-1).args[0].icon, "bullet-list");
const details = view.renderDbDetails(state.dbOverview);
assert.equal(details.args[0].key, "db-details");
state.indexProgress = { scope: "C:\\repos\\example", done: 3, total: 12, chunks: 42 };
const live = JSON.stringify(view.renderDbOverview(320));
assert.ok(live.includes("Indexing · example"));
assert.ok(live.includes('"w":"25%"'));
assert.ok(live.includes("3/12 records · 42 chunks written"));
assert.ok(!JSON.stringify(view.renderIndexProgress({ waiting: true })).includes("NaN"));
state.indexProgress = null;
state.dbOverview.scope = "sample";
function control(type, label) {
    const stack = [view.renderDbOverview(320)];
    while (stack.length) {
        const node = stack.pop();
        if (node.type === type && (node.args[0] === label || node.args[0]?.label === label || node.args[2]?.label === label)) return node.args;
        if (Array.isArray(node.args?.[1])) stack.push(...node.args[1]);
    }
    throw Error("Missing " + label);
}
function pager() {
    return flatten(view.renderDbOverview(320)).find(node => node.type === "row" && node.args[1]?.some(item =>
        item.type === "button" && ["Previous chunks", "Next chunks"].includes(item.args[2]?.label)));
}
control("button", "20 / page")[1]();
assert.equal(pageSizePickerOpened, 1);
assert.equal(control("button", "20 / page")[2].menuTrigger, true);
assert.equal(control("button", "20 / page")[2].key, "db-page-size");
const firstPager = pager();
assert.equal(firstPager.args[0].justify, "end");
assert.equal(firstPager.args[1][0].args[2].label, "Previous chunks");
assert.equal(firstPager.args[1][0].args[2].disabled, true);
assert.equal(firstPager.args[1][1].type, "weak");
assert.equal(firstPager.args[1].at(-1).args[2].w, 24);
control("button", "Next chunks")[1]();
assert.deepEqual(pageLoads.pop(), [20]);
state.dbOverview.offset = 20;
const secondPager = pager();
assert.equal(secondPager.args[1][0].args[2].label, "Previous chunks");
assert.equal(secondPager.args[1][0].args[2].disabled, false);
assert.equal(secondPager.args[1][1].type, "weak");
assert.equal(secondPager.args[1].at(-1).args[2].w, 24);
assert.equal(secondPager.args[1].at(-1).args[2].disabled, true);
control("button", "Previous chunks")[1]();
assert.deepEqual(pageLoads.pop(), [0]);
state.dbOverview.offset = 0;
function controlIn(key, type, label) {
    const root = flatten(view.renderDbOverview(320)).find(node => node.args?.[0]?.key === key);
    const node = flatten(root).find(item => item.type === type && (item.args[0] === label || item.args[0]?.label === label || item.args[2]?.label === label));
    if (!node) throw Error("Missing " + label + " in " + key);
    return node.args;
}
assert.ok(control("field", "Semantic search"));
assert.equal(control("field", "Semantic search")[0].icon, "magnifying-glass");
assert.equal(control("field", "Semantic search")[0].autofocus, undefined);
assert.equal(flatten(view.renderDbOverview(320)).some(node => node.args?.[0]?.key === "db-search-open"), false);
const commandChildren = flatten(view.renderDbOverview(320)).find(node => node.args?.[0]?.key === "db-command-row").args[1];
const searchRowPosition = commandChildren.findIndex(node => node.args?.[0]?.key === "db-search-expanded");
const detailsPosition = commandChildren.findIndex(node => node.args?.[0]?.key === "db-toggle-details");
assert.ok(searchRowPosition < detailsPosition);
assert.equal(commandChildren[searchRowPosition].args[0].grow, 1);
assert.equal(commandChildren[searchRowPosition].args[0].minW, 220);
assert.equal(commandChildren[searchRowPosition].args[0].wrap, true);
assert.equal(commandChildren.some(node => node.type === "spacer"), false);
assert.equal(dbCommands.args[0].wrap, true);
assert.equal(flatten(view.renderDbOverview(320)).some(node => node.type === "button" && ["Search", "×"].includes(node.args[0])), false);
assert.equal(control("iconButton", "Search settings, 10 results")[0].icon, "settings-gear");
assert.equal(control("iconButton", "Search settings, 10 results")[0].menuTrigger, true);
await control("iconButton", "Search settings, 10 results")[0].onPress();
assert.equal(searchLimitPickerOpened, 1);
assert.equal(control("iconButton", "Search settings, 20 results")[0].key, "db-search-settings");
const animatedSearch = flatten(view.renderDbOverview(320)).find(node => node.args?.[0]?.key === "db-search-expanded");
const searchControls = animatedSearch.args[1];
const searchFieldPosition = searchControls.findIndex(node => node.type === "field");
assert.ok(searchFieldPosition < searchControls.findIndex(node => node.args?.[0]?.key === "db-search-settings"));
assert.equal(searchControls[searchFieldPosition].args[0].minW, 180);
const submit = control("field", "Semantic search")[0].onSubmit;
searchEditor.SetText("  ");
await submit();
searchEditor.SetText("  subscription reminder ");
assert.equal(calls.length, 0);
await submit();
assert.deepEqual(calls, [{ query: "subscription reminder", scope_keys: ["sample"], k: 20 }]);
const cards = JSON.stringify(view.renderDbOverview(320));
assert.ok(cards.includes("Renewal reminder"));
const rankedRows = flatten(view.renderDbOverview(320)).filter(node => node.type === "col" && node.args[0]?.key?.startsWith("db-chunk-"));
assert.deepEqual(rankedRows.slice(0, 2).map(node => node.args[0].key), ["db-chunk-s1:2", "db-chunk-s1:1"]);
const relevance = flatten(view.renderDbOverview(320)).find(node => node.type === "text" && node.args[0] === "Relevance: 97%");
assert.equal(relevance.args[1].color.args[0], "#22c55e");
assert.equal(relevance.args[1].help, "Excellent match; relative to max RRF score, not a probability.");
for (const [label, color, quality] of [
    ["Relevance: 12%", "#ef4444", "Not a fit"],
    ["Relevance: 35%", "#f59e0b", "Possible match"],
    ["Relevance: 66%", "#a3e635", "Good match"],
]) {
    const node = flatten(view.renderDbOverview(320)).find(item => item.type === "text" && item.args[0] === label);
    assert.equal(node.args[1].color.args[0], color);
    assert.ok(node.args[1].help.startsWith(quality));
}
assert.equal(flatten(view.renderDbOverview(320)).some(node => node.type === "markdown"), false);
assert.equal(flatten(view.renderDbOverview(320)).some(node => node.type === "text" && node.args[0].includes("Renewal reminder details")), false);
const toggleGroup = control("button", "Group")[1];
toggleGroup();
assert.equal(control("button", "Group")[2].pressed, true);
assert.equal(control("button", "Group")[2].variant, "primary");
const grouped = flatten(view.renderDbOverview(320));
const group = grouped.find(node => node.type === "col" && node.args[0]?.key === "db-group-source:s1");
assert.ok(group);
assert.equal(group.args[1].length, 3); // group title + two chunk rows
toggleGroup();
assert.equal(control("button", "Group")[2].variant, "ghost");
controlIn("db-chunk-s1:1", "button", "Read full chunk")[1]();
function flatten(node) {
    if (!node || typeof node !== "object") return [];
    return [node, ...(Array.isArray(node.args?.[1]) ? node.args[1].flatMap(flatten) : [])];
}
const expanded = flatten(view.renderDbOverview(320));
assert.ok(expanded.some(node => node.type === "markdown" && node.args[0].source.startsWith("Renewal reminder")));
assert.ok(expanded.some(node => node.type === "button" && node.args[0] === "⌄"));
rerankerError = "Local reranker timed out.";
searchEditor.SetText("reranker fallback");
await submit();
assert.ok(JSON.stringify(view.renderDbOverview(320)).includes("standard ranking used"));
rerankerError = null;
controlIn("db-chunk-s1:1", "button", "Source")[1]();
assert.deepEqual(opened, { id: "s1", source: true });
controlIn("db-chunk-s1:1", "button", "Also: Alternate source")[1]();
assert.deepEqual(opened, { id: "s2", source: true });
control("button", "Clear")[1]();
assert.equal(searchEditor.Text(), "");
searchEditor.SetText("stale");
const pending = control("field", "Semantic search")[0].onSubmit();
view.clearSearch();
await pending;
assert.ok(!JSON.stringify(view.renderDbOverview(320)).includes("Renewal reminder"));
assert.ok(control("field", "Semantic search"));
console.log("database view: ok");
