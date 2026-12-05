#!/usr/bin/env node
// Builds the Teams app package (manifest.json + icons in one .zip) to upload in Teams.
// Usage: node scripts/make-teams-app.mjs --app-id <App ID> [--name "Echo"] [--developer "My Company"] [--app-version 1.2.0] [--no-rsc]
// Teams updates an installed app only when the new package has a higher version: pass --app-version
// above the installed one (default: this plugin's version).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const appId = value("--app-id");
if (!appId || !/^[0-9a-f-]{36}$/i.test(appId)) {
    console.error("Pass the bot's App ID: --app-id 00000000-0000-0000-0000-000000000000");
    process.exit(1);
}
const name = value("--name", "Enconvo Bot");
const developer = value("--developer", "Enconvo Teams Bot");
const appVersion = value("--app-version", JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version);

let text = fs.readFileSync(path.join(root, "teams-app", "manifest.json"), "utf8");
text = text.replaceAll("{{APP_ID}}", appId).replaceAll("{{BOT_NAME}}", name).replaceAll("{{DEVELOPER_NAME}}", developer);
const manifest = JSON.parse(text);
manifest.version = appVersion;
if (flag("--no-rsc")) {
    delete manifest.authorization;
    delete manifest.webApplicationInfo;
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "teams-app-"));
fs.writeFileSync(path.join(work, "manifest.json"), JSON.stringify(manifest, null, 2));
for (const icon of ["color.png", "outline.png"]) fs.copyFileSync(path.join(root, "teams-app", icon), path.join(work, icon));
const out = path.join(root, `teams-app-${name.replace(/[^\w-]+/g, "_")}.zip`);
fs.rmSync(out, { force: true });
execFileSync("zip", ["-j", "-q", out, "manifest.json", "color.png", "outline.png"], { cwd: work });
fs.rmSync(work, { recursive: true, force: true });
console.log(`Wrote ${out} (app version ${appVersion})${flag("--no-rsc") ? " without RSC permissions" : ""}`);
