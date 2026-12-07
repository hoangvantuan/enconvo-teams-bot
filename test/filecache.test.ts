import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cachedCopy, FILE_CACHE_MAX_BYTES, isCacheable, setFileCacheDir, sweepFileCache } from "../src/lib/filecache.ts";
import { setAgentRouteCaller } from "../src/lib/routes.ts";

const LINK = "https://contoso.sharepoint.com/sites/team/Shared Documents/plan.txt";
const DOWNLOAD = "https://contoso.sharepoint.com/sites/team/_layouts/15/download.aspx?UniqueId=1&tempauth=secret";

interface Fake {
    /** What the connector says about the file now; an Error makes the call fail. */
    item: { cTag: string; size?: number; name?: string } | Error;
    content: string;
    detailCalls: number;
    downloads: number;
    close(): void;
}

/** A Microsoft 365 connector and a download host, both fake, and a throwaway cache folder. */
function fake(): Fake {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "filecache-"));
    setFileCacheDir(dir);
    const realFetch = globalThis.fetch;
    const state: Fake = {
        item: { cTag: '"c:{A},1"' },
        content: "version one",
        detailCalls: 0,
        downloads: 0,
        close: () => {
            setFileCacheDir(undefined);
            setAgentRouteCaller(undefined);
            globalThis.fetch = realFetch;
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
    setAgentRouteCaller(async (route, params) => {
        assert.equal(route, "mcp/tools/call");
        assert.equal(params.sharing_url, LINK);
        state.detailCalls += 1;
        if (state.item instanceof Error) throw state.item;
        // The Local API wraps the tool's JSON in an MCP text part, as Enconvo does.
        const data = {
            "@microsoft.graph.downloadUrl": DOWNLOAD,
            cTag: state.item.cTag,
            drive_id: "b!drive",
            item_id: "01ITEM",
            name: state.item.name ?? "plan.txt",
            size: state.item.size ?? Buffer.byteLength(state.content),
        };
        return { content: [{ type: "text", text: JSON.stringify({ successful: true, data, error: null }) }] };
    });
    globalThis.fetch = (async (input: string | URL) => {
        assert.equal(String(input), DOWNLOAD);
        state.downloads += 1;
        return new Response(state.content, { status: 200 });
    }) as typeof fetch;
    return state;
}

test("only SharePoint and OneDrive links over https are copied", () => {
    assert.equal(isCacheable(LINK), true);
    assert.equal(isCacheable("https://contoso-my.sharepoint.com/personal/an/Documents/a.docx"), true);
    assert.equal(isCacheable("http://contoso.sharepoint.com/a.txt"), false);
    assert.equal(isCacheable("https://evil.example/a.sharepoint.com"), false);
    assert.equal(isCacheable(undefined), false);
});

test("a linked file is fetched once and handed back from the cache while it is unchanged", async (t) => {
    const f = fake();
    t.after(() => f.close());
    const first = await cachedCopy(LINK, "plan.txt");
    assert.equal(first.status, "fetched");
    assert.equal(fs.readFileSync(first.path!, "utf8"), "version one");
    assert.equal(path.basename(first.path!), "plan.txt", "the agent sees the real file name");
    const second = await cachedCopy(LINK, "plan.txt");
    assert.equal(second.status, "hit");
    assert.equal(second.path, first.path);
    assert.equal(f.downloads, 1, "an unchanged file is not downloaded again");
    assert.equal(f.detailCalls, 2, "but its version is checked every time");
});

test("a file whose content changed is fetched again, so the agent always reads the latest version", async (t) => {
    const f = fake();
    t.after(() => f.close());
    await cachedCopy(LINK, "plan.txt");
    f.item = { cTag: '"c:{A},2"' };
    f.content = "version two";
    const copy = await cachedCopy(LINK, "plan.txt");
    assert.equal(copy.status, "fetched");
    assert.equal(fs.readFileSync(copy.path!, "utf8"), "version two");
    assert.equal(f.downloads, 2);
});

test("when the connector cannot be asked, the last copy is handed back as stale, and with no copy there is none", async (t) => {
    const f = fake();
    t.after(() => f.close());
    f.item = new Error("Microsoft 365 is not connected");
    const none = await cachedCopy(LINK, "plan.txt");
    assert.equal(none.status, "none");
    assert.match(String(none.reason), /not connected/);

    f.item = { cTag: '"c:{A},1"' };
    await cachedCopy(LINK, "plan.txt");
    f.item = new Error("Microsoft 365 is not connected");
    const stale = await cachedCopy(LINK, "plan.txt");
    assert.equal(stale.status, "stale");
    assert.equal(fs.readFileSync(stale.path!, "utf8"), "version one");
    assert.ok(stale.savedAt);
});

test("a file over the size limit is not downloaded", async (t) => {
    const f = fake();
    t.after(() => f.close());
    f.item = { cTag: '"c:{A},1"', size: FILE_CACHE_MAX_BYTES + 1 };
    const copy = await cachedCopy(LINK, "plan.txt");
    assert.equal(copy.status, "none");
    assert.match(String(copy.reason), /over the limit/);
    assert.equal(f.downloads, 0);
});

test("a file name cannot leave the cache folder", async (t) => {
    const f = fake();
    t.after(() => f.close());
    f.item = { cTag: '"c:{A},1"', name: "../../escape.txt" };
    const copy = await cachedCopy(LINK, "plan.txt");
    assert.equal(copy.status, "fetched");
    assert.doesNotMatch(path.basename(copy.path!), /[\\/]/);
    assert.ok(!fs.existsSync(path.join(path.dirname(copy.path!), "..", "..", "escape.txt")));
});

test("copies unused for longer than the setting are deleted; 0 keeps them", async (t) => {
    const f = fake();
    t.after(() => f.close());
    const copy = await cachedCopy(LINK, "plan.txt");
    assert.equal(sweepFileCache(0, Date.now() + 100 * 86_400_000), 0);
    assert.equal(sweepFileCache(30, Date.now() + 29 * 86_400_000), 0, "used 29 days ago: kept");
    assert.equal(sweepFileCache(30, Date.now() + 31 * 86_400_000), 1, "unused 31 days: deleted");
    assert.ok(!fs.existsSync(copy.path!));
    const again = await cachedCopy(LINK, "plan.txt");
    assert.equal(again.status, "fetched", "a deleted copy is fetched again when needed");
});
