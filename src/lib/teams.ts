/**
 * Pure helpers for reading Teams activities. No Enconvo or network calls here,
 * so everything in this file is unit tested (see test/teams.test.ts).
 */

export interface ChannelAccount {
    id?: string;
    name?: string;
    aadObjectId?: string;
}

export interface Entity {
    type?: string;
    mentioned?: ChannelAccount;
    text?: string;
}

export interface Attachment {
    contentType?: string;
    contentUrl?: string;
    name?: string;
    content?: { downloadUrl?: string; fileType?: string; uniqueId?: string } | unknown;
}

export interface Activity {
    type?: string;
    id?: string;
    timestamp?: string;
    replyToId?: string;
    text?: string;
    attachments?: Attachment[];
    textFormat?: string;
    serviceUrl?: string;
    channelId?: string;
    from?: ChannelAccount;
    recipient?: ChannelAccount;
    conversation?: { id?: string; conversationType?: string; tenantId?: string; name?: string };
    entities?: Entity[];
    channelData?: {
        tenant?: { id?: string };
        team?: { id?: string; name?: string; aadGroupId?: string };
        channel?: { id?: string; name?: string };
        eventType?: string;
    };
}

/** Where a message was written. */
export type ConversationKind = "personal" | "groupChat" | "channel";

export function conversationKind(activity: Activity): ConversationKind {
    const type = activity.conversation?.conversationType;
    if (type === "channel" || type === "groupChat" || type === "personal") return type;
    // Older payloads: channel conversations carry a team in channelData.
    if (activity.channelData?.team?.id) return "channel";
    return "personal";
}

/**
 * The key one agent chat is kept under.
 * - personal: the 1:1 chat with the bot
 * - groupChat: the whole group chat (Teams group chats have no threads)
 * - channel: one thread; Teams puts `;messageid=<root>` in the conversation id
 */
export function conversationKey(activity: Activity): string {
    return activity.conversation?.id ?? "";
}

/** The thread root of a channel conversation, if any. */
export function threadRootId(conversationId: string): string | undefined {
    const match = /;messageid=(\d+)/.exec(conversationId);
    return match?.[1];
}

/** True when the message @mentions the bot itself. */
export function mentionsBot(activity: Activity): boolean {
    const botId = activity.recipient?.id;
    if (!botId) return false;
    return (activity.entities ?? []).some(
        (entity) => entity.type === "mention" && entity.mentioned?.id === botId,
    );
}

function decodeEntities(text: string): string {
    return text
        .replace(/&nbsp;/g, " ")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&");
}

/**
 * Plain text of a Teams message:
 * - removes the bot's own @mention, keeps other people's mentions as `@Name`
 * - turns a quoted reply (blockquote) into `> ` lines
 * - drops the remaining HTML
 */
export function cleanText(activity: Activity): string {
    let text = activity.text ?? "";
    const botId = activity.recipient?.id;
    for (const entity of activity.entities ?? []) {
        if (entity.type !== "mention" || !entity.text) continue;
        const replacement = entity.mentioned?.id === botId ? "" : `@${entity.mentioned?.name ?? ""}`;
        text = text.split(entity.text).join(replacement);
    }
    // Any <at> tags left over (no entity sent): drop them only when they name the bot.
    const botName = activity.recipient?.name;
    text = text.replace(/<at>([^<]*)<\/at>/gi, (_all, name: string) =>
        botName && name.trim() === botName ? "" : `@${name}`,
    );
    text = text.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_all, inner: string) => {
        const quoted = decodeEntities(inner.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>\s*<p>/gi, "\n").replace(/<[^>]+>/g, " "))
            .split("\n")
            .map((line) => line.replace(/\s+/g, " ").trim())
            .filter(Boolean)
            .map((line) => `> ${line}`)
            .join("\n");
        return quoted ? `\n${quoted}\n` : "";
    });
    text = text
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/p>\s*<p>/gi, "\n")
        .replace(/<[^>]+>/g, "");
    return decodeEntities(text)
        .split("\n")
        .map((line) => line.replace(/[ \t]+/g, " ").trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

interface GraphIdentity {
    id?: string;
    displayName?: string | null;
}

/** A group chat message as Microsoft Graph returns it (only the fields the bot reads). */
export interface GraphChatMessage {
    id: string;
    messageType?: string;
    createdDateTime: string;
    deletedDateTime?: string | null;
    from?: { user?: GraphIdentity | null; application?: GraphIdentity | null } | null;
    body?: { contentType?: string; content?: string | null };
    mentions?: Array<{ mentionText?: string; mentioned?: { user?: GraphIdentity | null; application?: GraphIdentity | null } | null }>;
    attachments?: Array<{ contentType?: string | null; contentUrl?: string | null; name?: string | null }>;
}

/**
 * Turns a group chat message read through Graph into the activity shape Teams sends, so it is
 * cleaned and archived the same way. Answers undefined for what is not archived this way:
 * system events, deleted messages, and the bot's own posts (archived when it sent them).
 */
export function graphMessageToActivity(
    message: GraphChatMessage,
    chat: { id: string; tenantId?: string },
    bot: { appId: string; name?: string },
): Activity | undefined {
    if (message.messageType && message.messageType !== "message") return undefined;
    if (message.deletedDateTime) return undefined;
    const app = message.from?.application;
    if (app?.id === bot.appId) return undefined;
    const user = message.from?.user;

    let text = message.body?.content ?? "";
    if (message.body?.contentType !== "html") text = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    // Graph writes <at id="0">Name</at>; Teams activities write <at>Name</at>.
    text = text.replace(/<at\b[^>]*>/gi, "<at>");
    const entities: Entity[] = (message.mentions ?? []).map((mention) => {
        const who = mention.mentioned?.application ?? mention.mentioned?.user;
        return {
            type: "mention",
            text: `<at>${mention.mentionText ?? ""}</at>`,
            mentioned: { id: who?.id, name: who?.displayName ?? mention.mentionText },
        };
    });
    return {
        type: "message",
        id: message.id,
        timestamp: message.createdDateTime,
        text,
        textFormat: "xml",
        from: user
            ? { id: user.id, aadObjectId: user.id, name: user.displayName ?? undefined }
            : { id: app?.id, name: app?.displayName ?? undefined },
        recipient: { id: bot.appId, name: bot.name },
        conversation: { id: chat.id, conversationType: "groupChat", tenantId: chat.tenantId },
        entities,
        attachments: (message.attachments ?? [])
            .filter((a) => a.contentUrl)
            .map((a) => ({ contentType: a.contentType ?? undefined, contentUrl: a.contentUrl ?? undefined, name: a.name ?? undefined })),
    };
}

export type BotCommand =
    | { name: "help" }
    | { name: "new" }
    | { name: "status" }
    | { name: "agents" }
    | { name: "agent"; arg: string };

/** Parses `/help`, `/new`, `/status`, `/agents` and `/agent <number|name>`. */
export function parseCommand(text: string): BotCommand | undefined {
    const match = /^\/([a-z]+)(?:\s+([\s\S]+))?$/i.exec(text.trim());
    if (!match) return undefined;
    const name = match[1].toLowerCase();
    const arg = (match[2] ?? "").trim();
    if (name === "help") return { name: "help" };
    if (name === "new" || name === "reset") return { name: "new" };
    if (name === "status") return { name: "status" };
    if (name === "agents") return { name: "agents" };
    if (name === "agent") return arg ? { name: "agent", arg } : { name: "agents" };
    return undefined;
}

export interface AgentOption {
    title: string;
    value: string;
}

/** Finds an agent by its number in the list, its command key, or (part of) its title. */
export function pickAgent(options: AgentOption[], arg: string): AgentOption | undefined {
    const wanted = arg.trim().toLowerCase();
    const index = Number(wanted);
    if (Number.isInteger(index) && index >= 1 && index <= options.length) return options[index - 1];
    return (
        options.find((o) => o.value.toLowerCase() === wanted) ??
        options.find((o) => o.value.toLowerCase().split("|").pop() === wanted) ??
        options.find((o) => o.title.toLowerCase() === wanted) ??
        options.find((o) => o.title.toLowerCase().includes(wanted))
    );
}

/** An earlier message given to the agent as context. */
export interface ContextMessage {
    from: string;
    text: string;
    /** Names of files on the message. */
    files?: string[];
}

/**
 * The message the agent receives. In group chats and channels several people talk,
 * so each message carries its sender, and messages the bot saw but wasn't asked
 * about come first as context.
 */
export function composePrompt(
    kind: ConversationKind,
    senderName: string,
    text: string,
    context: ContextMessage[],
): string {
    if (kind === "personal" && !context.length) return text;
    const lines: string[] = [];
    if (context.length) {
        lines.push("[Earlier messages in this conversation, not addressed to you]");
        for (const message of context) {
            const files = message.files?.length ? ` [files: ${message.files.join(", ")}]` : "";
            lines.push(`${message.from}: ${message.text}${files}`);
        }
        lines.push("", "[Message to you]");
    }
    lines.push(kind === "personal" ? text : `${senderName}: ${text}`);
    return lines.join("\n");
}

/** Standing instructions for a new agent chat, by where the conversation happens. */
export function conversationInstructions(activity: Activity, senderName: string): string {
    const kind = conversationKind(activity);
    const markdown =
        "Your reply is posted to Teams as Markdown; keep it readable in a chat window. " +
        "Every message of the Teams chats this bot is in is archived: to look up older messages, or other " +
        "chats, call the Local API route `teams_bot/history` (see the teams_bot skill) with " +
        `conversation "${conversationKey(activity)}" for this one, and cite the message links it gives.`;
    if (kind === "personal") {
        return `You are chatting one to one with ${senderName} in Microsoft Teams. ${markdown}`;
    }
    if (kind === "groupChat") {
        const chat = activity.conversation?.name ? ` "${activity.conversation.name}"` : "";
        return (
            `You are a member of the Microsoft Teams group chat${chat}. Several people talk to you here; ` +
            "each message starts with its sender's name, and you only see the messages that mention you " +
            `plus any earlier messages given as context. Answer the person who asked. ${markdown}`
        );
    }
    const team = activity.channelData?.team?.name;
    const channel = activity.channelData?.channel?.name;
    const where = [channel && `channel "${channel}"`, team && `team "${team}"`].filter(Boolean).join(" of ");
    return (
        `You are answering in one thread of a Microsoft Teams ${where || "channel"}. Several people may ` +
        "write in this thread; each message starts with its sender's name, and you only see the messages " +
        `that mention you plus any earlier messages given as context. ${markdown}`
    );
}

/** Splits a long reply into messages Teams accepts (about 28 KB each). */
export function splitMessage(text: string, limit = 20000): string[] {
    if (text.length <= limit) return [text];
    const parts: string[] = [];
    let rest = text;
    while (rest.length > limit) {
        let cut = rest.lastIndexOf("\n", limit);
        if (cut < limit / 2) cut = limit;
        parts.push(rest.slice(0, cut));
        rest = rest.slice(cut).replace(/^\n/, "");
    }
    if (rest) parts.push(rest);
    return parts;
}
