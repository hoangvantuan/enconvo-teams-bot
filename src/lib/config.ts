import { CommandManageUtils } from "@enconvo/api";
import fs from "fs";
import os from "os";
import path from "path";

/** The command that holds the bot's settings. */
export const SETTINGS_COMMAND_KEY = "teams_bot|teams_bot";

/** Most messages the bot reads from Teams at one time, whatever the setting says. */
export const MAX_FETCH_MESSAGES = 200;

/** Messages read when the setting leaves no number, as it did before 1.3.0. */
export const DEFAULT_FETCH_MESSAGES = 50;

export const DATA_DIR = path.join(os.homedir(), ".config", "enconvo", "teams_bot");
export const LOG_FILE = path.join(os.homedir(), ".cache", "enconvo", "logs", "teams_bot.log");

export interface BotConfig {
    enabled: boolean;
    appId: string;
    appPassword: string;
    tenantId: string;
    boundAgent: string;
    allowedUsers: string[];
    host: string;
    port: number;
    /** SSH host for the reverse tunnel; empty when the endpoint reaches this Mac another way. */
    tunnelHost: string;
    tunnelRemotePort: number;
    /** Public HTTPS base address Teams reaches the bot at, for status checks. */
    publicUrl: string;
    /** Agents people may switch to with /agent; empty allows every agent. */
    allowedAgents: string[];
    /** In group chats and channels, answer only when the bot is @mentioned. */
    requireMention: boolean;
    /** Fill in the group chat messages the bot missed on an @mention. Off means the agent gets only the messages Teams sent it. */
    autoFetchGroupContext: boolean;
    /** Most messages read from Teams at once: the missed group chat messages on an @mention, or older ones a search loads. 0 reads none. */
    fetchMessages: number;
    /** Days to keep archived messages; 0 keeps them for good. */
    messageRetentionDays: number;
    /** Days to keep downloaded files; 0 keeps them for good. */
    fileRetentionDays: number;
    /** Days a local copy of a linked SharePoint or OneDrive file is kept unused; 0 turns the copies off. */
    fileCacheDays: number;
    /** Start a new agent chat after this many idle hours; 0 never does. */
    sessionIdleHours: number;
}

function str(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

/** A tags preference arrives as an array; a text one as comma-separated text. */
function list(value: unknown): string[] {
    if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
    return str(value).split(/[\s,;]+/).filter(Boolean);
}

export async function loadConfig(): Promise<BotConfig> {
    const raw = (await CommandManageUtils.loadCommandConfig({
        commandKey: SETTINGS_COMMAND_KEY,
        decrypt: true,
    })) as Record<string, unknown>;
    return configFrom(raw);
}

/** Reads the stored settings into a BotConfig; a setting saved by an older version keeps its old meaning. */
export function configFrom(raw: Record<string, unknown>): BotConfig {
    const port = Number(raw.port);
    const remotePort = Number(raw.tunnel_remote_port);
    const days = (value: unknown, fallback: number) => {
        const n = Number(value ?? fallback);
        return Number.isFinite(n) && n > 0 ? Math.round(n) : n === 0 ? 0 : fallback;
    };
    const idleHours = Number(raw.session_idle_hours ?? 0);
    const fetchMessages = Number(raw.fetch_messages ?? DEFAULT_FETCH_MESSAGES);
    return {
        enabled: raw.enabled === true || raw.enabled === "true",
        appId: str(raw.app_id),
        appPassword: str(raw.app_password),
        tenantId: str(raw.tenant_id),
        boundAgent: str(raw.bound_agent) || "agent|main",
        allowedUsers: str(raw.allowed_users)
            .split(/[\s,;]+/)
            .map((id) => id.trim().toLowerCase())
            .filter(Boolean),
        host: str(raw.host) || "127.0.0.1",
        port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 3978,
        tunnelHost: str(raw.tunnel_host),
        tunnelRemotePort: Number.isInteger(remotePort) && remotePort > 0 && remotePort < 65536 ? remotePort : 3978,
        publicUrl: str(raw.public_url).replace(/\/+$/, "").replace(/\/api\/messages$/, ""),
        allowedAgents: list(raw.allowed_agents),
        requireMention: raw.require_mention !== false && raw.require_mention !== "false",
        autoFetchGroupContext: raw.auto_fetch_group_context !== false && raw.auto_fetch_group_context !== "false",
        fetchMessages:
            Number.isFinite(fetchMessages) && fetchMessages > 0
                ? Math.min(Math.round(fetchMessages), MAX_FETCH_MESSAGES)
                : 0,
        messageRetentionDays: days(raw.message_retention_days, 0),
        fileRetentionDays: days(raw.file_retention_days, 90),
        fileCacheDays: days(raw.file_cache_days, 30),
        sessionIdleHours: Number.isFinite(idleHours) && idleHours > 0 ? idleHours : 0,
    };
}

/** Names of the settings the bot can't start without. */
export function missingSettings(config: BotConfig): string[] {
    const missing: string[] = [];
    if (!config.appId) missing.push("App ID");
    if (!config.appPassword) missing.push("App Secret");
    return missing;
}

export function log(level: "INFO" | "WARN" | "ERROR", message: string, error?: unknown): void {
    const detail = error instanceof Error ? ` ${error.message}` : error ? ` ${String(error)}` : "";
    const line = `${new Date().toISOString()} ${level} ${message}${detail}\n`;
    try {
        fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
        fs.appendFileSync(LOG_FILE, line);
    } catch {
        // Logging must never break the bot.
    }
}
