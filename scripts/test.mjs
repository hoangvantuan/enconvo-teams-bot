// Runs the test suite with HOME pointed at a throwaway folder, so no test can reach the real
// ~/.config/enconvo/teams_bot (teams.db, events.jsonl) or ~/.cache/enconvo/logs/teams_bot.log,
// even when a test forgets a seam or still names an old STORE_KEY.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-test-home-"));
const files = fs
    .readdirSync("test")
    .filter((name) => name.endsWith(".test.ts"))
    .sort()
    .map((name) => path.join("test", name));
const tsx = path.join("node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
const result = spawnSync(tsx, ["--test", ...process.argv.slice(2), ...files], {
    stdio: "inherit",
    env: { ...process.env, HOME: home, USERPROFILE: home },
});
fs.rmSync(home, { recursive: true, force: true });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
