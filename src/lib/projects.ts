import { randomUUID } from "crypto";
import { callRoute } from "./routes.js";

/**
 * Enconvo Projects as a bound Teams conversation sees them: which Projects exist, who leads one, and
 * a chat opened inside one. The only place that names these routes: none of them is in `api_schema`,
 * so they have no public contract and may change when Enconvo updates.
 */

const LIST_ROUTE = "search/project/list";
const LEADS_ROUTE = "agent/team/leads";
const CREATE_CHAT_ROUTE = "search/create_chat_session";

export interface Project {
    id: string;
    title: string;
}

interface ProjectRow {
    id?: string;
    title?: string;
    path?: string;
    archivedAt?: number | null;
}

/** The Projects a conversation can be bound to: not archived, in Enconvo's own order. */
export async function listProjects(): Promise<Project[]> {
    const body = await callRoute<{ projects?: ProjectRow[] }>(LIST_ROUTE, {});
    const rows = Array.isArray(body?.projects) ? body.projects : [];
    return rows
        .filter((row): row is ProjectRow & { id: string } => typeof row.id === "string" && Boolean(row.id) && !row.archivedAt)
        .map((row) => ({ id: row.id, title: row.title || row.path?.split("/").pop() || row.id }));
}

/** The bound Project, or undefined when Enconvo no longer lists it or it is archived. */
export async function findProject(id: string): Promise<Project | undefined> {
    return (await listProjects()).find((project) => project.id === id);
}

/** The Lead of a Project as an agent key (`agent|claude_code`), or undefined when Enconvo names none. */
export async function projectLead(projectId: string): Promise<string | undefined> {
    const body = await callRoute<{ leads?: Array<{ projectId?: string; leadKey?: string }> }>(LEADS_ROUTE, {});
    const leads = Array.isArray(body?.leads) ? body.leads : [];
    const lead = leads.find((entry) => entry.projectId === projectId)?.leadKey;
    return lead && lead.includes("|") ? lead : undefined;
}

/** Finds a Project by its number in the list, its exact title, its id, or part of its title. */
export function pickProject(projects: Project[], arg: string): Project | undefined {
    const wanted = arg.trim().toLowerCase();
    if (!wanted) return undefined;
    const index = /^\d+$/.test(wanted) ? Number(wanted) : NaN;
    if (index >= 1 && index <= projects.length) return projects[index - 1];
    return (
        projects.find((p) => p.title.toLowerCase() === wanted) ??
        projects.find((p) => p.id.toLowerCase() === wanted) ??
        projects.find((p) => p.title.toLowerCase().includes(wanted))
    );
}

/**
 * Opens an idle chat for the Lead inside the Project and answers its id. `agent/call` with this
 * `sessionId` then talks to it; `agent/call` itself puts a chat it creates in the caller's Project.
 */
export async function createProjectChat(chat: { leadKey: string; projectId: string; title: string }): Promise<string> {
    const split = chat.leadKey.indexOf("|");
    const sessionId = randomUUID();
    await callRoute(CREATE_CHAT_ROUTE, {
        sessionId,
        extensionName: chat.leadKey.slice(0, split),
        commandName: chat.leadKey.slice(split + 1),
        title: chat.title,
        status: "idle",
        projectId: chat.projectId,
    });
    return sessionId;
}

/**
 * The key a conversation's binding is kept under: a group chat is its own key; every thread of a
 * channel shares the channel's key, the conversation id without `;messageid=<root>`.
 */
export function bindingKey(conversationKey: string): string {
    return conversationKey.replace(/;messageid=[^;]*/, "");
}
