import { randomUUID } from "crypto";
import http from "http";
import { chooseAgent, getConversation, listAgents, type NewChatReason, planTurn, resetSession, runTurn, store, type TurnReport, updateConversation } from "./agent.js";
import { type AppliedChange, closeStore, fillChatGap, recordChange, recordIncoming, recordReply, startArchiveWorker, stopArchiveWorker } from "./archive.js";
import { AuthError, tokenKind, verifyBotFrameworkToken } from "./auth.js";
import { resumeGapReads } from "./backfill.js";
import { type BotConfig, loadConfig, log, missingSettings } from "./config.js";
import { recordEvent, shortError } from "./events.js";
import { type CachedCopy, cachedCopy, isCacheable, logCachedCopy } from "./filecache.js";
import { cardArchiveText, handledCard } from "./cards.js";
import { checkMessageAccess, type ConversationRef, type Credentials, createChannelThread, getBotToken, sendCard, sendText, sendTyping, updateCard } from "./connector.js";
import { bindingKey, findProject, listProjects, pickProject, projectLead } from "./projects.js";
import type { Binding, ConversationInfo, PendingChange, SingleUseCard, StoredFile, StoredMessage } from "./store.js";
import {
    type Activity,
    type BotCommand,
    type ContextMessage,
    type ConversationKind,
    changeKind,
    changeNote,
    cleanText,
    composePrompt,
    conversationInstructions,
    conversationKey,
    conversationKind,
    executeAsMessage,
    isCardAction,
    mentionsBot,
    parseCommand,
    pickAgent,
} from "./teams.js";
import { getTunnelStatus, startTunnel, stopTunnel, type TunnelStatus } from "./tunnel.js";

/**
 * The HTTP listener Teams posts activities to (`POST /api/messages`).
 * It lives in Enconvo's Local API server process, so it is kept on globalThis
 * and survives between route calls.
 */

const MAX_BODY_BYTES = 1024 * 1024;
const TYPING_INTERVAL_MS = 3000;
/** How much unseen conversation the agent gets with a mention; older messages it searches for. */
const CONTEXT_MAX_CHARS = 8000;
/** Token kinds already logged (see tokenKind); once per kind per listener. */
const seenTokenKinds = new Set<string>();

/** How much of the earlier chat a new agent chat is given back, so "as we said" still means something. */
const RECAP_MAX_CHARS = 4000;
const CONTEXT_MAX_FILES = 10;
/** What the agent reads when someone @mentions the bot without writing anything else. */
const MENTION_ONLY =
    "(@mentioned you without writing anything else. If the earlier messages ask for something, do it; otherwise greet them briefly.)";

export interface BotStatus {
    running: boolean;
    listening?: string;
    /** Random per start; GET /healthz answers it, so a status check can tell this bot from another one. */
    instanceId?: string;
    startedAt?: string;
    lastActivityAt?: string;
    lastError?: string;
    messagesHandled: number;
    tunnel?: TunnelStatus;
}

interface BotState {
    server?: http.Server;
    config?: BotConfig;
    status: BotStatus;
    /** One queue per conversation so turns run in order. */
    queues: Map<string, Promise<void>>;
    /** Replaces the Teams connector in tests. */
    transport?: Transport;
    /** Replaces what a turn writes to the archive in tests. */
    deps?: BotDeps;
}

export interface Transport {
    sendText: typeof sendText;
    sendCard: typeof sendCard;
    sendTyping: typeof sendTyping;
    updateCard: typeof updateCard;
    createChannelThread: typeof createChannelThread;
}

/** Routes outgoing Teams messages elsewhere (tests); undefined restores the real connector. */
export function setTransport(transport: Transport | undefined): void {
    state.transport = transport;
}

/** The connector that posts to Teams: the test replacement when one is set, else the real one. */
export function getTransport(): Transport {
    return state.transport ?? defaultTransport;
}

/** What a turn records and reads in the archive; tests replace it so they need no Teams or archive. */
export interface BotDeps {
    recordIncoming?: typeof recordIncoming;
    recordReply?: typeof recordReply;
    fillChatGap?: typeof fillChatGap;
}

/** Routes the archive calls elsewhere (tests); undefined restores the real ones. */
export function setDeps(deps: BotDeps | undefined): void {
    state.deps = deps;
}

const GLOBAL_KEY = "__enconvo_teams_bot__";
const state: BotState = ((globalThis as Record<string, unknown>)[GLOBAL_KEY] as BotState | undefined) ?? {
    status: { running: false, messagesHandled: 0 },
    queues: new Map(),
};
(globalThis as Record<string, unknown>)[GLOBAL_KEY] = state;

export function getStatus(): BotStatus {
    return { ...state.status, running: Boolean(state.server?.listening), tunnel: getTunnelStatus() };
}

export function getRunningConfig(): BotConfig | undefined {
    return state.config;
}

function credentialsOf(config: BotConfig): Credentials {
    return { appId: config.appId, appPassword: config.appPassword, tenantId: config.tenantId };
}

function recordError(message: string, error?: unknown): void {
    const detail = error instanceof Error ? `${message}: ${error.message}` : message;
    state.status.lastError = `${new Date().toISOString()} ${detail}`;
    log("ERROR", message, error);
}

function readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(new Error("request body too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

const HELP_TEXT = [
    "**Bot commands**",
    "- `/new` — start a new conversation with the agent",
    "- `/agents` — list the agents you can use",
    "- `/agent <number or name>` — switch the agent for this conversation",
    "- `/project` — list Projects; `/project <number or name>` binds this group chat or the whole channel to a Project so its Lead answers; `/project off` unbinds",
    "- `/status` — the current agent and the state of this conversation",
    "- `/help` — show this list again",
].join("\n");

const KIND_LABEL: Record<ConversationKind, string> = {
    personal: "1:1 chat",
    groupChat: "group chat",
    channel: "channel thread",
};

const PERSONAL_PROJECT = "Projects can be bound only in group chats and channels.";

function brokenBinding(binding: Binding): string {
    return `⚠️ The bound Project (**${binding.projectName}**) no longer exists or is archived. Unbind it with \`/project off\`.`;
}

function noLead(title: string): string {
    return `⚠️ Project **${title}** has no Lead, or Enconvo did not say who it is.`;
}

/** Whether Allowed agents lets this Lead answer: an empty list allows every agent, as for `/agent`. */
function leadAllowed(config: BotConfig, lead: string): boolean {
    return !config.allowedAgents.length || config.allowedAgents.includes(lead);
}

function leadNotAllowed(title: string, lead: string): string {
    return `⚠️ The Lead of Project **${title}** (\`${lead}\`) is not in **Allowed agents**, so the bot does not use it. Add this agent to Allowed agents in the Teams Bot Settings, or unbind with \`/project off\`.`;
}

/** A turn the bot refuses before any agent is called; its message is the reply. */
class TurnRefused extends Error {}

/** The Project binding this conversation reads: a group chat's own, or its channel's. 1:1 chats have none. */
function bindingOf(key: string, kind: ConversationKind): Binding | undefined {
    return kind === "personal" ? undefined : store().getBinding(bindingKey(key));
}

/** `/project`: list, bind (`<number|name>`) or unbind (`off`) this group chat or whole channel. */
async function projectCommand(
    config: BotConfig,
    arg: string,
    key: string,
    kind: ConversationKind,
    userId: string,
): Promise<string> {
    if (kind === "personal") return PERSONAL_PROJECT;
    const archive = store();
    const where = bindingKey(key);
    const binding = archive.getBinding(where);
    if (!arg) {
        const projects = await listProjects();
        const lines = projects.map((p, i) => `${i + 1}. ${p.title}${p.id === binding?.projectId ? " ✅" : ""}`);
        return [
            "**Projects you can bind**",
            lines.length ? lines.join("\n") : "Enconvo has no Projects yet.",
            binding ? `Bound to: **${binding.projectName}**.` : "This place is not bound to a Project.",
            "Bind: `/project <number or name>` · Unbind: `/project off`",
        ].join("\n\n");
    }
    if (arg.toLowerCase() === "off") {
        if (!archive.removeBinding(where)) return "This place is not bound to a Project.";
        return `🔓 Unbound Project **${binding?.projectName ?? "?"}**. From the next message, this conversation's agent answers, in a new chat with a recap.`;
    }
    const picked = pickProject(await listProjects(), arg);
    if (!picked) return `No Project matches "${arg}". Type \`/project\` to see the list.`;
    const lead = await projectLead(picked.id);
    if (!lead) return noLead(picked.title);
    if (!leadAllowed(config, lead)) return leadNotAllowed(picked.title, lead);
    archive.setBinding(where, { kind, projectId: picked.id, projectName: picked.title, boundBy: userId || undefined });
    const scope = kind === "channel" ? "this whole channel (every thread)" : "this group chat";
    return `🔗 Bound ${scope} to Project **${picked.title}**. From the next message, the Project's Lead answers here, in a new chat with a recap.`;
}

function effectiveAgent(config: BotConfig, chosen: string | undefined): string {
    if (chosen && (!config.allowedAgents.length || config.allowedAgents.includes(chosen))) return chosen;
    return config.boundAgent;
}

async function agentTitle(agent: string): Promise<string> {
    const options = await listAgents([]).catch(() => []);
    return options.find((o) => o.value === agent)?.title ?? agent;
}

/** One /status line saying whether Teams lets the bot read messages that don't @mention it here. */
async function describeMessageAccess(credentials: Credentials, info: ConversationInfo): Promise<string | undefined> {
    let target: Parameters<typeof checkMessageAccess>[1];
    if (info.kind === "groupChat" && info.chatId) target = { kind: "groupChat", chatId: info.chatId };
    else if (info.kind === "channel" && info.chatId && info.teamGroupId) {
        target = { kind: "channel", teamGroupId: info.teamGroupId, channelId: info.chatId };
    } else return undefined;
    const result = await checkMessageAccess(credentials, target);
    if (result.granted) return "**Reads every message:** yes (the RSC permission is granted here)";
    if (result.granted === false) {
        return `**Reads every message:** no — this place has not granted the RSC permission (${result.detail}). Remove the bot, add it again and consent; if that does not help, ask an admin to allow app permissions for ${info.kind === "groupChat" ? "group chats" : "teams"}.`;
    }
    return `**Reads every message:** could not check (${result.detail})`;
}

async function runCommand(
    command: BotCommand,
    config: BotConfig,
    key: string,
    kind: ConversationKind,
    userId: string,
    checkAccess?: () => Promise<string | undefined>,
): Promise<string> {
    const conversation = getConversation(key);
    const current = effectiveAgent(config, conversation.chosenAgent);
    const binding = bindingOf(key, kind);
    switch (command.name) {
        case "help":
            return HELP_TEXT;
        case "new":
            resetSession(key);
            return "🆕 Started a new conversation.";
        case "status": {
            // A chat saved in another Project (or outside one) is not continued: binding or unbinding
            // makes the next message open a new chat, so it must not read as continuing.
            const chatLine = !conversation.sessionId
                ? "not started"
                : conversation.projectId !== binding?.projectId
                  ? "the next message opens a new chat"
                  : `continuing (last active ${conversation.lastActiveAt ?? "?"})`;
            const lines = [
                ...(binding
                    ? [`**Project:** ${binding.projectName}`, "**Agent:** the Project's Lead answers here (`/project off` to unbind)"]
                    : [`**Agent:** ${await agentTitle(current)}${conversation.chosenAgent ? "" : " (default)"}`]),
                `**Chat:** ${KIND_LABEL[kind]}`,
                `**Conversation:** ${chatLine}`,
            ];
            if (config.sessionIdleHours) lines.push(`**Restarts:** after ${config.sessionIdleHours} idle hours`);
            const archive = store();
            lines.push(`**Archived messages:** ${archive.countMessages(key)} here, ${archive.countMessages()} in total`);
            const access = await checkAccess?.();
            if (access) lines.push(access);
            return lines.join("\n\n");
        }
        case "agents": {
            const options = await listAgents(config.allowedAgents);
            if (!options.length) return "No agents are allowed.";
            const lines = options.map((o, i) => `${i + 1}. ${o.title}${o.value === current ? " ✅" : ""} — \`${o.value}\``);
            return `**Agents you can use**\n\n${lines.join("\n")}\n\nSwitch agent: \`/agent <number or name>\``;
        }
        case "agent": {
            if (binding) {
                return `This place is bound to Project **${binding.projectName}**: the Project's Lead answers here. Type \`/project off\` to unbind, then pick an agent again.`;
            }
            const options = await listAgents(config.allowedAgents);
            const picked = pickAgent(options, command.arg);
            if (!picked) return `No agent named "${command.arg}". Type \`/agents\` to see the list.`;
            chooseAgent(key, picked.value === config.boundAgent ? undefined : picked.value);
            return `🔀 Switched to **${picked.title}**. The next message starts a new conversation with this agent.`;
        }
        case "project":
            return projectCommand(config, command.arg, key, kind, userId);
    }
}

/**
 * Whether this message makes the bot read what it missed from Teams: an @mention in a group chat or a
 * channel thread, with the switch on, a read limit above 0 and the Tenant ID the read needs. It runs
 * whether or not Teams delivered the message itself: the read covers what arrived while the bot was not
 * listening (and, in a channel thread, what was written before the bot was asked).
 * Nothing here runs for a
 * command or a refused user: the caller checks those first, so `/status` and company never wait on
 * Graph. Without the Tenant ID every read would be refused, so the message is answered without one
 * rather than with a note saying messages may be missing.
 */
export function shouldFillGap(config: BotConfig, kind: ConversationKind, activity: Activity): boolean {
    return (
        (kind === "groupChat" || kind === "channel") &&
        Boolean(config.tenantId) &&
        config.autoFetchGroupContext &&
        config.fetchMessages > 0 &&
        mentionsBot(activity)
    );
}

/** A line telling the agent what it was not given, and how to look it up. */
function missingNote(key: string, what: string): string {
    return `[Note: ${what} Search with the Local API route teams_bot/history, passing "conversation": "${key}".]`;
}

/** A message on an archived message, in the shape the prompt takes. */
const FILE_LINK_NOTE =
    "[Note: a file shown as name (link) is not stored here: read the link with whatever tools you have, and if you cannot read it, say so and give the link.]";

/**
 * Local copies of the SharePoint and OneDrive files about to reach the agent, current as of now (see
 * filecache.ts). `apply` hands back the files with the copy as their path, so the agent gets each as a
 * file instead of a link; a file without a copy keeps its link. The copies are never written to the
 * archive: its paths are the bot's own downloads, which retention deletes.
 */
async function linkedFileCopies(
    config: BotConfig,
    candidates: StoredFile[],
): Promise<{ apply: (files: StoredFile[]) => StoredFile[]; notes: string[] }> {
    const urls = [...new Set(candidates.filter((f) => !f.path && isCacheable(f.url)).map((f) => f.url!))].slice(-CONTEXT_MAX_FILES);
    if (!config.fileCacheDays || !urls.length) return { apply: (files) => files, notes: [] };
    const named = new Map(candidates.map((f) => [f.url, f.name]));
    const copies = new Map<string, CachedCopy>();
    await Promise.all(
        urls.map(async (url) => {
            const copy = await cachedCopy(url, named.get(url) ?? "file");
            logCachedCopy(named.get(url) ?? "file", copy);
            copies.set(url, copy);
        }),
    );
    const notes = urls
        .filter((url) => copies.get(url)?.status === "stale")
        .map((url) => `[Note: ${named.get(url)} could not be checked for a newer version; the attached copy was saved ${copies.get(url)!.savedAt}. Its link: ${url}]`);
    return {
        apply: (files) =>
            files.map((f) => {
                const copy = f.url && !f.path ? copies.get(f.url) : undefined;
                return copy?.path ? { ...f, path: copy.path } : f;
            }),
        notes,
    };
}

function toContextMessage(message: StoredMessage): ContextMessage {
    return {
        from: message.senderName,
        text: message.text,
        // A file with a local copy reaches the agent as a file; only the others need their link.
        files: message.files?.map((file) => ({ name: file.name, url: file.path ? undefined : file.url })),
    };
}

function tenantOf(activity: Activity): string | undefined {
    return activity.conversation?.tenantId || activity.channelData?.tenant?.id;
}

/** Whether the activity comes from a tenant other than the bot's own, when both are known. */
function fromOtherTenant(config: BotConfig, activity: Activity): boolean {
    const tenant = tenantOf(activity);
    return Boolean(config.tenantId && tenant && tenant.toLowerCase() !== config.tenantId.toLowerCase());
}

/** The id Allowed users holds for the sender (Entra object id, else the Teams id), lower case. */
function senderId(activity: Activity): string {
    return (activity.from?.aadObjectId || activity.from?.id || "").toLowerCase();
}

const EXECUTE_ACK = "Got it, working on it.";
const EXECUTE_REFUSED = "This bot does not allow you yet.";
const EXECUTE_USED = "This card was already used.";

/** The single-use entry of the card a press was made on; undefined for an ordinary card (or when it cannot be read). */
function singleUseCard(key: string, cardId: string | undefined): SingleUseCard | undefined {
    if (!cardId) return undefined;
    try {
        return store().getState(key).singleUseCards?.[cardId];
    } catch (error) {
        log("WARN", "Could not read whether a pressed card is single-use", error);
        return undefined;
    }
}

/** Said to a Submit press on a single-use card that was already used. The time is in UTC: a text message cannot localise it. */
function usedReply(card: SingleUseCard): string {
    const at = card.usedAt ? new Date(card.usedAt) : undefined;
    const when = at && !Number.isNaN(at.getTime()) ? ` on ${at.toISOString().slice(0, 10)} at ${at.toISOString().slice(11, 16)} UTC` : "";
    return `This card was already used${card.usedBy ? ` by ${card.usedBy}` : ""}${when}.`;
}

/**
 * The first allowed press on a single-use card: replaces the card in Teams (for everyone) with the same card
 * without its Submit/Execute buttons and a "Handled by" line, then keeps that card in the archive. A failure
 * is only logged: the claim stands and the turn runs.
 */
async function replaceUsedCard(credentials: Credentials, serviceUrl: string, key: string, cardId: string, usedBy: string, usedAt: string): Promise<void> {
    try {
        const archive = store();
        const id = archive.findByActivity(cardId, key);
        const card = id === undefined ? undefined : archive.getRaw(id);
        if (id === undefined || !card || typeof card !== "object" || (card as { type?: unknown }).type !== "AdaptiveCard") {
            log("WARN", `Single-use card ${cardId} is not in the archive, so its buttons stay in Teams (later presses still run nothing)`);
            return;
        }
        const sent = card as Parameters<typeof handledCard>[0];
        const replacement = handledCard(sent, usedBy, new Date(usedAt));
        // The archive keeps a sent card as its text plus the card's words (cardArchiveText): take the text back.
        const archived = archive.getMessages([id])[0]?.text ?? "";
        const words = cardArchiveText("", sent).replace(/^\n/, "");
        const text = words && archived.endsWith(`\n${words}`) ? archived.slice(0, -words.length - 1) : String(sent.fallbackText ?? archived.split("\n")[0]);
        await (state.transport ?? defaultTransport).updateCard(credentials, { serviceUrl, conversationId: key }, cardId, text, replacement);
        // Teams fills in {{DATE()}}/{{TIME()}} per reader; the archive keeps the time readable, in UTC.
        const readable = cardArchiveText(text, replacement)
            .replace(/\{\{DATE\((\d{4}-\d\d-\d\d)T[^,)]*,SHORT\)\}\}/g, "$1")
            .replace(/\{\{TIME\([^T)]*T(\d\d:\d\d)[^)]*\)\}\}/g, "$1 UTC");
        archive.editMessage(id, readable, replacement, { edited: false });
        log("INFO", `Single-use card ${cardId} used by ${usedBy}: its buttons were removed in Teams`);
    } catch (error) {
        log("WARN", `Could not remove the buttons of used single-use card ${cardId} in Teams (later presses still run nothing)`, error);
    }
}

/**
 * What the bot answers an `invoke` in the HTTP response itself. An Action.Execute press (`adaptiveCard/action`)
 * gets a short text message Teams shows on the card, and, from an allowed sender of the bot's tenant, the
 * message to run as an ordinary turn (a used single-use card: "already used", and the message only gets
 * archived). Any other invoke gets an empty 200 and is ignored.
 */
export function answerInvoke(config: BotConfig, activity: Activity): { status: number; body?: unknown; message?: Activity } {
    const message = executeAsMessage(activity);
    if (!message) return { status: 200 };
    const allowed = !fromOtherTenant(config, activity) && config.allowedUsers.includes(senderId(activity));
    if (!allowed) log("WARN", `Refused a card button press from ${activity.from?.name ?? "?"} (${senderId(activity)}): other tenant or not in Allowed users`);
    // A used single-use card gets its own notice; the press is still queued, to be archived (handleMessage runs no turn).
    const used = allowed && Boolean(singleUseCard(conversationKey(activity), activity.replyToId)?.usedAt);
    return {
        status: 200,
        body: { statusCode: 200, type: "application/vnd.microsoft.activity.message", value: !allowed ? EXECUTE_REFUSED : used ? EXECUTE_USED : EXECUTE_ACK },
        message: allowed ? message : undefined,
    };
}

export async function handleMessage(config: BotConfig, activity: Activity): Promise<void> {
    const startedAt = Date.now();
    const credentials = credentialsOf(config);
    const { sendText, sendTyping } = state.transport ?? defaultTransport;
    const kind = conversationKind(activity);
    const key = conversationKey(activity);
    const ref: ConversationRef = { serviceUrl: activity.serviceUrl!, conversationId: key, replyToId: activity.id };
    const userId = senderId(activity);
    const userName = activity.from?.name || "Teams user";
    const botName = activity.recipient?.name || "Bot";

    if (fromOtherTenant(config, activity)) {
        log("WARN", `Ignored a message from another tenant (${tenantOf(activity)})`);
        return;
    }

    // Every message is archived, whether or not the bot answers it.
    const deps = state.deps ?? {};
    const record = deps.recordIncoming ?? recordIncoming;
    const saveReply = deps.recordReply ?? recordReply;
    const readGap = deps.fillChatGap ?? fillChatGap;
    const archive = store();
    const { id: messageId, info, files: delivered, quotedFiles = [] } = await record(credentials, activity);
    // The gap read below may add what Teams left out of this message: its cards and files. The files of a
    // message it quotes go with it, so "read this" on a quoted file works.
    let files = [...delivered, ...quotedFiles.filter((q) => !delivered.some((f) => f.id === q.id))];
    // Only a failed send counts as a reply the person never saw; a failed archive write after it does not.
    let sendError: string | undefined;
    const reply = async (text: string) => {
        let ids: string[];
        try {
            ids = await sendText(credentials, ref, text);
        } catch (error) {
            sendError = shortError(error);
            throw error;
        }
        saveReply(info, ids, botName, text);
    };

    const text = cleanText(activity);
    // A card button press is meant for the bot, @mention or not.
    const addressed = kind === "personal" || !config.requireMention || mentionsBot(activity) || isCardAction(activity);
    if (!addressed) return;

    if (!config.allowedUsers.includes(userId)) {
        log("WARN", `Refused a message from ${userName} (${userId}) in a ${kind}: not in Allowed users`);
        if (kind === "personal") {
            await reply(`This bot does not allow you yet. Send this ID to the bot's owner to be added to **Allowed users**:\n\n\`${userId}\``);
        }
        return;
    }

    // A press on a single-use card: the first allowed one claims it, any later one runs nothing. Read and
    // claimed with no await between, so of two presses handled together only one can claim.
    const cardId = isCardAction(activity) ? activity.replyToId : undefined;
    const singleUse = cardId ? archive.getState(key).singleUseCards?.[cardId] : undefined;
    if (cardId && singleUse) {
        if (singleUse.usedAt) {
            log("INFO", `Ignored a press by ${userName} on single-use card ${cardId}: already used by ${singleUse.usedBy ?? "?"}`);
            // An Action.Execute presser already got the "already used" notice on the card.
            if (!activity.viaExecute) await reply(usedReply(singleUse));
            return;
        }
        const usedAt = new Date().toISOString();
        archive.updateState(key, (current) => ({ ...current, singleUseCards: { ...current.singleUseCards, [cardId]: { usedAt, usedBy: userName } } }), kind);
        await replaceUsedCard(credentials, activity.serviceUrl!, key, cardId, userName, usedAt);
    }
    if (!text && !files.length && kind === "personal") return;
    // A bare @mention in a group or channel asks the bot to act on the messages before it.
    // The archived text: cleanText with each quote swapped for the whole earlier message (see archive.ts).
    const archived = archive.getMessages([messageId])[0]?.text ?? text;
    let said = archived || (files.length ? "(sent the attached files)" : MENTION_ONLY);

    // A card press is an answer on a card, never a /command, whatever text it carries.
    const command = isCardAction(activity) ? undefined : parseCommand(text);
    if (command) {
        let answer: string;
        let ok = true;
        try {
            answer = await runCommand(command, config, key, kind, userId, () => describeMessageAccess(credentials, info));
        } catch (error) {
            ok = false;
            recordError(`Command /${command.name} failed`, error);
            answer = `⚠️ Command failed: ${error instanceof Error ? error.message : String(error)}`;
        }
        try {
            await reply(answer);
        } finally {
            recordEvent(() => ({
                type: "command",
                conversation: key,
                kind,
                name: command.name,
                ok,
                reply_failed: sendError !== undefined || undefined,
                ms_total: Date.now() - startedAt,
            }));
        }
        return;
    }

    let typing = true;
    const keepTyping = async () => {
        while (typing) {
            await sendTyping(credentials, ref).catch((error) => log("WARN", "Typing indicator failed", error));
            await new Promise((resolve) => setTimeout(resolve, TYPING_INTERVAL_MS));
        }
    };
    void keepTyping();

    // A group chat message that @mentions the bot: read what this chat got while the bot was not
    // listening. Teams delivers every message of a group chat once the app has the RSC grant and was
    // installed in that chat again; where it still sends only the messages that @mention the bot, this
    // read is what brings in the rest. It is a safety net either way, for the messages that arrived
    // while the bot was off, asleep, or cut off by its tunnel.
    // A channel thread @mention reads the thread's earlier replies and root post the same way, so the
    // agent sees what was said before it was asked, by people and by other bots.
    // Only now, so a command or a refused message never waits on Graph, and the person sees typing first.
    let gapNote: string | undefined;
    const gapFacts: { ms?: number; added?: number; truncated?: boolean; failed?: boolean } = {};
    if (shouldFillGap(config, kind, activity)) {
        const gapStart = Date.now();
        const place = kind === "channel" ? "thread" : "chat";
        const placeLong = kind === "channel" ? "channel thread" : "group chat";
        try {
            const gap = await readGap(credentials, activity, config.fetchMessages);
            gapFacts.added = gap.added;
            gapFacts.truncated = gap.truncated || undefined;
            if (gap.added) log("INFO", `Read ${gap.added} missed ${placeLong} messages from Teams`);
            if (gap.completed) {
                said = gap.completed.text || said;
                files = gap.completed.files;
                log("INFO", `Added the cards or files Teams left out of the @mention from its Graph copy (${files.length} files in all)`);
            }
            if (gap.truncated) {
                gapNote = missingNote(key, `some older messages of this ${place} were not read (the read limit, or Teams refused).`);
            }
        } catch (error) {
            gapFacts.failed = true;
            log("WARN", `Reading missed ${placeLong} messages from Teams failed`, error);
            gapNote = missingNote(key, `reading earlier messages of this ${place} from Teams failed, so messages may be missing.`);
        }
        gapFacts.ms = Date.now() - gapStart;
    }

    let answer: string;
    let agentId = "";
    let projectId: string | undefined;
    let report: TurnReport | undefined;
    let callError: string | undefined;
    let unseenCount = 0;
    let skippedCount = 0;
    let noteCount = 0;
    let fileCount = 0;
    let agentStart: number | undefined;
    let recapMessages: () => number | undefined = () => undefined;
    try {
        const conversation = getConversation(key);
        let agent = effectiveAgent(config, conversation.chosenAgent);
        // A bound conversation is answered by its Project's Lead alone, looked up each turn so an
        // archived Project or a new Lead counts from the next message. No Project or no Lead: no agent.
        const binding = bindingOf(key, kind);
        if (binding) {
            projectId = binding.projectId;
            const project = await findProject(binding.projectId);
            if (!project) throw new TurnRefused(brokenBinding(binding));
            const lead = await projectLead(project.id);
            if (!lead) throw new TurnRefused(noLead(project.title));
            if (!leadAllowed(config, lead)) throw new TurnRefused(leadNotAllowed(project.title, lead));
            agent = lead;
        }
        agentId = agent;
        // 1:1 chats have one speaker, so there is nothing unseen to add.
        const window = kind === "personal" ? undefined : archive.contextSince(key, conversation.contextFromId, messageId, CONTEXT_MAX_CHARS);
        const copies = await linkedFileCopies(config, [...(window ?? []).flatMap((m) => m.files ?? []), ...files]);
        const unseen: StoredMessage[] = (window ?? []).map((m) => (m.files?.length ? { ...m, files: copies.apply(m.files) } : m));
        files = copies.apply(files);
        const skipped = window?.skipped ?? 0;
        const notes: string[] = [...copies.notes];
        if (gapNote) notes.push(gapNote);
        if (skipped) {
            notes.push(missingNote(key, `${skipped} earlier message${skipped === 1 ? "" : "s"} did not fit in this prompt.`));
        }
        // Said every turn, not only in a new chat's instructions, so chats begun before files became links hear it too.
        if ([...unseen.flatMap((m) => m.files ?? []), ...files].some((f) => f.url && !f.path)) notes.push(FILE_LINK_NOTE);
        const plan = planTurn(conversation, {
            agent,
            projectId,
            idleHours: config.sessionIdleHours,
            text,
            hasFiles: files.length > 0,
            hasUnseen: unseen.length > 0,
            senderId: userId,
            senderName: userName,
        });
        // What only makes sense in the chat that is being continued: a new chat never asked anyone
        // anything, so the note saying who else wrote goes with the continued chat alone.
        // Edits, deletes and restores of messages the agent already has: a new chat reads their
        // current state in the recap instead.
        const pendingChanges = conversation.pendingChanges ?? [];
        const turnNotes = [...notes, ...pendingChanges.map(changeNote)];
        if (plan.fromSomeoneElse) {
            turnNotes.push(`[Note: ${plan.fromSomeoneElse} is not the person you asked; this may not answer your question.]`);
        }

        const filePaths = [...unseen.flatMap((m) => m.files ?? []), ...files]
            .map((f) => f.path)
            .filter((p): p is string => Boolean(p))
            .slice(-CONTEXT_MAX_FILES);
        unseenCount = unseen.length;
        skippedCount = skipped;
        fileCount = filePaths.length;
        const link = archive.getMessages([messageId])[0]?.link;
        const body = [
            said,
            files.length ? `[files: ${files.map((f) => (f.url && !f.path ? `${f.name} (${f.url})` : f.name)).join(", ")}]` : "",
            link ? `(Teams link: ${link})` : "",
        ]
            .filter(Boolean)
            .join(" ");
        let recap: ContextMessage[] | undefined;
        recapMessages = () => recap?.length;
        // The recap stops where the unseen messages begin, so no message reaches the agent twice.
        const renderPrompt = (withRecap: boolean, promptNotes: string[]) =>
            composePrompt(kind, userName, body, unseen.map(toContextMessage), {
                recap: withRecap
                    ? (recap ??= archive
                          .recentMessages(key, conversation.contextFromId, messageId, RECAP_MAX_CHARS)
                          .map(toContextMessage))
                    : [],
                notes: promptNotes,
            });
        agentStart = Date.now();
        answer = await runTurn({
            key,
            agent,
            projectId,
            prompt: renderPrompt(plan.recap, plan.sessionId ? turnNotes : notes),
            text,
            title: `Teams · ${info.name || activity.conversation?.name || userName}`,
            instructions: conversationInstructions(activity, userName),
            idleHours: config.sessionIdleHours,
            files: filePaths,
            messageId,
            senderId: userId,
            senderName: userName,
            hasFiles: files.length > 0,
            hasUnseen: unseen.length > 0,
            hasNotes: turnNotes.length > 0,
            newChatPrompt: (reason: NewChatReason) => renderPrompt(reason !== "new", notes),
            report: (facts) => {
                report = facts;
                noteCount = (facts.chat === "continued" ? turnNotes : notes).length;
            },
            // The agent has the message now, in the continued chat or a new one: the changes are told,
            // even when waiting for its answer fails later. A failed write must not turn the turn into
            // an error; the notes come again next turn.
            delivered: () => {
                if (!pendingChanges.length) return;
                try {
                    clearPendingChanges(key, pendingChanges);
                } catch (error) {
                    log("WARN", "Could not clear the edit and delete notes the agent was given", error);
                }
            },
        });
    } catch (error) {
        callError = shortError(error);
        if (error instanceof TurnRefused) {
            log("WARN", `Bound conversation ${key} not answered: ${error.message}`);
            answer = error.message;
        } else {
            recordError("Agent turn failed", error);
            answer = `⚠️ Could not call the agent in Enconvo: ${error instanceof Error ? error.message : String(error)}`;
        }
    } finally {
        typing = false;
    }
    const agentMs = agentStart === undefined ? undefined : Date.now() - agentStart;
    try {
        await reply(answer);
        state.status.messagesHandled += 1;
    } finally {
        recordEvent(() => ({
            type: "turn",
            conversation: key,
            kind,
            message_id: messageId,
            agent: agentId,
            project: projectId,
            outcome: callError !== undefined ? "error" : (report?.outcome ?? "error"),
            error: callError ?? report?.error,
            reply_failed: sendError !== undefined || undefined,
            reply_error: sendError,
            ms_total: Date.now() - startedAt,
            ms_gap: gapFacts.ms,
            ms_agent: agentMs,
            chat: report?.chat,
            new_chat_reason: report?.newChatReason,
            recap_messages: report?.chat === "new" ? (recapMessages() ?? 0) : undefined,
            retried_new_chat: report?.retriedNewChat || undefined,
            answered_question: report?.answeredQuestion || undefined,
            unseen: unseenCount,
            skipped: skippedCount,
            gap_added: gapFacts.added,
            gap_truncated: gapFacts.truncated,
            gap_failed: gapFacts.failed,
            notes: noteCount,
            prompt_chars: report?.promptChars,
            files: fileCount,
            reply_chars: answer.length,
        }));
    }
}

/** Drops the queued changes a turn carried; a change queued since then stays for the next turn. */
function clearPendingChanges(key: string, told: PendingChange[]): void {
    const done = new Set(told.map((change) => JSON.stringify(change)));
    updateConversation(key, (state) => {
        const left = (state.pendingChanges ?? []).filter((change) => !done.has(JSON.stringify(change)));
        return { ...state, pendingChanges: left.length ? left : undefined };
    });
}

/**
 * Applies an edit, delete or restore made in Teams to the archive. When the agent had already been
 * given that message, the change waits in the conversation's state for the next turn that continues
 * the saved agent chat, one entry per message (the latest change wins). Every change writes one
 * `change` event, without the text.
 */
export function handleChange(activity: Activity): void {
    const change = changeKind(activity);
    if (!change) return;
    const archive = store();
    let applied: AppliedChange | undefined;
    let queued = false;
    try {
        applied = recordChange(activity, archive);
        if (applied) {
            const { message } = applied;
            if (archive.alreadySeen(message.id, getConversation(message.conversationKey).contextFromId)) {
                const entry: PendingChange = {
                    messageId: message.id,
                    change,
                    senderName: message.senderName,
                    createdAt: message.createdAt,
                    ...(applied.text !== undefined ? { text: applied.text } : {}),
                };
                updateConversation(
                    message.conversationKey,
                    (state) => ({
                        ...state,
                        pendingChanges: [...(state.pendingChanges ?? []).filter((p) => p.messageId !== message.id), entry],
                    }),
                    message.kind,
                );
                queued = true;
            }
        }
    } finally {
        log(
            "INFO",
            `${activity.type} (${activity.channelData?.eventType ?? "?"}) for message ${activity.id}: ` +
                `${applied ? (queued ? "applied; the agent hears of it next turn" : "applied") : "not in the archive"}`,
        );
        recordEvent(() => ({
            type: "change",
            conversation: applied?.message.conversationKey ?? conversationKey(activity),
            kind: applied?.message.kind ?? conversationKind(activity),
            change,
            message_id: applied?.message.id,
            in_archive: applied !== undefined,
            queued,
        }));
    }
}

/** A reaction added or removed, for the events file; the reacted message is found by its Teams id. */
export function reactionEvent(activity: Activity) {
    return {
        type: "reaction" as const,
        conversation: conversationKey(activity),
        kind: conversationKind(activity),
        message_activity_id: activity.replyToId,
        added: (activity.reactionsAdded ?? []).map((r) => r.type ?? "?"),
        removed: (activity.reactionsRemoved ?? []).map((r) => r.type ?? "?"),
        user_id: (activity.from?.aadObjectId || activity.from?.id || "").toLowerCase() || undefined,
    };
}

const defaultTransport: Transport = { sendText, sendCard, sendTyping, updateCard, createChannelThread };

function enqueue(conversationId: string, task: () => Promise<void>): void {
    const previous = state.queues.get(conversationId) ?? Promise.resolve();
    const next = previous
        .then(task)
        .catch((error) => recordError("Handling a Teams message failed", error))
        .finally(() => {
            if (state.queues.get(conversationId) === next) state.queues.delete(conversationId);
        });
    state.queues.set(conversationId, next);
}

async function onRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, instance: state.status.instanceId }));
        return;
    }
    if (req.method !== "POST" || url.pathname !== "/api/messages") {
        res.writeHead(404).end();
        return;
    }
    const config = state.config;
    if (!config) {
        res.writeHead(503).end();
        return;
    }

    let activity: Activity;
    try {
        activity = JSON.parse(await readBody(req)) as Activity;
    } catch {
        res.writeHead(400).end();
        return;
    }

    try {
        const payload = await verifyBotFrameworkToken(req.headers.authorization, config.appId, config.tenantId, activity.serviceUrl);
        const kind = tokenKind(payload);
        if (!seenTokenKinds.has(kind)) {
            seenTokenKinds.add(kind);
            log("INFO", `Accepted a request token: ${kind}`);
        }
    } catch (error) {
        log("WARN", `Rejected a request without a valid Bot Framework token from ${req.socket.remoteAddress}`, error);
        res.writeHead(error instanceof AuthError ? 401 : 500).end();
        return;
    }

    // Answer at once: Teams retries when the bot takes longer than about 15 seconds. An Action.Execute
    // press is answered with a body Teams shows on the card; its turn runs afterwards, like a message's.
    const invoke = activity.type === "invoke" ? answerInvoke(config, activity) : undefined;
    if (invoke?.body !== undefined) {
        res.writeHead(invoke.status, { "Content-Type": "application/json" }).end(JSON.stringify(invoke.body));
    } else {
        res.writeHead(invoke?.status ?? 200).end();
    }
    state.status.lastActivityAt = new Date().toISOString();

    if (!activity.serviceUrl || !activity.conversation?.id) return;
    // Any activity from a chat means the app is there again: background gap reads may take it up.
    try {
        if (resumeGapReads(store(), conversationKey(activity))) log("INFO", `Background reads of ${conversationKey(activity)} resumed: the chat was heard from again`);
    } catch (error) {
        log("WARN", "Could not resume background reads for a chat that was heard from again", error);
    }
    if (activity.type === "message") {
        enqueue(activity.conversation.id, () => handleMessage(config, activity));
    } else if (activity.type === "messageUpdate" || activity.type === "messageDelete") {
        enqueue(activity.conversation.id, async () => handleChange(activity));
    } else if (activity.type === "messageReaction") {
        if (!fromOtherTenant(config, activity)) recordEvent(() => reactionEvent(activity));
    } else if (invoke?.message) {
        const message = invoke.message;
        enqueue(activity.conversation.id, () => handleMessage(config, message));
    } else if (invoke?.body === undefined) {
        // Not a refused card button press: that was answered above and has nothing left to run.
        log("INFO", `Ignored a ${activity.type} activity`);
    }
}

export async function stopBot(): Promise<void> {
    stopTunnel();
    stopArchiveWorker();
    const server = state.server;
    state.server = undefined;
    state.status.running = false;
    state.status.listening = undefined;
    if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections?.();
        log("INFO", "Teams bot stopped");
    }
    // Lets an updated plugin open the archive with its own code on the next start.
    closeStore();
}

/** Starts the listener with the saved settings, or restarts it. Safe to call again. */
export async function startBot(): Promise<BotStatus> {
    const config = await loadConfig();
    const missing = missingSettings(config);
    if (missing.length) throw new Error(`Fill in ${missing.join(" and ")} in the Teams Bot settings first`);

    // Check the App ID and secret now, so a wrong secret shows up here, not on the first message.
    await getBotToken(credentialsOf(config));

    await stopBot();
    state.config = config;
    const server = http.createServer((req, res) => {
        onRequest(req, res).catch((error) => {
            recordError("Request failed", error);
            if (!res.headersSent) res.writeHead(500);
            res.end();
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
            server.off("error", reject);
            resolve();
        });
    }).catch((error: NodeJS.ErrnoException) => {
        throw new Error(
            error.code === "EADDRINUSE"
                ? `Port ${config.port} is already in use on this computer; pick another Port in the settings`
                : `Could not listen on ${config.host}:${config.port}: ${error.message}`,
        );
    });
    state.server = server;
    state.status = {
        ...state.status,
        running: true,
        listening: `http://${config.host}:${config.port}/api/messages`,
        instanceId: randomUUID(),
        startedAt: new Date().toISOString(),
        lastError: undefined,
    };
    if (config.tunnelHost) startTunnel(config.tunnelHost, config.tunnelRemotePort, config.port);
    // The worker also reads what Teams never sent, which needs the Tenant ID: without it Graph refuses
    // every read, so handing it nothing keeps such a setup from failing a read every minute.
    startArchiveWorker(
        { messageDays: config.messageRetentionDays, fileDays: config.fileRetentionDays, cacheDays: config.fileCacheDays },
        {
            ...(config.tenantId ? { credentials: credentialsOf(config) } : {}),
            autoFetchGroupContext: config.autoFetchGroupContext,
            fetchMessages: config.fetchMessages,
        },
    );
    log("INFO", `Teams bot listening on ${config.host}:${config.port}, default agent ${config.boundAgent}`);
    if (!config.allowedUsers.length) {
        log("WARN", "Allowed users is empty: the bot will refuse every message");
    }
    return getStatus();
}
