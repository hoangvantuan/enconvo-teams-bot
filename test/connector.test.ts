import assert from "node:assert/strict";
import { test } from "node:test";
import { createChannelThread, MAX_RETRY_WAIT_MS, mayDownload, needsBotToken, PAGE_DELAY_MS, readChatMessages, readThreadMessages, sendCard, sendText, updateCard } from "../src/lib/connector.ts";

const credentials = { appId: "app", appPassword: "secret", tenantId: "tenant" };
const message = (minute: number) => ({ id: String(minute), createdDateTime: `2026-12-03T10:${String(minute).padStart(2, "0")}:00.5Z` });

/** Serves a token, then pages of newest-first messages; records the Graph URLs asked for. */
function fakeGraph(pages: Array<ReturnType<typeof message>[]>): string[] {
    const urls: string[] = [];
    globalThis.fetch = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes("login.microsoftonline.com")) return Response.json({ access_token: "t", expires_in: 3600 });
        urls.push(url);
        const page = Number(new URL(url).searchParams.get("page") ?? 0);
        const next = page + 1 < pages.length ? `https://graph.microsoft.com/v1.0/chats/c/messages?page=${page + 1}` : undefined;
        return Response.json({ value: pages[page], "@odata.nextLink": next });
    }) as typeof fetch;
    return urls;
}

test("readChatMessages stops at the first message before stopAt, across pages", async () => {
    const urls = fakeGraph([[message(50), message(40)], [message(30), message(20)]]);
    const result = await readChatMessages(credentials, "19:c@thread.v2", { limit: 10, stopAt: "2026-12-03T10:25:00Z" });
    assert.deepEqual(result.messages.map((m) => m.id), ["50", "40", "30"]);
    assert.equal(result.more, false);
    assert.match(decodeURIComponent(urls[0]), /\$orderby=createdDateTime desc/);
});

test("readChatMessages honours the limit and asks for messages before a time", async () => {
    const urls = fakeGraph([[message(50), message(40)], [message(30)]]);
    const result = await readChatMessages(credentials, "19:c@thread.v2", { limit: 2, before: "2026-12-03T11:00:00Z" });
    assert.deepEqual(result.messages.map((m) => m.id), ["50", "40"]);
    assert.equal(result.more, true);
    assert.match(decodeURIComponent(urls[0]), /\$filter=createdDateTime lt 2026-12-03T11:00:00.000Z/);
});

test("readChatMessages needs the Tenant ID", async () => {
    await assert.rejects(readChatMessages({ ...credentials, tenantId: "" }, "c", { limit: 5 }), /Tenant ID/);
});

/** Serves a token, then one answer per Graph request in turn, and records the URLs asked for. */
function fakeSequence(steps: Array<() => Response>): string[] {
    const urls: string[] = [];
    let index = 0;
    globalThis.fetch = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes("login.microsoftonline.com")) return Response.json({ access_token: "t", expires_in: 3600 });
        urls.push(url);
        const step = steps[Math.min(index++, steps.length - 1)];
        return step();
    }) as typeof fetch;
    return urls;
}

/** Collects the times the read asked to wait, so no test really waits. */
function waits() {
    const sleeps: number[] = [];
    return { sleeps, sleep: async (ms: number) => void sleeps.push(ms) };
}

const page = (messages: Array<ReturnType<typeof message>>, next?: string) => () =>
    Response.json({ value: messages, "@odata.nextLink": next });
const refused = (status: number, retryAfter?: string) => () =>
    Response.json(
        { error: { code: status === 429 ? "TooManyRequests" : status === 503 ? "ServiceUnavailable" : "Forbidden" } },
        { status, headers: retryAfter === undefined ? {} : { "retry-after": retryAfter } },
    );

const chat = "19:c@thread.v2";
const nextPage = "https://graph.microsoft.com/v1.0/chats/c/messages?page=2";

test("readChatMessages waits as Teams asks after a 429, then reads the page", async () => {
    const urls = fakeSequence([refused(429, "2"), page([message(50), message(40)])]);
    const { sleeps, sleep } = waits();
    const result = await readChatMessages(credentials, chat, { limit: 10, sleep });
    assert.deepEqual(result.messages.map((m) => m.id), ["50", "40"]);
    assert.equal(result.incomplete, false);
    assert.equal(result.more, false);
    assert.equal(urls.length, 2);
    assert.deepEqual(sleeps, [2000]);
});

test("readChatMessages cuts the wait Teams asks for", async () => {
    const urls = fakeSequence([refused(503, "3600"), page([message(50)])]);
    const { sleeps, sleep } = waits();
    const result = await readChatMessages(credentials, chat, { limit: 5, sleep });
    assert.deepEqual(result.messages.map((m) => m.id), ["50"]);
    assert.equal(result.incomplete, false);
    assert.equal(urls.length, 2);
    assert.deepEqual(sleeps, [MAX_RETRY_WAIT_MS]);
});

test("readChatMessages tries a refusing page twice, then says it is incomplete", async () => {
    const urls = fakeSequence([refused(503, "1"), refused(503, "1"), refused(503, "1")]);
    const { sleeps, sleep } = waits();
    const result = await readChatMessages(credentials, chat, { limit: 5, sleep });
    assert.deepEqual(result.messages, []);
    assert.equal(result.incomplete, true);
    assert.equal(result.status, 503, "the status of the refused page is reported");
    assert.equal(urls.length, 3);
    assert.deepEqual(sleeps, [1000, 1000]);
});

test("readChatMessages keeps the pages it read when a later page fails", async () => {
    const urls = fakeSequence([page([message(50), message(40)], nextPage), refused(403)]);
    const { sleeps, sleep } = waits();
    const result = await readChatMessages(credentials, chat, { limit: 10, sleep });
    assert.deepEqual(result.messages.map((m) => m.id), ["50", "40"]);
    assert.equal(result.incomplete, true);
    assert.equal(result.more, false);
    assert.equal(result.status, 403);
    assert.equal(urls.length, 2);
    assert.deepEqual(sleeps, [PAGE_DELAY_MS]);
});

test("readChatMessages reports no status when Teams could not be reached", async () => {
    let graphCalls = 0;
    globalThis.fetch = (async (input: string | URL) => {
        if (String(input).includes("login.microsoftonline.com")) return Response.json({ access_token: "t", expires_in: 3600 });
        graphCalls++;
        throw new TypeError("fetch failed");
    }) as typeof fetch;
    const result = await readChatMessages(credentials, chat, { limit: 5, sleep: async () => {} });
    assert.equal(graphCalls, 1);
    assert.equal(result.incomplete, true);
    assert.equal(result.status, undefined);
});

test("readChatMessages pauses between one page and the next", async () => {
    fakeSequence([
        page([message(50)], nextPage),
        page([message(40)], "https://graph.microsoft.com/v1.0/chats/c/messages?page=3"),
        page([message(30)]),
    ]);
    const { sleeps, sleep } = waits();
    const result = await readChatMessages(credentials, chat, { limit: 10, sleep });
    assert.deepEqual(result.messages.map((m) => m.id), ["50", "40", "30"]);
    assert.equal(result.incomplete, false);
    assert.deepEqual(sleeps, [PAGE_DELAY_MS, PAGE_DELAY_MS]);
});

// ---- channel threads ------------------------------------------------------

const thread = { teamGroupId: "group-1", channelId: "19:chan@thread.tacv2", rootId: "1700000000000" };
const repliesUrl = (page?: number) =>
    `https://graph.microsoft.com/v1.0/teams/group-1/channels/chan/messages/1700000000000/replies?page=${page}`;
const root = { id: "1700000000000", createdDateTime: "2026-12-03T10:00:00.5Z" };
const single = (one: typeof root) => () => Response.json(one);

test("readThreadMessages reads the replies newest first across pages, then the root", async () => {
    const urls = fakeSequence([page([message(50), message(40)], repliesUrl(2)), page([message(30)]), single(root)]);
    const { sleeps, sleep } = waits();
    const result = await readThreadMessages(credentials, thread, { limit: 10, includeRoot: true, sleep });
    assert.deepEqual(result.messages.map((m) => m.id), ["50", "40", "30", "1700000000000"]);
    assert.equal(result.more, false);
    assert.equal(result.incomplete, false);
    assert.equal(urls.length, 3);
    assert.equal(
        decodeURIComponent(urls[0]),
        "https://graph.microsoft.com/v1.0/teams/group-1/channels/19:chan@thread.tacv2/messages/1700000000000/replies?$top=50",
    );
    assert.doesNotMatch(decodeURIComponent(urls[0]), /\$orderby/, "Graph supports only $top on replies");
    assert.equal(urls[1], repliesUrl(2));
    assert.equal(
        decodeURIComponent(urls[2]),
        "https://graph.microsoft.com/v1.0/teams/group-1/channels/19:chan@thread.tacv2/messages/1700000000000",
    );
    assert.deepEqual(sleeps, [PAGE_DELAY_MS, PAGE_DELAY_MS], "a pause before the second page and before the root");
});

test("readThreadMessages leaves the root out when it is not asked for", async () => {
    const urls = fakeSequence([page([message(50)])]);
    const result = await readThreadMessages(credentials, thread, { limit: 10, includeRoot: false, sleep: async () => {} });
    assert.deepEqual(result.messages.map((m) => m.id), ["50"]);
    assert.equal(urls.length, 1);
});

test("readThreadMessages stops at the watermark and does not fetch the root", async () => {
    const urls = fakeSequence([page([message(50), message(40), message(30)]), single(root)]);
    const result = await readThreadMessages(credentials, thread, {
        limit: 10,
        stopAt: "2026-12-03T10:35:00Z",
        includeRoot: true,
        sleep: async () => {},
    });
    assert.deepEqual(result.messages.map((m) => m.id), ["50", "40"]);
    assert.equal(result.more, false);
    assert.equal(result.incomplete, false);
    assert.equal(urls.length, 1, "the root is older than the watermark");
});

test("readThreadMessages keeps the newest replies up to the limit, and the root does not fit", async () => {
    const urls = fakeSequence([page([message(50), message(40), message(30)]), single(root)]);
    const result = await readThreadMessages(credentials, thread, { limit: 2, includeRoot: true, sleep: async () => {} });
    assert.deepEqual(result.messages.map((m) => m.id), ["50", "40"]);
    assert.equal(result.more, true);
    assert.equal(urls.length, 1);
});

test("readThreadMessages says more when only the root is left over the limit", async () => {
    const urls = fakeSequence([page([message(50), message(40)]), single(root)]);
    const result = await readThreadMessages(credentials, thread, { limit: 2, includeRoot: true, sleep: async () => {} });
    assert.deepEqual(result.messages.map((m) => m.id), ["50", "40"]);
    assert.equal(result.more, true);
    assert.equal(urls.length, 1, "the root is not fetched when it cannot be kept");
});

test("readThreadMessages reports a refused replies page and does not ask for the root", async () => {
    const urls = fakeSequence([refused(403), single(root)]);
    const result = await readThreadMessages(credentials, thread, { limit: 10, includeRoot: true, sleep: async () => {} });
    assert.deepEqual(result.messages, []);
    assert.equal(result.incomplete, true);
    assert.equal(result.status, 403);
    assert.equal(urls.length, 1);
});

test("readThreadMessages keeps the replies when the root cannot be read", async () => {
    fakeSequence([page([message(50)]), refused(404)]);
    const result = await readThreadMessages(credentials, thread, { limit: 10, includeRoot: true, sleep: async () => {} });
    assert.deepEqual(result.messages.map((m) => m.id), ["50"]);
    assert.equal(result.incomplete, true);
    assert.equal(result.status, 404);
});

test("readThreadMessages needs the Tenant ID", async () => {
    await assert.rejects(readThreadMessages({ ...credentials, tenantId: "" }, thread, { limit: 5, includeRoot: true }), /Tenant ID/);
});

test("only the Bot Connector's own hosts get the bot token, and only https names are fetched", () => {
    assert.equal(needsBotToken("https://smba.trafficmanager.net/emea/v3/attachments/x/views/original"), true);
    assert.equal(needsBotToken("https://api.botframework.com/x"), true);
    assert.equal(needsBotToken("https://eviltrafficmanager.net/x"), false, "no leading dot, no token");
    assert.equal(needsBotToken("https://evil.trafficmanager.net/x"), false, "anyone can create a trafficmanager name");
    assert.equal(needsBotToken("http://smba.trafficmanager.net/x"), false, "never over plain http");
    assert.equal(mayDownload("https://contoso.sharepoint.com/a.png"), true);
    for (const url of ["http://example.com/a.png", "https://127.0.0.1/a", "https://10.0.0.5/a", "https://[::1]/a", "https://localhost/a", "https://printer.local/a", "file:///etc/passwd"]) {
        assert.equal(mayDownload(url), false, url);
    }
});

interface Call {
    url: string;
    method: string;
    body?: { text?: string; entities?: unknown[]; isGroup?: boolean; channelData?: unknown; activity?: { text?: string; entities?: unknown[] } };
}

/** Plays the Bot Connector: answers the members read and each post in turn, and records the calls. */
function fakeConnector(options: { members?: (url: string) => Response; posts?: Array<() => Response> } = {}): Call[] {
    const calls: Call[] = [];
    let post = 0;
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("login.microsoftonline.com")) return Response.json({ access_token: "t", expires_in: 3600 });
        const method = init?.method ?? "GET";
        calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (method === "GET") return (options.members ?? (() => Response.json({ members: [] })))(url);
        const steps = options.posts ?? [];
        const step = steps[post++];
        return step ? step() : Response.json({ id: `m${post}` });
    }) as typeof fetch;
    return calls;
}

/** Two pages of members: Kim on the first, Thanh on the second, behind a continuation token. */
const members = (url: string) =>
    new URL(url).searchParams.get("continuationToken") === "next/page+1"
        ? Response.json({ members: [{ id: "29:thanh", name: "Nguyễn Văn Thanh" }] })
        : Response.json({ members: [{ id: "29:kim", name: "Lê Thị Mỹ Kim", aadObjectId: "a" }], continuationToken: "next/page+1" });
const group = { serviceUrl: "https://smba.trafficmanager.net/emea/", conversationId: "19:g@thread.v2" };

test("sendText posts @full names of members as Teams mentions", async () => {
    const calls = fakeConnector({ members });
    const ids = await sendText(credentials, group, "@Lê Thị Mỹ Kim @nguyễn văn thanh xác nhận");
    assert.deepEqual(ids, ["m1"]);
    assert.equal(calls[0].url, "https://smba.trafficmanager.net/emea/v3/conversations/19%3Ag%40thread.v2/pagedmembers?pageSize=500");
    assert.equal(calls[1].url, "https://smba.trafficmanager.net/emea/v3/conversations/19%3Ag%40thread.v2/pagedmembers?pageSize=500&continuationToken=next%2Fpage%2B1");
    assert.equal(calls[2].body?.text, "<at>Lê Thị Mỹ Kim</at> <at>Nguyễn Văn Thanh</at> xác nhận");
    assert.equal(calls[2].body?.textFormat, "extendedmarkdown");
    assert.deepEqual(calls[2].body?.entities, [
        { type: "mention", text: "<at>Lê Thị Mỹ Kim</at>", mentioned: { id: "29:kim", name: "Lê Thị Mỹ Kim" } },
        { type: "mention", text: "<at>Nguyễn Văn Thanh</at>", mentioned: { id: "29:thanh", name: "Nguyễn Văn Thanh" } },
    ]);
});

test("sendText reads a channel thread's members from the channel, without the message id", async () => {
    const calls = fakeConnector({ members });
    await sendText(credentials, { ...group, conversationId: "19:c@thread.tacv2;messageid=111", replyToId: "111" }, "Hi @Lê Thị Mỹ Kim");
    assert.equal(calls[0].url, "https://smba.trafficmanager.net/emea/v3/conversations/19%3Ac%40thread.tacv2/pagedmembers?pageSize=500");
    assert.equal(calls[2].body?.entities?.length, 1);
});

test("sendText does not read the members when the text has no @", async () => {
    const calls = fakeConnector({ members });
    await sendText(credentials, group, "Plain reply");
    assert.deepEqual(calls.map((c) => c.method), ["POST"]);
    assert.deepEqual(calls[0].body, { type: "message", text: "Plain reply", textFormat: "extendedmarkdown" });
});

test("sendText posts plain text when the members cannot be read", async () => {
    const calls = fakeConnector({ members: () => new Response("no", { status: 500 }) });
    const ids = await sendText(credentials, group, "Hi @Lê Thị Mỹ Kim");
    assert.deepEqual(ids, ["m1"]);
    assert.deepEqual(calls[1].body, { type: "message", text: "Hi @Lê Thị Mỹ Kim", textFormat: "extendedmarkdown" });
});

test("sendText posts a message again without mentions when Teams rejects them", async () => {
    const calls = fakeConnector({ members, posts: [() => new Response("bad mention", { status: 400 })] });
    const ids = await sendText(credentials, group, "Hi @Lê Thị Mỹ Kim");
    assert.deepEqual(ids, ["m2"]);
    assert.deepEqual(calls.map((c) => c.method), ["GET", "GET", "POST", "POST"]);
    assert.equal(calls[2].body?.entities?.length, 1);
    assert.equal(calls[2].body?.textFormat, "extendedmarkdown");
    assert.deepEqual(calls[3].body, { type: "message", text: "Hi @Lê Thị Mỹ Kim", textFormat: "extendedmarkdown" });
});

test("sendText does not post twice when Teams fails a message for another reason than a bad request", async () => {
    for (const status of [403, 429, 503]) {
        const calls = fakeConnector({ members, posts: [() => new Response("no", { status })] });
        await assert.rejects(sendText(credentials, group, "Hi @Lê Thị Mỹ Kim"), new RegExp(`HTTP ${status}`));
        assert.deepEqual(calls.map((c) => c.method), ["GET", "GET", "POST"], String(status));
    }
});

const channel = { serviceUrl: "https://smba.trafficmanager.net/emea/", channelId: "19:c@thread.tacv2" };
const created = (id = "19:c@thread.tacv2;messageid=1734", activityId = "1734") => () => Response.json({ id, activityId });

test("createChannelThread creates a top-level post in the channel and answers the new thread's key", async () => {
    const calls = fakeConnector({ posts: [created()] });
    const thread = await createChannelThread(credentials, channel, "Daily report");
    assert.deepEqual(thread, { conversationId: "19:c@thread.tacv2;messageid=1734", activityIds: ["1734"] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://smba.trafficmanager.net/emea/v3/conversations");
    assert.equal(calls[0].body?.isGroup, true);
    assert.deepEqual(calls[0].body?.channelData, { channel: { id: "19:c@thread.tacv2" } });
    assert.deepEqual(calls[0].body?.activity, { type: "message", text: "Daily report", textFormat: "extendedmarkdown" });
});

test("createChannelThread builds the key from the activity id when Teams answers a bare channel id", async () => {
    fakeConnector({ posts: [created("19:c@thread.tacv2", "1735")] });
    const thread = await createChannelThread(credentials, channel, "Daily report");
    assert.equal(thread.conversationId, "19:c@thread.tacv2;messageid=1735");
});

test("createChannelThread posts the rest of a long text into the new thread, with mentions in every part", async () => {
    const calls = fakeConnector({ members, posts: [created()] });
    const text = `@Lê Thị Mỹ Kim ${"a".repeat(15000)}\n@Lê Thị Mỹ Kim ${"b".repeat(15000)}`;
    const thread = await createChannelThread(credentials, channel, text);
    assert.deepEqual(thread.activityIds, ["1734", "m2"]);
    assert.deepEqual(calls.map((c) => c.method), ["GET", "GET", "POST", "POST"]);
    assert.equal(calls[0].url, "https://smba.trafficmanager.net/emea/v3/conversations/19%3Ac%40thread.tacv2/pagedmembers?pageSize=500");
    assert.equal(calls[2].url, "https://smba.trafficmanager.net/emea/v3/conversations");
    assert.equal(calls[2].body?.activity?.entities?.length, 1);
    assert.equal(calls[2].body?.activity?.textFormat, "extendedmarkdown");
    assert.equal(calls[3].body?.textFormat, "extendedmarkdown");
    assert.equal(calls[3].url, "https://smba.trafficmanager.net/emea/v3/conversations/19%3Ac%40thread.tacv2%3Bmessageid%3D1734/activities");
    assert.equal(calls[3].body?.entities?.length, 1);
});

test("createChannelThread creates the post again without mentions when Teams rejects them", async () => {
    const calls = fakeConnector({ members, posts: [() => new Response("bad mention", { status: 400 }), created()] });
    const thread = await createChannelThread(credentials, channel, "Hi @Lê Thị Mỹ Kim");
    assert.deepEqual(thread.activityIds, ["1734"]);
    assert.deepEqual(calls[3].body?.activity, { type: "message", text: "Hi @Lê Thị Mỹ Kim", textFormat: "extendedmarkdown" });
});

test("createChannelThread fails when Teams refuses the post or answers no id", async () => {
    fakeConnector({ posts: [() => new Response("no", { status: 403 })] });
    await assert.rejects(createChannelThread(credentials, channel, "Report"), /HTTP 403/);
    fakeConnector({ posts: [() => Response.json({})] });
    await assert.rejects(createChannelThread(credentials, channel, "Report"), /id/);
});

test("createChannelThread tells the new thread and what was posted when a later part fails", async () => {
    fakeConnector({ posts: [created(), () => new Response("busy", { status: 503 })] });
    const text = `${"a".repeat(15000)}\n${"b".repeat(15000)}`;
    const error = await createChannelThread(credentials, channel, text).then(
        () => assert.fail("expected a rejection"),
        (e: unknown) => e as Error & { createdThread?: { conversationId: string; activityIds: string[]; postedText: string } },
    );
    assert.match(error.message, /HTTP 503/);
    assert.deepEqual(error.createdThread, { conversationId: "19:c@thread.tacv2;messageid=1734", activityIds: ["1734"], postedText: "a".repeat(15000) });
});

const card = { type: "AdaptiveCard" as const, version: "1.5", fallbackText: "Report for @Lê Thị Mỹ Kim", body: [{ type: "TextBlock", text: "Hi @Lê Thị Mỹ Kim" }] };
const cardActivityBody = {
    type: "message",
    summary: "Report for @Lê Thị Mỹ Kim",
    attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: card }],
};

test("sendCard posts one card activity with the text as summary, and no mentions or members read", async () => {
    const calls = fakeConnector({ members });
    const ids = await sendCard(credentials, group, "Report for @Lê Thị Mỹ Kim", card as never);
    assert.deepEqual(ids, ["m1"]);
    assert.deepEqual(calls.map((c) => c.method), ["POST"]);
    assert.equal(calls[0].url, "https://smba.trafficmanager.net/emea/v3/conversations/19%3Ag%40thread.v2/activities");
    assert.deepEqual(calls[0].body, cardActivityBody);
});

test("sendCard never splits a long card and posts no text after a refusal", async () => {
    const big = { ...card, body: [{ type: "TextBlock", text: "a".repeat(30000) }] };
    const calls = fakeConnector();
    await sendCard(credentials, group, "Report", big as never);
    assert.equal(calls.length, 1);
    const refused = fakeConnector({ posts: [() => new Response("too big", { status: 413 })] });
    await assert.rejects(sendCard(credentials, group, "Report", card as never), /HTTP 413/);
    assert.equal(refused.length, 1, "no retry, no text fallback");
});

test("createChannelThread with a card creates the post with that one card activity", async () => {
    const calls = fakeConnector({ members, posts: [created()] });
    const thread = await createChannelThread(credentials, channel, "Report for @Lê Thị Mỹ Kim", card as never);
    assert.deepEqual(thread, { conversationId: "19:c@thread.tacv2;messageid=1734", activityIds: ["1734"] });
    assert.deepEqual(calls.map((c) => c.method), ["POST"]);
    assert.equal(calls[0].url, "https://smba.trafficmanager.net/emea/v3/conversations");
    assert.equal(calls[0].body?.isGroup, true);
    assert.deepEqual(calls[0].body?.channelData, { channel: { id: "19:c@thread.tacv2" } });
    assert.deepEqual(calls[0].body?.activity, cardActivityBody);
});

test("createChannelThread with a card builds the key from the activity id and fails on a refusal", async () => {
    fakeConnector({ posts: [created("19:c@thread.tacv2", "1736")] });
    assert.equal((await createChannelThread(credentials, channel, "Report", card as never)).conversationId, "19:c@thread.tacv2;messageid=1736");
    const calls = fakeConnector({ posts: [() => new Response("bad card", { status: 400 })] });
    await assert.rejects(createChannelThread(credentials, channel, "Report", card as never), /HTTP 400/);
    assert.equal(calls.length, 1, "a refused card is not posted again as text");
});

test("updateCard replaces the card activity in place, and a refusal throws with the status", async () => {
    const card = { type: "AdaptiveCard", version: "1.5", body: [{ type: "TextBlock", text: "Handled" }] } as never;
    const calls = fakeConnector();
    await updateCard(credentials, group, "1733", "Leave request", card);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "PUT");
    assert.equal(calls[0].url, "https://smba.trafficmanager.net/emea/v3/conversations/19%3Ag%40thread.v2/activities/1733");
    assert.deepEqual(calls[0].body, {
        type: "message",
        summary: "Leave request",
        attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: card }],
        id: "1733",
    });
    fakeConnector({ posts: [() => new Response("bad", { status: 400 })] });
    await assert.rejects(updateCard(credentials, group, "1733", "Leave request", card), (error: Error & { status?: number }) => /update: HTTP 400/.test(error.message) && error.status === 400);
});
