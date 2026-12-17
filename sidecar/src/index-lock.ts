import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// The index is local. Only reclaim a marker from a process known to have exited.
function releaseDeadWriter(dir: string) {
    const [marker] = fs.readdirSync(dir);
    if (!marker || !/^\d+-[\da-f-]+$/.test(marker)) return;
    try {
        process.kill(Number(marker.split("-")[0]), 0);
    } catch (error: any) {
        if (error.code !== "ESRCH") return;
        fs.unlinkSync(path.join(dir, marker));
        fs.rmdirSync(dir);
    }
}

export async function withIndexLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
    fs.mkdirSync(root, { recursive: true });
    const dir = path.join(root, ".index-lock");
    const marker = path.join(dir, `${process.pid}-${randomUUID()}`);
    const deadline = Date.now() + 3_540_000;
    while (true) {
        try {
            fs.mkdirSync(dir);
            break;
        } catch (error: any) {
            if (error.code !== "EEXIST") throw error;
            if (Date.now() >= deadline) throw new Error("Index is locked: " + dir);
            try { releaseDeadWriter(dir); } catch (e: any) { if (e.code !== "ENOENT") throw e; }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
    try {
        fs.writeFileSync(marker, "");
        return await fn();
    } finally {
        fs.rmSync(marker, { force: true });
        fs.rmdirSync(dir);
    }
}
