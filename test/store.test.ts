import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { type ConversationInfo, fuseRankings, messageLink, normalize, Store } from "../src/lib/store.ts";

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

test("normalize strips Vietnamese accents and maps đ to d", () => {
    assert.equal(normalize("Đơn nghỉ phép ĐÃ duyệt"), "don nghi phep da duyet");
});

test("keyword search matches without accents, đ as d, and word parts", () => {
    const store = tempStore();
    const a = store.addMessage({ conversation: group, activityId: "1", senderName: "Thoan", text: "Đơn nghỉ phép của em đã duyệt chưa?" });
    const b = store.addMessage({ conversation: group, activityId: "2", senderName: "Tuấn", text: "Mai họp lúc 9h về dự án Laavo" });
    const hits = (q: string) => [...new Set(store.keywordSearch(q, {}, 10).flat())];
    assert.deepEqual(hits("don nghi"), [a]);
    assert.deepEqual(hits("họp dự án"), [b]);
    assert.deepEqual(hits("laav"), [b]);
    assert.deepEqual(hits("thoan"), [a], "sender names are searchable");
    assert.deepEqual(hits("không có gì"), []);
});

test("filters by conversation name, sender and date", () => {
    const store = tempStore();
    store.addMessage({ conversation: group, activityId: "1", senderName: "Thoan", text: "báo cáo tuần", createdAt: "2026-11-01T00:00:00Z" });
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
