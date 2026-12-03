// The local server behind the review page: the page's files, a small JSON API, and a stream that tells the page when
// something changed. It listens on 127.0.0.1 only, on a random port, for this runtime only.
//
// Who may use it. The agent's shell shares this machine's network, so the server assumes the agent can send it any
// request. A request is served only with:
//   - the right Host (`127.0.0.1:<port>` or `localhost:<port>`), so a page on another name cannot reach it by DNS rebinding;
//   - the session cookie. The address the browser is opened at carries a one-time boot token, good for one visit and five
//     minutes, which is swapped for an HttpOnly, SameSite=Strict cookie that no address ever carries;
//   - for every write, an Origin that is this server's own, so another site's page cannot post to it.
// Comments from the page reach the agent as the person's words, which is why only this page may send them. Approving is
// stronger still: it needs a passkey signature over a challenge bound to the diff shown, which no secret here can make.
// The address, the port and the token never go into a tool result or a Jig record.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { ApprovalService } from "./approval.ts";
import { ApprovalError } from "./approval.ts";
import {
    HttpError,
    isRecord,
    readCookie,
    readJson,
    SECURITY_HEADERS,
    sameSecret,
    send,
    sendJson,
    serveStatic,
} from "./http.ts";
import { REVIEW_ID } from "./store.ts";
import type { ReviewRecord, ReviewSettings } from "./types.ts";

export type SubmittedComment = {
    body: string;
    filePath?: string;
    line?: number;
    endLine?: number;
    side?: "old" | "new";
};
export type SubmitMode = "ask" | "review";

export interface ServerHandlers {
    current(): ReviewRecord | undefined;
    byId(id: string): ReviewRecord | undefined;
    list(): ReviewRecord[];
    settings(): ReviewSettings;
    updateSettings(change: Partial<ReviewSettings>): void;
    /** The person's comments from the page. Throws an `HttpError` when the review cannot take them now. */
    submit(comments: SubmittedComment[], mode: SubmitMode): void;
    approval: ApprovalService;
    /** The number of open pages changed. */
    pagesChanged?(count: number): void;
}

/** The page is opened at `localhost`, because a passkey's relying party id cannot be an IP address. */
const PAGE_HOST = "localhost";
const BOOT_TTL_MS = 5 * 60 * 1000;
const MAX_BOOT_TOKENS = 8;
const HEARTBEAT_MS = 15_000;
const MAX_COMMENTS = 200;
const MAX_COMMENT_CHARS = 20_000;
/** The most lines one comment may cover. */
const MAX_COMMENT_LINES = 500;
/** A path a refresh may go to: what this server makes, never a quote or a tag. */
const PLAIN_PATH = /^\/[A-Za-z0-9/_.-]*$/;

export class ReviewServer {
    private server: Server | undefined;
    private port = 0;
    /** The cookie's value: never in an address. */
    private readonly secret = randomBytes(32).toString("base64url");
    /** One-time tokens for the address the browser is opened at, with when each expires. */
    private readonly boot = new Map<string, number>();
    private readonly pages = new Set<ServerResponse>();
    private readonly handlers: ServerHandlers;
    private readonly now: () => number;

    public constructor(handlers: ServerHandlers, now: () => number = Date.now) {
        this.handlers = handlers;
        this.now = now;
    }

    public isRunning(): boolean {
        return this.server !== undefined;
    }

    /** Starts listening on 127.0.0.1 and an ephemeral port, once. */
    public async start(): Promise<void> {
        if (this.server !== undefined) return;
        const server = createServer((req, res) => {
            this.handle(req, res).catch((error: unknown) => this.fail(res, error));
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => resolve());
        });
        // A review left open must not keep a process alive on its own.
        server.unref();
        this.server = server;
        this.port = (server.address() as AddressInfo).port;
    }

    /** The origins a page of this server can have: what a passkey ceremony's clientDataJSON must name. */
    public origins(): string[] {
        return [`http://${PAGE_HOST}:${this.port}`, `http://127.0.0.1:${this.port}`];
    }

    /** The address to open the page at: carries a new one-time token. Given to the browser opener only. */
    public bootUrl(pathname: string): string {
        const now = this.now();
        for (const [token, expires] of this.boot) if (expires <= now) this.boot.delete(token);
        while (this.boot.size >= MAX_BOOT_TOKENS) this.boot.delete(this.boot.keys().next().value as string);
        const token = randomBytes(32).toString("base64url");
        this.boot.set(token, now + BOOT_TTL_MS);
        return `http://${PAGE_HOST}:${this.port}${pathname}?k=${token}`;
    }

    /** Keeps the process alive while a tool call waits on this server, and lets it exit once idle. */
    public keepAlive(active: boolean): void {
        if (active) this.server?.ref();
        else this.server?.unref();
    }

    /** Pages with the event stream open now. */
    public openPages(): number {
        return this.pages.size;
    }

    /** Tells the open pages that something changed. */
    public publish(type: string): void {
        for (const page of this.pages) page.write(`event: ${type}\ndata: {}\n\n`);
    }

    /** Stops listening, ends every open page's stream and forgets the tokens. */
    public async stop(): Promise<void> {
        const server = this.server;
        this.server = undefined;
        this.boot.clear();
        for (const page of this.pages) page.end();
        this.pages.clear();
        this.handlers.approval.stop();
        if (server === undefined) return;
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    private cookieName(): string {
        // Cookies are kept per host, not per port: each server names its own.
        return `jig_review_${this.port}`;
    }

    private fail(res: ServerResponse, error: unknown): void {
        if (error instanceof HttpError || error instanceof ApprovalError) {
            sendJson(res, error.status, { error: error.message });
            return;
        }
        sendJson(res, 500, { error: "The server could not do that." });
    }

    private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const hosts = [`127.0.0.1:${this.port}`, `${PAGE_HOST}:${this.port}`];
        if (!hosts.includes(req.headers.host ?? "")) return send(res, 403, "Forbidden");
        const url = new URL(req.url ?? "/", `http://${PAGE_HOST}:${this.port}`);
        const cookie = readCookie(req.headers.cookie, this.cookieName());
        const token = url.searchParams.get("k");
        if (token !== null) return this.enter(res, url.pathname, token, sameSecret(cookie, this.secret));
        if (!sameSecret(cookie, this.secret)) {
            return send(res, 403, "Open the review from the page the agent session opened.");
        }
        const method = req.method ?? "GET";
        if (method !== "GET" && method !== "HEAD") {
            const origin = req.headers.origin;
            if (origin === undefined || !hosts.some((host) => origin === `http://${host}`)) {
                return send(res, 403, "Forbidden");
            }
        }
        if (url.pathname.startsWith("/api/")) return this.api(req, res, method, url.pathname);
        if (method !== "GET") return send(res, 405, "Method not allowed");
        return serveStatic(res, url.pathname, this.handlers.settings().theme);
    }

    /** The boot address: a fresh token sets the cookie, then a page of this origin moves on, so the Strict cookie is sent. */
    private enter(res: ServerResponse, pathname: string, token: string, hasCookie: boolean): void {
        const expires = this.boot.get(token);
        const fresh = expires !== undefined && expires > this.now();
        this.boot.delete(token);
        if (!fresh && !hasCookie) {
            send(
                res,
                403,
                "This review address was already used or has expired. Ask the agent to open the review again.",
            );
            return;
        }
        const target = PLAIN_PATH.test(pathname) ? pathname : "/";
        const headers: Record<string, string> = { "Content-Type": "text/html; charset=utf-8" };
        if (fresh) headers["Set-Cookie"] = `${this.cookieName()}=${this.secret}; HttpOnly; SameSite=Strict; Path=/`;
        send(
            res,
            200,
            `<!doctype html><meta http-equiv="refresh" content="0;url=${target}"><title>Jig code review</title>`,
            headers,
        );
    }

    private async api(req: IncomingMessage, res: ServerResponse, method: string, pathname: string): Promise<void> {
        const h = this.handlers;
        const approval = h.approval;
        const route = `${method} ${pathname}`;
        const byId = /^\/api\/reviews\/([^/]+)$/.exec(pathname);
        const passkey = /^\/api\/passkeys\/([0-9a-f]{64})$/.exec(pathname);
        if (method === "GET" && pathname === "/api/events") return this.events(res);
        if (method === "GET" && byId !== null) {
            const id = decodeURIComponent(byId[1] as string);
            const review = REVIEW_ID.test(id) ? h.byId(id) : undefined;
            if (review === undefined) return sendJson(res, 404, { error: "Review not found" });
            return sendJson(res, 200, { isActive: h.current()?.id === review.id, review, settings: h.settings() });
        }
        if (method === "DELETE" && passkey !== null) {
            const outcome = await approval.removePasskey(passkey[1] as string);
            return sendJson(res, outcome.ok ? 200 : 409, outcome);
        }
        switch (route) {
            case "GET /api/reviews":
                return sendJson(res, 200, { activeReviewId: h.current()?.id, reviews: h.list() });
            case "GET /api/review": {
                const review = h.current();
                if (review === undefined) return sendJson(res, 404, { error: "No active review" });
                return sendJson(res, 200, { isActive: true, review, settings: h.settings() });
            }
            case "POST /api/comments":
            case "POST /api/ask":
                h.submit(parseComments(await readJson(req)), route === "POST /api/ask" ? "ask" : "review");
                this.publish("review-updated");
                return sendJson(res, 200, { ok: true });
            // There is no route that approves because the page asked: each checks a passkey signature, or only notes
            // that the person wants to finish the approval in the agent session.
            case "POST /api/approve/options":
                return sendJson(res, 200, approval.approvalOptions(diffHashOf(await readJson(req))));
            case "POST /api/approve/passkey":
                return sendJson(res, 200, await approval.approveWithPasskey(await readJson(req)));
            case "POST /api/approve/page":
                return sendJson(res, 200, await approval.approveWithoutPasskey(diffHashOf(await readJson(req))));
            case "GET /api/passkeys":
                return sendJson(res, 200, approval.passkeys());
            case "POST /api/passkeys/options":
                return sendJson(res, 200, approval.registrationOptions());
            case "POST /api/passkeys":
                return sendJson(res, 200, { ok: true, passkey: await approval.register(await readJson(req)) });
            case "GET /api/settings":
                return sendJson(res, 200, h.settings());
            case "PATCH /api/settings":
                h.updateSettings(parseSettings(await readJson(req)));
                this.publish("review-updated");
                return sendJson(res, 200, { ok: true });
            default:
                return sendJson(res, 404, { error: "Not found" });
        }
    }

    private events(res: ServerResponse): void {
        res.writeHead(200, {
            ...SECURITY_HEADERS,
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
        });
        res.write("event: connected\ndata: {}\n\n");
        this.pages.add(res);
        this.handlers.pagesChanged?.(this.pages.size);
        const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS);
        heartbeat.unref();
        res.on("close", () => {
            clearInterval(heartbeat);
            if (this.pages.delete(res)) this.handlers.pagesChanged?.(this.pages.size);
        });
    }
}

/** The revision the page displays: required, and refused when it is missing or malformed. */
function diffHashOf(body: unknown): string {
    const hash = isRecord(body) ? body.diffHash : undefined;
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) {
        throw new HttpError(400, "This page is out of date; reload it to approve.");
    }
    return hash;
}

function parseSettings(body: unknown): Partial<ReviewSettings> {
    if (!isRecord(body)) return {};
    const change: Partial<ReviewSettings> = {};
    if (body.diffView === "split" || body.diffView === "unified") change.diffView = body.diffView;
    if (body.theme === "system" || body.theme === "light" || body.theme === "dark") change.theme = body.theme;
    return change;
}

function parseComments(body: unknown): SubmittedComment[] {
    if (!isRecord(body) || !Array.isArray(body.comments)) return [];
    if (body.comments.length > MAX_COMMENTS) throw new HttpError(413, "Too many comments at once.");
    return body.comments.flatMap((value): SubmittedComment[] => {
        if (!isRecord(value) || typeof value.body !== "string") return [];
        const text = value.body.trim();
        if (text === "") return [];
        if (text.length > MAX_COMMENT_CHARS) throw new HttpError(413, "A comment is too long.");
        const comment: SubmittedComment = { body: text };
        if (typeof value.filePath === "string" && value.filePath !== "" && value.filePath.length <= 1000) {
            comment.filePath = value.filePath;
        }
        if (typeof value.line === "number" && Number.isInteger(value.line) && value.line > 0) comment.line = value.line;
        // A range: its last line, after the first and at most MAX_COMMENT_LINES lines on.
        if (
            comment.line !== undefined &&
            typeof value.endLine === "number" &&
            Number.isInteger(value.endLine) &&
            value.endLine > comment.line &&
            value.endLine - comment.line < MAX_COMMENT_LINES
        ) {
            comment.endLine = value.endLine;
        }
        if (value.side === "old" || value.side === "new") comment.side = value.side;
        return [comment];
    });
}
