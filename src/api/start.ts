import { NativeAPI } from "@enconvo/api";
import { SETTINGS_COMMAND_KEY } from "../lib/config.js";
import { startBot } from "../lib/server.js";

/**
 * Starts the Microsoft Teams bot with the saved settings (or restarts it after a settings change)
 * and keeps it on across Enconvo restarts. Answers the bot's status.
 */
export default async function main(_request: Request) {
    try {
        const status = await startBot();
        await NativeAPI.localApi("config/set", { preferenceKey: SETTINGS_COMMAND_KEY, keys: ["enabled"], value: true });
        return Response.json(status);
    } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
}
