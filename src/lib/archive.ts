/**
 * Ties the SQLite store to Teams and Enconvo: records activities, keeps files,
 * names channels, builds embeddings in the background, and answers searches.
 */
import { NativeAPI } from "@enconvo/api";
import fs from "fs";
import path from "path";
import { DATA_DIR, log } from "./config.js";
import { type Credentials, downloadAttachment, getTeamChannels, readChatMessages } from "./connector.js";
import { type ConversationInfo, fuseRankings, type SearchFilters, Store, type StoredFile, type StoredMessage } from "./store.js";
import {
    type Activity,
    cleanText,
    conversationKey,
    conversationKind,
    type GraphChatMessage,
    graphMessageToActivity,
    mentionsBot,
    threadRootId,
} from "./teams.js";

// Enconvo's API server outlives plugin updates, and so does whatever is kept on globalThis. Bump the
// version when Store changes so new code never reuses an instance of the old class.
const STORE_KEY = "__enconvo_teams_bot_store_v2__";
const WORKER_KEY = "__enconvo_teams_bot_worker__";
const MAX_FILE_BYTES = 50 * 1_048_576;
const CHUNK_MESSAGES = 10;
const CHUNK_CHARS = 2000;
const CHUNK_SETTLE_MS = 10 * 60_000;
const WORKER_INTERVAL_MS = 60_000;
const PURGE_INTERVAL_MS = 6 * 3_600_000;

/** One connection per process, shared by every route bundle. */
export function getStore(): Store {
    const global = globalThis as Record<string, unknown>;
    let store = global[STORE_KEY] as Store | undefined;
    if (!store) {
        store = new Store(path.join(DATA_DIR, "teams.db"));
        const imported = store.importLegacy(path.join(DATA_DIR, "conversations.json"));
        if (imported) log("INFO", `Moved ${imported} conversations from conversations.json into teams.db`);
        global[STORE_KEY] = store;
    }
    return store;
}

/** Closes the shared connection; the next getStore() opens a fresh one with the current code. */
export function closeStore(): void {
    const global = globalThis as Record<string, unknown>;
    (global[STORE_KEY] as Store | undefined)?.close();
    delete global[STORE_KEY];
}

export function conversationInfo(activity: Activity): ConversationInfo {
    const kind = conversationKind(activity);
    const key = conversationKey(activity);
    const data = activity.channelData;
    if (kind === "channel") {
        const team = data?.team?.name;
        const channel = data?.channel?.name;
        return {
            key,
            kind,
            name: team && channel ? `${team} / ${channel}` : undefined,
            chatId: data?.channel?.id ?? key.split(";")[0],
            teamGroupId: data?.team?.aadGroupId,
            threadRootId: threadRootId(key),
        };
    }
    if (kind === "groupChat") return { key, kind, name: activity.conversation?.name, chatId: key };
    return { key, kind, name: `1-1 · ${activity.from?.name ?? "?"}` };
}

/** Fills in team and channel names Teams leaves out of channel messages. */
async function nameChannel(credentials: Credentials, activity: Activity, info: ConversationInfo): Promise<ConversationInfo> {
    const store = getStore();
    if (info.kind !== "channel" || info.name || store.getConversationInfo(info.key)?.name) return info;
    const teamId = activity.channelData?.team?.id;
    if (!teamId || !activity.serviceUrl) return info;
    try {
        const team = await getTeamChannels(credentials, activity.serviceUrl, teamId);
        const channel = team.channels.get(info.chatId ?? "") ?? activity.channelData?.channel?.name;
        return {
            ...info,
            name: [team.teamName, channel].filter(Boolean).join(" / ") || undefined,
            teamGroupId: info.teamGroupId ?? team.aadGroupId,
        };
    } catch (error) {
        log("WARN", "Looking up the channel name failed", error);
        return info;
    }
}

/** Stores an incoming message and its files. */
export async function recordIncoming(
    credentials: Credentials,
    activity: Activity,
): Promise<{ id: number; info: ConversationInfo; files: StoredFile[] }> {
    const store = getStore();
    const info = await nameChannel(credentials, activity, conversationInfo(activity));
    const id = store.addMessage({
        conversation: info,
        activityId: activity.id,
        senderId: activity.from?.aadObjectId || activity.from?.id,
        senderName: activity.from?.name || "Teams user",
        mentionsBot: mentionsBot(activity),
        text: cleanText(activity),
        createdAt: activity.timestamp,
        raw: activity,
    });
    const files = await saveAttachments(credentials, activity, id);
    return { id, info, files };
}

function safeName(name: string): string {
    return name.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 120) || "file";
}

/**
 * Keeps the files on a message:
 * - 1:1 file uploads and pasted images are downloaded;
 * - files shared in groups and channels live in SharePoint, so only their link is kept.
 */
async function saveAttachments(credentials: Credentials, activity: Activity, messageId: number): Promise<StoredFile[]> {
    const store = getStore();
    const saved: StoredFile[] = [];
    for (const [index, attachment] of (activity.attachments ?? []).entries()) {
        const type = attachment.contentType ?? "";
        if (type === "text/html" || type.startsWith("application/vnd.microsoft.card")) continue;
        const content = (attachment.content ?? {}) as { downloadUrl?: string; fileType?: string };
        const downloadUrl =
            type === "application/vnd.microsoft.teams.file.download.info"
                ? content.downloadUrl
                : type.startsWith("image/")
                  ? attachment.contentUrl
                  : undefined;
        const name = attachment.name || `${type.startsWith("image/") ? "image" : "file"}-${index + 1}${content.fileType ? `.${content.fileType}` : ""}`;
        const file: Omit<StoredFile, "id"> = { messageId, name, contentType: type || undefined, url: attachment.contentUrl };
        if (downloadUrl) {
            try {
                const data = await downloadAttachment(credentials, downloadUrl, MAX_FILE_BYTES);
                const month = new Date().toISOString().slice(0, 7);
                const target = path.join(store.filesDir, month, `${messageId}-${index + 1}-${safeName(name)}`);
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, data);
                file.path = target;
                file.size = data.length;
            } catch (error) {
                log("WARN", `Keeping only the link of ${name}: download failed`, error);
            }
        }
        if (!file.path && !file.url) continue;
        saved.push({ ...file, id: store.addFile(file) });
    }
    return saved;
}

/** Stores what the bot posted, so searches and context see both sides. */
export function recordReply(info: ConversationInfo, activityIds: string[], botName: string, text: string): void {
    const store = getStore();
    store.addMessage({ conversation: info, activityId: activityIds[0], senderName: botName, fromBot: true, text });
}

function removeFiles(paths: string[]): void {
    for (const file of paths) fs.rmSync(file, { force: true });
}

/** Applies an edit or delete made in Teams. */
export function recordChange(activity: Activity): boolean {
    const store = getStore();
    if (!activity.id) return false;
    const id = store.findByActivity(activity.id, conversationKey(activity)) ?? store.findByActivity(activity.id);
    if (!id) return false;
    if (activity.type === "messageDelete") {
        removeFiles(store.deleteMessage(id));
        return true;
    }
    store.editMessage(id, cleanText(activity), activity);
    return true;
}

// ---- messages Teams did not send ---------------------------------------

/** Archives messages read through Graph, oldest first; skips those already archived. Answers how many were added. */
async function archiveFromGraph(credentials: Credentials, info: ConversationInfo, messages: GraphChatMessage[]): Promise<number> {
    const store = getStore();
    const chatId = info.chatId ?? info.key;
    let added = 0;
    const oldestFirst = [...messages].sort((a, b) => Date.parse(a.createdDateTime) - Date.parse(b.createdDateTime));
    for (const message of oldestFirst) {
        if (store.findByActivity(message.id, info.key)) continue;
        const activity = graphMessageToActivity(message, { id: chatId, tenantId: credentials.tenantId }, { appId: credentials.appId });
        if (!activity) continue;
        await recordIncoming(credentials, activity);
        added++;
    }
    return added;
}

/**
 * Teams sends a group chat's messages to the bot only when they @mention it. Before such a message is
 * archived, this reads the ones it missed through Graph: newest first, back to the newest message
 * from a person already archived (or `limit` messages in a chat seen for the first time).
 */
export async function fillChatGap(credentials: Credentials, activity: Activity, limit: number): Promise<number> {
    const info = conversationInfo(activity);
    if (info.kind !== "groupChat" || limit <= 0) return 0;
    const stopAt = getStore().newestFromPeopleAt(info.key);
    const { messages } = await readChatMessages(credentials, info.chatId ?? info.key, { limit, stopAt });
    return archiveFromGraph(
        credentials,
        info,
        messages.filter((m) => m.id !== activity.id),
    );
}

/** Reads up to `limit` group chat messages older than the oldest one archived. */
export async function loadOlderMessages(
    credentials: Credentials,
    conversationKey: string,
    limit: number,
): Promise<{ added: number; more: boolean }> {
    const store = getStore();
    const info = store.getConversationInfo(conversationKey);
    if (!info || info.kind !== "groupChat") throw new Error("loading older messages from Teams works for group chats only");
    const { messages, more } = await readChatMessages(credentials, info.chatId ?? info.key, {
        limit,
        before: store.oldestAt(info.key),
    });
    return { added: await archiveFromGraph(credentials, info, messages), more };
}

// ---- embeddings ---------------------------------------------------------

interface EmbedResponse {
    data?: Array<{ embedding?: number[] }>;
    model?: string;
}

async function embed(texts: string[]): Promise<{ vectors: number[][]; model: string }> {
    const response = await NativeAPI.localApi("embeddings/embed", { input: texts } as never);
    const body = (await response.json().catch(() => ({}))) as EmbedResponse & { error?: string };
    if (!response.ok || !body.data?.length) throw new Error(body.error || `embeddings/embed answered HTTP ${response.status}`);
    return { vectors: body.data.map((d) => d.embedding ?? []), model: body.model || "unknown" };
}

interface WorkerState {
    timer?: NodeJS.Timeout;
    running: boolean;
    lastPurgeAt: number;
    lastErrorLogAt: number;
    retention: { messageDays: number; fileDays: number };
}

function workerState(): WorkerState {
    const global = globalThis as Record<string, unknown>;
    global[WORKER_KEY] ??= { running: false, lastPurgeAt: 0, lastErrorLogAt: 0, retention: { messageDays: 0, fileDays: 0 } };
    return global[WORKER_KEY] as WorkerState;
}

async function workOnce(): Promise<void> {
    const worker = workerState();
    if (worker.running) return;
    worker.running = true;
    try {
        const store = getStore();
        store.buildChunks(CHUNK_MESSAGES, CHUNK_CHARS, CHUNK_SETTLE_MS);
        for (let batch = store.unembeddedChunks(16); batch.length; batch = store.unembeddedChunks(16)) {
            const { vectors, model } = await embed(batch.map((c) => c.text));
            batch.forEach((chunk, i) => vectors[i]?.length && store.setEmbedding(chunk.id, vectors[i], model));
            if (vectors.length < batch.length) break;
        }
        if (Date.now() - worker.lastPurgeAt > PURGE_INTERVAL_MS) {
            worker.lastPurgeAt = Date.now();
            const { messageDays, fileDays } = worker.retention;
            const result = store.purge(messageDays, fileDays);
            removeFiles(result.files);
            if (result.messages || result.files.length) {
                log("INFO", `Retention removed ${result.messages} messages and ${result.files.length} file copies`);
            }
        }
    } catch (error) {
        if (Date.now() - worker.lastErrorLogAt > 3_600_000) {
            worker.lastErrorLogAt = Date.now();
            log("WARN", "Archive background work failed (search by meaning waits; keyword search still works)", error);
        }
    } finally {
        worker.running = false;
    }
}

export function startArchiveWorker(retention: { messageDays: number; fileDays: number }): void {
    const worker = workerState();
    worker.retention = retention;
    worker.lastPurgeAt = 0;
    if (worker.timer) clearInterval(worker.timer);
    worker.timer = setInterval(() => void workOnce(), WORKER_INTERVAL_MS);
    worker.timer.unref?.();
    void workOnce();
}

export function stopArchiveWorker(): void {
    const worker = workerState();
    if (worker.timer) clearInterval(worker.timer);
    worker.timer = undefined;
}

// ---- search -------------------------------------------------------------

export interface HistoryQuery extends SearchFilters {
    query?: string;
    aroundId?: number;
    limit?: number;
}

export interface HistoryResult {
    mode: "keyword+meaning" | "keyword" | "latest" | "around";
    results: StoredMessage[];
    note?: string;
}

/** Keyword and meaning search fused; browsing when there is no query; a window around one message. */
export async function searchHistory(input: HistoryQuery): Promise<HistoryResult> {
    const store = getStore();
    const limit = Math.min(Math.max(Math.round(input.limit ?? 20), 1), 100);
    if (input.aroundId) {
        const half = Math.ceil(limit / 2);
        return { mode: "around", results: store.around(input.aroundId, half, half) };
    }
    const query = input.query?.trim();
    if (!query) return { mode: "latest", results: store.latest(input, limit) };

    const keyword = store.keywordSearch(query, input, limit * 2).map((ids) => ids.map((id) => [id]));
    let meaning: number[][] = [];
    let note: string | undefined;
    try {
        const { vectors, model } = await embed([query]);
        meaning = store.vectorSearch(vectors[0], model, input, limit);
    } catch (error) {
        note = `Search by meaning was skipped: ${error instanceof Error ? error.message : String(error)}`;
    }
    const ids = fuseRankings([...keyword, meaning]).slice(0, limit);
    return { mode: meaning.length ? "keyword+meaning" : "keyword", results: store.getMessages(ids), note };
}
