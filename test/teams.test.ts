import assert from "node:assert/strict";
import { test } from "node:test";
import {
    type Activity,
    cleanText,
    composePrompt,
    conversationKey,
    conversationKind,
    graphMessageToActivity,
    mentionsBot,
    parseCommand,
    pickAgent,
    splitMessage,
    threadRootId,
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

test("composePrompt names senders outside 1:1 chats and puts context first", () => {
    assert.equal(composePrompt("personal", "An", "xin chào", []), "xin chào");
    assert.equal(composePrompt("groupChat", "An", "xin chào", []), "An: xin chào");
    const prompt = composePrompt("channel", "An", "tóm tắt", [{ from: "Bình", text: "số liệu Q3", files: ["q3.xlsx"] }]);
    assert.equal(
        prompt,
        "[Earlier messages in this conversation, not addressed to you]\nBình: số liệu Q3 [files: q3.xlsx]\n\n[Message to you]\nAn: tóm tắt",
    );
});

test("splitMessage cuts long replies at line breaks", () => {
    const text = `${"a".repeat(60)}\n${"b".repeat(60)}`;
    assert.deepEqual(splitMessage(text, 100), ["a".repeat(60), "b".repeat(60)]);
    assert.deepEqual(splitMessage("short", 100), ["short"]);
});

test("graphMessageToActivity reads a Graph chat message like a Teams activity", () => {
    const bot = { appId: "app-1", name: "Conan Bot" };
    const chat = { id: "19:abc@thread.v2", tenantId: "t" };
    const activity = graphMessageToActivity(
        {
            id: "1796323901179",
            messageType: "message",
            createdDateTime: "2026-12-03T18:51:41.179Z",
            from: { user: { id: "u-1", displayName: "Tuấn" } },
            body: { contentType: "html", content: '<p><at id="0">Conan Bot</at>&nbsp;hỏi <at id="1">Lan</at> nhé</p>' },
            mentions: [
                { mentionText: "Conan Bot", mentioned: { application: { id: "app-1", displayName: "Conan Bot" } } },
                { mentionText: "Lan", mentioned: { user: { id: "u-2", displayName: "Lan" } } },
            ],
            attachments: [
                { contentType: "reference", contentUrl: "https://sp/x.docx", name: "x.docx" },
                { contentType: "messageReference", contentUrl: null },
            ],
        },
        chat,
        bot,
    )!;
    assert.equal(cleanText(activity), "hỏi @Lan nhé");
    assert.equal(mentionsBot(activity), true);
    assert.equal(conversationKind(activity), "groupChat");
    assert.equal(conversationKey(activity), chat.id);
    assert.equal(activity.from?.name, "Tuấn");
    assert.deepEqual(activity.attachments?.map((a) => a.name), ["x.docx"]);

    const plain = graphMessageToActivity(
        { id: "2", createdDateTime: "2026-12-03T18:00:00Z", from: { user: { id: "u" } }, body: { contentType: "text", content: "a <b> c" } },
        chat,
        bot,
    )!;
    assert.equal(cleanText(plain), "a <b> c");

    const skipped = [
        { id: "3", messageType: "systemEventMessage", createdDateTime: "2026-12-03T18:00:00Z" },
        { id: "4", createdDateTime: "2026-12-03T18:00:00Z", deletedDateTime: "2026-12-03T18:01:00Z" },
        { id: "5", createdDateTime: "2026-12-03T18:00:00Z", from: { application: { id: "app-1" } } },
    ];
    for (const message of skipped) assert.equal(graphMessageToActivity(message, chat, bot), undefined);
});
