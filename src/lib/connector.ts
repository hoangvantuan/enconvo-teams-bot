/** Sends activities back to Teams through the Bot Connector REST API. */
import type { IAdaptiveCard } from "@microsoft/teams.cards";
import { ADAPTIVE_CARD } from "./cards.js";
import { log } from "./config.js";
import { applyMentions, type ChannelAccount, type GraphChatMessage, splitMessage } from "./teams.js";

const BOT_FRAMEWORK_SCOPE = "https://api.botframework.com/.default";

export interface Credentials {
    appId: string;
    appPassword: string;
    tenantId: string;
}

const GRAPH_SCOPE = "https://graph.microsoft.com/.default";
const TOKENS_KEY = "__enconvo_teams_bot_tokens__";

function tokenCache(): Map<string, { token: string; expiresAt: number }> {
    const global = globalThis as Record<string, unknown>;
    global[TOKENS_KEY] ??= new Map();
    return global[TOKENS_KEY] as Map<string, { token: string; expiresAt: number }>;
}

async function getToken(credentials: Credentials, scope: string, tenant: string): Promise<string> {
    const key = `${tenant}|${credentials.appId}|${scope}`;
    const cached = tokenCache().get(key);
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "client_credentials",
            client_id: credentials.appId,
            client_secret: credentials.appPassword,
            scope,
        }),
    });
    const body = (await response.json().catch(() => ({}))) as {
        access_token?: string;
        expires_in?: number;
        error?: string;
        error_description?: string;
    };
    if (!response.ok || !body.access_token) {
        const reason = body.error_description?.split("\r\n")[0] || body.error || `HTTP ${response.status}`;
        throw new Error(`Microsoft sign-in for the bot failed: ${reason}`);
    }
    tokenCache().set(key, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 });
    return body.access_token;
}

export function getBotToken(credentials: Credentials): Promise<string> {
    return getToken(credentials, BOT_FRAMEWORK_SCOPE, credentials.tenantId || "botframework.com");
}

/**
 * Whether the bot may read every message in a group chat or a team's channels, i.e. whether the
 * RSC permission was granted there. Tries to read one message through Microsoft Graph with the bot's
 * own app token: Graph allows it only when the grant exists.
 */
export async function checkMessageAccess(
    credentials: Credentials,
    target: { kind: "groupChat"; chatId: string } | { kind: "channel"; teamGroupId: string; channelId: string },
): Promise<{ granted: boolean | undefined; detail: string }> {
    if (!credentials.tenantId) return { granted: undefined, detail: "needs Tenant ID in Settings to check" };
    const url =
        target.kind === "groupChat"
            ? `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(target.chatId)}/messages?$top=1`
            : `https://graph.microsoft.com/v1.0/teams/${encodeURIComponent(target.teamGroupId)}/channels/${encodeURIComponent(target.channelId)}/messages?$top=1`;
    try {
        const token = await getToken(credentials, GRAPH_SCOPE, credentials.tenantId);
        const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        if (response.ok) return { granted: true, detail: "Graph lets the bot read messages here" };
        const body = (await response.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
        const reason = [body.error?.code, body.error?.message?.split(".")[0]].filter(Boolean).join(": ") || `HTTP ${response.status}`;
        if (response.status === 403) return { granted: false, detail: reason };
        return { granted: undefined, detail: reason };
    } catch (error) {
        return { granted: undefined, detail: error instanceof Error ? error.message : String(error) };
    }
}

/** Pause between two reads of a chat: Graph allows one request per second for a chat. */
export const PAGE_DELAY_MS = 1_000;
/** Longest wait one retry takes, however long Teams asks for. */
export const MAX_RETRY_WAIT_MS = 10_000;
/** How many times one page is tried again after a 429 or a 503. */
export const MAX_RETRIES_PER_PAGE = 2;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The retry-after header in milliseconds: a number of seconds, or an HTTP date. */
function retryAfterMs(response: Response): number | undefined {
    const header = response.headers.get("retry-after")?.trim();
    if (!header) return undefined;
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
    const at = Date.parse(header);
    return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

interface GraphPage {
    value?: GraphChatMessage[];
    "@odata.nextLink"?: string;
}

/** One page as Teams answered it: the page, or the HTTP status it was refused with (none for a network or parse error). */
type PageAnswer = { body: GraphPage; status?: undefined } | { body?: undefined; status?: number };

/**
 * Reads one page of messages, waiting as Teams asks (Retry-After) and trying again while it answers 429
 * or 503. No `body` means the page stayed unread (the pages read before it still count); `status` then
 * tells what Teams last answered for it.
 */
async function readPage(url: string, token: string, sleep: (ms: number) => Promise<void>): Promise<PageAnswer> {
    for (let attempt = 0; attempt <= MAX_RETRIES_PER_PAGE; attempt++) {
        let response: Response;
        try {
            response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        } catch {
            return {};
        }
        const askedToWait = response.status === 429 || response.status === 503;
        if (!askedToWait) {
            if (!response.ok) return { status: response.status };
            try {
                return { body: (await response.json()) as GraphPage };
            } catch {
                return {};
            }
        }
        if (attempt === MAX_RETRIES_PER_PAGE) return { status: response.status };
        const asked = retryAfterMs(response) ?? PAGE_DELAY_MS;
        await sleep(Math.min(asked, MAX_RETRY_WAIT_MS));
    }
    return {};
}

/** What a read of the chat answered, and how much of it is missing. */
export interface ReadChatMessagesResult {
    messages: GraphChatMessage[];
    /** Older messages were left unread because `limit` was reached. */
    more: boolean;
    /** Some page could not be read, so `messages` is only part of the chat as far as it was read. */
    incomplete: boolean;
    /** When `incomplete` because Teams refused a page: the HTTP status it answered (unset for a network or parse error). */
    status?: number;
}

/**
 * Reads a group chat's messages through Microsoft Graph, newest first, 50 a page, with the bot's own
 * app token (allowed where the RSC permission ChatMessage.Read.Chat was granted).
 * - `before`: only messages sent before this time.
 * - `stopAt`: stop at the first message sent before this time (Graph cannot filter "after").
 * - `limit`: most messages to read. `more` tells whether older messages were left unread.
 * - `sleep`: how to wait; tests pass one that only records the time asked for.
 * A page that cannot be read ends the read with `incomplete: true` and the messages read so far,
 * instead of losing them to a throw.
 */
export async function readChatMessages(
    credentials: Credentials,
    chatId: string,
    options: { limit: number; before?: string; stopAt?: string; sleep?: (ms: number) => Promise<void> },
): Promise<ReadChatMessagesResult> {
    if (!credentials.tenantId) throw new Error("reading messages from Teams needs the Tenant ID in Settings");
    // Written out as Graph documents it ($ kept, spaces as %20).
    let query = "$top=50&$orderby=createdDateTime%20desc";
    if (options.before) query += `&$filter=createdDateTime%20lt%20${new Date(options.before).toISOString()}`;
    const url = `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/messages?${query}`;
    const token = await getToken(credentials, GRAPH_SCOPE, credentials.tenantId);
    const { stopped: _stopped, ...result } = await readMessages(token, url, {
        limit: options.limit,
        stopAt: options.stopAt,
        sleep: options.sleep ?? defaultSleep,
    });
    return result;
}

/**
 * Reads the replies of one channel thread through Microsoft Graph, newest first, 50 a page, then its root
 * post when `includeRoot` is set and the replies were read to their end (no `stopAt` reached, nothing
 * left over the limit, no page refused). The root counts toward `limit`: when it does not fit, `more` is
 * set instead. A root that cannot be read sets `incomplete` and keeps the replies.
 * Graph supports only `$top` on replies; they come newest first.
 */
export async function readThreadMessages(
    credentials: Credentials,
    thread: { teamGroupId: string; channelId: string; rootId: string },
    options: { limit: number; stopAt?: string; includeRoot: boolean; sleep?: (ms: number) => Promise<void> },
): Promise<ReadChatMessagesResult> {
    if (!credentials.tenantId) throw new Error("reading messages from Teams needs the Tenant ID in Settings");
    const sleep = options.sleep ?? defaultSleep;
    const rootUrl =
        `https://graph.microsoft.com/v1.0/teams/${encodeURIComponent(thread.teamGroupId)}` +
        `/channels/${encodeURIComponent(thread.channelId)}/messages/${encodeURIComponent(thread.rootId)}`;
    const token = await getToken(credentials, GRAPH_SCOPE, credentials.tenantId);
    const { stopped, ...read } = await readMessages(token, `${rootUrl}/replies?$top=50`, { limit: options.limit, stopAt: options.stopAt, sleep });
    if (!options.includeRoot || stopped || read.more || read.incomplete) return read;
    if (read.messages.length >= options.limit) return { ...read, more: true };
    await sleep(PAGE_DELAY_MS);
    const answer = await readPage(rootUrl, token, sleep);
    if (!answer.body) {
        const refused = answer.status === undefined ? {} : { status: answer.status };
        return { ...read, incomplete: true, ...refused };
    }
    return { ...read, messages: [...read.messages, answer.body as unknown as GraphChatMessage] };
}

/**
 * The paging loop both readers share: follows `@odata.nextLink` from `firstUrl`, pausing `PAGE_DELAY_MS`
 * between requests. `stopped` tells that a message older than `stopAt` ended the read.
 */
async function readMessages(
    token: string,
    firstUrl: string,
    options: { limit: number; stopAt?: string; sleep: (ms: number) => Promise<void> },
): Promise<ReadChatMessagesResult & { stopped: boolean }> {
    const { sleep } = options;
    let url: string | undefined = firstUrl;
    const stopAt = options.stopAt ? Date.parse(options.stopAt) : undefined;
    const messages: GraphChatMessage[] = [];
    let page = 0;
    while (url) {
        if (page > 0) await sleep(PAGE_DELAY_MS);
        page++;
        const answer = await readPage(url, token, sleep);
        const body = answer.body;
        if (!body) {
            const refused = answer.status === undefined ? {} : { status: answer.status };
            return { messages, more: false, incomplete: true, stopped: false, ...refused };
        }
        for (const message of body.value ?? []) {
            if (stopAt !== undefined && Date.parse(message.createdDateTime) < stopAt) {
                return { messages, more: false, incomplete: false, stopped: true };
            }
            if (messages.length >= options.limit) return { messages, more: true, incomplete: false, stopped: false };
            messages.push(message);
        }
        url = body["@odata.nextLink"];
    }
    return { messages, more: false, incomplete: false, stopped: false };
}

export interface ConversationRef {
    serviceUrl: string;
    conversationId: string;
    replyToId?: string;
}

/**
 * Posts an activity (a reply when `ref.replyToId` is set); with `PUT`, replaces the activity `ref.replyToId`
 * names instead.
 */
async function post(credentials: Credentials, ref: ConversationRef, activity: Record<string, unknown>, method: "POST" | "PUT" = "POST"): Promise<string | undefined> {
    const base = ref.serviceUrl.replace(/\/$/, "");
    const conversation = encodeURIComponent(ref.conversationId);
    const url = ref.replyToId
        ? `${base}/v3/conversations/${conversation}/activities/${encodeURIComponent(ref.replyToId)}`
        : `${base}/v3/conversations/${conversation}/activities`;
    const response = await fetch(url, {
        method,
        headers: {
            Authorization: `Bearer ${await getBotToken(credentials)}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(activity),
    });
    if (!response.ok) {
        const text = (await response.text().catch(() => "")).slice(0, 300);
        throw Object.assign(new Error(`Teams rejected the ${activity.type} activity${method === "PUT" ? " update" : ""}: HTTP ${response.status} ${text}`), {
            status: response.status,
        });
    }
    const body = (await response.json().catch(() => ({}))) as { id?: string };
    return body.id;
}

/**
 * Posts one part of a message through `send`, as Teams Extended Markdown (tables, fenced code, images and
 * math render; HTML does not). Mentions go along when the part names members; when Teams refuses them as
 * a bad request (HTTP 400, so nothing was posted), the part goes again without them.
 */
async function postPart<T>(part: string, members: ChannelAccount[], send: (activity: Record<string, unknown>) => Promise<T>): Promise<T> {
    const plain = { type: "message", text: part, textFormat: "extendedmarkdown" };
    const mentioned = applyMentions(part, members);
    if (!mentioned.entities.length) return send(plain);
    try {
        return await send({ ...plain, text: mentioned.text, entities: mentioned.entities });
    } catch (error) {
        const status = (error as { status?: number }).status;
        if (status !== 400) throw error;
        log("WARN", "Teams refused a message with @mentions; posting it without mentions", error);
        return send(plain);
    }
}

/** The members for @mentions when the text has an `@`; none when it has not, or they cannot be read. */
async function membersFor(credentials: Credentials, ref: ConversationRef, text: string): Promise<ChannelAccount[]> {
    if (!text.includes("@")) return [];
    return getMembers(credentials, ref).catch((error) => {
        log("WARN", "Could not read the conversation's members for @mentions; posting without mentions", error);
        return [];
    });
}

/**
 * Posts the text (split when long) and answers the ids Teams gave the posted messages. When the text
 * has an `@`, each `@<member's full name>` becomes a real mention; if the members cannot be read, or
 * Teams refuses a part with mentions as a bad request (HTTP 400, so nothing was posted), that part goes as plain text.
 */
export async function sendText(credentials: Credentials, ref: ConversationRef, text: string): Promise<string[]> {
    const members = await membersFor(credentials, ref, text);
    return postParts(credentials, ref, splitMessage(text), members);
}

async function postParts(credentials: Credentials, ref: ConversationRef, parts: string[], members: ChannelAccount[]): Promise<string[]> {
    const ids: string[] = [];
    for (const part of parts) {
        const id = await postPart(part, members, (activity) => post(credentials, ref, activity));
        if (id) ids.push(id);
    }
    return ids;
}

/** Where a new channel thread is started: the channel's Bot Framework address and its `19:…@thread.tacv2` id. */
export interface ChannelRef {
    serviceUrl: string;
    channelId: string;
}

/**
 * Starts a new top-level post (a new thread) in a channel with the text, split when long: the first part
 * creates the thread (`POST /v3/conversations`), the rest are posted into it. `@<member's full name>`
 * mentions work in every part, as in {@link sendText}. Answers the new thread's conversation key
 * (`<channel>;messageid=<root>`) and the ids Teams gave the posted messages, the root's first. When a
 * later part fails, the error carries `createdThread` ({@link CreatedThread}). With `card` (already
 * checked, see cards.ts), the post is that one card activity ({@link cardActivity}) instead.
 */
export async function createChannelThread(
    credentials: Credentials,
    channel: ChannelRef,
    text: string,
    card?: IAdaptiveCard,
): Promise<{ conversationId: string; activityIds: string[] }> {
    if (card) {
        // A card is one activity: never split, no @mentions.
        const { conversationId, rootId } = threadKey(channel, await postThreadRoot(credentials, channel, cardActivity(text, card)));
        return { conversationId, activityIds: [rootId] };
    }
    const members = await membersFor(credentials, { serviceUrl: channel.serviceUrl, conversationId: channel.channelId }, text);
    const [first, ...rest] = splitMessage(text);
    const created = await postPart(first, members, (activity) => postThreadRoot(credentials, channel, activity));
    const { conversationId, rootId } = threadKey(channel, created);
    const ref = { serviceUrl: channel.serviceUrl, conversationId };
    const activityIds = [rootId];
    const posted = [first];
    try {
        for (const part of rest) {
            const id = await postPart(part, members, (activity) => post(credentials, ref, activity));
            if (id) activityIds.push(id);
            posted.push(part);
        }
    } catch (error) {
        // The thread exists now: the caller must learn its key, or a retry starts a second post.
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
            createdThread: { conversationId, activityIds, postedText: posted.join("\n") } satisfies CreatedThread,
        });
    }
    return { conversationId, activityIds };
}

/** Creates the root post of a new channel thread (`POST /v3/conversations`) with `activity`; answers what Teams answered. */
async function postThreadRoot(
    credentials: Credentials,
    channel: ChannelRef,
    activity: Record<string, unknown>,
): Promise<{ id?: string; activityId?: string }> {
    const response = await fetch(`${channel.serviceUrl.replace(/\/$/, "")}/v3/conversations`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${await getBotToken(credentials)}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ isGroup: true, channelData: { channel: { id: channel.channelId } }, activity }),
    });
    if (!response.ok) {
        const body = (await response.text().catch(() => "")).slice(0, 300);
        throw Object.assign(new Error(`Teams rejected the new channel thread: HTTP ${response.status} ${body}`), {
            status: response.status,
        });
    }
    return (await response.json().catch(() => ({}))) as { id?: string; activityId?: string };
}

/** The new thread's key (`<channel>;messageid=<root>`) and root id from what Teams answered to the create. */
function threadKey(channel: ChannelRef, created: { id?: string; activityId?: string }): { conversationId: string; rootId: string } {
    const rootId = created.activityId ?? /;messageid=(\d+)/.exec(created.id ?? "")?.[1];
    if (!rootId) throw new Error("Teams created the channel thread but answered no id for it");
    const conversationId = created.id?.includes(";messageid=") ? created.id : `${channel.channelId};messageid=${rootId}`;
    return { conversationId, rootId };
}

/**
 * The one activity that carries a card: `text` as the notification preview (`summary`), the card as an
 * Adaptive Card attachment. `text` is not shown as a message body, so the content does not show twice.
 */
export function cardActivity(text: string, card: IAdaptiveCard): Record<string, unknown> {
    return { type: "message", summary: text, attachments: [{ contentType: ADAPTIVE_CARD, content: card }] };
}

/** Posts one card activity ({@link cardActivity}) and answers the id Teams gave it. The card is never split. */
export async function sendCard(credentials: Credentials, ref: ConversationRef, text: string, card: IAdaptiveCard): Promise<string[]> {
    const id = await post(credentials, ref, cardActivity(text, card));
    return id ? [id] : [];
}

/**
 * Replaces the card activity `activityId` the bot posted with {@link cardActivity}(`text`, `card`), for
 * everyone in the conversation (`PUT /v3/conversations/{id}/activities/{activityId}`). Throws as a post does.
 */
export async function updateCard(credentials: Credentials, ref: ConversationRef, activityId: string, text: string, card: IAdaptiveCard): Promise<void> {
    await post(credentials, { serviceUrl: ref.serviceUrl, conversationId: ref.conversationId, replyToId: activityId }, { ...cardActivity(text, card), id: activityId }, "PUT");
}

/** On an error thrown by {@link createChannelThread} after the root post was created: the thread and what was posted. */
export interface CreatedThread {
    conversationId: string;
    activityIds: string[];
    postedText: string;
}

const MEMBER_PAGE_SIZE = 500;
const MAX_MEMBER_PAGES = 20;

/**
 * The members of the conversation (for a channel thread, of the channel), with their `29:` ids. Read
 * page by page, as Microsoft asks for teams and channels, up to 20 pages.
 */
async function getMembers(credentials: Credentials, ref: ConversationRef): Promise<ChannelAccount[]> {
    const conversation = encodeURIComponent(ref.conversationId.replace(/;messageid=.*$/, ""));
    const members: ChannelAccount[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_MEMBER_PAGES; page++) {
        const next = token ? `&continuationToken=${encodeURIComponent(token)}` : "";
        const body = await get<{ members?: ChannelAccount[]; continuationToken?: string }>(
            credentials,
            ref.serviceUrl,
            `/v3/conversations/${conversation}/pagedmembers?pageSize=${MEMBER_PAGE_SIZE}${next}`,
        );
        if (Array.isArray(body.members)) members.push(...body.members);
        token = body.continuationToken;
        if (!token) break;
    }
    return members;
}

export async function sendTyping(credentials: Credentials, ref: ConversationRef): Promise<void> {
    await post(credentials, { ...ref, replyToId: undefined }, { type: "typing" });
}

async function get<T>(credentials: Credentials, serviceUrl: string, route: string): Promise<T> {
    const response = await fetch(`${serviceUrl.replace(/\/$/, "")}${route}`, {
        headers: { Authorization: `Bearer ${await getBotToken(credentials)}` },
    });
    if (!response.ok) throw new Error(`Teams answered HTTP ${response.status} for ${route}`);
    return (await response.json()) as T;
}

/** The team's name and the names of its channels (the General channel has none and shares the team id). */
export async function getTeamChannels(
    credentials: Credentials,
    serviceUrl: string,
    teamId: string,
): Promise<{ teamName?: string; aadGroupId?: string; channels: Map<string, string> }> {
    const team = encodeURIComponent(teamId);
    const details = await get<{ name?: string; aadGroupId?: string }>(credentials, serviceUrl, `/v3/teams/${team}`).catch(
        () => ({}) as { name?: string; aadGroupId?: string },
    );
    const list = await get<{ conversations?: Array<{ id: string; name?: string }> }>(
        credentials,
        serviceUrl,
        `/v3/teams/${team}/conversations`,
    ).catch(() => ({ conversations: [] }));
    const channels = new Map((list.conversations ?? []).map((c) => [c.id, c.name || "General"]));
    return { teamName: details.name, aadGroupId: details.aadGroupId, channels };
}

/**
 * Hosts whose attachment URLs need the bot's own token: the Bot Connector's, named exactly. Anyone can
 * create a name under trafficmanager.net, so only smba.trafficmanager.net gets the token.
 */
export function needsBotToken(url: string): boolean {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:") return false;
        return parsed.hostname === "smba.trafficmanager.net" || parsed.hostname.endsWith(".botframework.com");
    } catch {
        return false;
    }
}

/**
 * Whether the bot may fetch an attachment URL at all: https to a named host, never an IP address or this
 * computer, so a message cannot make the bot reach the local network. (A name that resolves to a private
 * address is not caught.)
 */
export function mayDownload(url: string): boolean {
    try {
        const { protocol, hostname } = new URL(url);
        if (protocol !== "https:") return false;
        const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
        if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
        if (/^[\d.]+$/.test(host) || host.includes(":")) return false;
        return host.includes(".");
    } catch {
        return false;
    }
}

/** Downloads one attachment, refusing anything over `maxBytes`. */
export async function downloadAttachment(credentials: Credentials, url: string, maxBytes: number): Promise<Buffer> {
    if (!mayDownload(url)) throw new Error("the link is not an https address the bot may fetch");
    const headers: Record<string, string> = {};
    if (needsBotToken(url)) headers.Authorization = `Bearer ${await getBotToken(credentials)}`;
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`download answered HTTP ${response.status}`);
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > maxBytes) throw new Error(`file is ${Math.round(length / 1_048_576)} MB, over the limit`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error("file is over the size limit");
    return buffer;
}
