import { getStore, loadOlderMessages, searchHistory } from "../lib/archive.js";
import { loadConfig } from "../lib/config.js";

/** Parameters for searching the Teams archive. */
interface HistoryParams {
    /** Words or a question. Matches whole words with or without Vietnamese accents, parts of words, and similar meaning. Leave out to list the newest messages. */
    query?: string;
    /** One conversation: the key the bot gave in your instructions, or part of a group or "team / channel" name. */
    conversation?: string;
    /** Part of the sender's name. */
    sender?: string;
    /** Only messages on or after this date (ISO, e.g. 2026-12-01). */
    since?: string;
    /** Only messages before this date (ISO). */
    until?: string;
    /** A message id from an earlier result: answers the messages around it instead of searching. */
    around_id?: number;
    /** @default 20 Maximum messages to answer (up to 100). */
    limit?: number;
    /** Group chats only, with `conversation`: first load older messages from Teams (as many as the bot's "Messages to fetch from Teams" setting) into the archive, then search. Use when the archive has nothing old enough; call again while `more_in_teams` is true. */
    load_from_teams?: boolean;
}

/** The one group chat `conversation` names: its key, chat id, or part of its name. */
function groupChatKey(conversation: string | undefined): string | { error: string } {
    if (!conversation) return { error: "load_from_teams needs a conversation" };
    const wanted = conversation.toLowerCase();
    const matches = getStore()
        .listConversations()
        .filter((c) => c.kind === "groupChat")
        .filter((c) => c.key === conversation || c.chatId === conversation || c.name?.toLowerCase().includes(wanted));
    if (matches.length === 1) return matches[0].key;
    if (!matches.length) return { error: `no archived group chat matches "${conversation}"` };
    return { error: `"${conversation}" matches ${matches.length} group chats; pass one key: ${matches.map((c) => c.key).join(", ")}` };
}

/**
 * Searches every Microsoft Teams message the Teams bot has seen (messages in its chats and channels,
 * its own replies, and the files on them), by keyword and by meaning. In group chats it can also load
 * older messages from Teams first. Each result has the message id, conversation, sender, time, text,
 * files (local path or link) and a Teams link to cite.
 * @param {Request} request - Body is {@link HistoryParams}
 */
export default async function main(request: Request) {
    const params = (await request.json().catch(() => ({}))) as HistoryParams;
    const notes: string[] = [];
    let moreInTeams: boolean | undefined;
    if (params.load_from_teams) {
        const key = groupChatKey(params.conversation);
        const config = await loadConfig();
        if (typeof key !== "string") notes.push(`Nothing loaded from Teams: ${key.error}.`);
        else if (config.fetchMessages <= 0) notes.push('Nothing loaded from Teams: the "Messages to fetch from Teams" setting is 0.');
        else {
            try {
                const credentials = { appId: config.appId, appPassword: config.appPassword, tenantId: config.tenantId };
                const loaded = await loadOlderMessages(credentials, key, config.fetchMessages);
                moreInTeams = loaded.more;
                notes.push(`Loaded ${loaded.added} older messages from Teams${loaded.more ? "; Teams has more" : "; none older are left"}.`);
            } catch (error) {
                notes.push(`Nothing loaded from Teams: ${error instanceof Error ? error.message : String(error)}.`);
            }
        }
    }
    const result = await searchHistory({
        query: params.query,
        conversation: params.conversation,
        sender: params.sender,
        since: params.since,
        until: params.until,
        aroundId: params.around_id,
        limit: params.limit,
    });
    if (result.note) notes.push(result.note);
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
