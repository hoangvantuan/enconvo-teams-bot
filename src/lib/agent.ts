import { getStore } from "./archive.js";
import { log } from "./config.js";
import { shortError } from "./events.js";
import { createProjectChat } from "./projects.js";
import { callRoute as callAnyRoute } from "./routes.js";
import type { ConversationState, Kind, Store } from "./store.js";
import type { AgentOption } from "./teams.js";

/** Bridges each Teams conversation to one Enconvo agent chat. */

interface AgentQuestion {
    id?: string;
    questionId?: string;
    text?: string;
    question?: string;
    title?: string;
    options?: Array<{ label?: string; title?: string; value?: string }>;
}

interface CallResult {
    sessionId?: string;
    status?: string;
    answer?: string;
    error?: string;
    note?: string;
    question?: AgentQuestion;
}

/** How long one turn may run before the bot tells the user to check Enconvo. */
const TURN_TIMEOUT_MS = 30 * 60_000;

/** Why a message opens a new agent chat instead of continuing the saved one. */
export type NewChatReason =
    /** `/new`: the user asked to start over, so nothing of the old chat comes back. */
    | "new"
    /** The saved chat was quiet longer than the idle setting. */
    | "idle"
    /** `/agent`, a chat saved for another agent, or a chat saved in another Project (bind, unbind). */
    | "agentChanged"
    /** Enconvo no longer has the saved chat. */
    | "chatGone";

/**
 * Conversation state the flow keeps that `ConversationState` does not declare. store.ts belongs to
 * another part, so these fields travel in the same JSON blob without changing its interface.
 */
export interface FlowState extends ConversationState {
    /** How the last chat ended, when that decides what the next one is told. */
    closedChatReason?: "new" | "chatGone";
    /** The Enconvo Project the saved chat was opened in; undefined for a chat outside any Project. */
    projectId?: string;
}

let storeProvider: (() => Store) | undefined;

/** Replaces the archive in tests; undefined goes back to the plugin's own store. */
export function setStoreProvider(provider: (() => Store) | undefined): void {
    storeProvider = provider;
}

/** The archive this conversation code reads and writes. */
export function store(): Store {
    return storeProvider ? storeProvider() : getStore();
}

export function getConversation(key: string): FlowState {
    return store().getState(key) as FlowState;
}

export function updateConversation(key: string, change: (state: FlowState) => FlowState, kind?: Kind): void {
    store().updateState(key, change as (state: ConversationState) => ConversationState, kind);
}

/**
 * Forgets the agent chat, so the next message starts a new one, and keeps the chosen agent and what
 * the agent has seen. `reason` decides what the new chat is told: `/new` starts clean, a lost chat is
 * given the earlier messages back.
 */
export function resetSession(key: string, reason: "new" | "chatGone" = "new"): void {
    updateConversation(key, (state) => ({
        ...state,
        sessionId: undefined,
        agent: undefined,
        lastActiveAt: undefined,
        openQuestionId: undefined,
        openQuestionOptions: undefined,
        openQuestionAskedOf: undefined,
        closedChatReason: reason,
    }));
}

export function chooseAgent(key: string, agent: string | undefined): void {
    updateConversation(key, (state) => ({
        ...state,
        chosenAgent: agent,
        sessionId: undefined,
        agent: undefined,
        lastActiveAt: undefined,
        openQuestionId: undefined,
        openQuestionOptions: undefined,
        openQuestionAskedOf: undefined,
    }));
}

export { type AgentRouteCaller, setAgentRouteCaller } from "./routes.js";

/** A Local API call that did not answer in time; the call itself may still be running in Enconvo. */
export class RouteTimeout extends Error {}

let turnTimeoutMs = TURN_TIMEOUT_MS;

/** Shortens the turn deadline in tests; undefined restores 30 minutes. */
export function setTurnTimeout(ms: number | undefined): void {
    turnTimeoutMs = ms ?? TURN_TIMEOUT_MS;
}

/**
 * Every call is bounded: a Local API call that never answers would otherwise hold the conversation's
 * queue for good, and no later message, edit or delete of that conversation would be handled.
 */
function callRoute<T = CallResult>(route: string, params: Record<string, unknown>, timeoutMs = turnTimeoutMs): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new RouteTimeout(`${route} did not answer within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
        timer.unref?.();
    });
    return Promise.race([callAnyRoute<T>(route, params), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Whether a failed call says the saved chat is gone, the one failure a new chat fixes. Anything else
 * (Enconvo restarting, a timeout, a refused call) keeps the chat: a new one would lose its history.
 */
export function chatIsGone(error: unknown): boolean {
    if (error instanceof RouteTimeout) return false;
    const text = error instanceof Error ? error.message : String(error);
    // Enconvo answers 404 "No chat has the id <id>." on every agent/call route when the chat is gone.
    return /no chat has the id|not found|no such chat|does not exist|HTTP 404/i.test(text);
}

/** The agents Enconvo offers, limited to the allowed ones when that list is set. */
export async function listAgents(allowed: string[]): Promise<AgentOption[]> {
    const all = await callRoute<Array<{ title?: string; value?: string }>>("im_channels/agent_list_dropdown", {});
    const options = (Array.isArray(all) ? all : [])
        .filter((a): a is { title: string; value: string } => Boolean(a.value && a.title))
        .map((a) => ({ title: a.title, value: a.value }));
    return allowed.length ? options.filter((o) => allowed.includes(o.value)) : options;
}

function formatQuestion(question: AgentQuestion): { text: string; options: string[] } {
    const prompt = question.text || question.question || question.title || "The agent has a question for you.";
    const options = (question.options ?? []).map((o) => o.value || o.label || o.title || "").filter(Boolean);
    const labels = (question.options ?? []).map((o, i) => `${i + 1}. ${o.label || o.title || o.value}`);
    const text = labels.length ? `❓ ${prompt}\n\n${labels.join("\n")}\n\nAnswer with the option number or in your own words.` : `❓ ${prompt}`;
    return { text, options };
}

/** Waits for a running turn to finish or ask something. */
async function settle(result: CallResult): Promise<CallResult> {
    const deadline = Date.now() + turnTimeoutMs;
    let current = result;
    while ((current.status === "running" || current.status === "queued") && !current.question) {
        if (!current.sessionId || Date.now() > deadline) break;
        try {
            current = await callRoute("agent/call/read", { sessionId: current.sessionId, wait: true }, Math.max(deadline - Date.now(), 1000));
        } catch (error) {
            // Past the deadline the turn ends as still running, like a read that answered "running".
            if (error instanceof RouteTimeout) break;
            throw error;
        }
    }
    return current;
}

/** What decides whether one message continues the saved chat, and what it is told. */
export interface SessionPlan {
    /** The agent chat to continue; undefined opens a new one. */
    sessionId?: string;
    /** Why a new chat opens; undefined when the message continues the saved chat. */
    reason?: NewChatReason;
    /** Whether the new chat is given what the old one answered, as a recap. */
    recap: boolean;
}

/**
 * Whether one message continues the saved agent chat or opens a new one, and why. A new chat is
 * given the earlier messages back unless the user asked for a clean start with `/new`.
 */
export function planSession(
    state: FlowState,
    agent: string,
    idleHours: number,
    now = Date.now(),
    projectId?: string,
): SessionPlan {
    const idleMs = idleHours > 0 ? idleHours * 3_600_000 : 0;
    const lastActive = state.lastActiveAt ? Date.parse(state.lastActiveAt) : NaN;
    if (state.sessionId) {
        // Binding, unbinding or rebinding the conversation moves it to another Project: like a new agent.
        if (state.agent !== agent || state.projectId !== projectId) return { reason: "agentChanged", recap: true };
        if (idleMs && Number.isFinite(lastActive) && now - lastActive > idleMs) return { reason: "idle", recap: true };
        return { sessionId: state.sessionId, recap: false };
    }
    // No chat saved: `/new`, a chat Enconvo no longer has, or a conversation that never had one.
    if (state.closedChatReason === "new") return { reason: "new", recap: false };
    if (state.closedChatReason === "chatGone" || state.contextFromId !== undefined) {
        return { reason: "chatGone", recap: true };
    }
    return { recap: false };
}

/** What one Teams message is, as far as how it reaches the agent goes. */
export interface TurnFacts {
    agent: string;
    /** The Project the conversation is bound to; undefined when it is not bound. */
    projectId?: string;
    idleHours: number;
    /** The sender's own words without the bot mention; empty for a bare @mention. */
    text: string;
    /** Whether the message itself carries files. */
    hasFiles: boolean;
    /** Whether messages the agent has not seen go with it. */
    hasUnseen: boolean;
    senderId: string;
    senderName: string;
    now?: number;
}

/** How one Teams message reaches the agent. */
export interface TurnPlan extends SessionPlan {
    /** Answer the agent's open question instead of starting a message. */
    answer?: {
        questionId: string;
        /** The option the message picks, when it holds only that option's number. */
        choice?: string;
        /** Send the pick as the question's value; only possible when there is nothing else to pass on. */
        asValues: boolean;
    };
    /** The agent asked someone else and someone else wrote: tell it so. */
    fromSomeoneElse?: string;
}

/** The number a message holds, when it holds nothing else: "2" picks the second option. */
export function onlyNumber(text: string): number | undefined {
    const trimmed = text.trim();
    return /^\d+$/.test(trimmed) ? Number(trimmed) : undefined;
}

/**
 * Decides how one Teams message reaches the agent: as the answer to its open question, or as a
 * message of its own. A bare @mention or a message with files is a turn of its own, and a message
 * from someone other than the person asked still reaches the agent, with a note saying so.
 */
export function planTurn(state: FlowState, facts: TurnFacts): TurnPlan {
    const plan: TurnPlan = { ...planSession(state, facts.agent, facts.idleHours, facts.now, facts.projectId) };
    if (!plan.sessionId) return plan;
    const asked = state.openQuestionAskedOf;
    if (state.openQuestionId && asked && facts.senderId && asked !== facts.senderId) {
        plan.fromSomeoneElse = facts.senderName;
    }
    if (!state.openQuestionId || !facts.text.trim() || facts.hasFiles) return plan;
    const index = onlyNumber(facts.text);
    const choice = index === undefined ? undefined : state.openQuestionOptions?.[index - 1];
    plan.answer = {
        questionId: state.openQuestionId,
        ...(choice ? { choice } : {}),
        // The value answers the question outright only when nothing else goes with it. Someone else's
        // pick is not the answer to the question, so it goes as words and keeps its note.
        asValues: Boolean(choice) && !facts.hasUnseen && !plan.fromSomeoneElse,
    };
    return plan;
}

export interface TurnInput {
    key: string;
    agent: string;
    /** The Project a new chat opens in, with `agent` its Lead; undefined when the conversation is not bound. */
    projectId?: string;
    /** The message as the agent should read it: senders, what it has not seen, the recap. */
    prompt: string;
    /** The sender's own words, used to answer an open question. */
    text: string;
    title: string;
    instructions: string;
    idleHours: number;
    /** Files for the agent to read with this message. */
    files: string[];
    /** The stored id of this message: everything up to it has now reached the agent. */
    messageId: number;
    senderId: string;
    senderName: string;
    /** Whether the message itself carries files. */
    hasFiles: boolean;
    /** Whether messages the agent has not seen are in the prompt. */
    hasUnseen: boolean;
    /** Whether the prompt carries notes (a read from Teams came up short, messages did not fit, …). */
    hasNotes?: boolean;
    /** The prompt for a new chat, by why the old one ended: the same message plus the recap. */
    newChatPrompt?: (reason: NewChatReason) => string;
    /** Told how the turn went, for the events file; never throws into the turn. */
    report?: (report: TurnReport) => void;
    /** Called once the agent has the message, before its answer is awaited. */
    delivered?: () => void;
}

/** How one turn reached the agent and how it ended, as far as the events file goes. */
export interface TurnReport {
    chat: "continued" | "new";
    newChatReason?: NewChatReason;
    retriedNewChat: boolean;
    answeredQuestion: boolean;
    promptChars: number;
    /** answered · question · failed · stopped · timeout · empty */
    outcome: string;
    error?: string;
}

/** Sends one message to the agent, as the answer to its question or as a message of its own. */
async function sendTurn(plan: TurnPlan, prompt: string, input: TurnInput): Promise<CallResult> {
    if (plan.answer && plan.sessionId) {
        return callRoute("agent/call/answer", {
            sessionId: plan.sessionId,
            questionId: plan.answer.questionId,
            // The value answers the question outright, but only when nothing else goes with it.
            ...(plan.answer.asValues && plan.answer.choice ? { values: [plan.answer.choice] } : { text: prompt }),
        });
    }
    const params: Record<string, unknown> = { message: prompt };
    if (input.files.length) params.context_files = input.files;
    if (plan.sessionId) {
        params.sessionId = plan.sessionId;
    } else if (input.projectId) {
        // `agent/call` would open its chat outside the Project, so the chat is made first, inside it.
        // `agent/call` applies `instructions` only to a chat it creates: they go first in the message.
        params.sessionId = await createProjectChat({
            leadKey: input.agent,
            projectId: input.projectId,
            title: input.title.slice(0, 80),
        });
        params.message = `[Standing instructions for this chat]\n${input.instructions}\n[END standing instructions]\n\n${prompt}`;
    } else {
        params.agentId = input.agent;
        params.title = input.title.slice(0, 80);
        params.instructions = input.instructions;
    }
    return callRoute("agent/call", params);
}

/** Sends one Teams message to the agent and returns the text to post back. */
export async function runTurn(input: TurnInput, retried = false): Promise<string> {
    const state = getConversation(input.key);
    const plan = planTurn(state, {
        agent: input.agent,
        projectId: input.projectId,
        idleHours: input.idleHours,
        text: input.text,
        hasFiles: input.hasFiles,
        hasUnseen: input.hasUnseen,
        senderId: input.senderId,
        senderName: input.senderName,
    });
    // The value of a pick says nothing of what the prompt adds after it, so a prompt with notes is sent
    // as words instead and the choice stays in the text.
    if (plan.answer && input.hasNotes) plan.answer.asValues = false;
    // A new chat is told what the old one answered; `/new` asks for none of it.
    const prompt = plan.sessionId ? input.prompt : (input.newChatPrompt?.(plan.reason ?? "chatGone") ?? input.prompt);

    let result: CallResult;
    try {
        result = await sendTurn(plan, prompt, input);
    } catch (error) {
        if (!plan.sessionId || retried || !chatIsGone(error)) throw error;
        // The saved chat is gone; start a fresh one once, with the recap this time.
        log("WARN", `Saved chat ${plan.sessionId} is gone, starting a new one`, error);
        resetSession(input.key, "chatGone");
        return runTurn(input, true);
    }
    // The agent has the message: keep its chat and move the context marker now, so a failure while
    // waiting for the answer neither opens another chat nor sends the same messages again.
    if (result.sessionId) {
        updateConversation(input.key, (current) => ({
            ...current,
            sessionId: result.sessionId,
            agent: input.agent,
            projectId: input.projectId,
            lastActiveAt: new Date().toISOString(),
            contextFromId: Math.max(current.contextFromId ?? 0, input.messageId),
            closedChatReason: undefined,
        }));
    }
    try {
        input.delivered?.();
    } catch {
        // What the caller does on delivery must never break the turn.
    }

    result = await settle(result);
    if (!result.sessionId) throw new Error("agent/call returned no sessionId");

    let reply: string;
    let outcome: string;
    let openQuestionId: string | undefined;
    let openQuestionOptions: string[] | undefined;
    if (result.question) {
        outcome = "question";
        const { text, options } = formatQuestion(result.question);
        openQuestionId = result.question.questionId || result.question.id;
        openQuestionOptions = options;
        reply = [result.answer, text].filter(Boolean).join("\n\n");
    } else if (result.status === "failed" || result.status === "stopped") {
        outcome = result.status;
        reply = `⚠️ The agent ${result.status === "failed" ? "failed" : "stopped"}: ${result.error || result.note || "no reason given"}`;
    } else if (result.status === "running" || result.status === "queued") {
        outcome = "timeout";
        reply = "⏳ The agent is still working after 30 minutes. Open the chat in Enconvo to follow it.";
    } else {
        outcome = result.answer?.trim() ? "answered" : "empty";
        reply = result.answer?.trim() || "(The agent gave no answer.)";
    }
    try {
        input.report?.({
            chat: plan.sessionId ? "continued" : "new",
            newChatReason: plan.sessionId ? undefined : plan.reason,
            retriedNewChat: retried,
            answeredQuestion: Boolean(plan.answer && plan.sessionId),
            promptChars: plan.answer?.asValues ? 0 : prompt.length,
            outcome,
            error: outcome === "failed" || outcome === "stopped" ? shortError(result.error || result.note || "") || undefined : undefined,
        });
    } catch {
        // Measuring must never break the turn.
    }

    // Reached only once the agent has the message, which is why the context marker moves here.
    updateConversation(input.key, (current) => ({
        ...current,
        sessionId: result.sessionId,
        agent: input.agent,
        projectId: input.projectId,
        lastActiveAt: new Date().toISOString(),
        openQuestionId,
        openQuestionOptions,
        openQuestionAskedOf: result.question ? input.senderId : undefined,
        contextFromId: Math.max(current.contextFromId ?? 0, input.messageId),
        closedChatReason: undefined,
    }));
    return reply;
}
