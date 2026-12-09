/**
 * Ties the SQLite store to Teams and Enconvo: records activities, keeps files,
 * names channels, builds embeddings in the background, and answers searches.
 */
import { NativeAPI } from "@enconvo/api";
import fs from "fs";
import path from "path";
import { type BackfillDeps, fillGapsTick, GAP_START, gapCursorAfter, mergeGapCursor } from "./backfill.js";
import { DATA_DIR, log } from "./config.js";
import { sweepFileCache } from "./filecache.js";
import { type Credentials, downloadAttachment, getTeamChannels, needsBotToken, readChatMessages, readThreadMessages } from "./connector.js";
import { type ConversationInfo, fuseRankings, isoTime, type SearchFilters, Store, type StoredFile, type StoredMessage } from "./store.js";
import {
    type Activity,
    type ChangeKind,
    changeKind,
    cleanText,
    conversationKey,
    conversationKind,
    type GraphChatMessage,
    graphMessageToActivity,
    isCardAction,
    mentionsBot,
    quoteLine,
    quotedReferences,
    threadRootId,
} from "./teams.js";

// Enconvo's API server outlives plugin updates, and so does whatever is kept on globalThis. Bump the
// version when Store changes so new code never reuses an instance of the old class.
const STORE_KEY = "__enconvo_teams_bot_store_v8__";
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

/**
 * What an activity tells about its conversation. Pass only activities Teams delivered (token-verified):
 * their `serviceUrl` is stored and later used to send to the conversation on the bot's own. Only a Bot
 * Connector host is kept, since every send carries the bot's token there (a tenant-issued token does not
 * vouch for the serviceUrl).
 */
export function conversationInfo(activity: Activity): ConversationInfo {
    const kind = conversationKind(activity);
    const key = conversationKey(activity);
    const data = activity.channelData;
    const serviceUrl = activity.serviceUrl && needsBotToken(activity.serviceUrl) ? activity.serviceUrl : undefined;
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
            serviceUrl,
        };
    }
    if (kind === "groupChat") return { key, kind, name: activity.conversation?.name, chatId: key, serviceUrl };
    return { key, kind, name: `1-1 · ${activity.from?.name ?? "?"}`, serviceUrl };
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

/** How much of a quoted message a reply carries in its text. */
const QUOTE_TEXT_MAX_CHARS = 1500;

/**
 * A message's text as the archive keeps it: cleanText, with each quote of an earlier message the archive
 * holds swapped for that whole message (Teams shows only a preview, often an icon) and the files it
 * carried. Answers those files too, so the agent is handed them with the reply.
 */
function messageText(activity: Activity, conversationKey: string, store: Store = getStore()): { text: string; quotedFiles: StoredFile[] } {
    let text = cleanText(activity, pressedCardTitle(activity, conversationKey, store));
    const quotedFiles: StoredFile[] = [];
    for (const ref of quotedReferences(activity)) {
        const id = store.findByActivity(ref.id, conversationKey);
        const original = id === undefined ? undefined : store.getMessages([id])[0];
        if (!original) continue;
        const words = original.text.length > QUOTE_TEXT_MAX_CHARS ? `${original.text.slice(0, QUOTE_TEXT_MAX_CHARS)}…` : original.text;
        const files = original.files ?? [];
        const fileLine = files.length
            ? `\n[files of the quoted message: ${files.map((f) => (f.url && !f.path ? `${f.name} (${f.url})` : f.name)).join(", ")}]`
            : "";
        const line = quoteLine({ sender: original.senderName, preview: words }) + fileLine;
        text = text.replace(quoteLine(ref), () => line);
        quotedFiles.push(...files);
    }
    return { text, quotedFiles };
}

/** For a card button press: the first line of the archived message it was pressed on (the card), if archived. */
function pressedCardTitle(activity: Activity, conversationKey: string, store: Store): string | undefined {
    if (!isCardAction(activity) || !activity.replyToId) return undefined;
    const id = store.findByActivity(activity.replyToId, conversationKey);
    const card = id === undefined ? undefined : store.getMessages([id])[0];
    // Heading and bold markers say nothing about which card it was.
    return card?.text.split("\n")[0].replace(/^\s*#+\s*/, "").replace(/\*\*|__/g, "").trim();
}

/**
 * Stores an incoming message and its files; a repeat delivery keeps what the first one stored.
 * `quotedFiles` are the files of the earlier messages it quotes.
 */
export async function recordIncoming(
    credentials: Credentials,
    activity: Activity,
): Promise<{ id: number; info: ConversationInfo; files: StoredFile[]; quotedFiles?: StoredFile[] }> {
    const store = getStore();
    const info = await nameChannel(credentials, activity, conversationInfo(activity));
    // Teams pushing a message the gap read has already archived: same message, so its files are kept
    // once. (Both paths can run at the same time for one message.)
    const known = activity.id ? store.findByActivity(activity.id, info.key) : undefined;
    const { text, quotedFiles } = messageText(activity, info.key);
    const id = store.addMessage({
        conversation: info,
        activityId: activity.id,
        senderId: activity.from?.aadObjectId || activity.from?.id,
        senderName: activity.from?.name || "Teams user",
        mentionsBot: mentionsBot(activity),
        text,
        createdAt: activity.timestamp,
        raw: activity,
    });
    if (known !== undefined) return { id, info, files: store.getMessages([id])[0]?.files ?? [], quotedFiles };
    const files = await saveAttachments(credentials, activity, id);
    return { id, info, files, quotedFiles };
}

function safeName(name: string): string {
    return name.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 120) || "file";
}

/**
 * Keeps the files on a message:
 * - pasted images are downloaded (Bot Framework URLs, read with the bot token);
 * - every other file lives in OneDrive or SharePoint, so only its name and link are kept, and the agent
 *   reads the link with whatever tools it has. 1:1 uploads are not downloaded either: from 2027-03-01
 *   Teams' downloadUrl needs a certificate-backed token.
 */
async function saveAttachments(credentials: Credentials, activity: Activity, messageId: number): Promise<StoredFile[]> {
    const store = getStore();
    const saved: StoredFile[] = [];
    const known = new Set(store.fileNames(messageId));
    for (const [index, attachment] of (activity.attachments ?? []).entries()) {
        const type = attachment.contentType ?? "";
        if (type === "text/html" || type.startsWith("application/vnd.microsoft.card")) continue;
        const content = (attachment.content ?? {}) as { fileType?: string };
        const downloadUrl = type.startsWith("image/") ? attachment.contentUrl : undefined;
        const name = attachment.name || `${type.startsWith("image/") ? "image" : "file"}-${index + 1}${content.fileType ? `.${content.fileType}` : ""}`;
        if (known.has(name)) continue;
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
        // Another delivery of the same message may have kept this file while the download ran.
        if (store.fileNames(messageId).includes(name)) continue;
        known.add(name);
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

/** A change made in Teams and applied to the archive. */
export interface AppliedChange {
    /** The changed message: as it was before a delete, as it is now after an edit or restore. */
    message: StoredMessage;
    change: ChangeKind;
    /** The new text of an edited or restored message. */
    text?: string;
}

/**
 * Applies an edit, delete or restore made in Teams. Answers what changed, or undefined when the
 * message is not in the archive (or was already deleted there).
 */
export function recordChange(activity: Activity, store: Store = getStore()): AppliedChange | undefined {
    const change = changeKind(activity);
    if (!activity.id || !change) return undefined;
    const id = store.findByActivity(activity.id, conversationKey(activity)) ?? store.findByActivity(activity.id);
    if (!id) return undefined;
    if (change === "deleted") {
        // Read first: a deleted message no longer comes back from getMessages.
        const message = store.getMessages([id])[0];
        removeFiles(store.deleteMessage(id));
        return message && { message, change };
    }
    // A late edit of a deleted message must not bring it back: only a restore does.
    if (change === "edited" && !store.getMessages([id])[0]) return undefined;
    const { text } = messageText(activity, conversationInfo(activity).key, store);
    store.editMessage(id, text, activity);
    const message = store.getMessages([id])[0];
    return message && { message, change, text };
}

// ---- messages Teams did not send ---------------------------------------

/**
 * Archives messages read through Graph, oldest first; skips those already archived. Answers how many were
 * added, and how many of those @mention the bot: those are the ones left unanswered.
 */
async function archiveFromGraph(
    credentials: Credentials,
    info: ConversationInfo,
    messages: GraphChatMessage[],
): Promise<{ added: number; mentions: number }> {
    const store = getStore();
    const chatId = info.chatId ?? info.key;
    let added = 0;
    let mentions = 0;
    const oldestFirst = [...messages].sort((a, b) => Date.parse(a.createdDateTime) - Date.parse(b.createdDateTime));
    for (const message of oldestFirst) {
        if (store.findByActivity(message.id, info.key)) continue;
        const read = graphMessageToActivity(message, { id: chatId, tenantId: credentials.tenantId }, { appId: credentials.appId });
        if (!read) continue;
        // A channel thread's message is kept under the thread's key, as a channel message.
        const activity: Activity =
            info.kind === "channel"
                ? {
                      ...read,
                      conversation: { ...read.conversation, id: info.key, conversationType: "channel" },
                      channelData: { channel: { id: chatId }, team: { aadGroupId: info.teamGroupId } },
                  }
                : read;
        await recordIncoming(credentials, activity);
        added++;
        if (mentionsBot(activity)) mentions++;
    }
    return { added, mentions };
}

/** What the Graph copy of the message being handled added to what Teams delivered: its text and all its files. */
export interface CompletedMessage {
    text: string;
    files: StoredFile[];
}

/**
 * Teams delivers some messages to the bot without their attachments: a card added with a message extension
 * comes as an empty placeholder, and a file posted in a group chat or channel can be missing altogether. The
 * gap read already holds the Graph copy of the @mention being handled, which has them; this adds its cards
 * (as text) and files to the archived message. Answers what changed, or undefined when the Graph copy
 * brings nothing Teams had not delivered (the usual case, and every later read of the same message).
 */
async function completeFromGraph(
    credentials: Credentials,
    info: ConversationInfo,
    activity: Activity,
    messages: GraphChatMessage[],
): Promise<CompletedMessage | undefined> {
    const message = activity.id ? messages.find((m) => m.id === activity.id) : undefined;
    if (!message || !activity.id) return undefined;
    const store = getStore();
    const id = store.findByActivity(activity.id, info.key);
    if (!id) return undefined;
    const read = graphMessageToActivity(message, { id: info.chatId ?? info.key, tenantId: credentials.tenantId }, { appId: credentials.appId });
    const isExtra = (type?: string) => Boolean(type) && type !== "text/html";
    const delivered = new Set((activity.attachments ?? []).map((a) => a.contentType).filter(isExtra));
    const missing = (read?.attachments ?? []).filter((a) => isExtra(a.contentType) && !delivered.has(a.contentType));
    if (!missing.length) return undefined;
    // Teams' own text stays (it is what the person typed, mentions and all); only the attachments are added.
    const completed: Activity = { ...activity, attachments: [...(activity.attachments ?? []), ...missing] };
    const before = store.getMessages([id])[0];
    const { text } = messageText(completed, info.key);
    const added = await saveAttachments(credentials, completed, id);
    if (text === before?.text && !added.length) return undefined;
    store.editMessage(id, text, completed, { edited: false });
    return { text, files: store.getMessages([id])[0]?.files ?? [] };
}

/** What a gap read did; `completed` is set when it filled in the @mention being handled (see completeFromGraph). */
export interface GapResult {
    added: number;
    truncated: boolean;
    completed?: CompletedMessage;
}

/**
 * Reads a group chat's missed messages through Graph: newest first, back to the last boundary a
 * complete read reached (or the newest message from a person already archived, as 1.2 did — leaving out
 * the message being handled, which is archived just before this read, or the read would stop at it), or
 * `limit` messages in a chat nobody has read yet.
 *
 * It is a safety net now that Teams delivers a group chat's messages itself: it catches what arrived while
 * the bot was off, the Mac slept or the tunnel dropped.
 *
 * `truncated` tells the caller that messages may be missing: Graph refused a page, or the limit cut the
 * read short of the boundary while something new was found. A read that turned up nothing but messages
 * already archived is not reported as missing — Teams delivered that stretch — but what lies below it is
 * still unread, so it is left to the background worker, which walks it down to the boundary.
 */
export async function fillChatGap(
    credentials: Credentials,
    activity: Activity,
    limit: number,
): Promise<GapResult> {
    const info = conversationInfo(activity);
    if (info.kind === "channel" && limit > 0) return fillThreadGap(credentials, activity, info, limit);
    if (info.kind !== "groupChat" || limit <= 0) return { added: 0, truncated: false };
    const store = getStore();
    const previous = store.getState(info.key);
    const stopAt = previous.gapFilledUntil ?? store.newestFromPeopleAt(info.key, activity.id);
    const read = await readChatMessages(credentials, info.chatId ?? info.key, { limit, stopAt });
    const archived = await archiveFromGraph(
        credentials,
        info,
        read.messages.filter((m) => m.id !== activity.id),
    );
    const oldestRead = read.messages.map((m) => isoTime(m.createdDateTime)).sort()[0];
    // The limit cut this read short and nothing in it was new. When the stretch it could not reach
    // already holds messages, Teams delivered that much while the bot was running, so the agent is not
    // told anything is missing: Teams sending a chat in full is the normal case, and a warning on every
    // @mention of a busy chat is noise.
    const deliveredInFull =
        read.more && !archived.added && stopAt !== undefined && oldestRead !== undefined && store.countBetween(info.key, stopAt, oldestRead) > 0;
    const truncated = read.incomplete || (read.more && !deliveredInFull);
    // A read that stopped short — a refused page, or the limit reached — keeps aiming at the same
    // boundary and records where the rest is read from. That holds for a stretch Teams delivered too:
    // delivered there does not mean delivered everywhere, since a tunnel that drops while the bot runs
    // leaves a hole nobody hands over, and the hole sits below the stretch this read did cover. Only a
    // complete read moves the boundary up; the background worker reads the rest and moves it then.
    const cursor = gapCursorAfter(
        read,
        { ...previous, gapFilledUntil: stopAt ?? previous.gapFilledUntil },
        read.more || read.incomplete ? undefined : isoTime(activity.timestamp),
    );
    // Never back down: the background pass may have moved the boundary up, or got further down the
    // stretch, while this read was running.
    store.updateState(info.key, (state) => ({ ...state, ...mergeGapCursor(state, cursor) }), "groupChat");
    const completed = await completeFromGraph(credentials, info, activity, read.messages);
    return { added: archived.added, truncated, ...(completed ? { completed } : {}) };
}

/**
 * Reads a channel thread's earlier messages through Graph on an @mention: its replies newest first, back to
 * the thread's watermark (or the newest message from a person already archived), and its root post when
 * not archived yet, `limit` messages at most. Channels have no background read, so unlike a group chat the
 * watermark moves up to the @mention after any read that was not `incomplete`, one the limit cut short
 * included: otherwise every @mention would read the same newest replies again and never reach the older
 * ones. The agent is told once that older messages were not read, and can search the archive. An
 * `incomplete` read leaves the watermark where it was (on a first read: the boundary it aimed at).
 */
async function fillThreadGap(
    credentials: Credentials,
    activity: Activity,
    info: ConversationInfo,
    limit: number,
): Promise<GapResult> {
    const rootId = info.threadRootId;
    if (!rootId || rootId === activity.id) return { added: 0, truncated: false };
    const store = getStore();
    let teamGroupId = store.getConversationInfo(info.key)?.teamGroupId ?? info.teamGroupId;
    const teamId = activity.channelData?.team?.id;
    if (!teamGroupId && teamId && activity.serviceUrl) {
        teamGroupId = (await getTeamChannels(credentials, activity.serviceUrl, teamId)).aadGroupId;
    }
    if (!teamGroupId) throw new Error("the team's Microsoft 365 group id is unknown, so the thread cannot be read from Teams");
    const channelId = info.chatId ?? info.key.split(";")[0];
    const stopAt = store.getState(info.key).gapFilledUntil ?? store.newestFromPeopleAt(info.key, activity.id);
    const read = await readThreadMessages(
        credentials,
        { teamGroupId, channelId, rootId },
        { limit, stopAt, includeRoot: !store.findByActivity(rootId, info.key) },
    );
    const archived = await archiveFromGraph(
        credentials,
        { ...info, teamGroupId },
        read.messages.filter((m) => m.id !== activity.id),
    );
    // An incomplete read keeps aiming at the same boundary. A thread read for the first time records the
    // boundary it aimed at: otherwise the next @mention would stop at the replies this read archived and
    // never reach the older replies or the root it could not read.
    const cursor = { gapFilledUntil: read.incomplete ? (stopAt ?? GAP_START) : isoTime(activity.timestamp) };
    store.updateState(info.key, (state) => ({ ...state, ...mergeGapCursor(state, cursor) }), "channel");
    const completed = await completeFromGraph(credentials, { ...info, teamGroupId }, activity, read.messages);
    return { added: archived.added, truncated: read.more || read.incomplete, ...(completed ? { completed } : {}) };
}

/**
 * Reads up to `limit` group chat messages older than the oldest one archived. `incomplete` says a page
 * could not be read (Teams refused it, the network dropped), so the caller must not report that nothing
 * older is left.
 */
export async function loadOlderMessages(
    credentials: Credentials,
    conversationKey: string,
    limit: number,
): Promise<{ added: number; more: boolean; incomplete: boolean }> {
    const store = getStore();
    const info = store.getConversationInfo(conversationKey);
    if (!info || info.kind !== "groupChat") throw new Error("loading older messages from Teams works for group chats only");
    const { messages, more, incomplete } = await readChatMessages(credentials, info.chatId ?? info.key, {
        limit,
        before: store.oldestAt(info.key),
    });
    return { added: (await archiveFromGraph(credentials, info, messages)).added, more, incomplete };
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
    /** When the last failure of a background gap read was logged; one line an hour is enough. */
    lastGapErrorLogAt: number;
    retention: { messageDays: number; fileDays: number; cacheDays?: number };
    /** What the background gap reads use; without credentials the worker only indexes and purges. */
    options: ArchiveWorkerOptions;
    /** When the pass before this one ended; unset until the first one. */
    lastTickAt?: number;
}

/** What the background worker needs to read the group chat messages Teams never sent. */
export interface ArchiveWorkerOptions {
    /** Read from Teams with these; without them nothing is read in the background (the 1.2 way to call this). */
    credentials?: Credentials;
    /** The auto-fetch setting: off reads nothing in the background either. */
    autoFetchGroupContext?: boolean;
    /** Most messages one background read takes (the fetch_messages setting); 0 reads nothing. */
    fetchMessages?: number;
    /** Clock and wait, so the tests and a fake time work. */
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
}

function workerState(): WorkerState {
    const global = globalThis as Record<string, unknown>;
    global[WORKER_KEY] ??= {
        running: false,
        lastPurgeAt: 0,
        lastErrorLogAt: 0,
        lastGapErrorLogAt: 0,
        retention: { messageDays: 0, fileDays: 0 },
        options: {},
    };
    const worker = global[WORKER_KEY] as WorkerState;
    worker.options ??= {};
    worker.lastGapErrorLogAt ??= 0;
    return worker;
}

/**
 * Reads the group chat messages Teams did not deliver: at startup, after the Mac wakes from sleep, and
 * one unfinished gap per pass in between. Nothing read this way is answered — it waits in the archive
 * for the next @mention to see as context, and the log says how many @mentions that left behind.
 */
async function fillGapsInBackground(worker: WorkerState, previousTickAt: number | undefined, nowMs: number): Promise<void> {
    const { credentials, autoFetchGroupContext, fetchMessages, sleep } = worker.options;
    if (!credentials || !fetchMessages || fetchMessages <= 0) return;
    const store = getStore();
    const deps: BackfillDeps = {
        store,
        credentials,
        enabled: autoFetchGroupContext !== false,
        limit: fetchMessages,
        archive: (key, messages) => {
            const info = store.getConversationInfo(key);
            return info ? archiveFromGraph(credentials, info, messages) : Promise.resolve({ added: 0, mentions: 0 });
        },
        sleep,
        log,
    };
    try {
        const report = await fillGapsTick(deps, previousTickAt, nowMs);
        const why = report.mode === "wake" ? "while the Mac slept" : "before the bot started";
        if (report.mode === "startup" || report.mode === "wake") {
            if (report.added || report.missedMentions) {
                log(
                    "INFO",
                    `Read ${report.added} group chat messages missed ${why} in ${report.chats} chat(s); ` +
                        `${report.missedMentions} @mention(s) wait for the next turn`,
                );
            }
        } else if (report.continued && (report.added || report.done)) {
            log(
                "INFO",
                `Read ${report.added} older missed group chat messages in ${report.continued}${report.done ? "; the gap is filled" : ""}`,
            );
        }
    } catch (error) {
        // One line an hour: a chat that keeps failing is reported by its own backoff message, not every pass.
        const nowMs = worker.options.now?.() ?? Date.now();
        if (nowMs - worker.lastGapErrorLogAt > 3_600_000) {
            worker.lastGapErrorLogAt = nowMs;
            log("WARN", "Reading missed group chat messages in the background failed", error);
        }
    }
}

async function workOnce(): Promise<void> {
    const worker = workerState();
    if (worker.running) return;
    worker.running = true;
    const nowMs = worker.options.now?.() ?? Date.now();
    const previousTickAt = worker.lastTickAt;
    try {
        await fillGapsInBackground(worker, previousTickAt, nowMs);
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
            const cached = sweepFileCache(worker.retention.cacheDays ?? 0);
            if (cached) log("INFO", `Removed ${cached} cached copies of linked files not used for ${worker.retention.cacheDays} days`);
        }
    } catch (error) {
        if (Date.now() - worker.lastErrorLogAt > 3_600_000) {
            worker.lastErrorLogAt = Date.now();
            log("WARN", "Archive background work failed (search by meaning waits; keyword search still works)", error);
        }
    } finally {
        // When the pass *ended*: a pass slower than the wake threshold must not look like the Mac waking up.
        worker.lastTickAt = worker.options.now?.() ?? Date.now();
        worker.running = false;
    }
}

/**
 * Starts the background worker: indexes messages for search, applies retention, and reads the group
 * chat messages Teams never sent (see `fillGapsInBackground`).
 * The options are optional: without them, as 1.2 called this, the worker only indexes and purges.
 */
export function startArchiveWorker(
    retention: { messageDays: number; fileDays: number; cacheDays?: number },
    options: ArchiveWorkerOptions = {},
): void {
    const worker = workerState();
    worker.retention = retention;
    worker.options = options;
    worker.lastPurgeAt = 0;
    // Unset, so the first pass reads what was missed while the bot was not running.
    worker.lastTickAt = undefined;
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
