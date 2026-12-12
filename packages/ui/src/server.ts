// The workbench's local server: the page's files, a small read-only JSON API and the live stream. It listens on
// 127.0.0.1 only, on the port it is given or else one the system picks, for as long as `jig ui` runs.
//
// Who may use it. Any local program, the agent's shell included, can send it requests, so a request is served only with:
//   - the exact Host `localhost:<port>`, so a page on another name cannot reach it by DNS rebinding;
//   - for `/api/*`, a session token in `Authorization: Bearer` (see auth.ts for how the page gets one);
//   - for the three routes that are not a GET, `POST /api/session`, `POST /api/approvals/answer` and
//     `POST /api/connections/test`, the exact Origin `http://localhost:<port>` and a JSON body (the second and the third
//     with a session token as well).
// Every other method is 405, a cross-origin preflight included, and no response carries an `Access-Control-*` header.
// The one thing the page can write is the person's answer to an approval question (approvals.ts). A yes carries a passkey
// assertion that the asking gateway verifies, so this server only passes it on. The other POST writes nothing either: a
// connection test asks the source to read one saved connection (a read that Jig judges and records), one at a time. It
// changes nothing else: for the rest the page shows what the source reads, and offers commands for the person to run.
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Tokens } from "./auth.ts";
import { Approvals } from "./approvals.ts";
import { DEFAULT_POLL_MS, EventHub } from "./events.ts";
import { isTicketFileName, isTicketKey, UiFileError } from "./files.ts";
import {
    defaultWebRoot,
    HttpError,
    MAX_ANSWER_BODY_BYTES,
    MAX_TEST_BODY_BYTES,
    readJson,
    send,
    sendJson,
    serveStatic,
} from "./http.ts";
import { openBrowserUrl } from "./opener.ts";
import type { UiOptions, UiRecordKind, UiServer, UiSource, UiTraceQuery } from "./types.ts";
import { UI_VERSION } from "./version.ts";

const HOST = "localhost";
const ANSWER_PATH = "/api/approvals/answer";
const TEST_PATH = "/api/connections/test";
/** The id of a connection card: a name, and for a connection of one environment its name (`mongo:staging`). */
const CONNECTION_ID = /^[a-z][a-z0-9-]{0,31}(:[A-Za-z0-9_.-]{1,64})?$/;
const KINDS: readonly UiRecordKind[] = ["call", "decision", "turn"];
export const MAX_TRACE_LIMIT = 2000;
const DEFAULT_TRACE_LIMIT = 200;
/** Text a filter may hold: one line, short. */
const FILTER_TEXT = /^[^\x00-\x1f\x7f]{1,200}$/;

function wholeNumber(raw: string | null, fallback: number, min: number, max: number, name: string): number {
    if (raw === null || raw === "") return fallback;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
        throw new HttpError(400, `${name} must be a whole number from ${min} to ${max}.`);
    }
    return value;
}

function filterText(params: URLSearchParams, name: string): string | undefined {
    const value = params.get(name);
    if (value === null || value === "") return undefined;
    if (!FILTER_TEXT.test(value)) throw new HttpError(400, `${name} must be one line of at most 200 characters.`);
    return value;
}

/** The trace filters of a query string, checked. */
export function traceQuery(params: URLSearchParams): UiTraceQuery {
    const kind = params.get("kind");
    if (kind !== null && kind !== "" && !(KINDS as readonly string[]).includes(kind)) {
        throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}.`);
    }
    const query: UiTraceQuery = {
        days: wholeNumber(params.get("days"), 1, 1, 365, "days"),
        limit: wholeNumber(params.get("limit"), DEFAULT_TRACE_LIMIT, 1, MAX_TRACE_LIMIT, "limit"),
    };
    if (kind !== null && kind !== "") query.kind = kind as UiRecordKind;
    const agent = filterText(params, "agent");
    const session = filterText(params, "session");
    const search = filterText(params, "q");
    if (agent !== undefined) query.agent = agent;
    if (session !== undefined) query.session = session;
    if (search !== undefined) query.search = search;
    if (params.get("blocked") === "1") query.onlyBlocked = true;
    return query;
}

class Workbench {
    private readonly server: Server;
    private readonly source: UiSource;
    private readonly tokens: Tokens;
    private readonly hub: EventHub;
    private readonly approvals: Approvals | undefined;
    private readonly webRoot: string | undefined;
    private readonly requestedPort: number;
    /** Whether a connection test is running: one at a time, so a button pressed twice does not open two connections. */
    private testing = false;
    public port = 0;

    public constructor(options: UiOptions) {
        this.source = options.source;
        this.requestedPort = options.port ?? 0;
        this.tokens = new Tokens(options.now);
        const approvals = options.approvals;
        this.approvals =
            approvals === undefined
                ? undefined
                : new Approvals({
                      stateDir: approvals.stateDir,
                      ...(options.now === undefined ? {} : { now: options.now }),
                  });
        this.hub = new EventHub(
            options.source,
            options.pollMs ?? DEFAULT_POLL_MS,
            this.approvals === undefined ? undefined : () => (this.approvals as Approvals).revision(),
        );
        this.webRoot = options.webRoot ?? defaultWebRoot();
        this.server = createServer((req, res) => {
            this.handle(req, res).catch((error: unknown) => this.fail(res, error));
        });
    }

    public get origin(): string {
        return `http://${HOST}:${this.port}`;
    }

    public async listen(): Promise<void> {
        await new Promise<void>((resolve, reject) => {
            this.server.once("error", reject);
            this.server.listen(this.requestedPort, "127.0.0.1", () => resolve());
        });
        this.port = (this.server.address() as AddressInfo).port;
        try {
            // Only now is the port known, which the gateways need to publish a question for this page's origin.
            this.approvals?.claim(this.origin);
        } catch (error) {
            await this.close();
            throw error;
        }
    }

    public bootUrl(): string {
        return `${this.origin}/#t=${this.tokens.mintBoot()}`;
    }

    public listeners(): number {
        return this.hub.count();
    }

    public polling(): boolean {
        return this.hub.polling();
    }

    public async close(): Promise<void> {
        this.approvals?.release();
        this.tokens.clear();
        this.hub.close();
        if (!this.server.listening) return;
        const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
        this.server.closeAllConnections();
        await closed;
    }

    private fail(res: ServerResponse, error: unknown): void {
        if (error instanceof HttpError || error instanceof UiFileError) {
            sendJson(res, error.status, { error: error.message });
            return;
        }
        sendJson(res, 500, { error: "The workbench could not read that." });
    }

    private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
        if (req.headers.host !== `${HOST}:${this.port}`) return send(res, 403, "Forbidden");
        const url = new URL(req.url ?? "/", this.origin);
        const method = req.method ?? "GET";
        if (method === "POST" && url.pathname === "/api/session") return this.session(req, res);
        if (method === "POST" && url.pathname === ANSWER_PATH) return this.answer(req, res);
        if (method === "POST" && url.pathname === TEST_PATH) return this.testConnection(req, res);
        const postOnly = url.pathname === ANSWER_PATH || url.pathname === TEST_PATH;
        if (method !== "GET" || postOnly) {
            return send(res, 405, "Method Not Allowed", { Allow: postOnly ? "POST" : "GET" });
        }
        if (!url.pathname.startsWith("/api/")) return serveStatic(res, url.pathname, this.webRoot);
        if (!this.tokens.isSession(req.headers.authorization)) {
            return sendJson(res, 401, { error: "Open the workbench from the address `jig ui` printed." });
        }
        return this.api(res, url);
    }

    /** Swaps a one-time boot token for a session token: only from this server's own page. */
    private async session(req: IncomingMessage, res: ServerResponse): Promise<void> {
        if (req.headers.origin !== this.origin) return send(res, 403, "Forbidden");
        const type = req.headers["content-type"] ?? "";
        if (!/^application\/json(?:;|$)/i.test(type)) throw new HttpError(415, "The request must be JSON.");
        const body = await readJson(req);
        const given = typeof body === "object" && body !== null ? (body as { token?: unknown }).token : undefined;
        const token = this.tokens.exchange(given);
        if (token === undefined) {
            return sendJson(res, 403, {
                error: "This address was already used or has expired. Run `jig ui` again for a new one.",
            });
        }
        return sendJson(res, 200, { token });
    }

    /**
     * Takes the person's answer to an approval question. Only the page itself may send it (its exact Origin), and only
     * with a session; the body is small JSON. The gateway, not this server, decides whether a yes is genuine.
     */
    private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
        if (req.headers.origin !== this.origin) return send(res, 403, "Forbidden");
        if (!this.tokens.isSession(req.headers.authorization)) {
            return sendJson(res, 401, { error: "Open the workbench from the address `jig ui` printed." });
        }
        if (this.approvals === undefined) return sendJson(res, 404, { error: "Not found" });
        const type = req.headers["content-type"] ?? "";
        if (!/^application\/json(?:;|$)/i.test(type)) throw new HttpError(415, "The request must be JSON.");
        this.approvals.answer(await readJson(req, MAX_ANSWER_BODY_BYTES));
        return sendJson(res, 202, { ok: true });
    }

    /**
     * Tests one saved connection, named by the id of its card. The same guards as an answer: only the page itself (its
     * exact Origin), only with a session, only small JSON. The id has the shape a card's id has, so nothing else reaches
     * the source. One test at a time: a second one asked meanwhile is refused (409), and the page waits.
     */
    private async testConnection(req: IncomingMessage, res: ServerResponse): Promise<void> {
        if (req.headers.origin !== this.origin) return send(res, 403, "Forbidden");
        if (!this.tokens.isSession(req.headers.authorization)) {
            return sendJson(res, 401, { error: "Open the workbench from the address `jig ui` printed." });
        }
        const test = this.source.testConnection?.bind(this.source);
        if (test === undefined) return sendJson(res, 404, { error: "Not found" });
        const type = req.headers["content-type"] ?? "";
        if (!/^application\/json(?:;|$)/i.test(type)) throw new HttpError(415, "The request must be JSON.");
        const body = await readJson(req, MAX_TEST_BODY_BYTES);
        const id = typeof body === "object" && body !== null ? (body as { id?: unknown }).id : undefined;
        if (typeof id !== "string" || !CONNECTION_ID.test(id)) throw new HttpError(400, "That is not a connection.");
        if (this.testing) throw new HttpError(409, "Another connection is being tested. Try again when it is done.");
        this.testing = true;
        try {
            return sendJson(res, 200, await test(id));
        } catch {
            // The source says what a connection did as `ok: false`; a throw is a fault of the source's own.
            throw new HttpError(500, "The test could not run.");
        } finally {
            this.testing = false;
        }
    }

    private async api(res: ServerResponse, url: URL): Promise<void> {
        const s = this.source;
        const params = url.searchParams;
        switch (url.pathname) {
            case "/api/events":
                return this.hub.add(res);
            case "/api/meta":
                return sendJson(res, 200, { version: UI_VERSION });
            case "/api/overview":
                return sendJson(res, 200, await s.overview());
            case "/api/tickets":
                return sendJson(res, 200, await s.tickets());
            case "/api/ticket-file": {
                const key = params.get("key");
                const name = params.get("name");
                if (!isTicketKey(key)) throw new HttpError(400, "That is not a ticket key.");
                if (!isTicketFileName(name)) {
                    throw new HttpError(400, "Only a .md or .txt file of the ticket's folder is shown.");
                }
                return sendJson(res, 200, await s.ticketFile(key, name));
            }
            case "/api/trace":
                return sendJson(res, 200, await s.trace(traceQuery(params)));
            case "/api/status":
                return sendJson(res, 200, await s.status({ refresh: params.get("refresh") === "1" }));
            case "/api/approvals":
                if (this.approvals === undefined) return sendJson(res, 404, { error: "Not found" });
                return sendJson(res, 200, this.approvals.list());
            default:
                return sendJson(res, 404, { error: "Not found" });
        }
    }
}

/**
 * Starts the workbench on 127.0.0.1, on `options.port` or else a port the system picks, and opens the browser when asked.
 * The returned `url` carries a one-time token: give it to the person, and to nothing that keeps it. A port that is taken
 * rejects before anything is written, so another workbench's note that it is open stays as it is.
 */
export async function startUi(options: UiOptions): Promise<UiServer> {
    const { port } = options;
    if (port !== undefined && !(Number.isSafeInteger(port) && port >= 0 && port <= 65_535)) {
        throw new RangeError(`The workbench port must be a whole number from 0 to 65535, not ${String(port)}.`);
    }
    const bench = new Workbench(options);
    await bench.listen();
    const url = bench.bootUrl();
    const opener = options.opener ?? ((address: string) => openBrowserUrl(address));
    const opened = options.open === true ? opener(url).catch(() => false) : Promise.resolve(false);
    return {
        url,
        origin: bench.origin,
        port: bench.port,
        opened,
        bootUrl: () => bench.bootUrl(),
        listeners: () => bench.listeners(),
        polling: () => bench.polling(),
        close: () => bench.close(),
    };
}
