import assert from "node:assert/strict";
import { test } from "node:test";
import { type ConversationChoice, describeLoad, moreInTeamsAfterLoad, NO_CONVERSATION, resolveConversationScope } from "../src/api/history.ts";

const chats: ConversationChoice[] = [
    { key: "19:abc@thread.v2", kind: "groupChat", name: "Nhóm dự án Laavo", chatId: "19:abc@thread.v2" },
    { key: "19:def@thread.v2", kind: "groupChat", name: "Nhóm dự án SEKISAN", chatId: "19:def@thread.v2" },
    { key: "a:1xyz", kind: "personal", name: "An" },
    {
        key: "19:chan@thread.tacv2;messageid=1700000000001",
        kind: "channel",
        name: "SOLUTION / sol-general",
        chatId: "19:chan@thread.tacv2",
    },
];

function refusal(conversation: string | undefined): string {
    const scope = resolveConversationScope(chats, conversation);
    assert.ok("refusal" in scope, `expected a refusal for ${JSON.stringify(conversation)}`);
    return scope.refusal;
}

function keyOf(conversation: string | undefined): string {
    const scope = resolveConversationScope(chats, conversation);
    assert.ok("key" in scope, `expected a key for ${JSON.stringify(conversation)}`);
    return scope.key;
}

test("a search without a conversation is refused, with or without a query", () => {
    // The route resolves the scope before it reads `query`, so a query changes nothing here.
    assert.equal(refusal(undefined), NO_CONVERSATION);
    assert.equal(refusal(""), NO_CONVERSATION);
    assert.equal(refusal("   "), NO_CONVERSATION);
    assert.match(NO_CONVERSATION, /conversation/);
});

test("the note for a missing conversation says how to call the route", () => {
    const note = refusal(undefined);
    assert.match(note, /teams_bot\/conversations/);
    assert.match(note, /instructions/);
    assert.match(note, /^Nothing was searched/);
});

test("a conversation key or chat id names exactly one chat", () => {
    assert.equal(keyOf("19:abc@thread.v2"), "19:abc@thread.v2");
    assert.equal(keyOf("a:1xyz"), "a:1xyz");
    assert.equal(keyOf("19:chan@thread.tacv2"), "19:chan@thread.tacv2;messageid=1700000000001", "a channel thread answers its chat id");
});

test("part of a name, in any case, names one chat", () => {
    assert.equal(keyOf("laavo"), "19:abc@thread.v2");
    assert.equal(keyOf("SOL-GENERAL"), "19:chan@thread.tacv2;messageid=1700000000001");
});

test("a name that matches several chats is refused and lists their keys", () => {
    const note = refusal("Nhóm dự án");
    assert.match(note, /matches 2 conversations/);
    assert.match(note, /19:abc@thread\.v2/);
    assert.match(note, /19:def@thread\.v2/);
    assert.match(note, /one of those keys/);
});

test("an exact key wins over other chats whose name contains it", () => {
    const conversations: ConversationChoice[] = [
        { key: "sales", kind: "groupChat", name: "Nhóm Sales" },
        { key: "19:sales@thread.v2", kind: "groupChat", name: "Nhóm Sales miền Bắc" },
    ];
    assert.equal(resolveConversationScope(conversations, "sales").key, "sales");
});

test("a conversation that matches nothing is refused", () => {
    const note = refusal("nhóm không tồn tại");
    assert.match(note, /^Nothing was searched: no archived conversation matches/);
    assert.match(note, /teams_bot\/conversations/);
});

test("the refusal carries no key", () => {
    const scope = resolveConversationScope(chats, undefined);
    assert.deepEqual(Object.keys(scope), ["refusal"]);
});

test("a load from Teams that failed partway is never reported as nothing left", () => {
    const refused = describeLoad({ added: 0, more: false, incomplete: true });
    assert.match(refused, /failed or Teams refused/);
    assert.match(refused, /call again/);
    assert.doesNotMatch(refused, /none older are left/);

    const partway = describeLoad({ added: 3, more: false, incomplete: true });
    assert.match(partway, /Loaded 3 older messages/);
    assert.match(partway, /may still be there/);
    assert.doesNotMatch(partway, /none older are left/);
});

test("a complete load says whether Teams has more", () => {
    assert.equal(describeLoad({ added: 4, more: true, incomplete: false }), "Loaded 4 older messages from Teams; Teams has more.");
    assert.equal(describeLoad({ added: 0, more: false, incomplete: false }), "Loaded 0 older messages from Teams; none older are left.");
});

test("a load that failed partway answers more_in_teams true, as its note says to call again", () => {
    // The agent reads the note and the flag together: a note saying "call again" beside
    // more_in_teams: false is the contradiction this guards against.
    assert.equal(moreInTeamsAfterLoad({ more: false, incomplete: true }), true);
    assert.equal(moreInTeamsAfterLoad({ more: true, incomplete: false }), true);
    assert.equal(moreInTeamsAfterLoad({ more: false, incomplete: false }), false);
    const refused = { more: false, incomplete: true };
    assert.match(describeLoad({ added: 0, ...refused }), /call again/);
    assert.equal(moreInTeamsAfterLoad(refused), true);
    assert.doesNotMatch(describeLoad({ added: 0, more: false, incomplete: false }), /call again/);
});
