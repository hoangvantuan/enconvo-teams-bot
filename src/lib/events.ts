import fs from "fs";
import path from "path";
import { DATA_DIR } from "./config.js";

/**
 * One line per thing the bot did, in `events.jsonl` beside the archive, so a month of running can be
 * measured: how long a turn took, how it ended, what went into the prompt, what the agent searched for,
 * and how people reacted. It holds no message text: the archive has that, and a line here points at it
 * by conversation key and message id.
 */

/**
 * Past this size the file moves to `events.jsonl.1` (replacing the older one) and starts again. Two
 * processes crossing the limit at the same moment could both rename, losing the older file: rare, and
 * accepted, since it costs one rotation's worth of history at most.
 */
export const EVENTS_MAX_BYTES = 20 * 1024 * 1024;

const DEFAULT_FILE = path.join(DATA_DIR, "events.jsonl");
let eventsFile = DEFAULT_FILE;

/** Writes events elsewhere (tests); undefined goes back to the plugin's own file. */
export function setEventsFile(file: string | undefined): void {
    eventsFile = file ?? DEFAULT_FILE;
}

export function getEventsFile(): string {
    return eventsFile;
}

/** How one message the bot answered went, from the moment it arrived to the reply sent. */
export interface TurnEvent {
    type: "turn";
    conversation: string;
    kind: string;
    /** Archive id of the message answered, to read it and the reply in the archive. */
    message_id: number;
    agent: string;
    /** The Enconvo Project the conversation is bound to; its Lead is `agent`. */
    project?: string;
    /** answered · question (the agent asked something) · failed · stopped · timeout · empty · error (the call itself failed). */
    outcome: string;
    error?: string;
    /** Sending the reply to Teams failed: the person saw nothing. */
    reply_failed?: boolean;
    reply_error?: string;
    ms_total: number;
    /** Time spent reading missed group chat or channel thread messages from Teams before the agent was called. */
    ms_gap?: number;
    ms_agent?: number;
    /** continued the saved agent chat, or opened a new one. */
    chat?: "continued" | "new";
    new_chat_reason?: string;
    /** Messages of the earlier chat given back to a new chat (0 when one was asked for and none was left). */
    recap_messages?: number;
    /** The saved chat failed and a new one was opened for this message. */
    retried_new_chat?: boolean;
    /** The message went as the answer to the agent's open question. */
    answered_question?: boolean;
    unseen: number;
    /** Unseen messages that did not fit in the prompt. */
    skipped: number;
    gap_added?: number;
    gap_truncated?: boolean;
    gap_failed?: boolean;
    /** Lines of [Note: …] the prompt carried. */
    notes: number;
    /** Length of what was sent; 0 when the message went as the chosen option's value alone. */
    prompt_chars?: number;
    files: number;
    reply_chars: number;
}

export interface CommandEvent {
    type: "command";
    conversation: string;
    kind: string;
    name: string;
    ok: boolean;
    reply_failed?: boolean;
    ms_total: number;
}

/** One call of the teams_bot/history route, as the agent made it. */
export interface HistoryEvent {
    type: "history";
    conversation?: string;
    mode: string;
    /** The words searched for, cut to 200 characters; written by the agent, not by people. */
    query?: string;
    error?: string;
    around: boolean;
    load_from_teams: boolean;
    results: number;
    ms_total: number;
}

/** Someone added or removed a reaction on a message; the archive tells whose message it was. */
export interface ReactionEvent {
    type: "reaction";
    conversation: string;
    kind: string;
    /** Teams id of the message reacted to: `activity_id` in the archive. */
    message_activity_id?: string;
    added: string[];
    removed: string[];
    user_id?: string;
}

/** A message was edited, deleted or restored in Teams (messageUpdate · messageDelete). */
export interface ChangeEvent {
    type: "change";
    conversation: string;
    kind: string;
    /** edited · deleted · restored */
    change: string;
    /** Archive id of the changed message, when the archive holds it. */
    message_id?: number;
    /** The change was applied to an archived message; false when the message is not archived or was already deleted. */
    in_archive: boolean;
    /** The agent had already been given the message, so the change waits for its next turn. */
    queued: boolean;
}

/** An agent called `teams_bot/send` to post into a conversation on the bot's own. */
export interface SendEvent {
    type: "send";
    /** The resolved conversation key; absent when the conversation could not be resolved. */
    conversation?: string;
    /** The text reached Teams. */
    ok: boolean;
    /** The route refused before calling Teams (no or ambiguous conversation, no serviceUrl, empty text). */
    refused?: boolean;
    /** Why Teams or the settings failed the send, cut to 300 characters. */
    error?: string;
    /** Messages posted (a long text is split). */
    parts: number;
    ms_total: number;
}

export type BotEvent = TurnEvent | CommandEvent | HistoryEvent | ReactionEvent | ChangeEvent | SendEvent;

/** Free text from errors is cut to this, so an error that echoes a prompt leaks little of it. */
export const ERROR_MAX_CHARS = 300;

export function shortError(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return text.length > ERROR_MAX_CHARS ? `${text.slice(0, ERROR_MAX_CHARS)}…` : text;
}

/**
 * Appends one event. Pass a function to build it, so nothing in building it can throw into the bot
 * either. Measuring must never break the bot, so a failed write is dropped.
 */
export function recordEvent(make: BotEvent | (() => BotEvent)): void {
    try {
        // A test that forgot setEventsFile must not write into the real data folder (node --test sets this).
        if (eventsFile === DEFAULT_FILE && process.env.NODE_TEST_CONTEXT) return;
        const event = typeof make === "function" ? make() : make;
        fs.mkdirSync(path.dirname(eventsFile), { recursive: true });
        try {
            if (fs.statSync(eventsFile).size > EVENTS_MAX_BYTES) fs.renameSync(eventsFile, `${eventsFile}.1`);
        } catch {
            // No file yet.
        }
        fs.appendFileSync(eventsFile, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
    } catch {
        // Measuring must never break the bot.
    }
}
