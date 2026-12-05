import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
    type BackfillDeps,
    backfillGroupChats,
    continueGapFill,
    fillGapsTick,
    gapCursorAfter,
    GAP_START,
    mergeGapCursor,
    resumeGapReads,
    WAKE_GAP_MS,
} from "../src/lib/backfill.ts";
import { type ConversationInfo, isoTime, Store } from "../src/lib/store.ts";
import { graphMessageToActivity, type GraphChatMessage, mentionsBot } from "../src/lib/teams.ts";

const APP_ID = "bot-app";
const TENANT = "tenant";
const credentials = { appId: APP_ID, appPassword: "secret", tenantId: TENANT };
const GROUP = "19:abc@thread.v2";

function tempStore(): Store {
    return new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-backfill-")), "teams.db"));
}

function groupChat(key: string): ConversationInfo {
    return { key, kind: "groupChat", name: `Group ${key}`, chatId: key };
}

/** One message as Microsoft Graph returns it, `n` minutes after 2026-12-01T00:00:00Z. */
function sample(n: number, options: { mention?: boolean } = {}): GraphChatMessage {
    const at = new Date(Date.parse("2026-12-01T00:00:00Z") + n * 60_000).toISOString();
    return {
        id: `m${n}`,
        messageType: "message",
        createdDateTime: at,
        from: { user: { id: "u1", displayName: "Dana" } },
        body: { contentType: "html", content: `<p>tin ${n}${options.mention ? '<at id="0">Bot</at>' : ""}</p>` },
        mentions: options.mention ? [{ mentionText: "Bot", mentioned: { user: { id: APP_ID, displayName: "Bot" } } }] : [],
    };
}

/** A Teams stand-in: one chat's messages, newest first, `pageSize` a page, with a next link. A `fail` page is refused with `failStatus` (403 unless given). */
function fakeGraph(
    chats: Map<string, GraphChatMessage[]>,
    options: { pageSize?: number; fail?: (page: number, chatId: string) => boolean; failStatus?: number } = {},
): { fetch: typeof fetch; calls: string[] } {
    const pageSize = options.pageSize ?? 1000;
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
        const raw = String(input instanceof Request ? input.url : input);
        if (raw.includes("login.microsoftonline.com")) {
            return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
        }
        const url = new URL(raw);
        const chatId = decodeURIComponent(/\/chats\/([^/]+)\/messages/.exec(url.pathname)?.[1] ?? "");
        const page = Number(url.searchParams.get("page") ?? "1");
        calls.push(`${chatId}#${page}`);
        if (options.fail?.(page, chatId)) return new Response(JSON.stringify({ error: { code: "Refused" } }), { status: options.failStatus ?? 403 });
        const filter = url.searchParams.get("$filter");
        let list = [...(chats.get(chatId) ?? [])].sort((a, b) => Date.parse(b.createdDateTime) - Date.parse(a.createdDateTime));
        if (filter?.includes(" lt ")) {
            const at = Date.parse(filter.split(" lt ")[1]);
            list = list.filter((m) => Date.parse(m.createdDateTime) < at);
        }
        const value = list.slice((page - 1) * pageSize, page * pageSize);
        const body: Record<string, unknown> = { value };
        if (page * pageSize < list.length) body["@odata.nextLink"] = `${raw.split("?")[0]}?${url.searchParams.toString()}&page=${page + 1}`;
        return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    return { fetch, calls };
}

/** What archive.ts's recordIncoming does with the messages of a read, without files or channel names. */
function archiver(store: Store): (key: string, messages: GraphChatMessage[]) => Promise<{ added: number; mentions: number }> {
    return async (key, messages) => {
        const info = store.getConversationInfo(key);
        if (!info) return { added: 0, mentions: 0 };
        let added = 0;
        let mentions = 0;
        for (const message of [...messages].sort((a, b) => Date.parse(a.createdDateTime) - Date.parse(b.createdDateTime))) {
            if (store.findByActivity(message.id, key)) continue;
            const activity = graphMessageToActivity(message, { id: info.chatId ?? key, tenantId: TENANT }, { appId: APP_ID });
            if (!activity) continue;
            const mentionsTheBot = mentionsBot(activity);
            store.addMessage({
                conversation: info,
                activityId: message.id,
                senderId: activity.from?.id,
                senderName: activity.from?.name ?? "Teams user",
                mentionsBot: mentionsTheBot,
                text: (activity.text ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
                createdAt: message.createdDateTime,
            });
            added++;
            if (mentionsTheBot) mentions++;
        }
        return { added, mentions };
    };
}

function depsFor(store: Store, options: { limit?: number; enabled?: boolean; sleep?: (ms: number) => Promise<void> } = {}): BackfillDeps {
    return {
        store,
        credentials,
        enabled: options.enabled !== false,
        limit: options.limit ?? 50,
        archive: archiver(store),
        sleep: options.sleep ?? (async () => {}),
    };
}

/** Installs the fake Teams for one test and takes it out again. */
async function withGraph<T>(graph: { fetch: typeof fetch }, work: () => Promise<T>): Promise<T> {
    const realFetch = globalThis.fetch;
    globalThis.fetch = graph.fetch;
    try {
        return await work();
    } finally {
        globalThis.fetch = realFetch;
    }
}

const T0 = Date.parse("2026-12-02T00:00:00Z");

test("a gap of 120 messages with a limit of 50 is filled in three passes, without a duplicate", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const messages = Array.from({ length: 120 }, (_, i) => sample(i + 1));
    const graph = fakeGraph(new Map([[GROUP, messages]]));

    await withGraph(graph, async () => {
        const deps = depsFor(store);
        const first = await fillGapsTick(deps, undefined, T0);
        assert.equal(first.mode, "startup", "the first pass fills what was missed before the bot started");
        assert.equal(first.added, 50);
        assert.equal(store.countMessages(GROUP), 50);
        assert.ok(store.getState(GROUP).gapResumeBefore, "where the next pass continues is kept");

        const second = await fillGapsTick(deps, T0, T0 + 60_000);
        assert.equal(second.mode, "continue");
        assert.equal(second.added, 50);
        assert.equal(store.countMessages(GROUP), 100);

        const third = await fillGapsTick(deps, T0 + 60_000, T0 + 120_000);
        assert.equal(third.mode, "continue");
        assert.equal(third.added, 20);
        assert.equal(third.done, true, "the stretch below the last read is read too");
    });

    assert.equal(store.countMessages(GROUP), 120, "every missed message is archived, none of them twice");
    const state = store.getState(GROUP);
    assert.equal(state.gapResumeBefore, undefined, "the gap is finished, nothing left to continue");
    assert.equal(state.gapResumeTop, undefined);
    assert.equal(state.gapFilledUntil, isoTime(sample(120).createdDateTime), "the boundary is the newest message read");
    assert.deepEqual(
        store.latest({ conversation: GROUP }, 200).map((m) => m.activityId),
        messages.map((m) => m.id).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))),
        "all 120 messages, in send order, each once",
    );
    store.close();
});

test("a read that fails halfway continues from where it stopped on the next pass", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const messages = Array.from({ length: 120 }, (_, i) => sample(i + 1));
    let failSecondPage = true;
    const graph = fakeGraph(new Map([[GROUP, messages]]), { pageSize: 50, fail: (page) => page === 2 && failSecondPage });

    await withGraph(graph, async () => {
        const deps = depsFor(store);
        const first = await fillGapsTick(deps, undefined, T0);
        assert.equal(first.added, 50, "the page that could be read is kept");
        const afterFailure = store.getState(GROUP);
        assert.equal(afterFailure.gapResumeBefore, isoTime(sample(71).createdDateTime), "the read continues below the oldest message it got");

        failSecondPage = false;
        const second = await fillGapsTick(deps, T0, T0 + 60_000);
        assert.equal(second.added, 50);
        assert.equal(store.getState(GROUP).gapResumeBefore, isoTime(sample(21).createdDateTime), "it stops a page lower, not at the top again");

        const third = await fillGapsTick(deps, T0 + 60_000, T0 + 120_000);
        assert.equal(third.added, 20);
    });

    assert.equal(store.countMessages(GROUP), 120, "nothing is lost behind the failed page and nothing is stored twice");
    assert.equal(store.getState(GROUP).gapResumeBefore, undefined);
    store.close();
});

test("at startup every group chat is backfilled, and only group chats are read from Teams", async () => {
    const store = tempStore();
    const other = "19:def@thread.v2";
    const personal = "19:personal@thread.v2";
    const channelKey = "19:chan@thread.tacv2;messageid=1700000000001";
    store.saveConversationInfo(groupChat(GROUP));
    store.saveConversationInfo(groupChat(other));
    store.saveConversationInfo({ key: personal, kind: "personal", name: "1:1 · Dana", chatId: personal });
    store.saveConversationInfo({ key: channelKey, kind: "channel", name: "SOLUTION / general", chatId: "19:chan@thread.tacv2", teamGroupId: "team" });
    const graph = fakeGraph(
        new Map([
            [GROUP, [sample(1), sample(2, { mention: true })]],
            [other, [sample(3), sample(4, { mention: true }), sample(5)]],
            [personal, [sample(6)]],
            ["19:chan@thread.tacv2", [sample(7)]],
        ]),
    );

    const report = await withGraph(graph, () => backfillGroupChats(depsFor(store)));

    assert.equal(report.chats, 2, "both group chats are read");
    assert.equal(report.added, 5);
    assert.equal(report.missedMentions, 2, "the @mentions that arrived while the bot was off are counted");
    assert.equal(store.countMessages(GROUP), 2);
    assert.equal(store.countMessages(other), 3);
    assert.equal(store.countMessages(personal), 0, "1:1 chats cannot be read back with the bot's permission");
    assert.equal(store.countMessages(channelKey), 0, "channels are delivered by Teams, not read here");
    assert.deepEqual([...new Set(graph.calls.map((call) => call.split("#")[0]))].sort(), [GROUP, other].sort());
    store.close();
});

test("passes more than three minutes apart backfill, sixty seconds apart continue one gap", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const graph = fakeGraph(new Map([[GROUP, [sample(1), sample(2)]]]));

    await withGraph(graph, async () => {
        const deps = depsFor(store);
        assert.equal((await fillGapsTick(deps, undefined, T0)).mode, "startup");
        assert.equal((await fillGapsTick(deps, T0, T0 + 60_000)).mode, "continue", "a normal 60 second pass only continues");
        assert.equal((await fillGapsTick(deps, T0 + 60_000, T0 + 120_000)).mode, "continue");
        const woke = await fillGapsTick(deps, T0 + 120_000, T0 + 120_000 + WAKE_GAP_MS + 1);
        assert.equal(woke.mode, "wake", "a pass this much later means the machine was asleep");
        assert.equal(woke.chats, 1);
    });
    store.close();
});

test("with the auto-fetch switch off, Teams is never called", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const graph = fakeGraph(new Map([[GROUP, [sample(1)]]]));

    const report = await withGraph(graph, () => fillGapsTick(depsFor(store, { enabled: false }), undefined, T0));

    assert.equal(report.mode, "off");
    assert.deepEqual(graph.calls, [], "no request leaves the bot");
    assert.equal(store.countMessages(GROUP), 0);
    store.close();
});

test("messages read while the bot was off reach the next turn as context", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const messages = [sample(1), sample(2), sample(3)];
    const graph = fakeGraph(new Map([[GROUP, messages]]));

    await withGraph(graph, async () => {
        await fillGapsTick(depsFor(store), undefined, T0);
        // Teams delivers the @mention that starts the next turn; it is archived as handleMessage does.
        const mention = store.addMessage({
            conversation: groupChat(GROUP),
            activityId: "m9",
            senderName: "Dana",
            text: "@bot summarize please",
            mentionsBot: true,
            createdAt: isoTime(sample(9).createdDateTime),
        });
        const context = store.contextSince(GROUP, undefined, mention, 8000);
        assert.deepEqual(context.map((m) => m.text), ["tin 1", "tin 2", "tin 3"], "what was missed is the context of the next turn");
        assert.equal(context.skipped, 0);
    });
    store.close();
});

test("a gap read leaves a boundary, a place to continue and the top of the stretch", () => {
    const read = { messages: [{ createdDateTime: "2026-12-01T01:00:00Z" }, { createdDateTime: "2026-12-01T00:00:00Z" }], more: true, incomplete: false };
    assert.deepEqual(gapCursorAfter(read, {}, undefined), {
        gapFilledUntil: GAP_START,
        gapResumeBefore: "2026-12-01T00:00:00.000Z",
        gapResumeTop: "2026-12-01T01:00:00.000Z",
    });
    const continuing = gapCursorAfter(
        { messages: [{ createdDateTime: "2026-11-30T23:00:00Z" }], more: true, incomplete: false },
        { gapFilledUntil: GAP_START, gapResumeBefore: "2026-12-01T00:00:00.000Z", gapResumeTop: "2026-12-01T01:00:00.000Z" },
        undefined,
    );
    assert.deepEqual(continuing, {
        gapFilledUntil: GAP_START,
        gapResumeBefore: "2026-11-30T23:00:00.000Z",
        gapResumeTop: "2026-12-01T01:00:00.000Z",
    });
    assert.deepEqual(
        gapCursorAfter({ messages: [], more: false, incomplete: true }, { gapFilledUntil: GAP_START }, undefined),
        { gapFilledUntil: GAP_START, gapResumeBefore: undefined, gapResumeTop: undefined },
        "a page that could not be read leaves the stretch to be tried again",
    );
    assert.deepEqual(
        gapCursorAfter({ messages: [{ createdDateTime: "2026-11-30T23:00:00Z" }], more: false, incomplete: false }, continuing, "2026-12-01T01:00:00.000Z"),
        { gapFilledUntil: "2026-12-01T01:00:00.000Z", gapResumeBefore: undefined, gapResumeTop: undefined },
        "a complete read moves the boundary up to the top of the stretch",
    );
    assert.equal(
        gapCursorAfter(
            { messages: [{ createdDateTime: "2026-12-01T02:00:00Z" }], more: true, incomplete: false },
            { gapFilledUntil: GAP_START, gapResumeBefore: "2026-11-30T22:00:00.000Z", gapResumeTop: "2026-12-01T01:00:00.000Z" },
            undefined,
        ).gapResumeBefore,
        "2026-11-30T22:00:00.000Z",
        "an @mention that reads the newest page again does not move the continuation point back up",
    );
});

test("merging a read's cursor never moves a mark back and drops a stretch already read", () => {
    const readTop = "2026-12-03T10:35:00.000Z";
    assert.deepEqual(
        mergeGapCursor(
            { gapFilledUntil: readTop, gapResumeBefore: undefined, gapResumeTop: undefined },
            { gapFilledUntil: "2026-12-03T09:00:00.000Z", gapResumeBefore: "2026-12-03T09:46:00.000Z", gapResumeTop: readTop },
        ),
        { gapFilledUntil: readTop, gapResumeBefore: undefined, gapResumeTop: undefined },
        "the background pass finished the stretch while the @mention read was running: it stays finished",
    );
    assert.deepEqual(
        mergeGapCursor(
            { gapFilledUntil: "2026-12-03T09:00:00.000Z", gapResumeBefore: "2026-12-03T09:30:00.000Z", gapResumeTop: readTop },
            { gapFilledUntil: "2026-12-03T09:00:00.000Z", gapResumeBefore: "2026-12-03T09:46:00.000Z", gapResumeTop: readTop },
        ),
        { gapFilledUntil: "2026-12-03T09:00:00.000Z", gapResumeBefore: "2026-12-03T09:30:00.000Z", gapResumeTop: readTop },
        "the later read is the newest page; the stretch still resumes from where the background pass got to",
    );
    assert.deepEqual(
        mergeGapCursor(
            { gapFilledUntil: "2026-12-03T09:00:00.000Z", gapResumeBefore: undefined, gapResumeTop: undefined },
            { gapFilledUntil: "2026-12-03T09:00:00.000Z", gapResumeBefore: "2026-12-03T09:46:00.000Z", gapResumeTop: readTop },
        ),
        { gapFilledUntil: "2026-12-03T09:00:00.000Z", gapResumeBefore: "2026-12-03T09:46:00.000Z", gapResumeTop: readTop },
        "an unfinished stretch with something still below the boundary is kept",
    );
});

test("a chat whose reads keep failing is left alone for a while, so the others get read", async () => {
    const store = tempStore();
    const bad = "19:bad@thread.v2";
    store.saveConversationInfo(groupChat(GROUP));
    store.saveConversationInfo(groupChat(bad));
    // The broken chat holds the newest message, so it comes first in the queue.
    store.addMessage({
        conversation: groupChat(bad),
        activityId: "b9",
        senderName: "Dana",
        text: "old message",
        createdAt: isoTime(sample(100).createdDateTime),
    });
    store.updateState(bad, (state) => ({ ...state, gapResumeBefore: isoTime(sample(99).createdDateTime), gapFilledUntil: GAP_START }), "groupChat");
    const messages = Array.from({ length: 120 }, (_, i) => sample(i + 1));
    // 500, not 403: a refusal that may heal backs off; a 403 would mark the chat as not installed.
    const graph = fakeGraph(new Map([[GROUP, messages]]), { fail: (_page, chatId) => chatId === bad, failStatus: 500 });

    await withGraph(graph, async () => {
        const deps = depsFor(store);
        const asked = () => graph.calls.filter((call) => call.startsWith(bad)).length;
        await fillGapsTick(deps, undefined, T0);
        assert.equal(asked(), 1, "the broken chat was tried once");

        for (let pass = 1; pass <= 4; pass++) await fillGapsTick(deps, T0 + (pass - 1) * 60_000, T0 + pass * 60_000);

        assert.equal(asked(), 1, "the broken chat is not asked again on every pass");
        assert.ok(store.countMessages(GROUP) > 50, "the healthy chat's gap is read in the meantime");
    });
    store.close();
});

test("a background read never moves the boundary back below what was already read", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const messages = Array.from({ length: 120 }, (_, i) => sample(i + 1));
    const graph = fakeGraph(new Map([[GROUP, messages]]));

    await withGraph(graph, async () => {
        const deps = depsFor(store);
        const archive = deps.archive;
        // The @mention path moves the boundary up while this read is still running.
        deps.archive = async (key, read) => {
            store.updateState(key, (state) => ({ ...state, gapFilledUntil: "2026-12-02T05:00:00.000Z" }), "groupChat");
            return archive(key, read);
        };
        await fillGapsTick(deps, undefined, T0);
        assert.equal(store.getState(GROUP).gapFilledUntil, "2026-12-02T05:00:00.000Z");
    });
    store.close();
});

test("an @mention that arrives while a gap read waits for Graph is not counted as missed", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const graph = fakeGraph(new Map([[GROUP, [sample(1), sample(2)]]]));
    const deps = depsFor(store);
    const archive = deps.archive;
    deps.archive = async (key, messages) => {
        // Teams delivers an @mention while this read is waiting; handleMessage archives and answers it.
        store.addMessage({
            conversation: groupChat(key),
            activityId: "live",
            senderName: "Dana",
            text: "@bot answer please",
            mentionsBot: true,
            createdAt: isoTime(sample(50).createdDateTime),
        });
        return archive(key, messages);
    };

    const report = await withGraph(graph, () => backfillGroupChats(deps, T0));

    assert.equal(report.added, 2);
    assert.equal(report.missedMentions, 0, "the @mention that came in live was answered, not missed");
    store.close();
});

test("continueGapFill does nothing for a chat with no unfinished gap", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const graph = fakeGraph(new Map());
    const result = await withGraph(graph, () => continueGapFill(depsFor(store), GROUP));
    assert.deepEqual(result, { added: 0, missedMentions: 0, truncated: false, done: true });
    assert.deepEqual(graph.calls, []);
    store.close();
});

/** Collects what the worker logs, so a test can check the WARN lines. */
function logLines(deps: BackfillDeps): Array<{ level: string; message: string }> {
    const lines: Array<{ level: string; message: string }> = [];
    deps.log = (level, message) => void lines.push({ level, message });
    return lines;
}

const warnings = (lines: Array<{ level: string; message: string }>) => lines.filter((line) => line.level === "WARN").map((line) => line.message);

test("a failed background read logs the HTTP status Teams answered, and the chat backs off", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const graph = fakeGraph(new Map([[GROUP, [sample(1)]]]), { fail: () => true, failStatus: 500 });

    await withGraph(graph, async () => {
        const deps = depsFor(store);
        const lines = logLines(deps);
        await fillGapsTick(deps, undefined, T0);
        const warned = warnings(lines);
        assert.equal(warned.length, 1);
        assert.match(warned[0], /HTTP 500/);
        assert.match(warned[0], /trying it again in 5 min/, "the chat backs off as before");
    });
    assert.equal(store.getState(GROUP).gapReadRefused, undefined, "a 500 does not mean the app is gone");
    store.close();
});

for (const status of [403, 404]) {
    test(`a ${status} with nothing read marks the chat, and later passes leave it alone without a warning`, async () => {
        const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teams-bot-backfill-")), "teams.db");
        const store = new Store(dbFile);
        store.saveConversationInfo(groupChat(GROUP));
        // A stretch left unread, so the continue pass would pick the chat up if it were not marked.
        store.updateState(GROUP, (state) => ({ ...state, gapResumeBefore: isoTime(sample(5).createdDateTime), gapFilledUntil: GAP_START }), "groupChat");
        const graph = fakeGraph(new Map([[GROUP, [sample(1)]]]), { fail: () => true, failStatus: status });

        await withGraph(graph, async () => {
            const deps = depsFor(store);
            const lines = logLines(deps);
            await fillGapsTick(deps, undefined, T0);
            assert.equal(store.getState(GROUP).gapReadRefused, status, "the mark is kept in the conversation state");
            const warned = warnings(lines);
            assert.equal(warned.length, 1, "one warning");
            assert.match(warned[0], new RegExp(`HTTP ${status}`));
            assert.match(warned[0], /paused until the chat sends the bot something/);
            const asked = graph.calls.length;
            store.close();

            // A restart: a new Store on the same file, so only the persisted mark is left (the in-memory
            // backoff is per Store and starts empty); then a wake and a continue pass.
            const reopened = new Store(dbFile);
            try {
                const restarted = depsFor(reopened);
                const later = logLines(restarted);
                await fillGapsTick(restarted, undefined, T0 + 10 * 60 * 60_000);
                await fillGapsTick(restarted, T0, T0 + WAKE_GAP_MS + 60_000);
                await fillGapsTick(restarted, T0 + WAKE_GAP_MS + 60_000, T0 + WAKE_GAP_MS + 120_000);
                assert.equal(graph.calls.length, asked, "Teams is not asked about the marked chat again");
                assert.equal(warnings(later).length, 0, "no further warning");
            } finally {
                reopened.close();
            }
        });
    });
}

test("a marked chat that is heard from again is read on the next pass", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    let refuse = true;
    const graph = fakeGraph(new Map([[GROUP, [sample(1), sample(2)]]]), { fail: () => refuse, failStatus: 403 });

    await withGraph(graph, async () => {
        const deps = depsFor(store);
        await fillGapsTick(deps, undefined, T0);
        assert.equal(store.getState(GROUP).gapReadRefused, 403);

        refuse = false;
        assert.equal(resumeGapReads(store, GROUP), true, "an activity from the chat clears the mark");
        assert.equal(store.getState(GROUP).gapReadRefused, undefined);
        const report = await fillGapsTick(deps, undefined, T0 + 60 * 60_000);
        assert.equal(report.chats, 1, "the startup pass reads the chat from Teams again");
        assert.equal(store.countMessages(GROUP), 2);
    });
    store.close();
});

test("clearing the mark writes nothing for a chat that carries none", () => {
    const store = tempStore();
    assert.equal(resumeGapReads(store, "a:personal"), false);
    assert.equal(store.listConversations().length, 0, "no conversation row is created");
    store.saveConversationInfo(groupChat(GROUP));
    store.updateState(GROUP, (state) => ({ ...state, gapFilledUntil: GAP_START }), "groupChat");
    assert.equal(resumeGapReads(store, GROUP), false);
    assert.deepEqual(store.getState(GROUP), { gapFilledUntil: GAP_START });
    store.close();
});

test("a 403 after a page was read does not mark the chat: the read resumes below as before", async () => {
    const store = tempStore();
    store.saveConversationInfo(groupChat(GROUP));
    const messages = Array.from({ length: 120 }, (_, i) => sample(i + 1));
    const graph = fakeGraph(new Map([[GROUP, messages]]), { pageSize: 50, fail: (page) => page === 2, failStatus: 403 });

    await withGraph(graph, async () => {
        await fillGapsTick(depsFor(store), undefined, T0);
    });
    const state = store.getState(GROUP);
    assert.equal(state.gapReadRefused, undefined);
    assert.equal(state.gapResumeBefore, isoTime(sample(71).createdDateTime));
    store.close();
});
