import { searchHistory } from "../lib/archive.js";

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
}

/**
 * Searches every Microsoft Teams message the Teams bot has seen (all messages in its chats and channels,
 * its own replies, and the files on them), by keyword and by meaning. Each result has the message id,
 * conversation, sender, time, text, files (local path or link) and a Teams link to cite.
 * @param {Request} request - Body is {@link HistoryParams}
 */
export default async function main(request: Request) {
    const params = (await request.json().catch(() => ({}))) as HistoryParams;
    const result = await searchHistory({
        query: params.query,
        conversation: params.conversation,
        sender: params.sender,
        since: params.since,
        until: params.until,
        aroundId: params.around_id,
        limit: params.limit,
    });
    return Response.json({
        mode: result.mode,
        note: result.note,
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
