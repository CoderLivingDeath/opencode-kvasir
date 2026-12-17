import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncNotes, status, searchNotes, closeIndexConnections } from "./src/store";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "kvasir-perf-"));
process.env.NOTES_EMBED_DB = root;
process.env.NOTES_EMBED_FAKE = process.argv.includes("--real") ? "0" : "1";
const notes = Array.from({ length: 63 }, (_, i) => ({
    id: `${i}`, project: "sample", title: `Sample ${i}`, body: `payment setup ${i}`, isTask: i === 62,
}));
const sources = Array.from({ length: 66 }, (_, i) => ({
    id: `source:${i}`, project: "sample", indexChunks: Array.from({ length: i < 34 ? 13 : 12 }, (_, j) => `payment example ${i} ${j}`),
}));
const query = () => searchNotes({ query: "payment setup", scope_keys: ["sample"], k: 3 });
async function measure(label: string, work: () => Promise<any>) {
    const times = [];
    for (let i = 0; i < 30; i++) {
        const start = performance.now();
        await work();
        times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(label, "median/p95/max ms", ...[14, 28, 29].map(i => times[i].toFixed(1)));
}
try {
    const start = performance.now();
    const cold = await syncNotes(notes);
    console.log("initial ms/chunks", Math.round(performance.now() - start), cold.chunks);
    const all = [...notes, ...sources];
    const sync = syncNotes(all);
    await Promise.all([measure("sync/status", status), measure("sync/search", query)]);
    console.log("new chunks", (await sync).chunks);
    if ((await status()).rows !== 889 || !(await query()).results.length) throw Error("Incomplete fixture");
    await measure("warm/status", status);
    await measure("warm/search", query);
    await measure("two readers", () => Promise.all([query(), query()]));
    console.log("unchanged chunks", (await syncNotes(all)).chunks, "peak RSS KiB", process.resourceUsage().maxRSS);
} finally {
    await closeIndexConnections();
    fs.rmSync(root, { recursive: true, force: true });
}
