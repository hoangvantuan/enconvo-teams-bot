/**
 * Local copies of files shared in Teams as SharePoint or OneDrive links. The bot app itself has no
 * permission to read them, so the copy is taken through Enconvo's Microsoft 365 connector, with the
 * account connected there.
 *
 * Each time a file is handed to the agent, the connector is asked for the file's details (one call,
 * no download). The answer carries the content tag (`cTag`), which changes whenever the content does:
 * the same tag means the copy is current; another tag means the copy is fetched again with the
 * short-lived download link that comes in the same answer. So the agent always gets the latest
 * version without anyone asking for it, and an unchanged file is never downloaded twice.
 *
 * Copies live in their own folder with a JSON index, apart from the archive. A copy unused for
 * longer than the setting's days is deleted.
 */
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { DATA_DIR, log } from "./config.js";
import { mayDownload } from "./connector.js";
import { callRoute } from "./routes.js";

const GET_ITEM_TOOL = "bundled:microsoft_365:microsoft_365/MICROSOFT_365_GET_DRIVE_ITEM_BY_SHARING_URL";
/** The same limit as downloaded images. */
export const FILE_CACHE_MAX_BYTES = 50 * 1_048_576;
const DETAILS_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

let cacheDir: string | undefined;

/** Points the cache at another folder in tests; undefined goes back to the real one. */
export function setFileCacheDir(dir: string | undefined): void {
    cacheDir = dir;
}

function dir(): string {
    return cacheDir ?? path.join(DATA_DIR, "file-cache");
}

interface CacheItem {
    /** The file's name in the cache folder, inside the item's own subfolder. */
    file: string;
    cTag: string;
    size: number;
    savedAt: string;
    usedAt: string;
}

interface CacheIndex {
    /** Link → item key, for the stale copy when the connector cannot be asked. */
    links: Record<string, string>;
    /** Item key (drive id + item id) → its copy. Several links to one file share it. */
    items: Record<string, CacheItem>;
}

function indexFile(): string {
    return path.join(dir(), "index.json");
}

function readIndex(): CacheIndex {
    try {
        const parsed = JSON.parse(fs.readFileSync(indexFile(), "utf8")) as Partial<CacheIndex>;
        return { links: parsed.links ?? {}, items: parsed.items ?? {} };
    } catch {
        return { links: {}, items: {} };
    }
}

function writeIndex(index: CacheIndex): void {
    fs.mkdirSync(dir(), { recursive: true });
    const temp = `${indexFile()}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(index));
    fs.renameSync(temp, indexFile());
}

function itemDir(key: string): string {
    return path.join(dir(), createHash("sha256").update(key).digest("hex").slice(0, 24));
}

function safeName(name: string): string {
    const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim().slice(0, 120);
    return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "file";
}

/** Links the connector can read: SharePoint and OneDrive for work or school. */
export function isCacheable(url: string | undefined): url is string {
    if (!url || !mayDownload(url)) return false;
    return new URL(url).hostname.toLowerCase().endsWith(".sharepoint.com");
}

export interface CachedCopy {
    /** The local copy to hand to the agent; missing when there is none and the link must do. */
    path?: string;
    /** hit: the copy is current · fetched: a new copy · stale: the copy could not be checked · none: no copy. */
    status: "hit" | "fetched" | "stale" | "none";
    /** When the copy was saved, for a stale copy. */
    savedAt?: string;
    /** Why there is no fresh copy. */
    reason?: string;
}

interface ItemDetails {
    key: string;
    name: string;
    cTag: string;
    size: number;
    downloadUrl?: string;
}

/** Calls a route, failing when it does not answer in time, so a hung call cannot hold the turn. */
async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s`)), ms);
        timer.unref?.();
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The connector's answer through the Local API is an MCP tool result: its first text part holds the
 * tool's JSON (`successful`, `data`, `error`). A plain JSON answer is taken as it is.
 */
function toolData(body: unknown): Record<string, unknown> {
    const wrapped = body as { content?: Array<{ text?: unknown }>; isError?: boolean } | undefined;
    const text = wrapped?.content?.[0]?.text;
    let result: { successful?: boolean; data?: unknown; error?: unknown };
    try {
        result = typeof text === "string" ? JSON.parse(text) : (body as typeof result);
    } catch {
        throw new Error(String(text).slice(0, 300));
    }
    if (wrapped?.isError || !result?.successful || !result.data || typeof result.data !== "object") {
        throw new Error(String(result?.error ?? text ?? "the Microsoft 365 tool failed").slice(0, 300));
    }
    return result.data as Record<string, unknown>;
}

async function itemDetails(url: string): Promise<ItemDetails> {
    const data = toolData(
        await within(callRoute("mcp/tools/call", { mcpPath: GET_ITEM_TOOL, sharing_url: url }), DETAILS_TIMEOUT_MS, "Microsoft 365"),
    );
    const parent = data.parentReference as { driveId?: unknown } | undefined;
    const driveId = String(data.drive_id ?? parent?.driveId ?? "");
    const itemId = String(data.item_id ?? data.id ?? "");
    const cTag = String(data.cTag ?? data.eTag ?? "");
    if (!driveId || !itemId || !cTag) throw new Error("Microsoft 365 did not name the file and its version");
    if (data.folder) throw new Error("the link is a folder");
    const downloadUrl = data["@microsoft.graph.downloadUrl"];
    return {
        key: `${driveId}/${itemId}`,
        name: String(data.name ?? ""),
        cTag,
        size: Number(data.size ?? 0),
        downloadUrl: typeof downloadUrl === "string" ? downloadUrl : undefined,
    };
}

async function download(url: string): Promise<Buffer> {
    // The link carries a short-lived token: it never goes into a log or an error.
    if (!mayDownload(url)) throw new Error("the download link is not an https address the bot may fetch");
    const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`the download answered HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > FILE_CACHE_MAX_BYTES) throw new Error("the file is over the size limit");
    return buffer;
}

function staleOrNone(index: CacheIndex, url: string, reason: string): CachedCopy {
    const key = index.links[url];
    const item = key ? index.items[key] : undefined;
    const file = item ? path.join(itemDir(key!), item.file) : undefined;
    if (item && file && fs.existsSync(file)) {
        item.usedAt = new Date().toISOString();
        writeIndex(index);
        return { path: file, status: "stale", savedAt: item.savedAt, reason };
    }
    return { status: "none", reason };
}

/**
 * A current local copy of the linked file, fetched only when its content changed since the last copy.
 * Never throws: when the connector or the download fails, it answers the old copy as stale, or none.
 */
export async function cachedCopy(url: string, fallbackName: string): Promise<CachedCopy> {
    let details: ItemDetails;
    try {
        details = await itemDetails(url);
    } catch (error) {
        return staleOrNone(readIndex(), url, error instanceof Error ? error.message : String(error));
    }
    const index = readIndex();
    index.links[url] = details.key;
    const now = new Date().toISOString();
    const known = index.items[details.key];
    const folder = itemDir(details.key);
    if (known && known.cTag === details.cTag && fs.existsSync(path.join(folder, known.file))) {
        known.usedAt = now;
        writeIndex(index);
        return { path: path.join(folder, known.file), status: "hit" };
    }
    if (details.size > FILE_CACHE_MAX_BYTES) {
        writeIndex(index);
        return { status: "none", reason: `the file is ${Math.round(details.size / 1_048_576)} MB, over the limit` };
    }
    if (!details.downloadUrl) return staleOrNone(index, url, "Microsoft 365 gave no download link");
    let data: Buffer;
    try {
        data = await download(details.downloadUrl);
    } catch (error) {
        return staleOrNone(index, url, error instanceof Error ? error.message : String(error));
    }
    const file = safeName(details.name || fallbackName);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, file), data);
    index.items[details.key] = { file, cTag: details.cTag, size: data.length, savedAt: now, usedAt: now };
    writeIndex(index);
    return { path: path.join(folder, file), status: "fetched" };
}

/** Deletes copies not handed to the agent for more than `days` days; answers how many went. */
export function sweepFileCache(days: number, nowMs = Date.now()): number {
    if (days <= 0) return 0;
    const index = readIndex();
    const cutoff = nowMs - days * 86_400_000;
    let removed = 0;
    for (const [key, item] of Object.entries(index.items)) {
        if (Date.parse(item.usedAt) >= cutoff) continue;
        fs.rmSync(itemDir(key), { recursive: true, force: true });
        delete index.items[key];
        removed += 1;
    }
    if (!removed) return 0;
    for (const [link, key] of Object.entries(index.links)) if (!index.items[key]) delete index.links[link];
    writeIndex(index);
    return removed;
}

/** Logs what the cache did for one file, by name only: links and download URLs stay out of the log. */
export function logCachedCopy(name: string, copy: CachedCopy): void {
    if (copy.status === "hit") log("INFO", `Linked file ${name}: the cached copy is current`);
    else if (copy.status === "fetched") log("INFO", `Linked file ${name}: fetched a new copy through Microsoft 365`);
    else if (copy.status === "stale") log("WARN", `Linked file ${name}: could not check for a newer version (${copy.reason}); using the copy from ${copy.savedAt}`);
    else log("WARN", `Linked file ${name}: no local copy (${copy.reason}); the agent gets the link`);
}
