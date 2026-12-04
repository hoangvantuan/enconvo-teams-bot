import { getStore, loadOlderMessages, searchHistory } from "../lib/archive.js";
import { loadConfig } from "../lib/config.js";
import { recordEvent, shortError } from "../lib/events.js";

/** Parameters for searching the Teams archive. */
interface HistoryParams {
    /** Words or a question. Matches whole words with or without Vietnamese accents, parts of words, and similar meaning. Leave out to list the newest messages. */
    query?: string;
    /** **Required.** The one conversation to search: the key the bot gave in your instructions (or a key from `teams_bot/conversations`), its chat id, or part of a group or "team / channel" name. It has to name exactly one archived conversation; without it, or when it names none or several, nothing is searched. */
    conversation?: string;
    /** Part of the sender's name. */
    sender?: string;
    /** Only messages on or after this date (ISO, e.g. 2026-12-01). */
    since?: string;
    /** Only messages before this date (ISO). */
    until?: string;
    /** A message id from an earlier result of this same conversation: answers the messages around it instead of searching. */
    around_id?: number;
    /** @default 20 Maximum messages to answer (up to 100). */
    limit?: number;
    /** Group chats only: first load older messages from Teams (up to the bot's "Messages to fetch from Teams" setting) into the archive, then search. Use when the archive has nothing old enough; call again while `more_in_teams` is true. */
    load_from_teams?: boolean;
}

/** One archived conversation, as far as the scope check needs it. */
export interface ConversationChoice {
    key: string;
    kind: string;
    name?: string;
    chatId?: string;
}

/** The conversation to search, or why nothing is searched. */
export type ConversationScope = { key: string } | { refusal: string };

/** Said instead of a search when no conversation was named. */
export const NO_CONVERSATION =
    'Nothing was searched: this route looks in one conversation at a time. Pass "conversation" with the key your instructions give for this chat, or a key from teams_bot/conversations.';

/**
 * What to tell the agent about a load of older messages from Teams. A read that failed partway is
 * never reported as "none older are left": the messages after the failure were not read, and asking
 * again may get them.
 */
export function describeLoad(loaded: { added: number; more: boolean; incomplete: boolean }): string {
    if (loaded.incomplete) {
        return loaded.added
            ? `Loaded ${loaded.added} older messages from Teams, then the read failed or Teams refused the rest: older messages may still be there, so call again.`
            : "Nothing loaded from Teams: the read of older messages failed or Teams refused it. Older messages may still be there, so call again.";
    }
    return `Loaded ${loaded.added} older messages from Teams${loaded.more ? "; Teams has more" : "; none older are left"}.`;
}

/**
 * Whether Teams may still hold older messages after a load: `more` from a read that stopped at the page
 * size, and `incomplete` from one that failed partway, since the messages after the failure were never
 * read. Said as `true` rather than left out, so the agent follows the note that tells it to call again;
 * `false` there would say the chat has nothing older left, which a failed read does not know.
 */
export function moreInTeamsAfterLoad(loaded: { more: boolean; incomplete: boolean }): boolean {
    return loaded.more || loaded.incomplete;
}

/**
 * The one conversation `conversation` names. An exact key or chat id decides on its own; otherwise a part
 * of a name is matched, and it has to leave exactly one conversation. Anything else is refused with a note
 * the agent can act on, so a search never silently widens to every chat the bot is in.
 */
export function resolveConversationScope(
    conversations: ConversationChoice[],
    conversation: string | undefined,
): ConversationScope {
    const asked = conversation?.trim();
    if (!asked) return { refusal: NO_CONVERSATION };
    const named = conversations.filter((c) => c.key === asked || c.chatId === asked);
    if (named.length === 1) return { key: named[0].key };
    const wanted = asked.toLowerCase();
    const matches = named.length ? named : conversations.filter((c) => c.name?.toLowerCase().includes(wanted));
    if (matches.length === 1) return { key: matches[0].key };
    if (!matches.length) {
        return {
            refusal: `Nothing was searched: no archived conversation matches "${asked}". Pass the conversation key your instructions give, or a key from teams_bot/conversations.`,
        };
    }
    const keys = [...new Set(matches.map((c) => c.key))];
    if (keys.length === 1) return { key: keys[0] };
    return {
        refusal: `Nothing was searched: "${asked}" matches ${keys.length} conversations (${keys.join(", ")}). Pass one of those keys as "conversation".`,
    };
}

/**
 * Searches the Microsoft Teams messages of ONE conversation (the key the bot gave the agent in its
 * instructions) by keyword and by meaning: the messages in it, the bot's own replies, and the files on
 * them. In group chats it can also load older messages from Teams first. Each result has the message id,
 * conversation, sender, time, text, files (local path or link) and a Teams link to cite.
 * `conversation` is required: without it, or when it names no conversation or several, the route answers
 * `mode: "refused"` with a `note` and no results, and searches nothing.
 * @param {Request} request - Body is {@link HistoryParams}
 */
export default async function main(request: Request) {
    const startedAt = Date.now();
    const params = (await request.json().catch(() => ({}))) as HistoryParams;
    const event = (mode: string, results: number, conversation?: string, error?: string) =>
        recordEvent(() => ({
            type: "history",
            conversation,
            mode,
            query: typeof params.query === "string" ? params.query.slice(0, 200) : undefined,
            error,
            around: Boolean(params.around_id),
            load_from_teams: Boolean(params.load_from_teams),
            results,
            ms_total: Date.now() - startedAt,
        }));
    const store = getStore();
    const scope = resolveConversationScope(store.listConversations(), params.conversation);
    if ("refusal" in scope) {
        event("refused", 0);
        return Response.json({ mode: "refused", note: scope.refusal, results: [] });
    }
    const key = scope.key;
    // A message id from another conversation would answer that conversation's messages, so the window
    // around it is refused too: the one conversation above is the whole scope of this route.
    if (params.around_id) {
        const anchor = store.getMessages([params.around_id])[0];
        if (!anchor || anchor.conversationKey !== key) {
            event("refused", 0, key);
            return Response.json({
                mode: "refused",
                note: `Nothing was searched: message ${params.around_id} is not in this conversation. Pass an id from a result of this conversation, or search by query instead.`,
                results: [],
            });
        }
    }
    const notes: string[] = [];
    let moreInTeams: boolean | undefined;
    if (params.load_from_teams) {
        const config = await loadConfig();
        const info = store.getConversationInfo(key);
        if (info?.kind !== "groupChat") notes.push("Nothing loaded from Teams: loading older messages works for group chats only.");
        else if (config.fetchMessages <= 0)
            notes.push('Nothing loaded from Teams: the "Messages to fetch from Teams" setting is 0, so the bot reads nothing from Teams. Raise it to load older messages.');
        else {
            try {
                const credentials = { appId: config.appId, appPassword: config.appPassword, tenantId: config.tenantId };
                const loaded = await loadOlderMessages(credentials, key, config.fetchMessages);
                moreInTeams = moreInTeamsAfterLoad(loaded);
                notes.push(describeLoad(loaded));
            } catch (error) {
                notes.push(`Nothing loaded from Teams: ${error instanceof Error ? error.message : String(error)}.`);
            }
        }
    }
    let result: Awaited<ReturnType<typeof searchHistory>>;
    try {
        result = await searchHistory({
            query: params.query,
            conversation: key,
            sender: params.sender,
            since: params.since,
            until: params.until,
            aroundId: params.around_id,
            limit: params.limit,
        });
    } catch (error) {
        event("error", 0, key, shortError(error));
        throw error;
    }
    if (result.note) notes.push(result.note);
    event(result.mode, result.results.length, key);
    return Response.json({
        mode: result.mode,
        note: notes.length ? notes.join(" ") : undefined,
        more_in_teams: moreInTeams,
        results: result.results.map((m) => ({
            id: m.id,
            conversation: m.conversationName ?? m.conversationKey,
            conversation_key: m.conversationKey,
            kind: m.kind,
            from: m.fromBot ? `${m.senderName} (bot)` : m.senderName,
            at: m.createdAt,
            edited: m.editedAt ? true : undefined,
            text: m.text.length > 1500 ? `${m.text.slice(0, 1500)}…` : m.text,
            files: m.files?.map((f) => ({ name: f.name, path: f.path, url: f.url })),
            link: m.link,
        })),
    });
}
