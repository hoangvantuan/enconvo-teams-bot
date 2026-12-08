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
let failWith: Error | undefined;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-send-"));
    store = new Store(path.join(dir, "teams.db"));
    eventsFile = path.join(dir, "events.jsonl");
    posts = [];
    failWith = undefined;
    setEventsFile(eventsFile);
    setStoreProvider(() => store);
    setTransport({
        sendText: async (_credentials, ref, text) => {
            if (failWith) throw failWith;
            posts.push({ ref, text });
            return [`17330000000${posts.length}`];
        },
        sendTyping: async () => undefined,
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
