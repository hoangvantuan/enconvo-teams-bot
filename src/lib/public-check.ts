/** Checks that the public address in the settings reaches this bot, not some other one. */

export interface PublicCheck {
    publicUrl: string;
    /** The address to set as the Azure Bot's messaging endpoint. */
    messagingEndpoint: string;
    reachable: boolean;
    detail: string;
}

export async function checkPublicUrl(publicUrl: string, instanceId: string | undefined): Promise<PublicCheck | undefined> {
    if (!publicUrl) return undefined;
    const messagingEndpoint = `${publicUrl}/api/messages`;
    try {
        const response = await fetch(`${publicUrl}/healthz`, { signal: AbortSignal.timeout(10_000) });
        const body = (await response.json().catch(() => ({}))) as { ok?: boolean; instance?: string };
        if (!response.ok || !body.ok) {
            return { publicUrl, messagingEndpoint, reachable: false, detail: `GET /healthz answered HTTP ${response.status}` };
        }
        if (instanceId && body.instance !== instanceId) {
            return {
                publicUrl,
                messagingEndpoint,
                reachable: false,
                detail: "The address answers, but from another bot instance (an old process or another machine)",
            };
        }
        return { publicUrl, messagingEndpoint, reachable: true, detail: "Reaches this bot" };
    } catch (error) {
        return { publicUrl, messagingEndpoint, reachable: false, detail: error instanceof Error ? error.message : String(error) };
    }
}
