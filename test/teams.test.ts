import assert from "node:assert/strict";
import { test } from "node:test";
import {
    type Activity,
    cleanText,
    composePrompt,
    conversationKey,
    conversationKind,
    mentionsBot,
    parseCommand,
    pickAgent,
    splitMessage,
    threadRootId,
    trimBuffer,
} from "../src/lib/teams.js";

const bot = { id: "28:app-id", name: "Kim" };

test("conversationKind reads conversationType, falls back to channelData.team", () => {
    assert.equal(conversationKind({ conversation: { conversationType: "personal" } }), "personal");
    assert.equal(conversationKind({ conversation: { conversationType: "groupChat" } }), "groupChat");
    assert.equal(conversationKind({ conversation: { conversationType: "channel" } }), "channel");
    assert.equal(conversationKind({ conversation: {}, channelData: { team: { id: "t" } } }), "channel");
    assert.equal(conversationKind({}), "personal");
});

test("channel threads get their own key; the thread root is readable", () => {
    const a: Activity = { conversation: { id: "19:abc@thread.tacv2;messageid=111" } };
    const b: Activity = { conversation: { id: "19:abc@thread.tacv2;messageid=222" } };
    assert.notEqual(conversationKey(a), conversationKey(b));
    assert.equal(threadRootId(conversationKey(a)), "111");
    assert.equal(threadRootId("a:personal-chat"), undefined);
});

test("mentionsBot only counts a mention of the bot itself", () => {
    const base: Activity = { recipient: bot };
    assert.equal(mentionsBot({ ...base, entities: [{ type: "mention", mentioned: { id: "29:someone" } }] }), false);
    assert.equal(mentionsBot({ ...base, entities: [{ type: "mention", mentioned: { id: bot.id } }] }), true);
    assert.equal(mentionsBot({ ...base }), false);
});

test("cleanText drops the bot mention and keeps other mentions", () => {
    const activity: Activity = {
        recipient: bot,
        text: "<at>Kim</at> hỏi giúp <at>Lan</at> về báo cáo",
        entities: [
            { type: "mention", mentioned: { id: bot.id, name: "Kim" }, text: "<at>Kim</at>" },
            { type: "mention", mentioned: { id: "29:lan", name: "Lan Nguyen" }, text: "<at>Lan</at>" },
        ],
    };
    assert.equal(cleanText(activity), "hỏi giúp @Lan Nguyen về báo cáo");
});

test("cleanText turns HTML and quoted replies into plain text", () => {
    const activity: Activity = {
        recipient: bot,
        text: '<blockquote itemtype="http://schema.skype.com/Reply"><strong>An</strong><p>Deadline là thứ 6 &amp; cần duyệt</p></blockquote><p>Tóm tắt giúp</p><p>dòng 2&nbsp;</p>',
    };
    assert.equal(cleanText(activity), "> An Deadline là thứ 6 & cần duyệt\nTóm tắt giúp\ndòng 2");
});

test("parseCommand knows the bot commands", () => {
    assert.deepEqual(parseCommand("/new"), { name: "new" });
    assert.deepEqual(parseCommand("/reset"), { name: "new" });
    assert.deepEqual(parseCommand(" /Agents "), { name: "agents" });
    assert.deepEqual(parseCommand("/agent 2"), { name: "agent", arg: "2" });
    assert.deepEqual(parseCommand("/agent"), { name: "agents" });
    assert.deepEqual(parseCommand("/help"), { name: "help" });
    assert.equal(parseCommand("/unknown"), undefined);
    assert.equal(parseCommand("hello /new"), undefined);
});

test("pickAgent matches number, key, short name and title", () => {
    const options = [
        { title: "Trợ Lý Kim", value: "agent|main" },
        { title: "Claude Code", value: "agent|claude_code" },
    ];
    assert.equal(pickAgent(options, "2")?.value, "agent|claude_code");
    assert.equal(pickAgent(options, "agent|main")?.value, "agent|main");
    assert.equal(pickAgent(options, "claude_code")?.value, "agent|claude_code");
    assert.equal(pickAgent(options, "kim")?.value, "agent|main");
    assert.equal(pickAgent(options, "3"), undefined);
    assert.equal(pickAgent(options, "nobody"), undefined);
});

test("trimBuffer keeps the newest messages within both limits", () => {
    const messages = Array.from({ length: 10 }, (_, i) => ({ from: "A", text: `m${i}`, at: "" }));
    assert.deepEqual(trimBuffer(messages, 3, 10_000).map((m) => m.text), ["m7", "m8", "m9"]);
    assert.deepEqual(trimBuffer(messages, 10, 16).map((m) => m.text), ["m8", "m9"]);
});

test("composePrompt names senders outside 1:1 chats and puts context first", () => {
    assert.equal(composePrompt("personal", "An", "xin chào", []), "xin chào");
    assert.equal(composePrompt("groupChat", "An", "xin chào", []), "An: xin chào");
    const prompt = composePrompt("channel", "An", "tóm tắt", [{ from: "Bình", text: "số liệu Q3", at: "" }]);
    assert.equal(
        prompt,
        "[Earlier messages in this conversation, not addressed to you]\nBình: số liệu Q3\n\n[Message to you]\nAn: tóm tắt",
    );
});

test("splitMessage cuts long replies at line breaks", () => {
    const text = `${"a".repeat(60)}\n${"b".repeat(60)}`;
    assert.deepEqual(splitMessage(text, 100), ["a".repeat(60), "b".repeat(60)]);
    assert.deepEqual(splitMessage("short", 100), ["short"]);
});
