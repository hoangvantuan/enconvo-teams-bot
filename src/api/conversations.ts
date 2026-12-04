import { getStore } from "../lib/archive.js";

/**
 * Lists the Microsoft Teams conversations the Teams bot has archived: 1:1 chats, group chats and channel
 * threads, with their keys (for teams_bot/history), names, message counts and last message time.
 */
export default async function main(_request: Request) {
    const store = getStore();
    return Response.json({
        total_messages: store.countMessages(),
        conversations: store.listConversations().map((c) => ({
            key: c.key,
            kind: c.kind,
            name: c.name,
            messages: c.messages,
            last_message_at: c.lastMessageAt,
        })),
    });
}
