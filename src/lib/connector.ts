/** Sends activities back to Teams through the Bot Connector REST API. */
import { splitMessage } from "./teams.js";

const BOT_FRAMEWORK_SCOPE = "https://api.botframework.com/.default";

export interface Credentials {
    appId: string;
    appPassword: string;
    tenantId: string;
}

let cachedToken: { key: string; token: string; expiresAt: number } | undefined;

export async function getBotToken(credentials: Credentials): Promise<string> {
    const key = `${credentials.tenantId}|${credentials.appId}`;
    if (cachedToken && cachedToken.key === key && cachedToken.expiresAt > Date.now() + 60_000) {
        return cachedToken.token;
    }
    const tenant = credentials.tenantId || "botframework.com";
    const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "client_credentials",
            client_id: credentials.appId,
            client_secret: credentials.appPassword,
            scope: BOT_FRAMEWORK_SCOPE,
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
    cachedToken = { key, token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
}

export interface ConversationRef {
    serviceUrl: string;
    conversationId: string;
    replyToId?: string;
}

async function post(credentials: Credentials, ref: ConversationRef, activity: Record<string, unknown>): Promise<void> {
    const base = ref.serviceUrl.replace(/\/$/, "");
    const conversation = encodeURIComponent(ref.conversationId);
    const url = ref.replyToId
        ? `${base}/v3/conversations/${conversation}/activities/${encodeURIComponent(ref.replyToId)}`
        : `${base}/v3/conversations/${conversation}/activities`;
    const response = await fetch(url, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${await getBotToken(credentials)}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(activity),
    });
    if (!response.ok) {
        const text = (await response.text().catch(() => "")).slice(0, 300);
        throw new Error(`Teams rejected the ${activity.type} activity: HTTP ${response.status} ${text}`);
    }
}

export async function sendText(credentials: Credentials, ref: ConversationRef, text: string): Promise<void> {
    for (const part of splitMessage(text)) {
        await post(credentials, ref, { type: "message", text: part, textFormat: "markdown" });
    }
}

export async function sendTyping(credentials: Credentials, ref: ConversationRef): Promise<void> {
    await post(credentials, { ...ref, replyToId: undefined }, { type: "typing" });
}
