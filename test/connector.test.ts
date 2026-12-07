import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_RETRY_WAIT_MS, mayDownload, needsBotToken, PAGE_DELAY_MS, readChatMessages, readThreadMessages } from "../src/lib/connector.ts";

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
