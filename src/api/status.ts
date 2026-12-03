import { loadConfig } from "../lib/config.js";
import { checkPublicUrl } from "../lib/public-check.js";
import { getStatus } from "../lib/server.js";

/**
 * Whether the Microsoft Teams bot is running, where it listens, its last error, and,
 * when Public URL is set, whether that address reaches this bot and which messaging
 * endpoint to set on the Azure Bot.
 */
export default async function main(_request: Request) {
    const status = getStatus();
    const config = await loadConfig();
    const publicCheck = status.running ? await checkPublicUrl(config.publicUrl, status.instanceId) : undefined;
    return Response.json({ ...status, defaultAgent: config.boundAgent, publicCheck });
}
