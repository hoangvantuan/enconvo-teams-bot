import { NativeAPI } from "@enconvo/api";
import { getStore } from "./archive.js";
import { log } from "./config.js";
import type { ConversationState, Kind } from "./store.js";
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

export function getConversation(key: string): ConversationState {
    return getStore().getState(key);
}

export function updateConversation(key: string, change: (state: ConversationState) => ConversationState, kind?: Kind): void {
    getStore().updateState(key, change, kind);
}

/** Forgets the agent chat (the next message starts a new one) but keeps the chosen agent and what it has seen. */
export function resetSession(key: string): void {
    updateConversation(key, (state) => ({ chosenAgent: state.chosenAgent, contextFromId: state.contextFromId }));
}

export function chooseAgent(key: string, agent: string | undefined): void {
    updateConversation(key, (state) => ({ chosenAgent: agent, contextFromId: state.contextFromId }));
}

async function callRoute<T = CallResult>(route: string, params: Record<string, unknown>): Promise<T> {
    const response = await NativeAPI.localApi(route, params as never);
    const body = (await response.json().catch(() => ({}))) as T & { error?: string; message?: string };
    if (!response.ok) {
        throw new Error(`${route} failed: ${body.error || body.message || `HTTP ${response.status}`}`);
    }
    return body;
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
    const prompt = question.text || question.question || question.title || "Agent đang hỏi bạn một câu.";
    const options = (question.options ?? []).map((o) => o.value || o.label || o.title || "").filter(Boolean);
    const labels = (question.options ?? []).map((o, i) => `${i + 1}. ${o.label || o.title || o.value}`);
    const text = labels.length ? `❓ ${prompt}\n\n${labels.join("\n")}\n\nTrả lời bằng số thứ tự hoặc bằng lời.` : `❓ ${prompt}`;
    return { text, options };
}

/** Waits for a running turn to finish or ask something. */
async function settle(result: CallResult): Promise<CallResult> {
    const deadline = Date.now() + TURN_TIMEOUT_MS;
    let current = result;
    while ((current.status === "running" || current.status === "queued") && !current.question) {
        if (!current.sessionId || Date.now() > deadline) break;
        current = await callRoute("agent/call/read", { sessionId: current.sessionId, wait: true });
    }
    return current;
}

export interface TurnInput {
    key: string;
    agent: string;
    /** The message as the agent should read it (sender names and context already added). */
    prompt: string;
    /** The user's own words, used to answer an open question. */
    text: string;
    title: string;
    instructions: string;
    idleHours: number;
    /** Files for the agent to read with this message. */
    files: string[];
    /** The stored id of this message: everything up to it has now reached the agent. */
    messageId: number;
}

/** Sends one Teams message to the agent and returns the text to post back. */
export async function runTurn(input: TurnInput, retried = false): Promise<string> {
    const state = getConversation(input.key);
    const idleMs = input.idleHours > 0 ? input.idleHours * 3_600_000 : 0;
    const idle = Boolean(idleMs && state.lastActiveAt && Date.now() - Date.parse(state.lastActiveAt) > idleMs);
    const sessionId = state.sessionId && state.agent === input.agent && !idle ? state.sessionId : undefined;

    let result: CallResult;
    if (sessionId && state.openQuestionId) {
        const index = Number(input.text.trim()) - 1;
        const chosen = state.openQuestionOptions?.[index];
        result = await callRoute("agent/call/answer", {
            sessionId,
            questionId: state.openQuestionId,
            ...(chosen ? { values: [chosen] } : { text: input.text }),
        });
    } else {
        const params: Record<string, unknown> = { message: input.prompt };
        if (input.files.length) params.context_files = input.files;
        if (sessionId) {
            params.sessionId = sessionId;
        } else {
            params.agentId = input.agent;
            params.title = input.title.slice(0, 80);
            params.instructions = input.instructions;
        }
        try {
            result = await callRoute("agent/call", params);
        } catch (error) {
            if (!sessionId || retried) throw error;
            // The saved chat may be gone; start a fresh one once.
            log("WARN", `Saved chat ${sessionId} failed, starting a new one`, error);
            resetSession(input.key);
            return runTurn(input, true);
        }
    }

    result = await settle(result);
    if (!result.sessionId) throw new Error("agent/call returned no sessionId");

    let reply: string;
    let openQuestionId: string | undefined;
    let openQuestionOptions: string[] | undefined;
    if (result.question) {
        const { text, options } = formatQuestion(result.question);
        openQuestionId = result.question.questionId || result.question.id;
        openQuestionOptions = options;
        reply = [result.answer, text].filter(Boolean).join("\n\n");
    } else if (result.status === "failed" || result.status === "stopped") {
        reply = `⚠️ Agent ${result.status === "failed" ? "gặp lỗi" : "đã dừng"}: ${result.error || result.note || "không rõ lý do"}`;
    } else if (result.status === "running" || result.status === "queued") {
        reply = "⏳ Agent vẫn đang làm sau 30 phút. Mở chat trong Enconvo để xem tiếp.";
    } else {
        reply = result.answer?.trim() || "(Agent không trả lời gì.)";
    }

    updateConversation(input.key, (current) => ({
        chosenAgent: current.chosenAgent,
        sessionId: result.sessionId,
        agent: input.agent,
        lastActiveAt: new Date().toISOString(),
        openQuestionId,
        openQuestionOptions,
        contextFromId: Math.max(current.contextFromId ?? 0, input.messageId),
    }));
    return reply;
}
