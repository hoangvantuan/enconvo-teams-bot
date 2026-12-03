import { loadConfig, log } from "../lib/config.js";
import { startBot } from "../lib/server.js";

/**
 * Brings the Teams bot back when Enconvo's Local API server starts, if it was on.
 * @private
 */
export default async function main(_request: Request) {
    try {
        const config = await loadConfig();
        if (!config.enabled) return Response.json({ started: false });
        return Response.json({ started: true, status: await startBot() });
    } catch (error) {
        log("ERROR", "Starting the Teams bot at launch failed", error);
        return Response.json({ started: false, error: error instanceof Error ? error.message : String(error) });
    }
}
