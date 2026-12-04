/**
 * Group chat gaps: stretches of a group chat the bot never received, because it was off, the Mac was
 * asleep or the tunnel was down while people wrote. They are read here in the background — at startup,
 * after the machine wakes from sleep, and one stretch per pass while a gap is longer than one read — so a
 * gap is filled without waiting for the next @mention. (Teams delivers a group chat's messages by itself
 * once the app was installed there with its permission and the chat owner agreed; this worker is the
 * safety net for what Teams could not hand over.)
 *
 * Nothing read this way is answered: what it archives waits in the archive, and the next turn sees it
 * as context. The clock and the wait are passed in, so the tests never wait.
 */
import { type Credentials, PAGE_DELAY_MS, readChatMessages } from "./connector.js";
import { isoTime, type Store } from "./store.js";
import type { GraphChatMessage } from "./teams.js";

/** No boundary known yet: read as far back as the limit reaches. */
export const GAP_START = new Date(0).toISOString();

/** Two passes this much further apart than the worker's interval mean the machine was asleep or off. */
export const WAKE_GAP_MS = 3 * 60_000;

/** How long a chat whose gap read keeps failing is left alone at first; it doubles with each failure. */
export const GAP_RETRY_BASE_MS = 5 * 60_000;

/** The longest a failing chat is left alone: one attempt an hour, so a lasting failure (other than a 403/404 refusal, which pauses the chat) stays visible. */
export const GAP_RETRY_MAX_MS = 60 * 60_000;

/** A chat whose gap reads keep failing: how many in a row, and when to try it again. */
interface GapFailure {
    fails: number;
    retryAt: number;
}

/** Per archive, so each test's store starts with a clean slate and the bot has one. */
const gapFailures = new WeakMap<Store, Map<string, GapFailure>>();

function failuresOf(store: Store): Map<string, GapFailure> {
    let map = gapFailures.get(store);
    if (!map) {
        map = new Map<string, GapFailure>();
        gapFailures.set(store, map);
    }
    return map;
}

/** How long to leave a chat alone after `fails` failed reads in a row: 5 minutes, doubling, at most an hour. */
export function gapRetryDelayMs(fails: number): number {
    if (fails <= 0) return 0;
    return Math.min(GAP_RETRY_BASE_MS * 2 ** (fails - 1), GAP_RETRY_MAX_MS);
}

function noteGapFailure(store: Store, key: string, nowMs: number): number {
    const map = failuresOf(store);
    const fails = (map.get(key)?.fails ?? 0) + 1;
    map.set(key, { fails, retryAt: nowMs + gapRetryDelayMs(fails) });
    return fails;
}

function noteGapProgress(store: Store, key: string): void {
    failuresOf(store).delete(key);
}

/** Graph answers these when the app is not installed in a chat or the chat has not granted its RSC permission; retrying does not heal them. */
function notInstalled(status: number | undefined): boolean {
    return status === 403 || status === 404;
}

/** A chat whose gap read Graph refused with 403/404 (app not installed, or RSC permission not granted): background reads leave it alone. */
function gapReadsPaused(store: Store, key: string): boolean {
    return store.getState(key).gapReadRefused !== undefined;
}

/**
 * Lets background reads take up a chat again after Graph refused it with 403/404: called for every
 * activity Teams sends from the chat, since one arriving means the app is back there. Writes nothing
 * when the chat carries no mark.
 */
export function resumeGapReads(store: Store, key: string): boolean {
    if (!gapReadsPaused(store, key)) return false;
    store.updateState(
        key,
        (current) => {
            const next = { ...current };
            delete next.gapReadRefused;
            return next;
        },
        "groupChat",
    );
    return true;
}

function gapTooSoon(store: Store, key: string, nowMs: number): boolean {
    const failure = failuresOf(store).get(key);
    return Boolean(failure && failure.retryAt > nowMs);
}

/** Where one chat's unfinished gap stands; kept in its conversation state. */
export interface GapCursor {
    /** Read again below this time: the gap was not read down to its end. */
    gapResumeBefore?: string;
    /** Newest message time of the stretch below `gapResumeBefore`; the boundary moves up to it once it is read. */
    gapResumeTop?: string;
    /** Everything sent after this time has been read. */
    gapFilledUntil?: string;
}

/**
 * The gap bookkeeping after one read:
 * - a complete read moves the boundary up to `filledUntil` and forgets the stretch;
 * - a short read leaves the boundary where it was and remembers the oldest message it read (read
 *   below that next time) and the newest (the boundary moves up to it once the bottom is reached);
 * - a read that got nothing at all keeps the stretch it was aiming at, so nothing behind it is lost.
 */
export function gapCursorAfter(
    read: { messages: Array<{ createdDateTime: string }>; more: boolean; incomplete: boolean },
    previous: GapCursor,
    filledUntil: string | undefined,
): GapCursor {
    if (!read.more && !read.incomplete) {
        return { gapFilledUntil: filledUntil ?? previous.gapFilledUntil, gapResumeBefore: undefined, gapResumeTop: undefined };
    }
    const times = read.messages.map((m) => isoTime(m.createdDateTime)).sort();
    if (!times.length) {
        return {
            gapFilledUntil: previous.gapFilledUntil ?? GAP_START,
            gapResumeBefore: previous.gapResumeBefore,
            gapResumeTop: previous.gapResumeTop,
        };
    }
    return {
        gapFilledUntil: previous.gapFilledUntil ?? GAP_START,
        // Never back up: an @mention while a long stretch is still being walked reads the newest page
        // again, and that page must not move the continuation point above where the worker had got to.
        gapResumeBefore: previous.gapResumeBefore && previous.gapResumeBefore < times[0] ? previous.gapResumeBefore : times[0],
        gapResumeTop: previous.gapResumeTop ?? times[times.length - 1],
    };
}

export interface BackfillDeps {
    store: Store;
    credentials: Credentials;
    /** The auto-fetch setting: off reads nothing from Teams in the background. */
    enabled: boolean;
    /** Most messages one read takes (the fetch_messages setting); 0 reads nothing. */
    limit: number;
    /** Archives the messages of one read, oldest first, and answers how many were new and how many of those @mention the bot. */
    archive: (key: string, messages: GraphChatMessage[]) => Promise<{ added: number; mentions: number }>;
    /** How to wait; a test passes one that only records the time asked for. */
    sleep?: (ms: number) => Promise<void>;
    log?: (level: "INFO" | "WARN" | "ERROR", message: string, error?: unknown) => void;
}

/**
 * Applies a read's cursor to a conversation without ever moving a mark back: an @mention read in
 * between may have moved `gapFilledUntil` up already, and the background pass may have got further down
 * the stretch. Neither one undoes the other.
 */
export function mergeGapCursor(current: GapCursor, next: GapCursor): GapCursor {
    const newest = (a?: string, b?: string): string | undefined => [a, b].filter((time): time is string => Boolean(time)).sort().pop();
    const filled = newest(current.gapFilledUntil, next.gapFilledUntil);
    // The further-down resume point wins, so the stretch is never half read twice.
    const before = [current.gapResumeBefore, next.gapResumeBefore].filter((time): time is string => Boolean(time)).sort()[0];
    const top = newest(current.gapResumeTop, next.gapResumeTop);
    // A stretch whose newest message is at or below the boundary was read to its end by one of the two:
    // keeping it would ask Teams for those messages again on the next pass.
    if (before && top && filled && filled >= top) return { gapFilledUntil: filled, gapResumeBefore: undefined, gapResumeTop: undefined };
    return { gapFilledUntil: filled, gapResumeBefore: before, gapResumeTop: top };
}

export interface GapRead {
    added: number;
    /** @mentions this read archived: they wait for the next turn, they are not answered. */
    missedMentions: number;
    /** The stretch below what was read is still unread. */
    truncated: boolean;
    done: boolean;
}

export interface GapTickReport {
    mode: "off" | "startup" | "wake" | "continue";
    /** Group chats this pass read from Teams. */
    chats: number;
    added: number;
    missedMentions: number;
    /** The chat whose unfinished gap was continued, when the pass continued one. */
    continued?: string;
    /** For a continued gap: the stretch below it is read too. */
    done?: boolean;
}

function sleepOf(deps: BackfillDeps): (ms: number) => Promise<void> {
    return deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
}

interface OneChatRead extends GapRead {
    cursor: GapCursor;
}

/**
 * Reads one stretch of one group chat from Teams, archiving what it gets and recording where the gap
 * stands. `resume` continues below the oldest message of a previous stretch; without it the read
 * starts at the newest message.
 */
async function readOneChat(
    deps: BackfillDeps,
    key: string,
    options: { resume?: string; nowMs?: number } = {},
): Promise<OneChatRead | undefined> {
    const info = deps.store.getConversationInfo(key);
    if (!info || info.kind !== "groupChat") return undefined;
    const nowMs = options.nowMs ?? Date.now();
    const state = deps.store.getState(key);
    // Everything after this time is read; with no boundary yet, the newest message from a person is it.
    const stopAt = state.gapFilledUntil ?? deps.store.newestFromPeopleAt(key);
    let read: Awaited<ReturnType<typeof readChatMessages>>;
    try {
        read = await readChatMessages(deps.credentials, info.chatId ?? info.key, {
            limit: deps.limit,
            before: options.resume,
            stopAt,
            sleep: deps.sleep,
        });
    } catch (error) {
        // Sign-in failing, no Tenant ID: this chat backs off instead of being asked again every pass.
        noteGapFailure(deps.store, key, nowMs);
        throw error;
    }
    const archived = await deps.archive(key, read.messages);
    // Counted from the messages this read archived, not from the archive as a whole: an @mention that
    // Teams delivered while this read waited for Graph was answered, not missed.
    const missedMentions = archived.mentions;
    const truncated = read.more || read.incomplete;
    const newest = read.messages.map((m) => isoTime(m.createdDateTime)).sort().pop();
    // A complete read covers everything down to the boundary, so the boundary moves up: to the top of
    // the stretch when this read continued one, otherwise to the newest message it read.
    const filledUntil = truncated ? undefined : options.resume ? (state.gapResumeTop ?? newest ?? state.gapFilledUntil) : (newest ?? state.gapFilledUntil);
    const cursor = gapCursorAfter(read, { ...state, gapFilledUntil: stopAt ?? state.gapFilledUntil }, filledUntil);
    const refusedAs = truncated && !read.messages.length && notInstalled(read.status) ? read.status : undefined;
    if (refusedAs !== undefined) {
        // The app is not installed in this chat, or the chat has not granted its RSC permission: retrying will not help, so the chat is skipped
        // until it is heard from again, and this is logged once instead of on every restart.
        noteGapProgress(deps.store, key);
        deps.log?.(
            "WARN",
            `Reading the missed messages of group chat ${info.name ?? key} was refused (HTTP ${refusedAs}): the app is not installed there or the chat has not granted its RSC permission; background reads are paused until the chat sends the bot something`,
        );
    } else if (truncated && !read.messages.length) {
        // Nothing came back and a stretch is still unread: this read is failing (refused, offline), so the
        // chat is left alone for a while instead of being asked again every pass ahead of the others.
        const fails = noteGapFailure(deps.store, key, nowMs);
        deps.log?.(
            "WARN",
            `Reading the missed messages of group chat ${info.name ?? key} failed ${fails} time(s) in a row (${read.status === undefined ? "no HTTP answer" : `HTTP ${read.status}`}); trying it again in ${Math.round(gapRetryDelayMs(fails) / 60_000)} min`,
        );
    } else {
        noteGapProgress(deps.store, key);
    }
    deps.store.updateState(
        key,
        (current) => ({ ...current, ...mergeGapCursor(current, cursor), ...(refusedAs !== undefined ? { gapReadRefused: refusedAs } : {}) }),
        "groupChat",
    );
    return { added: archived.added, missedMentions, truncated, done: !truncated, cursor };
}

/**
 * Continues below where an unfinished gap read stopped: one chat, one stretch per call, so a pass of
 * the background worker stays short and Teams is asked for one page of one chat.
 */
export async function continueGapFill(deps: BackfillDeps, key: string, nowMs = Date.now()): Promise<GapRead> {
    const resume = deps.store.getState(key).gapResumeBefore;
    if (!resume) return { added: 0, missedMentions: 0, truncated: false, done: true };
    const read = await readOneChat(deps, key, { resume, nowMs });
    if (!read) return { added: 0, missedMentions: 0, truncated: false, done: true };
    return { added: read.added, missedMentions: read.missedMentions, truncated: read.truncated, done: read.done };
}

/**
 * A group chat whose gap read stopped before its end, so the worker picks one up. A chat whose reads keep
 * failing is skipped until its wait is over, so one broken chat never starves the others; one where the
 * app is not installed or not granted its RSC permission is skipped until it is heard from.
 */
export function nextGapChat(store: Store, nowMs = Date.now()): string | undefined {
    for (const info of store.listConversations()) {
        if (info.kind !== "groupChat") continue;
        const state = store.getState(info.key);
        if (!state.gapResumeBefore || state.gapReadRefused !== undefined) continue;
        if (!gapTooSoon(store, info.key, nowMs)) return info.key;
    }
    return undefined;
}

/**
 * Reads every group chat's missed messages down to its boundary: what Teams sent away while the bot was
 * not running or the Mac was asleep. A gap longer than one read leaves its stretch recorded, and
 * `continueGapFill` walks it back one pass at a time.
 */
export async function backfillGroupChats(
    deps: BackfillDeps,
    nowMs = Date.now(),
): Promise<{ chats: number; added: number; missedMentions: number }> {
    const sleep = sleepOf(deps);
    let chats = 0;
    let added = 0;
    let missedMentions = 0;
    for (const info of deps.store.listConversations()) {
        if (info.kind !== "groupChat" || gapReadsPaused(deps.store, info.key)) continue;
        try {
            // Teams allows one request a second for a chat; between chats the bot still keeps to that.
            if (chats > 0) await sleep(PAGE_DELAY_MS);
            const read = await readOneChat(deps, info.key, { nowMs });
            if (!read) continue;
            chats += 1;
            added += read.added;
            missedMentions += read.missedMentions;
        } catch (error) {
            deps.log?.("WARN", `Reading the missed messages of group chat ${info.name ?? info.key} failed`, error);
        }
    }
    return { chats, added, missedMentions };
}

/**
 * What one pass of the background worker does about missed group chat messages:
 * - the first pass, and any pass more than `WAKE_GAP_MS` after the one before it, reads every group
 *   chat (the bot was off, or the Mac was asleep);
 * - otherwise it continues one chat's unfinished gap;
 * - with the switch off or no limit, it does nothing and Teams is not called.
 */
export async function fillGapsTick(deps: BackfillDeps, previousTickAt: number | undefined, nowMs: number): Promise<GapTickReport> {
    if (!deps.enabled || deps.limit <= 0) return { mode: "off", chats: 0, added: 0, missedMentions: 0 };
    if (previousTickAt === undefined) return { mode: "startup", ...(await backfillGroupChats(deps, nowMs)) };
    if (nowMs - previousTickAt > WAKE_GAP_MS) return { mode: "wake", ...(await backfillGroupChats(deps, nowMs)) };
    const key = nextGapChat(deps.store, nowMs);
    if (!key) return { mode: "continue", chats: 0, added: 0, missedMentions: 0 };
    const read = await continueGapFill(deps, key, nowMs);
    return { mode: "continue", chats: 1, added: read.added, missedMentions: read.missedMentions, continued: key, done: read.done };
}
