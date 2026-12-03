import { EnconvoResponse, NativeAPI } from "@enconvo/api";

/** Start Teams Bot: starts (or restarts) the bot in Enconvo's Local API server with the saved settings. */
export default async function main(_request: Request) {
    const started = await NativeAPI.localApi("teams_bot/start", {});
    const body = (await started.json().catch(() => ({}))) as { error?: string; listening?: string };
    if (!started.ok || body.error) {
        return EnconvoResponse.text(`Teams bot did not start: ${body.error ?? `HTTP ${started.status}`}`);
    }
    const lines = [`Teams bot is running at ${body.listening}.`];
    const status = (await (await NativeAPI.localApi("teams_bot/status", {})).json().catch(() => ({}))) as {
        publicCheck?: { messagingEndpoint: string; reachable: boolean; detail: string };
    };
    const check = status.publicCheck;
    if (check) {
        lines.push(`Azure Bot messaging endpoint: ${check.messagingEndpoint}`);
        lines.push(check.reachable ? "Public URL reaches this bot." : `Public URL check failed: ${check.detail}`);
    } else {
        lines.push("Set Public URL in the settings to check the address Teams uses.");
    }
    return EnconvoResponse.text(lines.join("\n"));
}
