import { store } from "../lib/agent.js";
import { type BotConfig, loadConfig, missingSettings } from "../lib/config.js";
import { recordEvent, shortError } from "../lib/events.js";
import { getTransport } from "../lib/server.js";
import { resolveConversationScope } from "./history.js";

/** Parameters for posting into one archived Teams conversation. */
interface SendParams {
    /** **Required.** The one conversation to post in: the key the bot gave in your instructions (or a key from `teams_bot/conversations`), its chat id, or part of a group or "team / channel" name. It has to name exactly one archived conversation in which the bot has received a message. */
    conversation?: string;
    /** **Required.** The message to post, as Markdown. Long text is split into several messages. */
    text?: string;
}

/** What `teams_bot/send` answers. */
export interface SendResult {
    sent: boolean;
    /** The key of the conversation posted in. */
    conversation?: string;
    /** Archive id of the posted message, as `teams_bot/history` shows it. */
    message_id?: number;
    /** Ids Teams gave the posted messages. */
    activity_ids?: string[];
    /** Why nothing was sent, when the route refused; or that a posted message could not be archived. */
    note?: string;
    /** Why the send failed, when Teams or the settings failed it. */
    error?: string;
}

/** Said instead of a send when no conversation was named. */
export const NO_SEND_CONVERSATION =
    'Nothing was sent: pass "conversation" with the key of the one chat to post in (your instructions give it, or take one from teams_bot/conversations).';

/**
 * Posts `text` into one archived conversation on the bot's own (not as a reply to a message), and archives
 * it as a bot message. Refusals send nothing and answer a `note`; a failure in Teams answers an `error`.
 * `loadConfig` is replaced in tests, which have no Enconvo settings.
 */
export async function sendToConversation(
    params: SendParams,
    options: { loadConfig?: () => Promise<BotConfig> } = {},
): Promise<SendResult> {
    const startedAt = Date.now();
    const event = (fields: { conversation?: string; ok: boolean; refused?: boolean; error?: string; parts: number }) =>
        recordEvent(() => ({ type: "send", ...fields, ms_total: Date.now() - startedAt }));
    const refuse = (note: string, conversation?: string): SendResult => {
        event({ conversation, ok: false, refused: true, parts: 0 });
        return { sent: false, conversation, note };
    };

    const archive = store();
    const asked = typeof params.conversation === "string" ? params.conversation : undefined;
    const scope = resolveConversationScope(archive.listConversations(), asked);
    if ("refusal" in scope) {
        return refuse(asked?.trim() ? scope.refusal.replace(/^Nothing was searched/, "Nothing was sent") : NO_SEND_CONVERSATION);
    }
    const key = scope.key;
    const text = typeof params.text === "string" ? params.text : "";
    if (!text.trim()) return refuse('Nothing was sent: "text" is empty. Pass the message to post as "text".', key);
    const info = archive.getConversationInfo(key);
    if (!info?.serviceUrl) {
        return refuse(
            "Nothing was sent: the bot has not received a message in this conversation since it started keeping the address to send to. " +
                "Someone has to write in it (or @mention the bot there) first; after that, sending works.",
            key,
        );
    }

    let activityIds: string[];
    try {
        const config = await (options.loadConfig ?? loadConfig)();
        const missing = missingSettings(config);
        if (missing.length) throw new Error(`The bot is not configured: set ${missing.join(" and ")} in the Teams Bot settings.`);
        const credentials = { appId: config.appId, appPassword: config.appPassword, tenantId: config.tenantId };
        activityIds = await getTransport().sendText(credentials, { serviceUrl: info.serviceUrl, conversationId: key }, text);
    } catch (error) {
        const message = shortError(error);
        event({ conversation: key, ok: false, error: message, parts: 0 });
        return { sent: false, conversation: key, error: message };
    }
    event({ conversation: key, ok: true, parts: activityIds.length });
    // Archived like a reply in a turn (archive.ts recordReply), but through store() so tests use their own
    // archive, and with the id answered so the agent can cite it. The message is already in Teams, so a
    // failed write still answers sent: true, or the caller might post it again.
    try {
        const messageId = archive.addMessage({
            conversation: info,
            activityId: activityIds[0],
            senderName: archive.lastBotName(key) ?? "Bot",
            fromBot: true,
            text,
        });
        return { sent: true, conversation: key, message_id: messageId, activity_ids: activityIds };
    } catch (error) {
        return {
            sent: true,
            conversation: key,
            activity_ids: activityIds,
            note: `The message was posted in Teams but not archived (${shortError(error)}); it will not show in teams_bot/history. Do not send it again.`,
        };
    }
}

/**
 * Posts a message into ONE Microsoft Teams conversation the bot is already in, without waiting for
 * someone to write first: for reminders and follow-ups, typically called by an Enconvo scheduled task
 * (`cron`). The conversation must be archived and must have sent the bot at least one message. Answers
 * `{sent: true, conversation, message_id, activity_ids}`; when it refuses it answers `sent: false` with a
 * `note` and posts nothing, and when Teams fails it answers `sent: false` with an `error`.
 * @param {Request} request - Body is {@link SendParams}
 */
export default async function main(request: Request) {
    const params = (await request.json().catch(() => ({}))) as SendParams;
    return Response.json(await sendToConversation(params ?? {}));
}
