import type { IAdaptiveCard } from "@microsoft/teams.cards";
import { store } from "../lib/agent.js";
import { cardArchiveText, checkCard, hasPressAction } from "../lib/cards.js";
import { type BotConfig, loadConfig, missingSettings } from "../lib/config.js";
import { recordEvent, shortError } from "../lib/events.js";
import { getTransport } from "../lib/server.js";
import type { CreatedThread } from "../lib/connector.js";
import type { ConversationInfo, Kind } from "../lib/store.js";
import { threadRootId } from "../lib/teams.js";
import { resolveConversationScope } from "./history.js";

/** Parameters for posting into one archived Teams conversation. */
interface SendParams {
    /** **Required.** The one conversation to post in: the key the bot gave in your instructions (or a key from `teams_bot/conversations`), its chat id, or part of a group or "team / channel" name. It has to name exactly one archived conversation in which the bot has received a message. A channel thread is posted in only when named by its exact thread key (`19:…@thread.tacv2;messageid=…`). With `new_thread`, it names a channel instead: its channel id (`19:…@thread.tacv2`), the key of any thread in it, or part of its "team / channel" name. */
    conversation?: string;
    /** **Required.** The message to post, as Markdown. Teams renders Extended Markdown: tables, fenced code blocks, images, task lists and math (`$…$`) work; HTML does not. Outside code, write a literal dollar sign as `\$`. Long text is split into several messages. With `card`, it is the notification preview and the card's `fallbackText` (when the card has none) instead, and is not shown as a separate message. */
    text?: string;
    /** An Adaptive Card JSON object (`{"type": "AdaptiveCard", "version": "1.5", "body": [...]}`, schema up to 1.6, at most 80 KB) to post as one message instead of the Markdown text; never split. A card that fails the checks, or that Teams refuses, is not sent (`sent: false` with a `note` or an `error`); nothing falls back to text. Works with and without `new_thread`. */
    card?: unknown;
    /** Start a new top-level post (a new thread) in the channel `conversation` names, instead of posting in an existing conversation. Channels only. The answer's `conversation` is the new thread's key. */
    new_thread?: boolean;
    /** With `card`: make the card single-use. The first press of an Action.Submit or Action.Execute button by an allowed person runs one turn; the bot then replaces the card in Teams with the same card without those buttons and a line "Handled by {name} on {date} at {time}". Any later press runs no turn: Action.Submit gets the reply "This card was already used by …", Action.Execute the notice "This card was already used.". The card must have at least one Action.Submit or Action.Execute button. */
    single_use?: boolean;
}

/** What `teams_bot/send` answers. */
export interface SendResult {
    sent: boolean;
    /** The key of the conversation posted in; with `new_thread`, the key of the new thread. */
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
    options: Options = {},
): Promise<SendResult> {
    const startedAt = Date.now();
    const event = (fields: EventFields) =>
        recordEvent(() => ({ type: "send", ...fields, ms_total: Date.now() - startedAt }));
    const refuse = (note: string, conversation?: string): SendResult => {
        event({ conversation, ok: false, refused: true, parts: 0 });
        return { sent: false, conversation, note };
    };

    const archive = store();
    const asked = typeof params.conversation === "string" ? params.conversation : undefined;
    const conversations = archive.listConversations();
    const text = typeof params.text === "string" ? params.text : "";
    if (params.new_thread === true) {
        return startThread(conversations, asked, text, params.card, params.single_use === true, options, { refuse, event });
    }
    const scope = resolveConversationScope(conversations, asked);
    if ("refusal" in scope) {
        // A busy channel has several threads, so its id or name matches them all; say what to do (#53).
        const wanted = asked?.trim();
        const lower = wanted?.toLowerCase();
        const threads = wanted
            ? conversations.filter((c) => c.kind === "channel" && (c.chatId === wanted || (lower && c.name?.toLowerCase().includes(lower))))
            : [];
        if (threads.length) return refuse(channelNote(wanted as string, threads.map((c) => c.key)));
        return refuse(asked?.trim() ? scope.refusal.replace(/^Nothing was searched/, "Nothing was sent") : NO_SEND_CONVERSATION);
    }
    const key = scope.key;
    // A channel ID or name also matches the channel's old threads; posting into one of them would look
    // like a new post to the caller (#53). Only the exact thread key names a thread.
    if (conversations.find((c) => c.key === key)?.kind === "channel" && key !== asked?.trim()) {
        return refuse(channelNote(asked?.trim() ?? "", [key]));
    }
    if (!text.trim()) return refuse(EMPTY_TEXT, key);
    const checked = params.card === undefined ? undefined : checkCard(params.card, text);
    if (checked && "note" in checked) return refuse(checked.note, key);
    const card = checked?.card;
    const singleUseRefusal = singleUseNote(params.single_use === true, card);
    if (singleUseRefusal) return refuse(singleUseRefusal, key);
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
        const credentials = await credentialsFrom(options);
        const ref = { serviceUrl: info.serviceUrl, conversationId: key };
        activityIds = card ? await getTransport().sendCard(credentials, ref, text, card) : await getTransport().sendText(credentials, ref, text);
    } catch (error) {
        const message = shortError(error);
        event({ conversation: key, ok: false, error: message, parts: 0 });
        return { sent: false, conversation: key, error: message };
    }
    event({ conversation: key, ok: true, parts: activityIds.length });
    const result = archivePosted(info, activityIds, text, archive.lastBotName(key), card);
    return params.single_use === true ? markSingleUse(result, info.kind) : result;
}

/** Why `single_use` cannot be honoured (no card, or no button whose press runs a turn); undefined when it can, or was not asked. */
function singleUseNote(singleUse: boolean, card: IAdaptiveCard | undefined): string | undefined {
    if (!singleUse) return undefined;
    if (!card) return 'Nothing was sent: "single_use" needs a "card" with an Action.Submit or Action.Execute button. Pass the card, or leave out "single_use".';
    if (!hasPressAction(card)) {
        return 'Nothing was sent: "single_use" was asked for a card with no Action.Submit or Action.Execute button, so nothing on it could be used up. Add such a button, or leave out "single_use".';
    }
    return undefined;
}

/**
 * Remembers the sent card as single-use in its conversation, so the bot lets only the first allowed press
 * run a turn (server.ts). The card is already in Teams: when this fails, the answer stays sent: true, with a note.
 */
function markSingleUse(result: SendResult, kind: Kind): SendResult {
    const activityId = result.activity_ids?.[0];
    if (!result.sent || !result.conversation) return result;
    const failed = (why: string) => {
        const note = `The card was posted but could not be made single-use (${why}): every press on it will run a turn. Do not send it again.`;
        return { ...result, note: result.note ? `${result.note} ${note}` : note };
    };
    if (!activityId) return failed("Teams gave no id for it");
    try {
        store().updateState(result.conversation, (state) => ({ ...state, singleUseCards: { ...state.singleUseCards, [activityId]: {} } }), kind);
        return result;
    } catch (error) {
        return failed(shortError(error));
    }
}

/** Refusal for a channel id or name sent to without `new_thread`: it names the channel, not one thread. */
function channelNote(asked: string, keys: string[]): string {
    const threads = keys.length === 1 ? `the existing thread ${keys[0]}` : `one of its existing threads (${keys.join(", ")})`;
    return (
        `Nothing was sent: "${asked}" names a channel, not one thread in it. To post into ${threads}, pass that thread key as "conversation"; ` +
        'to start a new post in the channel, pass "new_thread": true.'
    );
}

const EMPTY_TEXT = 'Nothing was sent: "text" is empty. Pass the message to post as "text".';

type Options = { loadConfig?: () => Promise<BotConfig> };
type Archived = ConversationInfo & { messages: number; lastMessageAt?: string };
type EventFields = { conversation?: string; ok: boolean; refused?: boolean; error?: string; parts: number };

/** The bot's credentials from the settings; throws when App ID or Secret is missing. */
async function credentialsFrom(options: Options) {
    const config = await (options.loadConfig ?? loadConfig)();
    const missing = missingSettings(config);
    if (missing.length) throw new Error(`The bot is not configured: set ${missing.join(" and ")} in the Teams Bot settings.`);
    return { appId: config.appId, appPassword: config.appPassword, tenantId: config.tenantId };
}

/**
 * Archives a posted message like a reply in a turn (archive.ts recordReply), but through store() so tests
 * use their own archive, and with the id answered so the agent can cite it. The message is already in
 * Teams, so a failed write still answers sent: true, or the caller might post it again. A card is
 * archived as `text` plus its words (`[Card: …]`, so history and search find them), with the card as `raw`.
 */
function archivePosted(info: ConversationInfo, activityIds: string[], text: string, botName: string | undefined, card?: IAdaptiveCard): SendResult {
    try {
        const messageId = store().addMessage({
            conversation: info,
            activityId: activityIds[0],
            senderName: botName ?? "Bot",
            fromBot: true,
            text: card ? cardArchiveText(text, card) : text,
            raw: card,
        });
        return { sent: true, conversation: info.key, message_id: messageId, activity_ids: activityIds };
    } catch (error) {
        return {
            sent: true,
            conversation: info.key,
            activity_ids: activityIds,
            note: `The message was posted in Teams but not archived (${shortError(error)}); it will not show in teams_bot/history. Do not send it again.`,
        };
    }
}

/**
 * The one channel `asked` names, among archived channel threads: a thread key, else a channel id, else
 * part of a "team / channel" name. Answers the channel id with its threads (newest first), or why none.
 */
function resolveChannel(conversations: Archived[], asked: string): { channelId: string; threads: Archived[] } | { refusal: string } {
    const threads = conversations.filter((c) => c.kind === "channel" && c.chatId);
    const wanted = asked.toLowerCase();
    const byKey = threads.filter((c) => c.key === asked);
    const byId = byKey.length ? byKey : threads.filter((c) => c.chatId === asked);
    const matches = byId.length ? byId : threads.filter((c) => c.name?.toLowerCase().includes(wanted));
    const channelIds = [...new Set(matches.map((c) => c.chatId as string))];
    if (channelIds.length === 1) return { channelId: channelIds[0], threads: threads.filter((c) => c.chatId === channelIds[0]) };
    if (channelIds.length > 1) {
        const listed = channelIds.map((id) => {
            const name = matches.find((c) => c.chatId === id && c.name)?.name;
            return name ? `${name} (${id})` : id;
        });
        return {
            refusal: `Nothing was sent: "${asked}" matches ${channelIds.length} channels: ${listed.join(", ")}. Pass one of those channel ids as "conversation".`,
        };
    }
    const scope = resolveConversationScope(conversations, asked);
    if ("key" in scope) {
        return {
            refusal: `Nothing was sent: "new_thread" is for channels only, and "${asked}" is a ${conversations.find((c) => c.key === scope.key)?.kind === "personal" ? "1:1" : "group"} chat, which has no threads. Leave out "new_thread" to post in it.`,
        };
    }
    return {
        refusal: `Nothing was sent: no archived channel matches "${asked}". Pass a channel id (19:…@thread.tacv2), a thread key from teams_bot/conversations, or part of the "team / channel" name.`,
    };
}

/**
 * Starts a new top-level post in the channel `asked` names and archives it as a new channel thread, so
 * `teams_bot/history`, its Teams links and the replies Teams delivers in it treat it like any thread.
 */
async function startThread(
    conversations: Archived[],
    asked: string | undefined,
    text: string,
    cardParam: unknown,
    singleUse: boolean,
    options: Options,
    { refuse, event }: { refuse: (note: string, conversation?: string) => SendResult; event: (fields: EventFields) => void },
): Promise<SendResult> {
    const wanted = asked?.trim();
    if (!wanted) {
        return refuse(
            'Nothing was sent: pass "conversation" with the channel to start a new post in: its channel id (19:…@thread.tacv2), a thread key from teams_bot/conversations, or part of its "team / channel" name.',
        );
    }
    const channel = resolveChannel(conversations, wanted);
    if ("refusal" in channel) return refuse(channel.refusal);
    const { channelId, threads } = channel;
    if (!text.trim()) return refuse(EMPTY_TEXT, channelId);
    const checked = cardParam === undefined ? undefined : checkCard(cardParam, text);
    if (checked && "note" in checked) return refuse(checked.note, channelId);
    const card = checked?.card;
    const singleUseRefusal = singleUseNote(singleUse, card);
    if (singleUseRefusal) return refuse(singleUseRefusal, channelId);
    // listConversations is newest first, so this is the address Teams used last in the channel.
    const serviceUrl = threads.find((c) => c.serviceUrl)?.serviceUrl;
    if (!serviceUrl) {
        return refuse(
            "Nothing was sent: the bot has not received a message in this channel since it started keeping the address to send to. " +
                "Someone has to write in it (or @mention the bot there) first; after that, new posts work.",
            channelId,
        );
    }

    let created: { conversationId: string; activityIds: string[] };
    let posted = text;
    let failedRest: string | undefined;
    try {
        const credentials = await credentialsFrom(options);
        created = await getTransport().createChannelThread(credentials, { serviceUrl, channelId }, text, card);
    } catch (error) {
        const message = shortError(error);
        const partial = (error as { createdThread?: CreatedThread }).createdThread;
        if (!partial) {
            event({ conversation: channelId, ok: false, error: message, parts: 0 });
            return { sent: false, conversation: channelId, error: message };
        }
        // The post exists in Teams: archive it and answer its key, so a retry does not start another post.
        created = partial;
        posted = partial.postedText;
        failedRest = message;
    }
    const key = created.conversationId;
    event({ conversation: key, ok: true, error: failedRest, parts: created.activityIds.length });
    const info: ConversationInfo = {
        key,
        kind: "channel",
        name: threads.find((c) => c.name)?.name,
        chatId: channelId,
        teamGroupId: threads.find((c) => c.teamGroupId)?.teamGroupId,
        threadRootId: threadRootId(key) ?? created.activityIds[0],
        serviceUrl,
    };
    const archive = store();
    const botName = threads.map((c) => archive.lastBotName(c.key)).find(Boolean);
    const archived = archivePosted(info, created.activityIds, posted, botName, card);
    const result = singleUse ? markSingleUse(archived, "channel") : archived;
    if (failedRest === undefined) return result;
    const failed =
        `The new post was created, but the rest of the text failed (${failedRest}). Do not start another new thread: ` +
        `send the rest with "conversation": "${key}" and without "new_thread".`;
    return { ...result, note: result.note ? `${failed} ${result.note}` : failed };
}

/**
 * Posts a message into ONE Microsoft Teams conversation the bot is already in, without waiting for
 * someone to write first: for reminders and follow-ups, typically called by an Enconvo scheduled task
 * (`cron`). The conversation must be archived and must have sent the bot at least one message; a channel
 * thread must be named by its exact thread key. With `new_thread: true`, `conversation` names a channel
 * and the route starts a new top-level post there (e.g. one post per daily report); the answer's
 * `conversation` is the new thread's key. With `card` (an Adaptive Card JSON object), the message is that
 * one card, with `text` as its notification preview; a bad or refused card is not sent. With `single_use: true`
 * (and a card with an Action.Submit or Action.Execute button), only the first allowed press runs a turn and
 * the card is then replaced in Teams by one without those buttons.
 * Answers `{sent: true, conversation, message_id, activity_ids}`;
 * when it refuses it answers `sent: false` with a `note` and posts nothing, and when Teams fails it
 * answers `sent: false` with an `error`.
 * @param {Request} request - Body is {@link SendParams}
 */
export default async function main(request: Request) {
    const params = (await request.json().catch(() => ({}))) as SendParams;
    return Response.json(await sendToConversation(params ?? {}));
}
