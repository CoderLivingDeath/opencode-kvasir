#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const source = path.join(root, "rune", "opencode-kvasir");
const sidecarSource = path.join(root, "sidecar");
const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const withSidecar = !args.has("--no-sidecar");

function appDir(platform, env, home) {
    if (platform === "win32") return env.APPDATA || path.join(home, "AppData", "Roaming");
    if (platform === "darwin") return path.join(home, "Library", "Application Support");
    return env.XDG_CONFIG_HOME || path.join(home, ".config");
}

function dataBase(platform, env, home) {
    if (platform === "win32") return env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    if (platform === "darwin") return path.join(home, "Library", "Application Support");
    return env.XDG_DATA_HOME || path.join(home, ".local", "share");
}

const platform = process.platform;
const home = os.homedir();
const pluginDir = process.env.KVASIR_PLUGIN_DIR ||
    path.join(appDir(platform, process.env, home), "rune-opencode", "plugins", "opencode-kvasir");
const dataDir = process.env.KVASIR_DATA_DIR || path.join(dataBase(platform, process.env, home), "Kvasir");
const sidecarDir = path.join(dataDir, "sidecar");

function findBun() {
    if (process.env.NOTES_BUN && fs.existsSync(process.env.NOTES_BUN)) return process.env.NOTES_BUN;
    const candidates = platform === "win32" ? [
        path.join(process.env.APPDATA || "", "npm", "node_modules", "bun", "bin", "bun.exe"),
        path.join(home, ".bun", "bin", "bun.exe"),
    ] : [path.join(home, ".bun", "bin", "bun")];
    for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
    const found = spawnSync(platform === "win32" ? "where" : "which", ["bun"], { encoding: "utf8" });
    const first = found.status === 0 && found.stdout.split(/\r?\n/).find(Boolean);
    return first || null;
}

function copy(sourceDir, targetDir, filter) {
    fs.mkdirSync(targetDir, { recursive: true });
    fs.cpSync(sourceDir, targetDir, { recursive: true, force: true, filter });
}

if (!fs.existsSync(path.join(source, "plugin.toml"))) {
    console.error("Kvasir plugin files are missing from this package.");
    process.exit(1);
}

const bun = findBun();
if (dryRun) {
    console.log("Kvasir plugin:", pluginDir);
    console.log("Kvasir sidecar:", sidecarDir);
    console.log("Bun:", bun || "not found");
    process.exit(0);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const backupDir = path.join(dataDir, "backups", "plugin-" + stamp);
if (fs.existsSync(pluginDir)) {
    copy(pluginDir, backupDir);
    console.log("Backup:", backupDir);
}
try {
    fs.rmSync(pluginDir, { recursive: true, force: true });
} catch (error) {
    console.error("Could not replace the plugin folder. Close Rune and run the installer again.");
    console.error(error.message);
    process.exit(1);
}
copy(source, pluginDir);
fs.writeFileSync(path.join(pluginDir, "runtime-paths.js"),
    "module.exports = " + JSON.stringify({ sidecar: sidecarDir, bun }) + ";\n");
console.log("Plugin:", pluginDir);

if (withSidecar) {
    copy(sidecarSource, sidecarDir, file => !file.split(path.sep).includes("node_modules"));
    console.log("Sidecar:", sidecarDir);
    if (platform === "win32") {
        spawnSync("setx", ["NOTES_SIDECAR_DIR", sidecarDir], { stdio: "ignore" });
        if (bun) spawnSync("setx", ["NOTES_BUN", bun], { stdio: "ignore" });
    } else {
        console.log("Add to your shell profile:");
        console.log('  export NOTES_SIDECAR_DIR="' + sidecarDir + '"');
        if (bun) console.log('  export NOTES_BUN="' + bun + '"');
    }
    if (bun) {
        const install = spawnSync(bun, ["install", "--frozen-lockfile"], { cwd: sidecarDir, stdio: "inherit" });
        if (install.status !== 0) console.warn("Bun install failed. Semantic search will be unavailable until it succeeds.");
    } else {
        console.warn("Bun was not found. Kvasir is installed, but semantic search needs Bun: https://bun.sh");
    }
}

console.log("");
console.log("Kvasir installed. Restart Rune and enable Kvasir in Settings -> Extensions -> Plugins.");