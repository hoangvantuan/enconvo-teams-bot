/**
 * The bot's archive: every Teams message it receives or sends, the files on them,
 * the agent chat each conversation continues, and embeddings for meaning search.
 * One SQLite file (node:sqlite, built into Enconvo's Node runtime, no native addon).
 *
 * No Enconvo or network calls here, so the whole file is unit tested (test/store.test.ts).
 */
import fs from "fs";
import path from "path";
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from "node:sqlite";

// Loaded at run time: Enconvo's bundler rewrites "node:sqlite" to "sqlite", which doesn't exist.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

export type Kind = "personal" | "groupChat" | "channel";

export interface ConversationState {
    /** Agent chosen in Teams with /agent; the default agent when unset. */
    chosenAgent?: string;
    /** The Enconvo chat this conversation continues, and the agent it belongs to. */
    sessionId?: string;
    agent?: string;
    lastActiveAt?: string;
    /** Set while the agent waits for an answer to its question. */
    openQuestionId?: string;
    openQuestionOptions?: string[];
    /** Messages up to this id have already reached the agent. */
    contextFromId?: number;
    /**
     * Group chats only: everything sent after this time has been read from Teams completely, so the
     * next gap read stops there. A read that failed or hit its limit leaves it where it was, so what
     * it missed is read again next turn instead of being lost behind newer messages.
     */
    gapFilledUntil?: string;
    /**
     * Group chats only: a gap read stopped before its end, and the rest is read below this time — by
     * the background worker, one stretch a pass, or by the next @mention.
     */
    gapResumeBefore?: string;
    /** The newest message time of the stretch below `gapResumeBefore`; the boundary moves up to it once that stretch is read. */
    gapResumeTop?: string;
    /** The Teams id of the person the agent's open question was asked of. */
    openQuestionAskedOf?: string;
    /**
     * Group chats only: the HTTP status (403 or 404) Graph refused a background gap read with, before it
     * returned anything. The app is not installed there any more, so background reads skip the chat until
     * it sends the bot an activity again, which clears this.
     */
    gapReadRefused?: number;
    /**
     * Edits, deletes and restores made in Teams to messages the agent had already been given, waiting
     * to be told on the next turn that continues the saved agent chat. One entry per message.
     */
    pendingChanges?: PendingChange[];
    /**
     * Cards the bot sent with `single_use`, by Teams activity id: unused (`{}`), or who used one and when
     * (ISO). The first allowed press claims a card; later presses run no turn.
     */
    singleUseCards?: Record<string, SingleUseCard>;
}

/** A single-use card: who pressed it first, and when (ISO); both unset while it is unused. */
export interface SingleUseCard {
    usedAt?: string;
    usedBy?: string;
}

/** A change made in Teams to a message the agent had already been given. */
export interface PendingChange {
    /** Archive id of the changed message. */
    messageId: number;
    change: "edited" | "deleted" | "restored";
    /** The archived sender name. */
    senderName: string;
    /** When the message was first sent (ISO). */
    createdAt: string;
    /** The new text of an edited or restored message. */
    text?: string;
}

export interface ConversationInfo {
    key: string;
    kind: Kind;
    /** Group chat name, or "team / channel" for channel threads. */
    name?: string;
    /** Deep link base pieces. */
    chatId?: string;
    teamGroupId?: string;
    threadRootId?: string;
    /** Bot Framework address of the conversation, from the newest message Teams delivered there; sends go to it. */
    serviceUrl?: string;
}

/** A group chat or a whole channel bound to an Enconvo Project, so the Project's Lead answers there. */
export interface Binding {
    kind: Kind;
    projectId: string;
    /** The Project's title when it was bound, for replies once the Project is gone. */
    projectName: string;
    /** The Teams id of the person who bound it. */
    boundBy?: string;
    updatedAt?: string;
}

export interface NewMessage {
    conversation: ConversationInfo;
    activityId?: string;
    senderId?: string;
    senderName: string;
    fromBot?: boolean;
    mentionsBot?: boolean;
    text: string;
    createdAt?: string;
    raw?: unknown;
}

export interface StoredMessage {
    id: number;
    conversationKey: string;
    conversationName?: string;
    kind: Kind;
    activityId?: string;
    senderName: string;
    fromBot: boolean;
    text: string;
    createdAt: string;
    editedAt?: string;
    link?: string;
    files?: StoredFile[];
}

export interface StoredFile {
    id: number;
    messageId: number;
    name: string;
    contentType?: string;
    size?: number;
    /** Local copy; empty when only a link is known or the copy was removed. */
    path?: string;
    url?: string;
}

export interface Chunk {
    id: number;
    conversationKey: string;
    text: string;
    messageIds: number[];
}

export interface ContextWindow {
    messages: StoredMessage[];
    /** Messages of the window that did not fit in the character budget. */
    skipped: number;
}

/** A context window that is also the plain array of its messages, for callers written against 1.2. */
export type ContextResult = StoredMessage[] & ContextWindow;

/** Most messages one context window looks at, newest first; `skipped` still counts the rest. */
const CONTEXT_SCAN_LIMIT = 200;

/** Lowercase, no diacritics, đ→d: what both full-text indexes see. */
export function normalize(text: string): string {
    return text
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[đĐ]/g, "d")
        .toLowerCase();
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations(
    key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT,
    chat_id TEXT,
    team_group_id TEXT,
    thread_root_id TEXT,
    state TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT,
    service_url TEXT
);
CREATE TABLE IF NOT EXISTS messages(
    id INTEGER PRIMARY KEY,
    conversation_key TEXT NOT NULL,
    activity_id TEXT,
    sender_id TEXT,
    sender_name TEXT NOT NULL DEFAULT '',
    from_bot INTEGER NOT NULL DEFAULT 0,
    mentions_bot INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL DEFAULT '',
    norm TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    edited_at TEXT,
    deleted_at TEXT,
    raw TEXT,
    chunk_id INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS messages_activity ON messages(conversation_key, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_key, id);
CREATE INDEX IF NOT EXISTS messages_created ON messages(created_at);
CREATE INDEX IF NOT EXISTS messages_conversation_time ON messages(conversation_key, created_at);
CREATE INDEX IF NOT EXISTS messages_unchunked ON messages(conversation_key, id) WHERE chunk_id IS NULL;
CREATE VIRTUAL TABLE IF NOT EXISTS messages_words USING fts5(norm, content='messages', content_rowid='id', tokenize='unicode61');
CREATE VIRTUAL TABLE IF NOT EXISTS messages_trigrams USING fts5(norm, content='messages', content_rowid='id', tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_words(rowid, norm) VALUES (new.id, new.norm);
    INSERT INTO messages_trigrams(rowid, norm) VALUES (new.id, new.norm);
END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_words(messages_words, rowid, norm) VALUES ('delete', old.id, old.norm);
    INSERT INTO messages_trigrams(messages_trigrams, rowid, norm) VALUES ('delete', old.id, old.norm);
END;
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF norm ON messages BEGIN
    INSERT INTO messages_words(messages_words, rowid, norm) VALUES ('delete', old.id, old.norm);
    INSERT INTO messages_trigrams(messages_trigrams, rowid, norm) VALUES ('delete', old.id, old.norm);
    INSERT INTO messages_words(rowid, norm) VALUES (new.id, new.norm);
    INSERT INTO messages_trigrams(rowid, norm) VALUES (new.id, new.norm);
END;
CREATE TABLE IF NOT EXISTS files(
    id INTEGER PRIMARY KEY,
    message_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    content_type TEXT,
    size INTEGER,
    path TEXT,
    url TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS files_message ON files(message_id);
CREATE TABLE IF NOT EXISTS chunks(
    id INTEGER PRIMARY KEY,
    conversation_key TEXT NOT NULL,
    text TEXT NOT NULL,
    embedding BLOB,
    model TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_conversation ON chunks(conversation_key);
CREATE TABLE IF NOT EXISTS bindings(
    key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    project_id TEXT NOT NULL,
    project_name TEXT NOT NULL,
    bound_by TEXT,
    updated_at TEXT
);
`;

type Row = Record<string, SQLInputValue>;

function nowIso(): string {
    return new Date().toISOString();
}

/**
 * One time format for every message (milliseconds, UTC), so text comparison orders by time:
 * Teams sends up to 7 decimals, Graph 1 to 3.
 */
export function isoTime(value: string | undefined): string {
    const time = value ? Date.parse(value) : NaN;
    return Number.isNaN(time) ? nowIso() : new Date(time).toISOString();
}

/** Builds a Teams link to one message, when enough is known about its conversation. */
export function messageLink(conversation: ConversationInfo | undefined, activityId: string | undefined): string | undefined {
    if (!conversation?.chatId || !activityId || !/^\d+$/.test(activityId)) return undefined;
    const base = `https://teams.microsoft.com/l/message/${encodeURIComponent(conversation.chatId)}/${activityId}`;
    if (conversation.kind !== "channel") return base;
    const params = new URLSearchParams();
    if (conversation.teamGroupId) params.set("groupId", conversation.teamGroupId);
    if (conversation.threadRootId) params.set("parentMessageId", conversation.threadRootId);
    const query = params.toString();
    return query ? `${base}?${query}` : base;
}

/** Turns a free-text query into an FTS5 expression of quoted terms. */
function ftsTerms(query: string, minLength: number): string[] {
    return normalize(query)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((term) => term.length >= minLength)
        .map((term) => `"${term}"`);
}

export interface SearchFilters {
    conversation?: string;
    sender?: string;
    since?: string;
    until?: string;
}

export class Store {
    readonly db: DatabaseSyncType;
    readonly filesDir: string;

    constructor(file: string) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        this.db = new DatabaseSync(file);
        this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;");
        this.db.exec(SCHEMA);
        // Archives made before proactive sends have no service_url column: add it in place, keeping every row.
        const columns = this.db.prepare("PRAGMA table_info(conversations)").all() as Row[];
        if (!columns.some((column) => column.name === "service_url")) {
            this.db.exec("ALTER TABLE conversations ADD COLUMN service_url TEXT");
        }
        // 1.1.x stored times as Teams sent them; bring them to one format (once; later runs match nothing).
        this.db.exec(
            "UPDATE messages SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at) WHERE created_at NOT GLOB '????-??-??T??:??:??.???Z' AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS NOT NULL",
        );
        this.filesDir = path.join(path.dirname(file), "files");
    }

    close(): void {
        this.db.close();
    }

    private transaction<T>(work: () => T): T {
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const result = work();
            this.db.exec("COMMIT");
            return result;
        } catch (error) {
            this.db.exec("ROLLBACK");
            throw error;
        }
    }

    // ---- conversations -------------------------------------------------

    saveConversationInfo(info: ConversationInfo): void {
        this.db
            .prepare(
                `INSERT INTO conversations(key, kind, name, chat_id, team_group_id, thread_root_id, service_url, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET kind=excluded.kind,
                    name=COALESCE(excluded.name, conversations.name),
                    chat_id=COALESCE(excluded.chat_id, conversations.chat_id),
                    team_group_id=COALESCE(excluded.team_group_id, conversations.team_group_id),
                    thread_root_id=COALESCE(excluded.thread_root_id, conversations.thread_root_id),
                    service_url=COALESCE(excluded.service_url, conversations.service_url)`,
            )
            .run(
                info.key,
                info.kind,
                info.name ?? null,
                info.chatId ?? null,
                info.teamGroupId ?? null,
                info.threadRootId ?? null,
                info.serviceUrl ?? null,
                nowIso(),
            );
    }

    getConversationInfo(key: string): ConversationInfo | undefined {
        const row = this.db.prepare("SELECT * FROM conversations WHERE key = ?").get(key) as Row | undefined;
        return row ? this.infoOf(row) : undefined;
    }

    private infoOf(row: Row): ConversationInfo {
        return {
            key: String(row.key),
            kind: String(row.kind) as Kind,
            name: (row.name as string | null) ?? undefined,
            chatId: (row.chat_id as string | null) ?? undefined,
            teamGroupId: (row.team_group_id as string | null) ?? undefined,
            threadRootId: (row.thread_root_id as string | null) ?? undefined,
            serviceUrl: (row.service_url as string | null) ?? undefined,
        };
    }

    getState(key: string): ConversationState {
        const row = this.db.prepare("SELECT state FROM conversations WHERE key = ?").get(key) as Row | undefined;
        return row ? (JSON.parse(String(row.state)) as ConversationState) : {};
    }

    /** Read-modify-write in one transaction, so concurrent conversations don't overwrite each other. */
    updateState(key: string, change: (state: ConversationState) => ConversationState, kind: Kind = "personal"): void {
        this.transaction(() => {
            const next = change(this.getState(key));
            this.db
                .prepare(
                    `INSERT INTO conversations(key, kind, state, updated_at) VALUES (?, ?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET state=excluded.state, updated_at=excluded.updated_at`,
                )
                .run(key, kind, JSON.stringify(next), nowIso());
        });
    }

    // ---- bindings ------------------------------------------------------
    // Kept apart from `conversations`: a channel's binding covers all its threads and must not show up
    // as a conversation of its own in listings, history scope or the gap reads.

    getBinding(key: string): Binding | undefined {
        const row = this.db.prepare("SELECT * FROM bindings WHERE key = ?").get(key) as Row | undefined;
        if (!row) return undefined;
        return {
            kind: String(row.kind) as Kind,
            projectId: String(row.project_id),
            projectName: String(row.project_name),
            boundBy: (row.bound_by as string | null) ?? undefined,
            updatedAt: (row.updated_at as string | null) ?? undefined,
        };
    }

    setBinding(key: string, binding: { kind: Kind; projectId: string; projectName: string; boundBy?: string }): void {
        this.db
            .prepare(
                `INSERT INTO bindings(key, kind, project_id, project_name, bound_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET kind=excluded.kind, project_id=excluded.project_id,
                    project_name=excluded.project_name, bound_by=excluded.bound_by, updated_at=excluded.updated_at`,
            )
            .run(key, binding.kind, binding.projectId, binding.projectName, binding.boundBy ?? null, nowIso());
    }

    /** Whether there was a binding to remove. */
    removeBinding(key: string): boolean {
        return Number(this.db.prepare("DELETE FROM bindings WHERE key = ?").run(key).changes) > 0;
    }

    /** Imports the 1.0 conversations.json once; its context buffers are dropped. */
    importLegacy(file: string): number {
        if (!fs.existsSync(file)) return 0;
        const legacy = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, ConversationState & { buffer?: unknown }>;
        let count = 0;
        for (const [key, value] of Object.entries(legacy)) {
            const { buffer: _buffer, ...state } = value;
            const kind: Kind = key.includes(";messageid=") ? "channel" : key.endsWith("@thread.v2") ? "groupChat" : "personal";
            if (key === "selftest") continue;
            this.updateState(key, (current) => ({ ...state, ...current }), kind);
            count += 1;
        }
        fs.renameSync(file, `${file}.migrated`);
        return count;
    }

    listConversations(): Array<ConversationInfo & { messages: number; lastMessageAt?: string }> {
        const rows = this.db
            .prepare(
                `SELECT c.*, COUNT(m.id) AS messages, MAX(m.created_at) AS last_at
                 FROM conversations c LEFT JOIN messages m ON m.conversation_key = c.key AND m.deleted_at IS NULL
                 GROUP BY c.key ORDER BY last_at DESC`,
            )
            .all() as Row[];
        return rows.map((row) => ({
            ...this.infoOf(row),
            messages: Number(row.messages),
            lastMessageAt: (row.last_at as string | null) ?? undefined,
        }));
    }

    // ---- messages ------------------------------------------------------

    /** Stores a message; a repeat delivery of the same activity returns the existing id. */
    addMessage(message: NewMessage): number {
        this.saveConversationInfo(message.conversation);
        const key = message.conversation.key;
        if (message.activityId) {
            const existing = this.db
                .prepare("SELECT id FROM messages WHERE conversation_key = ? AND activity_id = ?")
                .get(key, message.activityId) as Row | undefined;
            if (existing) return Number(existing.id);
        }
        const result = this.db
            .prepare(
                `INSERT INTO messages(conversation_key, activity_id, sender_id, sender_name, from_bot, mentions_bot, text, norm, created_at, raw)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
                key,
                message.activityId ?? null,
                message.senderId ?? null,
                message.senderName,
                message.fromBot ? 1 : 0,
                message.mentionsBot ? 1 : 0,
                message.text,
                normalize(`${message.senderName} ${message.text}`),
                isoTime(message.createdAt),
                message.raw === undefined ? null : JSON.stringify(message.raw),
            );
        return Number(result.lastInsertRowid);
    }

    /** The name the bot last posted under in this conversation, for archiving what it sends on its own. */
    lastBotName(key: string): string | undefined {
        const row = this.db
            .prepare("SELECT sender_name FROM messages WHERE conversation_key = ? AND from_bot = 1 AND sender_name <> '' ORDER BY id DESC LIMIT 1")
            .get(key) as Row | undefined;
        return row ? String(row.sender_name) : undefined;
    }

    /** Finds a message by its Teams id, in one conversation or (for edits and deletes) any. */
    findByActivity(activityId: string, conversationKey?: string): number | undefined {
        const row = (
            conversationKey
                ? this.db
                      .prepare("SELECT id FROM messages WHERE activity_id = ? AND conversation_key = ?")
                      .get(activityId, conversationKey)
                : this.db.prepare("SELECT id FROM messages WHERE activity_id = ? ORDER BY id DESC").get(activityId)
        ) as Row | undefined;
        return row ? Number(row.id) : undefined;
    }

    /** The raw payload kept with a message (the activity, or the card the bot sent); undefined when none. */
    getRaw(id: number): unknown {
        const row = this.db.prepare("SELECT raw FROM messages WHERE id = ?").get(id) as Row | undefined;
        if (!row || row.raw === null || row.raw === undefined) return undefined;
        try {
            return JSON.parse(String(row.raw));
        } catch {
            return undefined;
        }
    }

    /**
     * Replaces a message's text (and raw activity). `edited: false` is for filling in what Teams left out of
     * a delivery, which is not an edit: the edited mark stays as it was.
     */
    editMessage(id: number, text: string, raw?: unknown, options: { edited?: boolean } = {}): void {
        const edited = options.edited ?? true;
        this.transaction(() => {
            const row = this.db.prepare("SELECT sender_name, chunk_id FROM messages WHERE id = ?").get(id) as Row | undefined;
            if (!row) return;
            this.db
                // Clearing the deleted mark makes a message restored in Teams (undeleteMessage) visible again.
                .prepare(
                    "UPDATE messages SET text = ?, norm = ?, edited_at = COALESCE(?, edited_at), raw = COALESCE(?, raw), deleted_at = NULL WHERE id = ?",
                )
                .run(text, normalize(`${row.sender_name} ${text}`), edited ? nowIso() : null, raw === undefined ? null : JSON.stringify(raw), id);
            this.dropChunk(row.chunk_id as number | null);
        });
    }

    /**
     * A message deleted in Teams: its words, raw payload and files go;
     * a "deleted" mark stays so the timeline still shows a message was there.
     * Answers the local file paths to remove from disk.
     */
    deleteMessage(id: number): string[] {
        return this.transaction(() => {
            const row = this.db.prepare("SELECT chunk_id FROM messages WHERE id = ?").get(id) as Row | undefined;
            if (!row) return [];
            this.db
                .prepare("UPDATE messages SET text = '', norm = '', raw = NULL, deleted_at = ? WHERE id = ?")
                .run(nowIso(), id);
            this.dropChunk(row.chunk_id as number | null);
            const files = this.db.prepare("SELECT path FROM files WHERE message_id = ?").all(id) as Row[];
            this.db.prepare("DELETE FROM files WHERE message_id = ?").run(id);
            return files.map((f) => f.path as string | null).filter((p): p is string => Boolean(p));
        });
    }

    private toMessage(row: Row): StoredMessage {
        const info = this.infoOf({
            key: row.conversation_key,
            kind: row.kind ?? "personal",
            name: row.name ?? null,
            chat_id: row.chat_id ?? null,
            team_group_id: row.team_group_id ?? null,
            thread_root_id: row.thread_root_id ?? null,
        });
        const activityId = (row.activity_id as string | null) ?? undefined;
        return {
            id: Number(row.id),
            conversationKey: String(row.conversation_key),
            conversationName: info.name,
            kind: info.kind,
            activityId,
            senderName: String(row.sender_name),
            fromBot: Boolean(row.from_bot),
            text: String(row.text),
            createdAt: String(row.created_at),
            editedAt: (row.edited_at as string | null) ?? undefined,
            link: messageLink(info, activityId),
        };
    }

    private static readonly SELECT_MESSAGES = `SELECT m.*, c.kind, c.name, c.chat_id, c.team_group_id, c.thread_root_id
        FROM messages m JOIN conversations c ON c.key = m.conversation_key`;

    getMessages(ids: number[]): StoredMessage[] {
        if (!ids.length) return [];
        const rows = this.db
            .prepare(`${Store.SELECT_MESSAGES} WHERE m.id IN (${ids.map(() => "?").join(",")}) AND m.deleted_at IS NULL`)
            .all(...ids) as Row[];
        const byId = new Map(rows.map((row) => [Number(row.id), this.toMessage(row)]));
        const messages = ids.map((id) => byId.get(id)).filter((m): m is StoredMessage => Boolean(m));
        this.attachFiles(messages);
        return messages;
    }

    private attachFiles(messages: StoredMessage[]): void {
        if (!messages.length) return;
        const ids = messages.map((m) => m.id);
        const rows = this.db
            .prepare(`SELECT * FROM files WHERE message_id IN (${ids.map(() => "?").join(",")})`)
            .all(...ids) as Row[];
        for (const row of rows) {
            const message = messages.find((m) => m.id === Number(row.message_id));
            if (!message) continue;
            (message.files ??= []).push(this.toFile(row));
        }
    }

    private toFile(row: Row): StoredFile {
        return {
            id: Number(row.id),
            messageId: Number(row.message_id),
            name: String(row.name),
            contentType: (row.content_type as string | null) ?? undefined,
            size: row.size == null ? undefined : Number(row.size),
            path: (row.path as string | null) ?? undefined,
            url: (row.url as string | null) ?? undefined,
        };
    }

    /**
     * What the agent hasn't seen yet in this conversation: other people's messages archived after
     * `afterId` and sent no earlier than it, before `beforeId`; oldest first, newest kept within
     * `maxChars`.
     *
     * Both cuts matter. By id, nothing archived before the anchor comes back, and the anchor can stay
     * the id 1.2 stored (`contextFromId`). By send time, messages read back from Teams long after they
     * were sent (older text, newer id) stay out instead of arriving as if they were new — except the
     * ones a gap read archived during this very turn (`id > beforeId`): those are what the agent has
     * not seen yet, so they belong in this window.
     *
     * `skipped` says how many messages of the window did not fit, and a newest message taller than
     * the whole budget is shortened instead of leaving the agent without context. The answer is also
     * an array of `messages`, for the code written against 1.2.
     */
    contextSince(key: string, afterId: number | undefined, beforeId: number, maxChars: number): ContextResult {
        const where: string[] = ["m.conversation_key = ?", "m.from_bot = 0", "m.deleted_at IS NULL"];
        const params: SQLInputValue[] = [key];
        if (afterId !== undefined) {
            where.push("m.id > ?");
            params.push(afterId);
            // An anchor gone from the archive (retention) leaves the archive order to go by.
            const after = this.anchorOf(afterId);
            if (after) {
                // Sent after the anchor, or archived during this turn: `fillChatGap` stores the messages
                // missed before an @mention with newer ids and older send times, and they are new to the agent.
                where.push("(m.created_at >= ? OR m.id > ?)");
                params.push(after.at, beforeId);
            }
        }
        this.beforeWhere(where, params, beforeId);
        const { messages, total } = this.window(where, params, maxChars);
        return Object.assign(messages, { messages, skipped: total - messages.length });
    }

    /**
     * What the agent has already seen in this conversation, for the recap of a new chat: the last
     * messages up to `uptoId` (the agent's `contextFromId`), the bot's own replies (archived after it),
     * and what a gap read brought in with an older send time. Everything before `beforeId` (the message
     * being handled), oldest first and newest kept within `maxChars`.
     *
     * It ends exactly where `contextSince` begins, so no message reaches the agent twice. A chat with no
     * anchor has seen nothing: it is all unseen, and the recap is empty.
     */
    recentMessages(key: string, uptoId: number | undefined, beforeId: number, maxChars: number): StoredMessage[] {
        if (uptoId === undefined) return [];
        const where: string[] = ["m.conversation_key = ?", "m.deleted_at IS NULL", "m.id < ?"];
        const params: SQLInputValue[] = [key, beforeId];
        const anchor = this.anchorOf(uptoId);
        if (anchor) {
            where.push("(m.id <= ? OR m.from_bot = 1 OR m.created_at < ?)");
            params.push(uptoId, anchor.at);
        } else {
            // The anchor is gone from the archive (retention): only the bot's own words go with its id.
            where.push("(m.id <= ? OR m.from_bot = 1)");
            params.push(uptoId);
        }
        return this.window(where, params, maxChars).messages;
    }

    /**
     * Whether a person's message has already reached the agent, by the rule `recentMessages` uses:
     * archived up to the anchor `uptoId` (the agent's `contextFromId`), or sent before it. A message
     * from the bot, or a conversation without an anchor, answers false.
     */
    alreadySeen(id: number, uptoId: number | undefined): boolean {
        if (uptoId === undefined) return false;
        const row = this.db.prepare("SELECT from_bot, created_at FROM messages WHERE id = ?").get(id) as Row | undefined;
        if (!row || row.from_bot) return false;
        if (id <= uptoId) return true;
        const anchor = this.anchorOf(uptoId);
        return anchor !== undefined && String(row.created_at) < anchor.at;
    }

    /** Adds "sent before `beforeId`" by send time, falling back to archive order when it is gone. */
    private beforeWhere(where: string[], params: SQLInputValue[], beforeId: number): void {
        const before = this.anchorOf(beforeId);
        if (before) {
            where.push("(m.created_at < ? OR (m.created_at = ? AND m.id < ?))");
            params.push(before.at, before.at, before.id);
        } else {
            where.push("m.id < ?");
            params.push(beforeId);
        }
    }

    /** Send time and archive id of one message, for cutting a context window by time. */
    private anchorOf(id: number): { at: string; id: number } | undefined {
        const row = this.db.prepare("SELECT id, created_at FROM messages WHERE id = ?").get(id) as Row | undefined;
        return row ? { at: String(row.created_at), id: Number(row.id) } : undefined;
    }

    /**
     * The newest messages that fit in `maxChars`, oldest first, plus how many matched in all.
     * A newest message taller than the whole budget is shortened, not dropped, so a pasted log or a
     * long meeting note still reaches the agent.
     */
    private window(where: string[], params: SQLInputValue[], maxChars: number): { messages: StoredMessage[]; total: number } {
        const condition = where.join(" AND ");
        const counted = this.db.prepare(`SELECT COUNT(*) AS n FROM messages m WHERE ${condition}`).get(...params) as Row;
        const rows = this.db
            .prepare(
                `${Store.SELECT_MESSAGES} WHERE ${condition}
                 ORDER BY m.created_at DESC, m.id DESC LIMIT ${CONTEXT_SCAN_LIMIT}`,
            )
            .all(...params) as Row[];
        const kept: StoredMessage[] = [];
        let chars = 0;
        for (const row of rows) {
            const message = this.toMessage(row);
            const size = message.senderName.length + message.text.length + 4;
            if (chars + size <= maxChars) {
                chars += size;
                kept.unshift(message);
                continue;
            }
            if (!kept.length && maxChars > 0) {
                const room = maxChars - message.senderName.length - 4 - 1;
                if (room >= 1) {
                    message.text = `${message.text.slice(0, room)}…`;
                    kept.unshift(message);
                }
            }
            break;
        }
        this.attachFiles(kept);
        return { messages: kept, total: Number(counted.n) };
    }

    /** Messages around one message in its conversation by the time they were sent, oldest first. */
    around(id: number, before: number, after: number): StoredMessage[] {
        const row = this.db.prepare("SELECT conversation_key, created_at FROM messages WHERE id = ?").get(id) as Row | undefined;
        if (!row) return [];
        const key = row.conversation_key;
        const at = row.created_at;
        const older = this.db
            .prepare(
                `${Store.SELECT_MESSAGES} WHERE m.conversation_key = ? AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))
                 AND m.deleted_at IS NULL ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
            )
            .all(key, at, at, id, before) as Row[];
        const newer = this.db
            .prepare(
                `${Store.SELECT_MESSAGES} WHERE m.conversation_key = ? AND (m.created_at > ? OR (m.created_at = ? AND m.id >= ?))
                 AND m.deleted_at IS NULL ORDER BY m.created_at ASC, m.id ASC LIMIT ?`,
            )
            .all(key, at, at, id, after + 1) as Row[];
        const messages = [...older.reverse(), ...newer].map((r) => this.toMessage(r));
        this.attachFiles(messages);
        return messages;
    }

    /**
     * When the newest message from a person (not the bot) in this conversation was sent, leaving out
     * the one with `excludeActivityId`: the message being handled is archived before the gap read starts,
     * and counting it would stop that read at itself.
     */
    newestFromPeopleAt(key: string, excludeActivityId?: string): string | undefined {
        const row = (
            excludeActivityId
                ? this.db
                      .prepare(
                          "SELECT MAX(created_at) AS at FROM messages WHERE conversation_key = ? AND from_bot = 0 AND (activity_id IS NULL OR activity_id <> ?)",
                      )
                      .get(key, excludeActivityId)
                : this.db.prepare("SELECT MAX(created_at) AS at FROM messages WHERE conversation_key = ? AND from_bot = 0").get(key)
        ) as Row | undefined;
        return (row?.at as string | null) ?? undefined;
    }

    /** When the oldest archived message of this conversation was sent. */
    oldestAt(key: string): string | undefined {
        const row = this.db.prepare("SELECT MIN(created_at) AS at FROM messages WHERE conversation_key = ?").get(key) as Row | undefined;
        return (row?.at as string | null) ?? undefined;
    }

    /**
     * How many messages of this conversation were sent in (after, before). A gap read that stopped at its
     * limit uses this to tell a stretch Teams already delivered from one nobody has read.
     */
    countBetween(key: string, after: string, before: string): number {
        const row = this.db
            .prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation_key = ? AND created_at > ? AND created_at < ?")
            .get(key, after, before) as Row;
        return Number(row.n);
    }

    /** Names of the files already kept for one message, so a repeat delivery does not store them twice. */
    fileNames(messageId: number): string[] {
        const rows = this.db.prepare("SELECT name FROM files WHERE message_id = ?").all(messageId) as Row[];
        return rows.map((row) => String(row.name));
    }

    countMessages(key?: string): number {
        const row = (
            key
                ? this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation_key = ? AND deleted_at IS NULL").get(key)
                : this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE deleted_at IS NULL").get()
        ) as Row;
        return Number(row.n);
    }

    // ---- files ---------------------------------------------------------

    addFile(file: Omit<StoredFile, "id">): number {
        const result = this.db
            .prepare("INSERT INTO files(message_id, name, content_type, size, path, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(file.messageId, file.name, file.contentType ?? null, file.size ?? null, file.path ?? null, file.url ?? null, nowIso());
        return Number(result.lastInsertRowid);
    }

    // ---- search --------------------------------------------------------

    private filterSql(filters: SearchFilters): { sql: string; params: SQLInputValue[] } {
        const parts: string[] = ["m.deleted_at IS NULL"];
        const params: SQLInputValue[] = [];
        if (filters.conversation) {
            // A settled key (what history.ts passes) means that conversation only: a chat named like it
            // must not come along. Anything else is still matched by name, as browsing has always done.
            if (this.getConversationInfo(filters.conversation)) {
                parts.push("m.conversation_key = ?");
                params.push(filters.conversation);
            } else {
                parts.push("(m.conversation_key = ? OR c.name LIKE ? OR c.chat_id = ?)");
                params.push(filters.conversation, `%${filters.conversation}%`, filters.conversation);
            }
        }
        if (filters.sender) {
            parts.push("m.sender_name LIKE ?");
            params.push(`%${filters.sender}%`);
        }
        if (filters.since) {
            parts.push("m.created_at >= ?");
            params.push(filters.since);
        }
        if (filters.until) {
            parts.push("m.created_at < ?");
            params.push(filters.until);
        }
        return { sql: parts.join(" AND "), params };
    }

    /**
     * Keyword search: whole words (any accent, đ=d) plus parts of words (3+ letters),
     * each ranked by BM25. Answers message ids, best first.
     */
    keywordSearch(query: string, filters: SearchFilters, limit: number): number[][] {
        const { sql, params } = this.filterSql(filters);
        const run = (table: string, expression: string): number[] => {
            if (!expression) return [];
            try {
                const rows = this.db
                    .prepare(
                        `SELECT m.id FROM ${table} f JOIN messages m ON m.id = f.rowid JOIN conversations c ON c.key = m.conversation_key
                         WHERE ${table} MATCH ? AND ${sql} ORDER BY bm25(${table}) LIMIT ?`,
                    )
                    .all(expression, ...params, limit) as Row[];
                return rows.map((r) => Number(r.id));
            } catch {
                return [];
            }
        };
        const words = ftsTerms(query, 1);
        const parts = ftsTerms(query, 3);
        return [
            run("messages_words", words.join(" AND ")),
            run("messages_words", words.join(" OR ")),
            run("messages_trigrams", parts.join(" AND ")),
        ];
    }

    /** Newest messages matching the filters, for browsing without a query. */
    latest(filters: SearchFilters, limit: number): StoredMessage[] {
        const { sql, params } = this.filterSql(filters);
        const rows = this.db
            .prepare(`${Store.SELECT_MESSAGES} WHERE ${sql} ORDER BY m.created_at DESC, m.id DESC LIMIT ?`)
            .all(...params, limit) as Row[];
        const messages = rows.map((r) => this.toMessage(r)).reverse();
        this.attachFiles(messages);
        return messages;
    }

    // ---- chunks and embeddings ---------------------------------------

    /**
     * Groups messages not yet in a chunk into chunks of about `size` messages per
     * conversation. A conversation's tail waits until it has `size` messages or its
     * newest message is older than `settleMs`.
     */
    buildChunks(size: number, maxChars: number, settleMs: number, now = Date.now()): Chunk[] {
        const rows = this.db
            .prepare(
                `SELECT id, conversation_key, sender_name, text, created_at FROM messages
                 WHERE chunk_id IS NULL AND deleted_at IS NULL AND text != '' ORDER BY conversation_key, id`,
            )
            .all() as Row[];
        const byConversation = new Map<string, Row[]>();
        for (const row of rows) {
            const key = String(row.conversation_key);
            if (!byConversation.has(key)) byConversation.set(key, []);
            byConversation.get(key)!.push(row);
        }
        const created: Chunk[] = [];
        for (const [key, messages] of byConversation) {
            let start = 0;
            while (start < messages.length) {
                const group: Row[] = [];
                let chars = 0;
                for (let i = start; i < messages.length && group.length < size; i++) {
                    const line = `${messages[i].sender_name}: ${messages[i].text}`;
                    if (group.length && chars + line.length > maxChars) break;
                    group.push(messages[i]);
                    chars += line.length + 1;
                }
                const full = group.length >= size || chars >= maxChars * 0.8;
                const last = group[group.length - 1];
                const settled = now - Date.parse(String(last.created_at)) > settleMs;
                if (!full && !settled) break;
                const text = group.map((m) => `${m.sender_name}: ${m.text}`).join("\n").slice(0, maxChars);
                const id = this.transaction(() => {
                    const result = this.db
                        .prepare("INSERT INTO chunks(conversation_key, text, created_at) VALUES (?, ?, ?)")
                        .run(key, text, nowIso());
                    const chunkId = Number(result.lastInsertRowid);
                    const ids = group.map((m) => Number(m.id));
                    this.db
                        .prepare(`UPDATE messages SET chunk_id = ? WHERE id IN (${ids.map(() => "?").join(",")})`)
                        .run(chunkId, ...ids);
                    return chunkId;
                });
                created.push({ id, conversationKey: key, text, messageIds: group.map((m) => Number(m.id)) });
                start += group.length;
            }
        }
        return created;
    }

    /** Chunks still waiting for an embedding. */
    unembeddedChunks(limit: number): Chunk[] {
        const rows = this.db
            .prepare("SELECT id, conversation_key, text FROM chunks WHERE embedding IS NULL ORDER BY id LIMIT ?")
            .all(limit) as Row[];
        return rows.map((row) => ({ id: Number(row.id), conversationKey: String(row.conversation_key), text: String(row.text), messageIds: [] }));
    }

    setEmbedding(chunkId: number, vector: number[], model: string): void {
        const array = new Float32Array(vector);
        // Unit length, so similarity is a plain dot product.
        let norm = 0;
        for (const v of array) norm += v * v;
        norm = Math.sqrt(norm) || 1;
        for (let i = 0; i < array.length; i++) array[i] /= norm;
        this.db
            .prepare("UPDATE chunks SET embedding = ?, model = ? WHERE id = ?")
            .run(new Uint8Array(array.buffer), model, chunkId);
    }

    private dropChunk(chunkId: number | null): void {
        if (chunkId == null) return;
        this.db.prepare("UPDATE messages SET chunk_id = NULL WHERE chunk_id = ?").run(chunkId);
        this.db.prepare("DELETE FROM chunks WHERE id = ?").run(chunkId);
    }

    /**
     * Meaning search: chunks closest to the query vector, each answered as the ids
     * of its messages that pass the filters. Brute force; fine for tens of thousands of chunks.
     */
    vectorSearch(vector: number[], model: string, filters: SearchFilters, limit: number): number[][] {
        const query = new Float32Array(vector);
        let norm = 0;
        for (const v of query) norm += v * v;
        norm = Math.sqrt(norm) || 1;
        const scored: Array<{ id: number; score: number }> = [];
        const rows = this.db
            .prepare("SELECT id, embedding FROM chunks WHERE embedding IS NOT NULL AND model = ?")
            .iterate(model) as Iterable<Row>;
        for (const row of rows) {
            const bytes = row.embedding as Uint8Array;
            const stored = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
            if (stored.length !== query.length) continue;
            let dot = 0;
            for (let i = 0; i < stored.length; i++) dot += stored[i] * query[i];
            scored.push({ id: Number(row.id), score: dot / norm });
        }
        scored.sort((a, b) => b.score - a.score);
        const { sql, params } = this.filterSql(filters);
        const results: number[][] = [];
        for (const { id } of scored) {
            if (results.length >= limit) break;
            const ids = (
                this.db
                    .prepare(
                        `SELECT m.id FROM messages m JOIN conversations c ON c.key = m.conversation_key
                         WHERE m.chunk_id = ? AND ${sql} ORDER BY m.id`,
                    )
                    .all(id, ...params) as Row[]
            ).map((r) => Number(r.id));
            if (ids.length) results.push(ids);
        }
        return results;
    }

    // ---- retention -----------------------------------------------------

    /**
     * Removes messages older than `messageDays` and local file copies older than
     * `fileDays` (0 keeps them). Answers the file paths to remove from disk.
     */
    purge(messageDays: number, fileDays: number, now = Date.now()): { messages: number; files: string[] } {
        return this.transaction(() => {
            const paths: string[] = [];
            let removed = 0;
            if (fileDays > 0) {
                const cutoff = new Date(now - fileDays * 86_400_000).toISOString();
                const rows = this.db
                    .prepare("SELECT id, path FROM files WHERE path IS NOT NULL AND created_at < ?")
                    .all(cutoff) as Row[];
                for (const row of rows) paths.push(String(row.path));
                this.db.prepare("UPDATE files SET path = NULL WHERE path IS NOT NULL AND created_at < ?").run(cutoff);
            }
            if (messageDays > 0) {
                const cutoff = new Date(now - messageDays * 86_400_000).toISOString();
                const files = this.db
                    .prepare(
                        "SELECT path FROM files WHERE path IS NOT NULL AND message_id IN (SELECT id FROM messages WHERE created_at < ?)",
                    )
                    .all(cutoff) as Row[];
                for (const row of files) paths.push(String(row.path));
                this.db.prepare("DELETE FROM files WHERE message_id IN (SELECT id FROM messages WHERE created_at < ?)").run(cutoff);
                const chunkIds = this.db
                    .prepare("SELECT DISTINCT chunk_id FROM messages WHERE created_at < ? AND chunk_id IS NOT NULL")
                    .all(cutoff) as Row[];
                removed = Number(this.db.prepare("DELETE FROM messages WHERE created_at < ?").run(cutoff).changes);
                for (const row of chunkIds) this.dropChunk(Number(row.chunk_id));
            }
            return { messages: removed, files: paths };
        });
    }
}

/** Merges ranked id lists (reciprocal rank fusion): ids found high in several lists win. */
export function fuseRankings(lists: number[][][], k = 60): number[] {
    const scores = new Map<number, number>();
    for (const list of lists) {
        for (let rank = 0; rank < list.length; rank++) {
            for (const id of list[rank]) scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1));
        }
    }
    return [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}
