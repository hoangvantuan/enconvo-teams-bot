import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { sendToConversation } from "../src/api/send.ts";
import { setStoreProvider } from "../src/lib/agent.ts";
import { conversationInfo } from "../src/lib/archive.ts";
import { configFrom } from "../src/lib/config.ts";
import type { ConversationRef } from "../src/lib/connector.ts";
import { setEventsFile } from "../src/lib/events.ts";
import { setTransport } from "../src/lib/server.ts";
import { type ConversationInfo, Store } from "../src/lib/store.ts";

const SERVICE_URL = "https://smba.trafficmanager.net/apac/";
const personal: ConversationInfo = { key: "a:1xyz", kind: "personal", name: "1-1 · An", serviceUrl: SERVICE_URL };
const orion: ConversationInfo = { key: "19:abc@thread.v2", kind: "groupChat", name: "Orion project team", chatId: "19:abc@thread.v2", serviceUrl: SERVICE_URL };
const atlas: ConversationInfo = { key: "19:def@thread.v2", kind: "groupChat", name: "Atlas project team", chatId: "19:def@thread.v2", serviceUrl: SERVICE_URL };
/** Archived only from Graph reads: no serviceUrl. */
const graphOnly: ConversationInfo = { key: "19:old@thread.v2", kind: "groupChat", name: "Old Graph chat", chatId: "19:old@thread.v2" };
const thread: ConversationInfo = {
    key: "19:chan@thread.tacv2;messageid=1700000000001",
    kind: "channel",
    name: "SOLUTION / sol-general",
    chatId: "19:chan@thread.tacv2",
    threadRootId: "1700000000001",
    serviceUrl: SERVICE_URL,
};

const config = configFrom({ app_id: "app-id", app_password: "app-secret", tenant_id: "tenant-1" });

let dir: string;
let store: Store;
let eventsFile: string;
let posts: Array<{ ref: ConversationRef; text: string }>;
let creates: Array<{ ref: { serviceUrl: string; channelId: string }; text: string; card?: unknown }>;
let cards: Array<{ ref: ConversationRef; text: string; card: unknown }>;
let failWith: Error | undefined;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-send-"));
    store = new Store(path.join(dir, "teams.db"));
    eventsFile = path.join(dir, "events.jsonl");
    posts = [];
    creates = [];
    cards = [];
    failWith = undefined;
    setEventsFile(eventsFile);
    setStoreProvider(() => store);
    setTransport({
        sendText: async (_credentials, ref, text) => {
            if (failWith) throw failWith;
            posts.push({ ref, text });
            return [`17330000000${posts.length}`];
        },
        sendCard: async (_credentials, ref, text, card) => {
            if (failWith) throw failWith;
            cards.push({ ref, text, card });
            return [`17350000000${cards.length}`];
        },
        sendTyping: async () => undefined,
        updateCard: async () => undefined,
        createChannelThread: async (_credentials, ref, text, card) => {
            if (failWith) throw failWith;
            creates.push({ ref, text, card });
            const id = `17340000000${creates.length}`;
            return { conversationId: `${ref.channelId};messageid=${id}`, activityIds: [id] };
        },
    });
    for (const info of [personal, orion, atlas, graphOnly, thread]) {
        store.addMessage({ conversation: info, activityId: `in-${info.key}`, senderName: "An", text: "hello bot" });
    }
});

afterEach(() => {
    setTransport(undefined);
    setStoreProvider(undefined);
    setEventsFile(undefined);
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

function events(): Array<Record<string, unknown>> {
    if (!fs.existsSync(eventsFile)) return [];
    return fs
        .readFileSync(eventsFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const send = (params: Record<string, unknown>, settings = config) => sendToConversation(params, { loadConfig: async () => settings });

test("S1: a send posts proactively, archives a bot message visible to history, and answers its ids", async () => {
    store.addMessage({ conversation: personal, activityId: "bot-1", senderName: "Orion Bot", fromBot: true, text: "earlier reply" });
    const result = await send({ conversation: "a:1xyz", text: "Reminder: send the Orion report today." });
    assert.equal(result.sent, true);
    assert.equal(result.conversation, "a:1xyz");
    assert.deepEqual(result.activity_ids, ["173300000001"]);
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].ref, { serviceUrl: SERVICE_URL, conversationId: "a:1xyz" });
    assert.equal(posts[0].ref.replyToId, undefined);
    assert.equal(posts[0].text, "Reminder: send the Orion report today.");
    const archived = store.getMessages([result.message_id!])[0];
    assert.equal(archived.fromBot, true);
    assert.equal(archived.senderName, "Orion Bot");
    assert.equal(archived.text, "Reminder: send the Orion report today.");
    assert.equal(archived.conversationKey, "a:1xyz");
    assert.equal(store.findByActivity("173300000001", "a:1xyz"), result.message_id);
    assert.ok(store.latest({ conversation: "a:1xyz" }, 5).some((m) => m.id === result.message_id));
});

test("S1: a send is archived as \"Bot\" when the bot has never posted there", async () => {
    const result = await send({ conversation: "Orion", text: "Standup in 5 minutes." });
    assert.equal(result.sent, true);
    assert.equal(result.conversation, orion.key);
    assert.equal(store.getMessages([result.message_id!])[0].senderName, "Bot");
});

test("S1: a send writes one send event without the message text", async () => {
    await send({ conversation: "a:1xyz", text: "Secret reminder text" });
    const sent = events().filter((e) => e.type === "send");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].conversation, "a:1xyz");
    assert.equal(sent[0].ok, true);
    assert.equal(sent[0].parts, 1);
    assert.equal(typeof sent[0].ms_total, "number");
    assert.doesNotMatch(fs.readFileSync(eventsFile, "utf8"), /Secret reminder/);
});

test("S2: a missing, unknown or ambiguous conversation is refused and nothing is posted", async () => {
    for (const conversation of [undefined, "", "  ", "Nowhere", "project team"]) {
        const result = await send({ conversation, text: "hi" });
        assert.equal(result.sent, false, `expected a refusal for ${JSON.stringify(conversation)}`);
        assert.match(result.note ?? "", /^Nothing was sent/);
        assert.doesNotMatch(result.note ?? "", /searched/);
    }
    const ambiguous = await send({ conversation: "project team", text: "hi" });
    assert.match(ambiguous.note ?? "", /19:abc@thread\.v2/);
    assert.match(ambiguous.note ?? "", /19:def@thread\.v2/);
    const missing = await send({ text: "hi" });
    assert.match(missing.note ?? "", /teams_bot\/conversations/);
    assert.equal(posts.length, 0);
    const sent = events().filter((e) => e.type === "send");
    assert.equal(sent.length, 7);
    assert.ok(sent.every((e) => e.ok === false && e.refused === true && e.parts === 0));
});

test("S3: a conversation without a serviceUrl is refused until the bot receives a message there", async () => {
    const result = await send({ conversation: graphOnly.key, text: "hi" });
    assert.equal(result.sent, false);
    assert.match(result.note ?? "", /^Nothing was sent/);
    assert.match(result.note ?? "", /receive/);
    assert.equal(posts.length, 0);
    assert.equal(store.countMessages(graphOnly.key), 1);
});

test("S4: an empty or missing text is refused", async () => {
    for (const text of [undefined, "", "   \n ", 42]) {
        const result = await send({ conversation: "a:1xyz", text });
        assert.equal(result.sent, false);
        assert.match(result.note ?? "", /^Nothing was sent/);
        assert.match(result.note ?? "", /text/);
    }
    assert.equal(posts.length, 0);
});

test("S5: a Teams error is reported, nothing is archived, and the event carries the error", async () => {
    failWith = new Error("Teams rejected the message activity: HTTP 403 Forbidden");
    const before = store.countMessages("a:1xyz");
    const result = await send({ conversation: "a:1xyz", text: "hi" });
    assert.equal(result.sent, false);
    assert.match(result.error ?? "", /HTTP 403/);
    assert.equal(store.countMessages("a:1xyz"), before);
    const [event] = events().filter((e) => e.type === "send");
    assert.equal(event.ok, false);
    assert.match(String(event.error), /HTTP 403/);
    assert.equal(event.refused, undefined);
});

test("S5: a bot without App ID or Secret reports an error and posts nothing", async () => {
    const result = await send({ conversation: "a:1xyz", text: "hi" }, configFrom({}));
    assert.equal(result.sent, false);
    assert.match(result.error ?? "", /App ID/);
    assert.equal(posts.length, 0);
    const [event] = events().filter((e) => e.type === "send");
    assert.equal(event.ok, false);
    assert.match(String(event.error), /App ID/);
});

test("S1: a posted message the archive cannot store still answers sent, with a note and an ok event", async () => {
    const before = store.countMessages("a:1xyz");
    store.addMessage = () => {
        throw new Error("database is locked");
    };
    const result = await send({ conversation: "a:1xyz", text: "hi" });
    assert.equal(result.sent, true);
    assert.equal(result.conversation, "a:1xyz");
    assert.deepEqual(result.activity_ids, ["173300000001"]);
    assert.equal(result.message_id, undefined);
    assert.match(result.note ?? "", /posted.*not archived/);
    assert.equal(posts.length, 1);
    assert.equal(store.countMessages("a:1xyz"), before);
    const sent = events().filter((e) => e.type === "send");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].ok, true);
    assert.equal(sent[0].parts, 1);
});

test("S6: a channel thread key is used as the conversation id, so the post lands in that thread", async () => {
    const result = await send({ conversation: thread.key, text: "Thread reminder" });
    assert.equal(result.sent, true);
    assert.equal(posts[0].ref.conversationId, thread.key);
    assert.equal(posts[0].ref.replyToId, undefined);
    assert.equal(store.getMessages([result.message_id!])[0].conversationKey, thread.key);
});

test("S7: the newest delivered serviceUrl replaces the stored one; messages without one keep it", async () => {
    const moved = "https://smba.trafficmanager.net/emea/";
    store.addMessage({ conversation: { ...personal, serviceUrl: moved }, activityId: "in-2", senderName: "An", text: "again" });
    assert.equal(store.getConversationInfo(personal.key)?.serviceUrl, moved);
    store.addMessage({ conversation: { key: personal.key, kind: "personal" }, activityId: "graph-1", senderName: "An", text: "from Graph" });
    assert.equal(store.getConversationInfo(personal.key)?.serviceUrl, moved);
    await send({ conversation: personal.key, text: "hi" });
    assert.equal(posts[0].ref.serviceUrl, moved);
});

test("conversationInfo keeps the serviceUrl of a delivered activity for every kind", () => {
    const serviceUrl = "https://smba.trafficmanager.net/amer/";
    assert.equal(conversationInfo({ serviceUrl, conversation: { id: "a:1", conversationType: "personal" } }).serviceUrl, serviceUrl);
    assert.equal(conversationInfo({ serviceUrl, conversation: { id: "19:g@thread.v2", conversationType: "groupChat" } }).serviceUrl, serviceUrl);
    assert.equal(
        conversationInfo({ serviceUrl, conversation: { id: "19:c@thread.tacv2;messageid=1", conversationType: "channel" } }).serviceUrl,
        serviceUrl,
    );
});

test("conversationInfo drops a serviceUrl that is not a Bot Connector host", () => {
    for (const serviceUrl of ["https://evil.example.com/", "http://smba.trafficmanager.net/apac/", "https://smba.trafficmanager.net.evil.example/"]) {
        assert.equal(conversationInfo({ serviceUrl, conversation: { id: "a:1", conversationType: "personal" } }).serviceUrl, undefined, serviceUrl);
    }
    assert.equal(
        conversationInfo({ serviceUrl: "https://emea.botframework.com/", conversation: { id: "a:1", conversationType: "personal" } }).serviceUrl,
        "https://emea.botframework.com/",
    );
});

// ---- new_thread: a new top-level post in a channel (#53) -------------------------------------------

/** A second thread of the same channel, archived only from Graph: no serviceUrl. */
const olderThread: ConversationInfo = {
    key: "19:chan@thread.tacv2;messageid=1690000000000",
    kind: "channel",
    name: "SOLUTION / sol-general",
    chatId: "19:chan@thread.tacv2",
    teamGroupId: "group-1",
    threadRootId: "1690000000000",
};
const devThread: ConversationInfo = {
    key: "19:dev@thread.tacv2;messageid=1700000000009",
    kind: "channel",
    name: "SOLUTION / sol-dev",
    chatId: "19:dev@thread.tacv2",
    threadRootId: "1700000000009",
    serviceUrl: SERVICE_URL,
};
const quietThread: ConversationInfo = {
    key: "19:quiet@thread.tacv2;messageid=1700000000005",
    kind: "channel",
    name: "SOLUTION / sol-quiet",
    chatId: "19:quiet@thread.tacv2",
    threadRootId: "1700000000005",
};

test("N1: new_thread with a channel ID creates a top-level post and archives the new thread", async () => {
    store.addMessage({ conversation: olderThread, activityId: "graph-old", senderName: "An", text: "old", createdAt: "2026-01-01T00:00:00Z" });
    store.addMessage({ conversation: thread, activityId: "bot-t", senderName: "Orion Bot", fromBot: true, text: "earlier reply" });
    const result = await send({ conversation: "19:chan@thread.tacv2", text: "Daily report", new_thread: true });
    assert.equal(result.sent, true);
    assert.equal(creates.length, 1);
    assert.deepEqual(creates[0].ref, { serviceUrl: SERVICE_URL, channelId: "19:chan@thread.tacv2" });
    assert.equal(creates[0].text, "Daily report");
    assert.equal(posts.length, 0);
    assert.equal(result.conversation, "19:chan@thread.tacv2;messageid=173400000001");
    assert.deepEqual(result.activity_ids, ["173400000001"]);
    const info = store.getConversationInfo(result.conversation!);
    assert.equal(info?.kind, "channel");
    assert.equal(info?.name, "SOLUTION / sol-general");
    assert.equal(info?.chatId, "19:chan@thread.tacv2");
    assert.equal(info?.teamGroupId, "group-1");
    assert.equal(info?.threadRootId, "173400000001");
    assert.equal(info?.serviceUrl, SERVICE_URL);
    const archived = store.getMessages([result.message_id!])[0];
    assert.equal(archived.conversationKey, result.conversation);
    assert.equal(archived.fromBot, true);
    assert.equal(archived.senderName, "Orion Bot");
    assert.equal(archived.text, "Daily report");
    assert.match(archived.link ?? "", /parentMessageId=173400000001/);
    const [event] = events().filter((e) => e.type === "send");
    assert.equal(event.ok, true);
    assert.equal(event.conversation, result.conversation);
    assert.equal(event.parts, 1);
});

test("N1: a reply Teams delivers in the new thread lands in the same archived conversation", async () => {
    const result = await send({ conversation: "19:chan@thread.tacv2", text: "Daily report", new_thread: true });
    const reply = conversationInfo({
        serviceUrl: SERVICE_URL,
        conversation: { id: result.conversation!, conversationType: "channel" },
        channelData: { channel: { id: "19:chan@thread.tacv2" } },
    });
    assert.equal(reply.key, result.conversation);
    assert.equal(reply.threadRootId, store.getConversationInfo(result.conversation!)?.threadRootId);
    store.addMessage({ conversation: reply, activityId: "173400000099", senderName: "An", text: "thanks" });
    assert.equal(store.countMessages(result.conversation!), 2);
    assert.equal(store.getConversationInfo(result.conversation!)?.name, "SOLUTION / sol-general");
});

test("N2: two new_thread sends give two separate threads, both listed with the channel name", async () => {
    const first = await send({ conversation: "19:chan@thread.tacv2", text: "Report 1", new_thread: true });
    const second = await send({ conversation: "19:chan@thread.tacv2", text: "Report 2", new_thread: true });
    assert.equal(creates.length, 2);
    assert.notEqual(first.conversation, second.conversation);
    const listed = store.listConversations();
    for (const key of [first.conversation, second.conversation]) {
        const found = listed.find((c) => c.key === key);
        assert.ok(found, `${key} is listed`);
        assert.equal(found.name, "SOLUTION / sol-general");
        assert.equal(found.kind, "channel");
    }
});

test("N3: a thread key or a channel name with new_thread resolves to that thread's channel", async () => {
    store.addMessage({ conversation: olderThread, activityId: "graph-old", senderName: "An", text: "old" });
    for (const conversation of [thread.key, olderThread.key, "sol-general", "SOLUTION / SOL-GENERAL"]) {
        creates = [];
        const result = await send({ conversation, text: "Report", new_thread: true });
        assert.equal(result.sent, true, conversation);
        assert.equal(creates[0].ref.channelId, "19:chan@thread.tacv2", conversation);
    }
});

test("N3: a name matching several channels is refused and lists them", async () => {
    store.addMessage({ conversation: devThread, activityId: "in-dev", senderName: "An", text: "hi" });
    const result = await send({ conversation: "SOLUTION", text: "Report", new_thread: true });
    assert.equal(result.sent, false);
    assert.match(result.note ?? "", /^Nothing was sent/);
    assert.match(result.note ?? "", /19:chan@thread\.tacv2/);
    assert.match(result.note ?? "", /19:dev@thread\.tacv2/);
    assert.equal(creates.length, 0);
});

test("N4: long text goes to the transport whole; the connector splits it", async () => {
    const text = `${"a".repeat(15000)}\n${"b".repeat(15000)}`;
    const result = await send({ conversation: "19:chan@thread.tacv2", text, new_thread: true });
    assert.equal(result.sent, true);
    assert.equal(creates[0].text, text);
    assert.equal(store.getMessages([result.message_id!])[0].text, text);
});

test("N5: new_thread on a personal or group chat is refused", async () => {
    for (const conversation of [personal.key, orion.key, "Orion"]) {
        const result = await send({ conversation, text: "Report", new_thread: true });
        assert.equal(result.sent, false, conversation);
        assert.match(result.note ?? "", /^Nothing was sent/);
        assert.match(result.note ?? "", /new_thread.*channel/);
    }
    assert.equal(creates.length + posts.length, 0);
});

test("N5: new_thread without a conversation, or with an unknown one, is refused", async () => {
    for (const conversation of [undefined, " ", "Nowhere"]) {
        const result = await send({ conversation, text: "Report", new_thread: true });
        assert.equal(result.sent, false);
        assert.match(result.note ?? "", /^Nothing was sent/);
    }
    assert.equal(creates.length, 0);
});

test("N6: a channel with no archived serviceUrl is refused and nothing is posted", async () => {
    store.addMessage({ conversation: quietThread, activityId: "graph-q", senderName: "An", text: "old" });
    const result = await send({ conversation: "19:quiet@thread.tacv2", text: "Report", new_thread: true });
    assert.equal(result.sent, false);
    assert.match(result.note ?? "", /^Nothing was sent/);
    assert.match(result.note ?? "", /receive/);
    assert.equal(creates.length, 0);
});

test("new_thread with empty text is refused", async () => {
    const result = await send({ conversation: "19:chan@thread.tacv2", text: " ", new_thread: true });
    assert.equal(result.sent, false);
    assert.match(result.note ?? "", /text/);
    assert.equal(creates.length, 0);
});

test("B1: a bare channel ID without new_thread is refused instead of posting into an old thread", async () => {
    const result = await send({ conversation: "19:chan@thread.tacv2", text: "Report" });
    assert.equal(result.sent, false);
    assert.match(result.note ?? "", /^Nothing was sent/);
    assert.match(result.note ?? "", /thread key/);
    assert.match(result.note ?? "", /new_thread/);
    assert.equal(posts.length + creates.length, 0);
    const [event] = events().filter((e) => e.type === "send");
    assert.equal(event.refused, true);
});

test("B2: a channel name without new_thread is refused", async () => {
    const result = await send({ conversation: "SOLUTION / sol-general", text: "Report" });
    assert.equal(result.sent, false);
    assert.match(result.note ?? "", /new_thread/);
    assert.match(result.note ?? "", new RegExp(thread.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(posts.length + creates.length, 0);
});

test("B3: an exact thread key without new_thread posts into that thread", async () => {
    const result = await send({ conversation: thread.key, text: "Thread reminder" });
    assert.equal(result.sent, true);
    assert.equal(posts[0].ref.conversationId, thread.key);
    assert.equal(creates.length, 0);
});

test("E1: Teams failing the create answers an error, archives nothing and writes an error event", async () => {
    failWith = new Error("Teams rejected the new thread: HTTP 403 Forbidden");
    const before = store.listConversations().length;
    const result = await send({ conversation: "19:chan@thread.tacv2", text: "Report", new_thread: true });
    assert.equal(result.sent, false);
    assert.match(result.error ?? "", /HTTP 403/);
    assert.equal(store.listConversations().length, before);
    const [event] = events().filter((e) => e.type === "send");
    assert.equal(event.ok, false);
    assert.match(String(event.error), /HTTP 403/);
});

test("B1/B2: a channel ID or name matching two archived threads is refused with the new_thread note", async () => {
    store.addMessage({ conversation: olderThread, activityId: "graph-old", senderName: "An", text: "old" });
    for (const conversation of ["19:chan@thread.tacv2", "sol-general"]) {
        const result = await send({ conversation, text: "Report" });
        assert.equal(result.sent, false, conversation);
        assert.match(result.note ?? "", /^Nothing was sent/);
        assert.match(result.note ?? "", /names a channel/);
        assert.match(result.note ?? "", /new_thread/);
        assert.ok(result.note?.includes(thread.key) && result.note.includes(olderThread.key), conversation);
    }
    assert.equal(posts.length + creates.length, 0);
});

test("B1: after a new_thread send, the bare channel ID still gets the new_thread note", async () => {
    await send({ conversation: "19:chan@thread.tacv2", text: "Report 1", new_thread: true });
    const result = await send({ conversation: "19:chan@thread.tacv2", text: "Report 2" });
    assert.equal(result.sent, false);
    assert.match(result.note ?? "", /new_thread/);
    assert.equal(posts.length, 0);
});

test("E1: a later part failing after the post was created archives the new thread and answers its key", async () => {
    setTransport({
        sendText: async () => [],
        sendCard: async () => [],
        sendTyping: async () => undefined,
        updateCard: async () => undefined,
        createChannelThread: async () => {
            throw Object.assign(new Error("Teams rejected the message activity: HTTP 503 busy"), {
                createdThread: { conversationId: "19:chan@thread.tacv2;messageid=1735", activityIds: ["1735"], postedText: "part one" },
            });
        },
    });
    const result = await send({ conversation: "19:chan@thread.tacv2", text: "part one\npart two", new_thread: true });
    assert.equal(result.sent, true);
    assert.equal(result.conversation, "19:chan@thread.tacv2;messageid=1735");
    assert.deepEqual(result.activity_ids, ["1735"]);
    assert.match(result.note ?? "", /created.*rest of the text failed.*HTTP 503/);
    assert.match(result.note ?? "", /Do not start another new thread/);
    assert.ok(result.note?.includes('"conversation": "19:chan@thread.tacv2;messageid=1735"'));
    const archived = store.getMessages([result.message_id!])[0];
    assert.equal(archived.conversationKey, result.conversation);
    assert.equal(archived.text, "part one");
    assert.equal(store.getConversationInfo(result.conversation!)?.threadRootId, "1735");
    const [event] = events().filter((e) => e.type === "send");
    assert.equal(event.ok, true);
    assert.equal(event.conversation, result.conversation);
    assert.match(String(event.error), /HTTP 503/);
});

const factCard = {
    type: "AdaptiveCard",
    body: [
        { type: "TextBlock", text: "Daily cost report" },
        { type: "FactSet", facts: [{ title: "Spend", value: "$1,240" }] },
    ],
};

test("R1: a card goes to the conversation as one card send, archived with its words and the card as raw", async () => {
    const result = await send({ conversation: "a:1xyz", text: "Daily cost report 2026-12-09", card: factCard });
    assert.equal(result.sent, true);
    assert.equal(result.conversation, "a:1xyz");
    assert.deepEqual(result.activity_ids, ["173500000001"]);
    assert.equal(posts.length, 0, "no text message besides the card");
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0].ref, { serviceUrl: SERVICE_URL, conversationId: "a:1xyz" });
    assert.equal(cards[0].text, "Daily cost report 2026-12-09");
    assert.deepEqual(cards[0].card, { ...factCard, version: "1.5", fallbackText: "Daily cost report 2026-12-09" });
    const archived = store.getMessages([result.message_id!])[0];
    assert.equal(archived.fromBot, true);
    assert.equal(archived.text, "Daily cost report 2026-12-09\n[Card: Daily cost report\nSpend: $1,240]");
    assert.equal(store.findByActivity("173500000001", "a:1xyz"), result.message_id);
    assert.ok(store.keywordSearch("spend", { conversation: "a:1xyz" }, 5).flat().includes(result.message_id!), "search finds the card's words");
    const [event] = events().filter((e) => e.type === "send");
    assert.equal(event.ok, true);
    assert.equal(event.parts, 1);
});

test("R1: the archived raw is the card that was sent", async () => {
    const result = await send({ conversation: "a:1xyz", text: "Report", card: factCard });
    const db = new (process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")).DatabaseSync(path.join(dir, "teams.db"));
    try {
        const row = db.prepare("SELECT raw FROM messages WHERE id = ?").get(result.message_id!) as { raw: string };
        assert.deepEqual(JSON.parse(row.raw), cards[0].card);
    } finally {
        db.close();
    }
});

test("R2: a card with new_thread starts the new post with the card and archives the new thread", async () => {
    const result = await send({ conversation: "19:chan@thread.tacv2", text: "Daily cost report", card: factCard, new_thread: true });
    assert.equal(result.sent, true);
    assert.equal(result.conversation, "19:chan@thread.tacv2;messageid=173400000001");
    assert.equal(creates.length, 1);
    assert.equal(creates[0].ref.channelId, "19:chan@thread.tacv2");
    assert.equal(creates[0].text, "Daily cost report");
    assert.deepEqual(creates[0].card, { ...factCard, version: "1.5", fallbackText: "Daily cost report" });
    const archived = store.getMessages([result.message_id!])[0];
    assert.equal(archived.conversationKey, result.conversation);
    assert.match(archived.text, /^Daily cost report\n\[Card: Daily cost report\nSpend: \$1,240\]$/);
    assert.equal(store.getConversationInfo(result.conversation!)?.threadRootId, "173400000001");
});

test("R2: Teams failing a card new_thread answers an error and archives nothing", async () => {
    failWith = Object.assign(new Error("Teams rejected the new channel thread: HTTP 400 bad card"), { status: 400 });
    const before = store.listConversations().length;
    const result = await send({ conversation: "19:chan@thread.tacv2", text: "Report", card: factCard, new_thread: true });
    assert.equal(result.sent, false);
    assert.match(result.error ?? "", /HTTP 400/);
    assert.equal(store.listConversations().length, before);
});

test("R3–R8: a card that fails the checks is refused with a note and nothing is posted, with or without new_thread", async () => {
    const bad: Array<[unknown, RegExp]> = [
        ["{}", /JSON object/],
        [[], /JSON object/],
        [null, /JSON object/],
        [{ ...factCard, type: "MessageCard" }, /"type" must be "AdaptiveCard"/],
        [{ ...factCard, version: "1.7" }, /1\.6/],
        [{ ...factCard, body: {} }, /"body"/],
        [{ ...factCard, body: [{ type: "TextBlock", text: "a".repeat(50000) }] }, /limit/],
        [{ ...factCard, body: [{ type: "TextBlock", text: "Hi ${name}" }] }, /\$\{…\}/],
    ];
    for (const [card, note] of bad) {
        for (const params of [{ conversation: "a:1xyz" }, { conversation: "19:chan@thread.tacv2", new_thread: true }]) {
            const result = await send({ ...params, text: "Report", card });
            assert.equal(result.sent, false, JSON.stringify(card)?.slice(0, 40));
            assert.match(result.note ?? "", note);
            assert.match(result.note ?? "", /^Nothing was sent/);
        }
    }
    assert.equal(posts.length + cards.length + creates.length, 0);
    assert.ok(events().filter((e) => e.type === "send").every((e) => e.refused === true));
});

test("R9: Teams refusing a card answers its error and archives nothing; no text is sent instead", async () => {
    for (const status of [400, 413]) {
        failWith = Object.assign(new Error(`Teams rejected the message activity: HTTP ${status} no`), { status });
        const before = store.latest({ conversation: "a:1xyz" }, 50).length;
        const result = await send({ conversation: "a:1xyz", text: "Report", card: factCard });
        assert.equal(result.sent, false);
        assert.match(result.error ?? "", new RegExp(`HTTP ${status}`));
        assert.equal(store.latest({ conversation: "a:1xyz" }, 50).length, before);
    }
    assert.equal(posts.length, 0);
});

test("R10: a card with empty text is refused like any empty text", async () => {
    for (const params of [{ conversation: "a:1xyz" }, { conversation: "19:chan@thread.tacv2", new_thread: true }]) {
        const result = await send({ ...params, text: "  ", card: factCard });
        assert.equal(result.sent, false);
        assert.match(result.note ?? "", /"text" is empty/);
    }
    assert.equal(cards.length + creates.length, 0);
});

test("without card, a send passes no card to the transport", async () => {
    await send({ conversation: "19:chan@thread.tacv2", text: "Report", new_thread: true });
    assert.equal(creates[0].card, undefined);
    assert.equal(cards.length, 0);
});

// ---- single-use cards (#68) ---------------------------------------------------

const formCard = {
    type: "AdaptiveCard",
    body: [{ type: "TextBlock", text: "Approve the leave?" }],
    actions: [{ type: "Action.Submit", title: "Approve", data: { decision: "approve" } }],
};

test("U1: a single_use card is sent and remembered as single-use in its conversation", async () => {
    const result = await send({ conversation: "a:1xyz", text: "Leave request", card: formCard, single_use: true });
    assert.equal(result.sent, true);
    assert.equal(cards.length, 1);
    assert.deepEqual(store.getState("a:1xyz").singleUseCards, { "173500000001": {} });
});

test("U2: a single_use card with new_thread is remembered in the new thread", async () => {
    const result = await send({ conversation: "19:chan@thread.tacv2", text: "Leave request", card: formCard, new_thread: true, single_use: true });
    assert.equal(result.sent, true);
    assert.deepEqual(store.getState(result.conversation!).singleUseCards, { "173400000001": {} });
});

test("U3: a card sent without single_use is not remembered", async () => {
    await send({ conversation: "a:1xyz", text: "Leave request", card: formCard });
    assert.equal(store.getState("a:1xyz").singleUseCards, undefined);
});

test("R7: single_use without a card, or on a card with no Submit or Execute button, sends nothing and says why", async () => {
    for (const params of [{ conversation: "a:1xyz" }, { conversation: "19:chan@thread.tacv2", new_thread: true }]) {
        const noCard = await send({ ...params, text: "Leave request", single_use: true });
        assert.equal(noCard.sent, false);
        assert.match(noCard.note ?? "", /^Nothing was sent: "single_use" needs a "card"/);
        const noButton = await send({ ...params, text: "Report", card: factCard, single_use: true });
        assert.equal(noButton.sent, false);
        assert.match(noButton.note ?? "", /^Nothing was sent: .*no Action\.Submit or Action\.Execute button/);
    }
    assert.equal(posts.length + cards.length + creates.length, 0);
});

test("U4: a single_use card Teams gives no id for is sent, with a note that it is not single-use", async () => {
    setTransport({
        sendText: async () => [],
        sendCard: async () => [],
        sendTyping: async () => undefined,
        updateCard: async () => undefined,
        createChannelThread: async () => {
            throw new Error("not used");
        },
    });
    const result = await send({ conversation: "a:1xyz", text: "Leave request", card: formCard, single_use: true });
    assert.equal(result.sent, true);
    assert.match(result.note ?? "", /could not be made single-use \(Teams gave no id for it\).*Do not send it again\./);
    assert.equal(store.getState("a:1xyz").singleUseCards, undefined);
});
