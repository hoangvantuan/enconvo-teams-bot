import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { type BackfillDeps, continueGapFill } from "../src/lib/backfill.ts";
import { fillChatGap, loadOlderMessages, recordIncoming } from "../src/lib/archive.ts";
import { type ConversationInfo, fuseRankings, messageLink, normalize, Store } from "../src/lib/store.ts";
import type { Activity, GraphChatMessage } from "../src/lib/teams.ts";

function tempStore(): Store {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-"));
    return new Store(path.join(dir, "teams.db"));
}

const group: ConversationInfo = { key: "19:abc@thread.v2", kind: "groupChat", name: "Nhóm dự án", chatId: "19:abc@thread.v2" };
const thread: ConversationInfo = {
    key: "19:chan@thread.tacv2;messageid=1700000000001",
    kind: "channel",
    name: "SOLUTION / sol-general",
    chatId: "19:chan@thread.tacv2",
    teamGroupId: "team-guid",
    threadRootId: "1700000000001",
};

test("bindings are set, replaced, read and removed apart from conversations", () => {
    const store = tempStore();
    const channel = "19:chan@thread.tacv2";
    assert.equal(store.getBinding(channel), undefined);
    store.setBinding(channel, { kind: "channel", projectId: "p-1", projectName: "Teams Bot", boundBy: "u-an" });
    assert.deepEqual(
        { ...store.getBinding(channel), updatedAt: undefined },
        { kind: "channel", projectId: "p-1", projectName: "Teams Bot", boundBy: "u-an", updatedAt: undefined },
    );
    store.setBinding(channel, { kind: "channel", projectId: "p-2", projectName: "Website" });
    assert.equal(store.getBinding(channel)?.projectId, "p-2");
    assert.equal(store.getBinding(channel)?.boundBy, undefined);
    assert.equal(store.getConversationInfo(channel), undefined, "a binding is not a conversation");
    assert.equal(store.removeBinding(channel), true);
    assert.equal(store.removeBinding(channel), false);
    assert.equal(store.getBinding(channel), undefined);
    store.close();
});

test("a teams.db made before service_url gains the column and keeps every row", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-"));
    const file = path.join(dir, "teams.db");
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE conversations(
        key TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT, chat_id TEXT, team_group_id TEXT,
        thread_root_id TEXT, state TEXT NOT NULL DEFAULT '{}', updated_at TEXT)`);
    old.prepare("INSERT INTO conversations(key, kind, name, chat_id, state) VALUES (?, ?, ?, ?, ?)").run(
        group.key,
        group.kind,
        group.name!,
        group.chatId!,
        JSON.stringify({ sessionId: "chat-1" }),
    );
    old.close();

    const store = new Store(file);
    const columns = (store.db.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>).map((c) => c.name);
    assert.ok(columns.includes("service_url"));
    const kept = store.getConversationInfo(group.key);
    assert.equal(kept?.name, group.name);
    assert.equal(kept?.chatId, group.chatId);
    assert.equal(kept?.serviceUrl, undefined);
    assert.equal(store.getState(group.key).sessionId, "chat-1");
    store.saveConversationInfo({ ...group, serviceUrl: "https://smba.trafficmanager.net/apac/" });
    assert.equal(store.getConversationInfo(group.key)?.serviceUrl, "https://smba.trafficmanager.net/apac/");
    store.close();
    // Opening it again finds the column and changes nothing.
    const again = new Store(file);
    assert.equal(again.getConversationInfo(group.key)?.serviceUrl, "https://smba.trafficmanager.net/apac/");
    again.close();
});

test("lastBotName answers the newest name the bot posted under in that conversation", () => {
    const store = tempStore();
    store.addMessage({ conversation: group, activityId: "1", senderName: "An", text: "hi" });
    assert.equal(store.lastBotName(group.key), undefined);
    store.addMessage({ conversation: group, activityId: "2", senderName: "Old Bot", fromBot: true, text: "hello" });
    store.addMessage({ conversation: group, activityId: "3", senderName: "Orion Bot", fromBot: true, text: "hello again" });
    store.addMessage({ conversation: thread, activityId: "4", senderName: "Thread Bot", fromBot: true, text: "elsewhere" });
    assert.equal(store.lastBotName(group.key), "Orion Bot");
});

test("normalize strips Vietnamese accents and maps đ to d", () => {
    assert.equal(normalize("Đơn nghỉ phép ĐÃ duyệt"), "don nghi phep da duyet");
});

test("keyword search matches without accents, đ as d, and word parts", () => {
    const store = tempStore();
    const a = store.addMessage({ conversation: group, activityId: "1", senderName: "Dana", text: "Đơn nghỉ phép của em đã duyệt chưa?" });
    const b = store.addMessage({ conversation: group, activityId: "2", senderName: "Minh", text: "Mai họp lúc 9h về dự án Orion" });
    const hits = (q: string) => [...new Set(store.keywordSearch(q, {}, 10).flat())];
    assert.deepEqual(hits("don nghi"), [a]);
    assert.deepEqual(hits("họp dự án"), [b]);
    assert.deepEqual(hits("orio"), [b]);
    assert.deepEqual(hits("dana"), [a], "sender names are searchable");
    assert.deepEqual(hits("không có gì"), []);
});

test("filters by conversation name, sender and date", () => {
    const store = tempStore();
    store.addMessage({ conversation: group, activityId: "1", senderName: "Dana", text: "báo cáo tuần", createdAt: "2026-11-01T00:00:00Z" });
    const b = store.addMessage({ conversation: thread, activityId: "2", senderName: "Hưng", text: "báo cáo tháng", createdAt: "2026-12-01T00:00:00Z" });
    const ids = (filters: object) => [...new Set(store.keywordSearch("bao cao", filters, 10).flat())];
    assert.deepEqual(ids({ conversation: "sol-general" }), [b]);
    assert.deepEqual(ids({ sender: "Hưng" }), [b]);
    assert.deepEqual(ids({ since: "2026-11-15" }), [b]);
});

test("a repeated delivery is stored once", () => {
    const store = tempStore();
    const first = store.addMessage({ conversation: group, activityId: "9", senderName: "A", text: "x" });
    const again = store.addMessage({ conversation: group, activityId: "9", senderName: "A", text: "x" });
    assert.equal(first, again);
    assert.equal(store.countMessages(), 1);
});

test("deleting a message removes its words and files but keeps a mark", () => {
    const store = tempStore();
    const id = store.addMessage({ conversation: group, activityId: "1", senderName: "A", text: "mật khẩu wifi là abc123", raw: { x: 1 } });
    store.addFile({ messageId: id, name: "a.png", path: "/tmp/a.png" });
    assert.deepEqual(store.deleteMessage(id), ["/tmp/a.png"]);
    assert.deepEqual(store.keywordSearch("abc123", {}, 10).flat(), []);
    const row = store.db.prepare("SELECT text, raw, deleted_at FROM messages WHERE id = ?").get(id) as Record<string, unknown>;
    assert.equal(row.text, "");
    assert.equal(row.raw, null);
    assert.ok(row.deleted_at);
});

test("editing a message re-indexes it", () => {
    const store = tempStore();
    const id = store.addMessage({ conversation: group, activityId: "1", senderName: "A", text: "họp thứ hai" });
    store.editMessage(id, "họp thứ ba");
    assert.deepEqual(store.keywordSearch("thu ba", {}, 10)[0], [id]);
    assert.deepEqual(store.keywordSearch("thu hai", {}, 10)[0], []);
});

test("a message restored in Teams after a delete is visible again with its text", () => {
    const store = tempStore();
    const id = store.addMessage({ conversation: group, activityId: "1", senderName: "A", text: "họp thứ hai" });
    store.deleteMessage(id);
    assert.deepEqual(store.getMessages([id]), []);
    store.editMessage(id, "họp thứ hai");
    assert.equal(store.getMessages([id])[0]?.text, "họp thứ hai");
    assert.deepEqual(store.keywordSearch("thu hai", {}, 10)[0], [id]);
});

test("a message counts as seen by the agent up to its anchor or when sent before it", () => {
    const store = tempStore();
    const at = (minutes: number) => new Date(Date.parse("2026-12-04T02:00:00.000Z") + minutes * 60_000).toISOString();
    const seen = store.addMessage({ conversation: group, senderName: "A", text: "một", createdAt: at(0) });
    const anchor = store.addMessage({ conversation: group, senderName: "B", text: "@bot hai", createdAt: at(2) });
    const reply = store.addMessage({ conversation: group, senderName: "Bot", text: "trả lời", fromBot: true, createdAt: at(3) });
    const later = store.addMessage({ conversation: group, senderName: "C", text: "ba", createdAt: at(4) });
    // Read back from Teams after the anchor, but sent before it: the agent saw what came after it.
    const older = store.addMessage({ conversation: group, senderName: "D", text: "bốn", createdAt: at(1) });
    assert.equal(store.alreadySeen(seen, anchor), true);
    assert.equal(store.alreadySeen(anchor, anchor), true);
    assert.equal(store.alreadySeen(older, anchor), true);
    assert.equal(store.alreadySeen(later, anchor), false);
    assert.equal(store.alreadySeen(reply, anchor), false, "the bot's own words are not a change to tell");
    assert.equal(store.alreadySeen(seen, undefined), false, "no anchor: the agent has seen nothing");
});

test("context holds other people's messages since the last turn, newest within the limit", () => {
    const store = tempStore();
    const m1 = store.addMessage({ conversation: group, senderName: "A", text: "một" });
    store.addMessage({ conversation: group, senderName: "Bot", text: "trả lời", fromBot: true });
    const m3 = store.addMessage({ conversation: group, senderName: "B", text: "hai" });
    const m4 = store.addMessage({ conversation: group, senderName: "C", text: "ba" });
    const now = store.addMessage({ conversation: group, senderName: "A", text: "@bot tóm tắt" });
    assert.deepEqual(store.contextSince(group.key, undefined, now, 1000).map((m) => m.id), [m1, m3, m4]);
    assert.deepEqual(store.contextSince(group.key, m1, now, 1000).map((m) => m.id), [m3, m4]);
    assert.deepEqual(store.contextSince(group.key, undefined, now, 8).map((m) => m.id), [m4]);
});

test("context is cut by send time, so messages read back from Teams later stay out of it", () => {
    const store = tempStore();
    const seen = store.addMessage({ conversation: group, activityId: "10", senderName: "A", text: "đã thấy", createdAt: "2026-12-03T10:00:00Z" });
    const asked = store.addMessage({ conversation: group, activityId: "11", senderName: "B", text: "@bot tóm tắt", createdAt: "2026-12-03T11:00:00Z" });
    // What loadOlderMessages and fillChatGap do after a turn: older messages, newer ids.
    const backfilled = store.addMessage({ conversation: group, activityId: "9", senderName: "C", text: "tin cũ đọc lại từ Teams", createdAt: "2026-12-03T09:30:00Z" });
    const now = store.addMessage({ conversation: group, activityId: "12", senderName: "A", text: "@bot lần nữa", createdAt: "2026-12-03T12:00:00Z" });

    assert.ok(backfilled > asked, "an id cut would treat the backfilled message as new");
    const context = store.contextSince(group.key, asked, now, 8000);
    assert.deepEqual(context.map((m) => m.id), []);
    assert.equal(context.skipped, 0);
    assert.deepEqual(store.contextSince(group.key, seen, now, 8000).map((m) => m.text), ["@bot tóm tắt"]);
});

test("context follows send time, and messages sent in the same millisecond keep archive order", () => {
    const store = tempStore();
    const at02 = store.addMessage({ conversation: group, activityId: "2", senderName: "A", text: "gửi 10:02", createdAt: "2026-12-03T10:02:00Z" });
    const at01 = store.addMessage({ conversation: group, activityId: "1", senderName: "B", text: "gửi 10:01", createdAt: "2026-12-03T10:01:00Z" });
    const also02 = store.addMessage({ conversation: group, activityId: "3", senderName: "C", text: "cũng 10:02", createdAt: "2026-12-03T10:02:00Z" });
    const now = store.addMessage({ conversation: group, activityId: "9", senderName: "D", text: "@bot", createdAt: "2026-12-03T10:05:00Z" });
    assert.deepEqual(store.contextSince(group.key, undefined, now, 8000).map((m) => m.id), [at01, at02, also02]);
});

test("a message taller than the whole context budget is shortened, not dropped", () => {
    const store = tempStore();
    const long = store.addMessage({ conversation: group, senderName: "A", text: "x".repeat(9000), createdAt: "2026-12-03T10:00:00Z" });
    const now = store.addMessage({ conversation: group, senderName: "B", text: "@bot", createdAt: "2026-12-03T10:01:00Z" });
    const context = store.contextSince(group.key, undefined, now, 8000);
    assert.equal(context.length, 1);
    assert.equal(context[0].id, long);
    assert.ok(context[0].text.endsWith("…"), "the cut is marked");
    assert.ok(context[0].senderName.length + context[0].text.length + 4 <= 8000, "it fits the budget");
    assert.equal(context.skipped, 0);
});

test("context says how many messages it had to leave out", () => {
    const store = tempStore();
    for (let i = 0; i < 4; i++) {
        store.addMessage({ conversation: group, senderName: "A", text: "tin", createdAt: `2026-12-03T10:0${i}:00Z` });
    }
    const now = store.addMessage({ conversation: group, senderName: "B", text: "@bot", createdAt: "2026-12-03T10:09:00Z" });
    const context = store.contextSince(group.key, undefined, now, 16);
    assert.equal(context.length, 2);
    assert.equal(context.skipped, 2);
    assert.deepEqual(context.messages.map((m) => m.id), context.map((m) => m.id), "1.2 callers still read the array");
});

test("recentMessages give a new chat both sides of the talk, up to the last message the agent saw", () => {
    const store = tempStore();
    const ask = store.addMessage({ conversation: group, senderName: "A", text: "câu hỏi", createdAt: "2026-12-03T10:00:00Z" });
    const answer = store.addMessage({ conversation: group, senderName: "Bot", fromBot: true, text: "câu trả lời", createdAt: "2026-12-03T10:01:00Z" });
    const thanks = store.addMessage({ conversation: group, senderName: "B", text: "cảm ơn", createdAt: "2026-12-03T10:02:00Z" });
    const now = store.addMessage({ conversation: group, senderName: "C", text: "@bot tiếp", createdAt: "2026-12-03T10:03:00Z" });

    assert.deepEqual(store.recentMessages(group.key, thanks, now, 4000).map((m) => m.id), [ask, answer, thanks]);
    assert.deepEqual(store.contextSince(group.key, undefined, now, 4000).map((m) => m.id), [ask, thanks], "context still leaves the bot's own words out");
    assert.deepEqual(store.recentMessages(group.key, thanks, now, 13).map((m) => m.text), ["cảm ơn"], "the budget cuts from the oldest end");
});

test("a new chat's recap stops where the unseen messages begin", () => {
    const store = tempStore();
    const first = store.addMessage({ conversation: group, senderName: "A", text: "một", createdAt: "2026-12-03T10:00:00Z" });
    const bot = store.addMessage({ conversation: group, senderName: "Bot", fromBot: true, text: "trả lời", createdAt: "2026-12-03T10:01:00Z" });
    const seen = store.addMessage({ conversation: group, senderName: "B", text: "hai", createdAt: "2026-12-03T10:02:00Z" });
    const missed = store.addMessage({ conversation: group, senderName: "C", text: "ba", createdAt: "2026-12-03T10:03:00Z" });
    const now = store.addMessage({ conversation: group, senderName: "A", text: "@bot", createdAt: "2026-12-03T10:04:00Z" });

    const recap = store.recentMessages(group.key, seen, now, 4000);
    const unseen = store.contextSince(group.key, seen, now, 4000);
    assert.deepEqual(recap.map((m) => m.id), [first, bot, seen]);
    assert.deepEqual(unseen.map((m) => m.id), [missed]);
    assert.deepEqual(recap.filter((m) => unseen.some((u) => u.id === m.id)), [], "no message is given twice");
});

test("a new chat's recap keeps the bot's last reply and what a gap read brought in", () => {
    const store = tempStore();
    const ask = store.addMessage({ conversation: group, senderName: "A", text: "câu hỏi", createdAt: "2026-12-03T10:00:00Z" });
    store.updateState(group.key, (state) => ({ ...state, contextFromId: ask }), "groupChat");
    const answer = store.addMessage({ conversation: group, senderName: "Bot", fromBot: true, text: "câu trả lời", createdAt: "2026-12-03T10:01:00Z" });
    // Read back from Teams after the answer: a newer id, an older send time.
    const missed = store.addMessage({ conversation: group, senderName: "B", text: "tin bỏ lỡ", createdAt: "2026-12-03T09:50:00Z" });
    const now = store.addMessage({ conversation: group, senderName: "A", text: "@bot", createdAt: "2026-12-03T10:05:00Z" });

    assert.deepEqual(store.recentMessages(group.key, ask, now, 4000).map((m) => m.id), [missed, ask, answer]);
    assert.deepEqual(store.contextSince(group.key, ask, now, 4000).map((m) => m.id), [], "and the two windows still don't overlap");
});

test("a chat carried over from 1.0 recaps nothing, so no unseen message is given twice", () => {
    const store = tempStore();
    store.updateState(group.key, (state) => ({ ...state, sessionId: "chat-from-1.0" }), "groupChat");
    const first = store.addMessage({ conversation: group, senderName: "A", text: "một", createdAt: "2026-12-03T10:00:00Z" });
    const now = store.addMessage({ conversation: group, senderName: "B", text: "@bot", createdAt: "2026-12-03T10:05:00Z" });

    assert.deepEqual(store.recentMessages(group.key, undefined, now, 4000), [], "nothing is known to have been seen");
    assert.deepEqual(store.contextSince(group.key, undefined, now, 8000).map((m) => m.id), [first]);
});

test("a message read back in the same turn reaches the unseen window, though it was sent earlier", () => {
    const store = tempStore();
    const seen = store.addMessage({ conversation: group, senderName: "A", text: "đã thấy", createdAt: "2026-12-03T10:00:00Z" });
    const mention = store.addMessage({ conversation: group, senderName: "B", text: "@bot tóm tắt", createdAt: "2026-12-03T10:05:00Z" });
    // What fillChatGap does after the @mention is archived: newer id, older send time.
    const backfilled = store.addMessage({ conversation: group, senderName: "C", text: "tin bỏ lỡ", createdAt: "2026-12-03T09:30:00Z" });
    assert.ok(backfilled > mention);

    assert.deepEqual(store.contextSince(group.key, seen, mention, 8000).map((m) => m.id), [backfilled]);
});

test("a chat carried over from 1.2 gets only messages it has not seen", () => {
    const store = tempStore();
    const seen = store.addMessage({ conversation: group, activityId: "1", senderName: "A", text: "đã thấy", createdAt: "2026-12-03T10:00:00Z" });
    store.updateState(group.key, (state) => ({ ...state, contextFromId: seen }), "groupChat");
    // Archived after the upgrade: one from before the anchor, read back from Teams, and one after it.
    store.addMessage({ conversation: group, activityId: "0", senderName: "B", text: "tin cũ đọc lại", createdAt: "2026-12-03T09:00:00Z" });
    const fresh = store.addMessage({ conversation: group, activityId: "2", senderName: "C", text: "tin mới", createdAt: "2026-12-03T10:02:00Z" });
    const now = store.addMessage({ conversation: group, activityId: "3", senderName: "A", text: "@bot", createdAt: "2026-12-03T10:05:00Z" });

    const context = store.contextSince(group.key, store.getState(group.key).contextFromId, now, 8000);
    assert.deepEqual(context.map((m) => m.id), [fresh]);
});

test("a context anchor lost to retention falls back to archive order", () => {
    const store = tempStore();
    const gone = store.addMessage({ conversation: group, activityId: "1", senderName: "A", text: "bị xoá", createdAt: "2026-12-03T10:00:00Z" });
    const later = store.addMessage({ conversation: group, activityId: "2", senderName: "B", text: "tin sau", createdAt: "2026-12-03T09:30:00Z" });
    const now = store.addMessage({ conversation: group, activityId: "3", senderName: "A", text: "@bot", createdAt: "2026-12-03T10:05:00Z" });
    store.db.prepare("DELETE FROM messages WHERE id = ?").run(gone);

    assert.deepEqual(store.contextSince(group.key, gone, now, 8000).map((m) => m.id), [later]);
});

test("fillChatGap answers what it added and whether Teams had more", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    const read = [
        { id: "m1", messageType: "message", createdDateTime: "2026-12-03T10:00:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>tin một</p>" } },
        { id: "m2", messageType: "message", createdDateTime: "2026-12-03T10:01:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin hai</p>" } },
    ].reverse(); // Graph lists a chat's messages newest first
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("login.microsoftonline.com")) {
            return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: read }), { status: 200 });
    }) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    const activity: Activity = {
        type: "message",
        id: "m3",
        timestamp: "2026-12-03T10:02:00Z",
        text: "<at>Bot</at> tóm tắt",
        from: { id: "u1", name: "Dana" },
        recipient: { id: "bot-app", name: "Bot" },
        conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
    };
    try {
        assert.deepEqual(await fillChatGap(credentials, activity, 50), { added: 2, truncated: false });
        // A second group chat, read with room for one message only: Teams had more.
        const other: Activity = { ...activity, conversation: { id: "19:other@thread.v2", conversationType: "groupChat", tenantId: "tenant" } };
        assert.deepEqual(await fillChatGap(credentials, other, 1), { added: 1, truncated: true });
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("a gap read that failed is read again next time, not lost behind the new message", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    store.addMessage({ conversation: group, activityId: "old", senderName: "Dana", text: "tin đã có", createdAt: "2026-12-03T09:00:00Z" });
    const page = [
        { id: "m3", messageType: "message", createdDateTime: "2026-12-03T10:05:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>@bot tóm tắt</p>" } },
        { id: "m2", messageType: "message", createdDateTime: "2026-12-03T10:01:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin hai</p>" } },
        { id: "m1", messageType: "message", createdDateTime: "2026-12-03T10:00:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin một</p>" } },
        { id: "old", messageType: "message", createdDateTime: "2026-12-03T09:00:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>tin đã có</p>" } },
    ];
    let reads = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("login.microsoftonline.com")) {
            return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
        }
        reads += 1;
        // Graph refuses the first read of the chat and answers the second one.
        if (reads === 1) return new Response(JSON.stringify({ error: { code: "Forbidden" } }), { status: 403 });
        return new Response(JSON.stringify({ value: page }), { status: 200 });
    }) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    const activity: Activity = {
        type: "message",
        id: "m3",
        timestamp: "2026-12-03T10:05:00Z",
        text: "<at>Bot</at> tóm tắt",
        from: { id: "u1", name: "Dana" },
        recipient: { id: "bot-app", name: "Bot" },
        conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
    };
    try {
        assert.deepEqual(await fillChatGap(credentials, activity, 50), { added: 0, truncated: true });
        assert.equal(store.getState(group.key).gapFilledUntil, "2026-12-03T09:00:00.000Z", "the boundary the read aimed at is kept");
        // Teams delivers the @mention, so it is archived after the failed read.
        store.addMessage({ conversation: group, activityId: "m3", senderName: "Dana", text: "@bot tóm tắt", createdAt: "2026-12-03T10:05:00Z" });

        assert.deepEqual(await fillChatGap(credentials, activity, 50), { added: 2, truncated: false }, "the missed messages are read this time");
        assert.equal(store.getState(group.key).gapFilledUntil, "2026-12-03T10:05:00.000Z", "a complete read moves the boundary to now");
        assert.equal(store.countMessages(group.key), 4, "the message already archived is not stored twice");
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("a page that fails halfway counts as truncated, not as a complete read", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    const firstPage = {
        value: [
            { id: "m2", messageType: "message", createdDateTime: "2026-12-03T10:01:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin hai</p>" } },
            { id: "m1", messageType: "message", createdDateTime: "2026-12-03T10:00:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>tin một</p>" } },
        ],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/chats/19:abc@thread.v2/messages?%24page=2",
    };
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("login.microsoftonline.com")) {
            return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
        }
        // The second page is refused: the messages of the first page still count.
        if (url.includes("%24page=2")) return new Response(JSON.stringify({ error: { code: "Forbidden" } }), { status: 403 });
        return new Response(JSON.stringify(firstPage), { status: 200 });
    }) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    const activity: Activity = {
        type: "message",
        id: "m9",
        timestamp: "2026-12-03T10:05:00Z",
        text: "<at>Bot</at> tóm tắt",
        from: { id: "u1", name: "Dana" },
        recipient: { id: "bot-app", name: "Bot" },
        conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
    };
    try {
        assert.deepEqual(await fillChatGap(credentials, activity, 50), { added: 2, truncated: true }, "what was read is kept and reported as incomplete");
        assert.equal(store.getState(group.key).gapFilledUntil, "1970-01-01T00:00:00.000Z", "no boundary yet: the next read goes back as far as the limit allows");
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("a gap read that stops at its limit records where the rest is read from", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    const read = [
        { id: "m2", messageType: "message", createdDateTime: "2026-12-03T10:01:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin hai</p>" } },
        { id: "m1", messageType: "message", createdDateTime: "2026-12-03T10:00:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>tin một</p>" } },
    ];
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("login.microsoftonline.com")) {
            return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: read }), { status: 200 });
    }) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    const activity: Activity = {
        type: "message",
        id: "m3",
        timestamp: "2026-12-03T10:02:00Z",
        text: "<at>Bot</at> tóm tắt",
        from: { id: "u1", name: "Dana" },
        recipient: { id: "bot-app", name: "Bot" },
        conversation: { id: "19:gap@thread.v2", conversationType: "groupChat", tenantId: "tenant" },
    };
    try {
        assert.deepEqual(await fillChatGap(credentials, activity, 1), { added: 1, truncated: true });
        const state = store.getState("19:gap@thread.v2");
        assert.equal(state.gapFilledUntil, "1970-01-01T00:00:00.000Z", "nothing is known to be read to the bottom yet");
        assert.equal(state.gapResumeBefore, "2026-12-03T10:01:00.000Z", "the background worker reads below this");
        assert.equal(state.gapResumeTop, "2026-12-03T10:01:00.000Z", "the boundary moves up to it once the bottom is reached");
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("the first gap read of a group chat reads past the @mention it just archived", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    const page = [
        { id: "m3", messageType: "message", createdDateTime: "2026-12-03T10:05:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>@bot tóm tắt</p>" } },
        { id: "m2", messageType: "message", createdDateTime: "2026-12-03T10:01:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin hai</p>" } },
        { id: "m1", messageType: "message", createdDateTime: "2026-12-03T10:00:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>tin một</p>" } },
    ];
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("login.microsoftonline.com")) {
            return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: page }), { status: 200 });
    }) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    const activity: Activity = {
        type: "message",
        id: "m3",
        timestamp: "2026-12-03T10:05:00Z",
        text: "<at>Bot</at> tóm tắt",
        from: { id: "u1", name: "Dana" },
        recipient: { id: "bot-app", name: "Bot" },
        conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
    };
    try {
        // A chat carried over from 1.2: a message the agent saw, no boundary recorded yet.
        const seen = store.addMessage({ conversation: group, activityId: "m0", senderName: "Dana", text: "tin cũ", createdAt: "2026-12-03T09:00:00Z" });
        store.updateState(group.key, (state) => ({ ...state, contextFromId: seen }), "groupChat");
        // The order handleMessage uses: the @mention is archived first, the gap is read after it.
        const mention = store.addMessage({ conversation: group, activityId: "m3", senderName: "Dana", text: "@bot tóm tắt", mentionsBot: true, createdAt: "2026-12-03T10:05:00Z" });

        assert.deepEqual(await fillChatGap(credentials, activity, 50), { added: 2, truncated: false }, "the boundary must not be the message being handled");
        assert.equal(store.countMessages(group.key), 4);
        assert.deepEqual(store.contextSince(group.key, seen, mention, 8000).map((m) => m.text), ["tin một", "tin hai"], "what was missed is this turn's context");
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("loading older messages reports a page Teams refused, instead of the end of the chat", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("login.microsoftonline.com")) {
            return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { code: "Forbidden" } }), { status: 403 });
    }) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    try {
        store.addMessage({ conversation: group, activityId: "m9", senderName: "Dana", text: "tin mới nhất", createdAt: "2026-12-03T10:00:00Z" });
        assert.deepEqual(await loadOlderMessages(credentials, group.key, 50), { added: 0, more: false, incomplete: true });
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("a group chat Teams delivered in full is not reported as missing messages", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    const base = Date.parse("2026-12-03T09:00:00Z");
    try {
        store.updateState(group.key, (state) => ({ ...state, gapFilledUntil: "2026-12-03T09:00:00.000Z" }), "groupChat");
        store.addMessage({ conversation: group, activityId: "d0", senderName: "Hưng", text: "tin cũ nhất", createdAt: "2026-12-03T09:00:00Z" });
        // Teams delivered these 60 while the bot was running, so every one of them is already archived.
        const delivered = Array.from({ length: 60 }, (_, index) => ({
            id: `delivered-${index + 1}`,
            messageType: "message",
            createdDateTime: new Date(base + (index + 1) * 60_000).toISOString(),
            from: { user: { id: "u2", displayName: "Hưng" } },
            body: { contentType: "html", content: `<p>tin ${index + 1}</p>` },
        }));
        for (const one of delivered) {
            store.addMessage({ conversation: group, activityId: one.id, senderName: "Hưng", text: `tin ${one.id}`, createdAt: one.createdDateTime });
        }
        store.addMessage({ conversation: group, activityId: "m61", senderName: "Dana", text: "@bot tóm tắt", mentionsBot: true, createdAt: "2026-12-03T10:01:00Z" });
        const page = [
            { id: "m61", messageType: "message", createdDateTime: "2026-12-03T10:01:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>@bot tóm tắt</p>" } },
            ...[...delivered].reverse(),
        ];
        globalThis.fetch = (async (input: string | URL | Request) => {
            const url = String(input instanceof Request ? input.url : input);
            if (url.includes("login.microsoftonline.com")) {
                return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
            }
            return new Response(JSON.stringify({ value: page }), { status: 200 });
        }) as typeof fetch;
        const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
        const activity: Activity = {
            type: "message",
            id: "m61",
            timestamp: "2026-12-03T10:01:00Z",
            text: "<at>Bot</at> tóm tắt",
            from: { id: "u1", name: "Dana" },
            recipient: { id: "bot-app", name: "Bot" },
            conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
        };

        assert.deepEqual(await fillChatGap(credentials, activity, 50), { added: 0, truncated: false }, "nothing was missing, so nothing is reported as missing");
        const state = store.getState(group.key);
        assert.equal(state.gapResumeBefore, "2026-12-03T09:12:00.000Z", "the stretch below what this read reached is left for the background worker");
        assert.equal(state.gapResumeTop, "2026-12-03T10:01:00.000Z", "the boundary moves up to here once the stretch is read to its end");
        assert.equal(state.gapFilledUntil, "2026-12-03T09:00:00.000Z", "the boundary is not guessed forward either");
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("what was missed while the bot was off is read even after Teams delivered newer messages", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    try {
        // The bot read this chat down to 09:00, then the machine was off from 09:00 to 10:30.
        store.updateState(group.key, (state) => ({ ...state, gapFilledUntil: "2026-12-03T09:00:00.000Z" }), "groupChat");
        store.addMessage({ conversation: group, activityId: "old", senderName: "Dana", text: "tin cũ nhất", createdAt: "2026-12-03T09:00:00Z" });
        // Teams delivered these two after the machine woke; it could not deliver what came while it was off.
        store.addMessage({ conversation: group, activityId: "pushed-1", senderName: "Hưng", text: "tin đẩy một", createdAt: "2026-12-03T10:31:00Z" });
        store.addMessage({ conversation: group, activityId: "pushed-2", senderName: "Hưng", text: "tin đẩy hai", createdAt: "2026-12-03T10:32:00Z" });
        store.addMessage({ conversation: group, activityId: "m35", senderName: "Dana", text: "@bot tóm tắt", mentionsBot: true, createdAt: "2026-12-03T10:35:00Z" });
        const page = [
            { id: "m35", messageType: "message", createdDateTime: "2026-12-03T10:35:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>@bot tóm tắt</p>" } },
            { id: "pushed-2", messageType: "message", createdDateTime: "2026-12-03T10:32:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin đẩy hai</p>" } },
            { id: "pushed-1", messageType: "message", createdDateTime: "2026-12-03T10:31:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin đẩy một</p>" } },
            { id: "missed-2", messageType: "message", createdDateTime: "2026-12-03T10:05:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin bỏ lỡ hai</p>" } },
            { id: "missed-1", messageType: "message", createdDateTime: "2026-12-03T10:04:00Z", from: { user: { id: "u2", displayName: "Hưng" } }, body: { contentType: "html", content: "<p>tin bỏ lỡ một</p>" } },
            { id: "old", messageType: "message", createdDateTime: "2026-12-03T09:00:00Z", from: { user: { id: "u1", displayName: "Dana" } }, body: { contentType: "html", content: "<p>tin cũ nhất</p>" } },
        ];
        globalThis.fetch = (async (input: string | URL | Request) => {
            const url = String(input instanceof Request ? input.url : input);
            if (url.includes("login.microsoftonline.com")) {
                return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
            }
            return new Response(JSON.stringify({ value: page }), { status: 200 });
        }) as typeof fetch;
        const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
        const activity: Activity = {
            type: "message",
            id: "m35",
            timestamp: "2026-12-03T10:35:00Z",
            text: "<at>Bot</at> tóm tắt",
            from: { id: "u1", name: "Dana" },
            recipient: { id: "bot-app", name: "Bot" },
            conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
        };

        assert.deepEqual(await fillChatGap(credentials, activity, 50), { added: 2, truncated: false }, "the stretch nobody read is read");
        assert.deepEqual(
            store.latest({ conversation: group.key }, 10).map((m) => m.text),
            ["tin cũ nhất", "tin bỏ lỡ một", "tin bỏ lỡ hai", "tin đẩy một", "tin đẩy hai", "@bot tóm tắt"],
            "what was missed sits before the messages Teams delivered after the machine woke",
        );
        assert.equal(store.getState(group.key).gapFilledUntil, "2026-12-03T10:35:00.000Z");
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("a hole under a stretch Teams delivered in full is still filled, and the boundary then moves up", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    const base = Date.parse("2026-12-03T09:00:00Z");
    const at = (minutes: number) => new Date(base + minutes * 60_000).toISOString();
    const graphMessage = (id: string, minutes: number, text: string): GraphChatMessage => ({
        id,
        messageType: "message",
        createdDateTime: at(minutes),
        from: { user: { id: "u2", displayName: "Hưng" } },
        body: { contentType: "html", content: `<p>${text}</p>` },
    });
    // The bot read the chat down to 09:00. The tunnel was down 09:10–09:19, so Graph holds ten messages
    // the bot never got. Teams then delivered fifty-five of its own (09:40–10:34), and at 10:35 comes an
    // @mention with a limit of 50: the read covers 09:46 upward, all of it already archived.
    const page = [
        graphMessage("m96", 95, "@bot tóm tắt"),
        ...Array.from({ length: 55 }, (_, index) => graphMessage(`pushed-${index}`, 40 + index, `tin Teams gửi ${index}`)).reverse(),
        ...Array.from({ length: 10 }, (_, index) => graphMessage(`lost-${index}`, 10 + index, `tin lúc tunnel đứt ${index}`)).reverse(),
    ];
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
        const raw = String(input instanceof Request ? input.url : input);
        if (raw.includes("login.microsoftonline.com")) {
            return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
        }
        const url = new URL(raw);
        calls.push(url.pathname);
        const filter = url.searchParams.get("$filter");
        const below = filter?.includes(" lt ") ? Date.parse(filter.split(" lt ")[1]) : undefined;
        const value = below === undefined ? page : page.filter((one) => Date.parse(one.createdDateTime) < below);
        return new Response(JSON.stringify({ value }), { status: 200 });
    }) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    const activity: Activity = {
        type: "message",
        id: "m96",
        timestamp: at(95),
        text: "<at>Bot</at> tóm tắt",
        from: { id: "u1", name: "Dana" },
        recipient: { id: "bot-app", name: "Bot" },
        conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
    };
    const deps: BackfillDeps = {
        store,
        credentials,
        enabled: true,
        limit: 50,
        sleep: async () => {},
        archive: async (key, messages) => {
            const info = store.getConversationInfo(key);
            if (!info) return { added: 0, mentions: 0 };
            let added = 0;
            for (const message of [...messages].sort((a, b) => Date.parse(a.createdDateTime) - Date.parse(b.createdDateTime))) {
                if (store.findByActivity(message.id, key)) continue;
                store.addMessage({
                    conversation: info,
                    activityId: message.id,
                    senderName: message.from?.user?.displayName ?? "Teams user",
                    text: (message.body?.content ?? "").replace(/<[^>]+>/g, "").trim(),
                    createdAt: message.createdDateTime,
                });
                added++;
            }
            return { added, mentions: 0 };
        },
    };

    try {
        store.saveConversationInfo(group);
        store.updateState(group.key, (state) => ({ ...state, gapFilledUntil: at(0) }), "groupChat");
        store.addMessage({ conversation: group, activityId: "old", senderName: "Dana", text: "tin cũ nhất", createdAt: at(0) });
        for (let index = 0; index < 55; index++) {
            store.addMessage({ conversation: group, activityId: `pushed-${index}`, senderName: "Hưng", text: `tin Teams gửi ${index}`, createdAt: at(40 + index) });
        }
        store.addMessage({ conversation: group, activityId: "m96", senderName: "Dana", text: "@bot tóm tắt", mentionsBot: true, createdAt: at(95) });

        assert.deepEqual(await fillChatGap(credentials, activity, 50), { added: 0, truncated: false }, "the agent is not told anything is missing");
        const afterRead = store.getState(group.key);
        assert.equal(afterRead.gapResumeBefore, at(46), "the stretch below the read is left to the background worker, hole and all");
        assert.equal(afterRead.gapResumeTop, at(95));
        assert.equal(afterRead.gapFilledUntil, at(0), "the boundary still stands at what was really read");
        assert.equal(store.countMessages(group.key), 57, "nothing was stored twice");

        // The background pass walks the stretch down: the ten messages the tunnel dropped are there,
        // and the boundary moves up to where the @mention read had reached.
        assert.deepEqual(await continueGapFill(deps, group.key), { added: 10, missedMentions: 0, truncated: false, done: true });
        const afterWalk = store.getState(group.key);
        assert.equal(afterWalk.gapFilledUntil, at(95), "the boundary moves up, so the delivered messages are not read again");
        assert.equal(afterWalk.gapResumeBefore, undefined, "no stretch is left once it is read to its end");
        assert.ok(store.latest({ conversation: group.key }, 100).some((one) => one.text === "tin lúc tunnel đứt 0"), "the hole is filled");

        const asked = calls.length;
        assert.equal((await continueGapFill(deps, group.key)).added, 0);
        assert.equal(calls.length, asked, "with nothing left to read, Teams is not asked again");
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("a message Teams delivers again keeps its file once", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(new Uint8Array([120]), { status: 200, headers: { "content-length": "1" } })) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    const activity: Activity = {
        type: "message",
        id: "m7",
        timestamp: "2026-12-03T10:00:00Z",
        text: "ảnh đây",
        from: { id: "u1", name: "Dana" },
        conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
        attachments: [{ contentType: "image/png", contentUrl: "https://example.invalid/a.png", name: "a.png" }],
    };
    try {
        const first = await recordIncoming(credentials, activity);
        const again = await recordIncoming(credentials, activity);
        assert.equal(again.id, first.id, "the same message, stored once");
        assert.equal(first.files.length, 1);
        assert.equal(again.files.length, 1, "the repeat delivery answers the file already kept");
        assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM files").get() as { n: number }).n, 1, "no second file row");
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("a 1:1 file upload keeps its name and link and is never downloaded", async () => {
    const store = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-")), "teams.db"));
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    const fetched: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
        fetched.push(String(input));
        return new Response(new Uint8Array([120]), { status: 200 });
    }) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    const link = "https://contoso-my.sharepoint.com/personal/an/Documents/Microsoft Teams Chat Files/report.pptx";
    const activity: Activity = {
        type: "message",
        id: "f1",
        timestamp: "2026-12-04T10:00:00Z",
        text: "báo cáo đây",
        from: { id: "u1", name: "An" },
        conversation: { id: "a:1on1", conversationType: "personal", tenantId: "tenant" },
        attachments: [
            {
                contentType: "application/vnd.microsoft.teams.file.download.info",
                contentUrl: link,
                name: "report.pptx",
                content: { downloadUrl: "https://contoso-my.sharepoint.com/download.aspx?tempauth=x", fileType: "pptx" },
            },
        ],
    };
    try {
        const { files } = await recordIncoming(credentials, activity);
        assert.equal(files.length, 1);
        assert.equal(files[0].name, "report.pptx");
        assert.equal(files[0].url, link);
        assert.equal(files[0].path, undefined, "no local copy");
        assert.deepEqual(fetched, [], "no download request");
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("a settled conversation key filters to that chat only, not to a chat named like it", () => {
    const store = tempStore();
    const keyed: ConversationInfo = { key: "sales", kind: "groupChat", name: "Nhóm sales", chatId: "sales" };
    const named: ConversationInfo = { key: "19:xyz@thread.v2", kind: "groupChat", name: "Nhóm Sales miền Bắc", chatId: "19:xyz@thread.v2" };
    const a = store.addMessage({ conversation: keyed, activityId: "1", senderName: "A", text: "báo cáo tuần", createdAt: "2026-12-03T10:00:00Z" });
    const b = store.addMessage({ conversation: named, activityId: "2", senderName: "B", text: "báo cáo tháng", createdAt: "2026-12-03T10:01:00Z" });

    assert.deepEqual([...new Set(store.keywordSearch("bao cao", { conversation: "sales" }, 10).flat())], [a]);
    assert.deepEqual(store.latest({ conversation: "sales" }, 10).map((m) => m.id), [a]);
    assert.deepEqual([...new Set(store.keywordSearch("bao cao", { conversation: "miền Bắc" }, 10).flat())], [b], "a name that is not a key still matches by name");
});

test("conversation state survives and the legacy JSON is imported once", () => {
    const store = tempStore();
    store.updateState("k1", (s) => ({ ...s, sessionId: "s1", agent: "agent|main" }));
    assert.equal(store.getState("k1").sessionId, "s1");
    const legacy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "legacy-")), "conversations.json");
    fs.writeFileSync(legacy, JSON.stringify({ "a:1": { sessionId: "x", buffer: [{ from: "A", text: "t", at: "" }] }, selftest: {} }));
    assert.equal(store.importLegacy(legacy), 1);
    assert.equal(store.getState("a:1").sessionId, "x");
    assert.equal((store.getState("a:1") as Record<string, unknown>).buffer, undefined);
    assert.ok(fs.existsSync(`${legacy}.migrated`));
});

test("chunks group messages per conversation and wait for a settled tail", () => {
    const store = tempStore();
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    for (let i = 0; i < 5; i++) {
        store.addMessage({ conversation: group, senderName: "A", text: `tin ${i}`, createdAt: new Date(t0 + i * 1000).toISOString() });
    }
    assert.equal(store.buildChunks(3, 2000, 600_000, t0 + 10_000).length, 1, "full chunk now, tail waits");
    const later = store.buildChunks(3, 2000, 600_000, t0 + 3_600_000);
    assert.equal(later.length, 1);
    assert.equal(later[0].messageIds.length, 2);
});

test("vector search finds the closest chunk and respects filters", () => {
    const store = tempStore();
    const old = Date.parse("2026-01-01T00:00:00Z");
    store.addMessage({ conversation: group, senderName: "A", text: "giá", createdAt: new Date(old).toISOString() });
    const b = store.addMessage({ conversation: thread, senderName: "B", text: "deploy", createdAt: new Date(old).toISOString() });
    const chunks = store.buildChunks(10, 2000, 0, Date.now());
    assert.equal(chunks.length, 2);
    store.setEmbedding(chunks.find((c) => c.conversationKey === group.key)!.id, [1, 0, 0], "m");
    store.setEmbedding(chunks.find((c) => c.conversationKey === thread.key)!.id, [0, 1, 0], "m");
    assert.deepEqual(store.vectorSearch([0.1, 0.9, 0], "m", {}, 1), [[b]]);
    assert.deepEqual(store.vectorSearch([0.1, 0.9, 0], "m", { conversation: "Nhóm dự án" }, 5).flat().includes(b), false);
    assert.deepEqual(store.vectorSearch([0.1, 0.9, 0], "other-model", {}, 5), []);
});

test("purge removes old messages, their chunks and file copies", () => {
    const store = tempStore();
    const now = Date.parse("2026-12-04T00:00:00Z");
    const old = store.addMessage({ conversation: group, senderName: "A", text: "cũ", createdAt: "2026-01-01T00:00:00Z" });
    store.addFile({ messageId: old, name: "x.pdf", path: "/tmp/x.pdf" });
    store.addMessage({ conversation: group, senderName: "A", text: "mới", createdAt: "2026-12-03T00:00:00Z" });
    store.buildChunks(10, 2000, 0, now);
    const result = store.purge(30, 0, now);
    assert.equal(result.messages, 1);
    assert.deepEqual(result.files, ["/tmp/x.pdf"]);
    assert.equal(store.countMessages(), 1);
    assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM chunks").get() as { n: number }).n, 0);
});

test("fuseRankings favours ids found in several lists", () => {
    assert.deepEqual(fuseRankings([[[1], [2], [3]], [[3], [4]]]).slice(0, 2), [3, 1]);
});

test("messageLink builds chat and channel links", () => {
    assert.equal(messageLink(group, "123"), "https://teams.microsoft.com/l/message/19%3Aabc%40thread.v2/123");
    assert.equal(
        messageLink(thread, "1700000000002"),
        "https://teams.microsoft.com/l/message/19%3Achan%40thread.tacv2/1700000000002?groupId=team-guid&parentMessageId=1700000000001",
    );
    assert.equal(messageLink(group, undefined), undefined);
});

test("times share one format, and browsing follows send time, not archive order", () => {
    const store = tempStore();
    const at = (n: number) => `2026-12-03T10:0${n}:00.1234567Z`;
    const id3 = store.addMessage({ conversation: group, activityId: "3", senderName: "A", text: "ba", createdAt: at(3) });
    store.addMessage({ conversation: group, activityId: "bot", senderName: "Bot", fromBot: true, text: "trả lời", createdAt: at(4) });
    // Read later from Graph: older messages archived after newer ones.
    const id1 = store.addMessage({ conversation: group, activityId: "1", senderName: "B", text: "một", createdAt: "2026-12-03T10:01:00Z" });
    store.addMessage({ conversation: group, activityId: "2", senderName: "C", text: "hai", createdAt: "2026-12-03T10:02:00.5Z" });

    assert.equal(store.getMessages([id3])[0].createdAt, "2026-12-03T10:03:00.123Z");
    assert.deepEqual(store.latest({ conversation: group.key }, 10).map((m) => m.text), ["một", "hai", "ba", "trả lời"]);
    assert.deepEqual(store.around(id1, 2, 1).map((m) => m.text), ["một", "hai"]);
    assert.deepEqual(store.around(id3, 1, 0).map((m) => m.text), ["hai", "ba"]);
    assert.equal(store.newestFromPeopleAt(group.key), "2026-12-03T10:03:00.123Z");
    assert.equal(store.oldestAt(group.key), "2026-12-03T10:01:00.000Z");
});

test("times stored by 1.1 are brought to one format when the archive opens", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-store-"));
    const file = path.join(dir, "teams.db");
    const first = new Store(file);
    const id = first.addMessage({ conversation: group, activityId: "1", senderName: "A", text: "x" });
    first.db.prepare("UPDATE messages SET created_at = ? WHERE id = ?").run("2026-12-03T18:41:37.9462993Z", id);
    first.close();
    const reopened = new Store(file);
    assert.equal(reopened.getMessages([id])[0].createdAt, "2026-12-03T18:41:37.946Z");
});

test("fillChatGap fills in the card and file Teams left out of the @mention it delivered", async () => {
    const store = tempStore();
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const realFetch = globalThis.fetch;
    const card = { type: "AdaptiveCard", body: [{ type: "TextBlock", text: "Hợp đồng HD-8841" }, { type: "FactSet", facts: [{ title: "Đối tác", value: "Viettel" }] }] };
    const graphCopy = {
        id: "m3",
        messageType: "message",
        createdDateTime: "2026-12-03T10:02:00Z",
        from: { user: { id: "u1", displayName: "Dana" } },
        body: { contentType: "html", content: '<at id="0">Bot</at> xem card <attachment id="c1"></attachment>' },
        mentions: [{ id: 0, mentionText: "Bot", mentioned: { application: { id: "bot-app", displayName: "Bot" } } }],
        attachments: [
            { id: "c1", contentType: "application/vnd.microsoft.card.adaptive", content: JSON.stringify(card) },
            { id: "f1", contentType: "reference", contentUrl: "https://contoso.sharepoint.com/Documents/hd.pdf", name: "hd.pdf" },
        ],
    };
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("login.microsoftonline.com")) {
            return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: [graphCopy] }), { status: 200 });
    }) as typeof fetch;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    // What Teams pushed: the text, and an empty placeholder where the card was; no file.
    const activity: Activity = {
        type: "message",
        id: "m3",
        timestamp: "2026-12-03T10:02:00Z",
        text: "<at>Bot</at> xem card",
        from: { id: "u1", name: "Dana" },
        recipient: { id: "bot-app", name: "Bot" },
        conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
        attachments: [{ contentType: "text/html", content: '<at>Bot</at> xem card <span itemtype="http://schema.skype.com/InputExtension"></span>' }],
    };
    try {
        const { id } = await recordIncoming(credentials, activity);
        const gap = await fillChatGap(credentials, activity, 50);
        assert.equal(gap.added, 0, "the @mention itself is not counted as a missed message");
        assert.match(gap.completed?.text ?? "", /^xem card\n\[Card: Hợp đồng HD-8841\nĐối tác: Viettel\]$/);
        assert.deepEqual(gap.completed?.files.map((f) => [f.name, f.url, f.path]), [["hd.pdf", "https://contoso.sharepoint.com/Documents/hd.pdf", undefined]]);
        const stored = store.getMessages([id])[0];
        assert.equal(stored.text, gap.completed?.text, "the archive keeps the card text, so search finds it");
        assert.equal(stored.editedAt, undefined, "filling in what Teams left out is not an edit");
        assert.deepEqual(stored.files?.map((f) => f.name), ["hd.pdf"]);
        // A second read of the same message adds nothing new.
        assert.equal((await fillChatGap(credentials, activity, 50)).completed, undefined);
    } finally {
        globalThis.fetch = realFetch;
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});

test("a reply that quotes an archived message carries the whole message and its files", async () => {
    const store = tempStore();
    const globals = globalThis as Record<string, unknown>;
    const previousStore = globals.__enconvo_teams_bot_store_v8__;
    globals.__enconvo_teams_bot_store_v8__ = store;
    const credentials = { appId: "bot-app", appPassword: "secret", tenantId: "tenant" };
    const base = {
        type: "message",
        from: { id: "u1", name: "Dana" },
        recipient: { id: "bot-app", name: "Bot" },
        conversation: { id: group.key, conversationType: "groupChat", tenantId: "tenant" },
    };
    const long = `Hợp đồng HD-8841 với Viettel: ${"điều khoản ".repeat(10)}hết.`;
    try {
        await recordIncoming(credentials, {
            ...base,
            id: "m1",
            timestamp: "2026-12-07T09:00:00Z",
            text: long,
            attachments: [{ contentType: "reference", contentUrl: "https://contoso.sharepoint.com/Documents/hd.pdf", name: "hd.pdf" }],
        } as Activity);
        const quote = (id: string, preview: string) => ({
            contentType: "messageReference",
            content: JSON.stringify({ messageId: id, messagePreview: preview, messageSender: { user: { displayName: "Dana" } } }),
        });
        const reply = await recordIncoming(credentials, {
            ...base,
            id: "m2",
            timestamp: "2026-12-07T09:05:00Z",
            text: '<attachment id="m1"></attachment><p>đọc file này</p>',
            attachments: [quote("m1", "Hợp đồng HD-8841…")],
        } as Activity);
        const stored = store.getMessages([reply.id])[0];
        assert.equal(
            stored.text,
            `[Replying to Dana: ${long}]\n[files of the quoted message: hd.pdf (https://contoso.sharepoint.com/Documents/hd.pdf)]\nđọc file này`,
        );
        assert.deepEqual(reply.quotedFiles?.map((f) => f.name), ["hd.pdf"]);
        // A quote of a message the archive does not hold keeps Teams' preview.
        const unknown = await recordIncoming(credentials, {
            ...base,
            id: "m3",
            timestamp: "2026-12-07T09:06:00Z",
            text: "<p>còn cái này?</p>",
            attachments: [quote("m0", "tin cũ")],
        } as Activity);
        assert.equal(store.getMessages([unknown.id])[0].text, "[Replying to Dana: tin cũ]\ncòn cái này?");
        assert.deepEqual(unknown.quotedFiles, []);
    } finally {
        if (previousStore === undefined) delete globals.__enconvo_teams_bot_store_v8__;
        else globals.__enconvo_teams_bot_store_v8__ = previousStore;
        store.close();
    }
});
