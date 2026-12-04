import assert from "node:assert/strict";
import { test } from "node:test";
import { readChatMessages } from "../src/lib/connector.ts";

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
