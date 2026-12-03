import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

/**
 * Checks the Bearer token the Bot Framework sends with every activity.
 * Teams tokens come from the Bot Framework; tokens for single-tenant bots
 * can also come straight from Microsoft Entra ID for the bot's tenant.
 */

const BOT_FRAMEWORK_OPENID = "https://login.botframework.com/v1/.well-known/openidconfiguration";
const BOT_FRAMEWORK_ISSUER = "https://api.botframework.com";

type Jwks = ReturnType<typeof createRemoteJWKSet>;

let botFrameworkJwks: Promise<Jwks> | undefined;
const tenantJwks = new Map<string, Jwks>();

function getBotFrameworkJwks(): Promise<Jwks> {
    if (!botFrameworkJwks) {
        botFrameworkJwks = fetch(BOT_FRAMEWORK_OPENID)
            .then(async (response) => {
                if (!response.ok) throw new Error(`Bot Framework OpenID config returned ${response.status}`);
                const body = (await response.json()) as { jwks_uri?: string };
                if (!body.jwks_uri) throw new Error("Bot Framework OpenID config has no jwks_uri");
                return createRemoteJWKSet(new URL(body.jwks_uri));
            })
            .catch((error) => {
                botFrameworkJwks = undefined;
                throw error;
            });
    }
    return botFrameworkJwks;
}

function getTenantJwks(tenantId: string): Jwks {
    let jwks = tenantJwks.get(tenantId);
    if (!jwks) {
        jwks = createRemoteJWKSet(
            new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/discovery/v2.0/keys`),
        );
        tenantJwks.set(tenantId, jwks);
    }
    return jwks;
}

export class AuthError extends Error {}

export async function verifyBotFrameworkToken(
    authorization: string | undefined,
    appId: string,
    tenantId: string,
    activityServiceUrl: string | undefined,
): Promise<JWTPayload> {
    const match = /^Bearer\s+(.+)$/i.exec(authorization ?? "");
    if (!match) throw new AuthError("missing Bearer token");
    const token = match[1];
    const options = { audience: appId, clockTolerance: 300 };

    let payload: JWTPayload | undefined;
    let firstError: unknown;
    try {
        ({ payload } = await jwtVerify(token, await getBotFrameworkJwks(), {
            ...options,
            issuer: BOT_FRAMEWORK_ISSUER,
        }));
    } catch (error) {
        firstError = error;
    }
    if (!payload && tenantId) {
        try {
            ({ payload } = await jwtVerify(token, getTenantJwks(tenantId), {
                ...options,
                issuer: [
                    `https://sts.windows.net/${tenantId}/`,
                    `https://login.microsoftonline.com/${tenantId}/v2.0`,
                ],
            }));
        } catch {
            // Report the Bot Framework error below; it is the usual issuer.
        }
    }
    if (!payload) {
        throw new AuthError(`invalid token: ${firstError instanceof Error ? firstError.message : String(firstError)}`);
    }

    const claimedServiceUrl = typeof payload.serviceurl === "string" ? payload.serviceurl : payload.serviceUrl;
    if (
        typeof claimedServiceUrl === "string" &&
        activityServiceUrl &&
        claimedServiceUrl.replace(/\/$/, "") !== activityServiceUrl.replace(/\/$/, "")
    ) {
        throw new AuthError("serviceUrl in token does not match the activity");
    }
    return payload;
}
