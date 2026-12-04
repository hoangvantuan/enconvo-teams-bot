import { NativeAPI } from "@enconvo/api";

/** The one seam every Enconvo Local API call of the conversation flow goes through; tests replace it. */

/** Sends one Local API call and answers its body; tests replace it. */
export type AgentRouteCaller = (route: string, params: Record<string, unknown>) => Promise<unknown>;

const defaultRouteCaller: AgentRouteCaller = async (route, params) => {
    const response = await NativeAPI.localApi(route, params as never);
    const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!response.ok) {
        throw new Error(`${route} failed: ${body.error || body.message || `HTTP ${response.status}`}`);
    }
    return body;
};

let routeCaller: AgentRouteCaller = defaultRouteCaller;

/** Replaces the Enconvo routes in tests; undefined goes back to the real ones. */
export function setAgentRouteCaller(caller: AgentRouteCaller | undefined): void {
    routeCaller = caller ?? defaultRouteCaller;
}

export async function callRoute<T>(route: string, params: Record<string, unknown>): Promise<T> {
    return (await routeCaller(route, params)) as T;
}
