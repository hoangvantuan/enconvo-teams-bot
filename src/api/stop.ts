import { NativeAPI } from "@enconvo/api";
import { SETTINGS_COMMAND_KEY } from "../lib/config.js";
import { getStatus, stopBot } from "../lib/server.js";

/** Stops the Microsoft Teams bot and keeps it off across Enconvo restarts. Answers the bot's status. */
export default async function main(_request: Request) {
    await stopBot();
    await NativeAPI.localApi("config/set", { preferenceKey: SETTINGS_COMMAND_KEY, keys: ["enabled"], value: false });
    return Response.json(getStatus());
}
