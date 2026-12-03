import { EnconvoResponse, NativeAPI } from "@enconvo/api";

/** Stop Teams Bot: stops the bot and keeps it off when Enconvo restarts. */
export default async function main(_request: Request) {
    const response = await NativeAPI.localApi("teams_bot/stop", {});
    if (!response.ok) return EnconvoResponse.text(`Stopping the Teams bot failed: HTTP ${response.status}`);
    return EnconvoResponse.text("Teams bot stopped.");
}
