// The control socket, `<stateDir>/daemon/control.sock`: made under umask 077 and set to 0600, in a 0700 folder that the
// OS sandbox hides from an agent's shell. Each connection carries one request line and gets one reply line. A request
// without the token (compared as digests, in constant time) is refused before its method is looked at.
import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync } from "node:fs";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import { encodeLine, LineReader, parseRequest } from "./wire.ts";
import type { DaemonErrorCode, DaemonMethod, DaemonReply } from "./wire.ts";

/** How long a connection may stay without finishing its request. */
const IDLE_MS = 10_000;
/** How long a request may take once it is in: starting an agent checks the checkout and the agent first. */
const HANDLING_MS = 60_000;
/** How long a reply on its way may take to leave when the server stops. */
const FLUSH_MS = 1000;
const MAX_CONNECTIONS = 16;

export class ControlError extends Error {
    readonly code: DaemonErrorCode;
    readonly reason: string | undefined;

    constructor(code: DaemonErrorCode, message: string, reason?: string) {
        super(message);
        this.code = code;
        this.reason = reason;
    }
}

export type ControlHandler = (params: Record<string, unknown>) => unknown;
export type ControlHandlers = Record<DaemonMethod, ControlHandler>;

/**
 * Ends a connection when the server stops. A reply already on its way (the answer to `stop`, say) is let through first. The
 * client's own end is not waited for: one that hangs or is suspended would keep the daemon from stopping.
 */
function endNow(connection: Socket): void {
    if (!connection.writableEnded || connection.writableFinished) {
        connection.destroy();
        return;
    }
    connection.once("finish", () => connection.destroy());
    setTimeout(() => connection.destroy(), FLUSH_MS).unref();
}

export interface ControlServer {
    /** Stops taking connections and ends the open ones. */
    close(): Promise<void>;
}

const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/** Whether `given` is the token, in time that does not depend on where they differ. */
export function tokenMatches(given: string, token: string): boolean {
    return timingSafeEqual(digest(given), digest(token));
}

async function answer(handlers: ControlHandlers, token: string, line: string): Promise<DaemonReply> {
    const request = parseRequest(line);
    if (request === undefined) return { id: 0, ok: false, error: { code: "bad-request", message: "not a request" } };
    if (!tokenMatches(request.token, token)) {
        return { id: request.id, ok: false, error: { code: "unauthorized", message: "wrong token" } };
    }
    try {
        return { id: request.id, ok: true, result: await handlers[request.method](request.params ?? {}) };
    } catch (error) {
        const code = error instanceof ControlError ? error.code : "failed";
        const reason = error instanceof ControlError ? error.reason : undefined;
        return {
            id: request.id,
            ok: false,
            error: { code, message: (error as Error).message, ...(reason === undefined ? {} : { reason }) },
        };
    }
}

/** Listens on `socketPath`, which must not be there. */
export function listenControl(
    socketPath: string,
    token: string,
    handlers: ControlHandlers,
    onProblem: (message: string) => void = () => {},
): Promise<ControlServer> {
    const connections = new Set<Socket>();
    const server = createServer((connection) => {
        connections.add(connection);
        connection.once("close", () => connections.delete(connection));
        connection.setTimeout(IDLE_MS, () => connection.destroy());
        connection.on("error", () => connection.destroy());
        const reader = new LineReader();
        let handled = false;
        connection.on("data", (chunk: Buffer) => {
            let lines: string[];
            try {
                lines = reader.push(chunk);
            } catch {
                connection.destroy();
                return;
            }
            const line = lines[0];
            if (line === undefined || handled) return;
            handled = true;
            connection.setTimeout(HANDLING_MS);
            void answer(handlers, token, line).then((reply) => {
                if (!reply.ok && reply.error.code === "unauthorized") onProblem("a control request with a wrong token");
                connection.end(encodeLine(reply));
            });
        });
    });
    server.maxConnections = MAX_CONNECTIONS;
    server.on("error", (error) => onProblem(`control socket: ${error.message}`));
    return new Promise((resolve, reject) => {
        // Made with no permission for others from the first moment, not narrowed after: there is no moment to connect in.
        const umask = process.umask(0o077);
        const failed = (error: Error): void => {
            process.umask(umask);
            reject(error);
        };
        server.once("error", failed);
        server.listen(socketPath, () => {
            process.umask(umask);
            server.off("error", failed);
            try {
                chmodSync(socketPath, 0o600);
            } catch (error) {
                server.close();
                reject(error);
                return;
            }
            resolve({
                close: () =>
                    new Promise<void>((done) => {
                        server.close(() => done());
                        for (const connection of connections) endNow(connection);
                    }),
            });
        });
    });
}
