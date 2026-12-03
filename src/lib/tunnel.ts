import { type ChildProcess, spawn } from "child_process";
import { log } from "./config.js";

/**
 * Optional reverse SSH tunnel: makes `localhost:<remotePort>` on a server reach the bot on this Mac,
 * for a server that already has a public HTTPS address (for example through Cloudflare Tunnel).
 * The Mac opens the connection, so the server never has to reach the Mac directly.
 */

export interface TunnelStatus {
    host: string;
    remotePort: number;
    state: "connecting" | "connected" | "retrying" | "stopped";
    lastError?: string;
    since?: string;
}

interface TunnelState {
    child?: ChildProcess;
    retryTimer?: NodeJS.Timeout;
    backoffMs: number;
    wanted: boolean;
    status?: TunnelStatus;
}

const GLOBAL_KEY = "__enconvo_teams_bot_tunnel__";
const state: TunnelState = ((globalThis as Record<string, unknown>)[GLOBAL_KEY] as TunnelState | undefined) ?? {
    backoffMs: 5000,
    wanted: false,
};
(globalThis as Record<string, unknown>)[GLOBAL_KEY] = state;

export function getTunnelStatus(): TunnelStatus | undefined {
    return state.status ? { ...state.status } : undefined;
}

function launch(host: string, remotePort: number, localPort: number): void {
    const args = [
        "-N",
        "-o", "BatchMode=yes",
        "-o", "ExitOnForwardFailure=yes",
        "-o", "ServerAliveInterval=20",
        "-o", "ServerAliveCountMax=3",
        "-o", "ConnectTimeout=15",
        "-R", `localhost:${remotePort}:127.0.0.1:${localPort}`,
        host,
    ];
    state.status = { host, remotePort, state: "connecting", since: new Date().toISOString() };
    const child = spawn("ssh", args, { stdio: ["ignore", "ignore", "pipe"] });
    state.child = child;
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-500);
    });
    // ssh prints nothing on success; treat a connection that holds for a few seconds as up.
    const upTimer = setTimeout(() => {
        if (state.child === child && child.exitCode === null) {
            state.status = { host, remotePort, state: "connected", since: new Date().toISOString() };
            state.backoffMs = 5000;
            log("INFO", `Reverse SSH tunnel up: ${host} localhost:${remotePort} -> this Mac :${localPort}`);
        }
    }, 5000);
    child.on("exit", (code) => {
        clearTimeout(upTimer);
        if (state.child !== child) return;
        state.child = undefined;
        if (!state.wanted) return;
        const reason = stderr.trim().split("\n").pop() || `ssh exited with code ${code}`;
        state.status = { host, remotePort, state: "retrying", lastError: reason, since: new Date().toISOString() };
        log("WARN", `Reverse SSH tunnel to ${host} dropped (${reason}); retrying in ${state.backoffMs / 1000}s`);
        state.retryTimer = setTimeout(() => {
            state.retryTimer = undefined;
            if (state.wanted) launch(host, remotePort, localPort);
        }, state.backoffMs);
        state.backoffMs = Math.min(state.backoffMs * 2, 60_000);
    });
}

export function startTunnel(host: string, remotePort: number, localPort: number): void {
    stopTunnel();
    state.wanted = true;
    state.backoffMs = 5000;
    launch(host, remotePort, localPort);
}

export function stopTunnel(): void {
    state.wanted = false;
    if (state.retryTimer) clearTimeout(state.retryTimer);
    state.retryTimer = undefined;
    const child = state.child;
    state.child = undefined;
    if (child && child.exitCode === null) child.kill("SIGTERM");
    if (state.status) state.status = { ...state.status, state: "stopped", since: new Date().toISOString() };
}
