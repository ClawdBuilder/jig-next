// A small web server on this machine that shows a preview and, when asked to, takes one answer from a button on the page,
// so a tool call that is waiting for a person can offer "Look" and wait for the click. It listens on 127.0.0.1 only, on a
// random port, and starts with the first page. `node:http` is imported only then, so a cold import stays small.
//
// What an answer has to carry, all of it:
//   - the page's own path, which holds an unguessable key;
//   - an `Origin` that is this server's, so a page of another site cannot post the form;
//   - the page's own CSRF token, compared in constant time;
//   - to be the first: an answer is taken once, and a page runs out after its time to live.
// The Host header is checked on every request, which stops a page on another name from reading a preview by DNS rebinding.
//
// What these checks do not stop: a program on this machine that has the address can read the page, take the token and send
// any `Origin` it likes. So the address is a capability. A host gives it to the person's browser and to nothing else, never
// to a tool result, a record or a log, and offers the buttons only where the agent's own shell cannot reach this loopback
// address or learn the address.
//
// The `Referrer-Policy` of a page with buttons is `same-origin`, not `no-referrer`: under `no-referrer` a browser sends
// `Origin: null` with a form's POST (Fetch, "append a request Origin header"), and every click would be refused. With
// `same-origin` no other site is told the address either.
import type { Preview } from "@clawdbuilder/jig-protocol";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { APPROVAL_PAGE_POLICY, htmlPage, PAGE_POLICY, renderPreviewPage } from "./preview-html.ts";

/** What a person, or the lack of one, said. */
export type ApprovalDecision = "allow" | "allow-session" | "decline" | "dismissed" | "expired";

export interface PreviewAnswer {
    decision: ApprovalDecision;
}

export interface PreviewRequest {
    preview: Preview;
    /** The line that names the tool, the action, the environment and the effect. */
    header: string;
    /** Give the page buttons. Left out, the page only shows. */
    approval?: { allowSession: boolean };
    /** How long the page lives. Default: the server's. */
    ttlMs?: number;
}

export interface PreviewSession {
    /** The page's address. A capability: see the head of this file. */
    readonly url: string;
    /** Resolves with the click, with `expired` when the page runs out, or with `dismissed` when the wait is aborted or the
     *  page is cancelled. An abort ends the page too, so a later click cannot answer a call that is gone. */
    waitForAnswer(signal?: AbortSignal): Promise<PreviewAnswer>;
    /** Ends the page: a later answer is refused. */
    cancel(): void;
    /** Ends the page and forgets it: its address answers 404. */
    close(): void;
}

export interface PreviewServer {
    /** Serves a page. Starts the server when it is not running; rejects when it cannot listen. */
    open(request: PreviewRequest): Promise<PreviewSession>;
    /** Stops the server and ends every page. Safe to call twice. A later `open` starts it again. */
    close(): Promise<void>;
}

export const DEFAULT_PREVIEW_TTL_MS = 5 * 60 * 1000;
/** Pages kept at once. Beyond this the oldest answered one is dropped, else the oldest one is ended and dropped. */
export const MAX_PAGES = 50;
const MAX_TTL_MS = 60 * 60 * 1000;
const MAX_FORM_BYTES = 4096;
const FORM_TYPE = "application/x-www-form-urlencoded";
const PATH = /^\/(p|answer)\/([A-Za-z0-9_-]{43})$/;

interface Page {
    key: string;
    csrf: string;
    html: string;
    approval: { allowSession: boolean } | undefined;
    state: "pending" | "answered" | "expired" | "cancelled";
    expiresAt: number;
    timer: NodeJS.Timeout;
    answer: Promise<PreviewAnswer>;
    resolve: (answer: PreviewAnswer) => void;
}

interface Reply {
    status: number;
    title: string;
    /** A whole page; without it a short one is made from the title. */
    html?: string;
    buttons?: boolean;
    allow?: string;
}

interface Running {
    server: Server;
    origin: string;
    host: string;
}

/** Ends a page that is still waiting. False when something already ended it. */
function settle(page: Page, state: Exclude<Page["state"], "pending">, decision: ApprovalDecision): boolean {
    if (page.state !== "pending") return false;
    page.state = state;
    clearTimeout(page.timer);
    page.resolve({ decision });
    return true;
}

/** The page's state now: the clock counts even when its timer has not fired yet. */
function stateOf(page: Page): Page["state"] {
    if (page.state === "pending" && Date.now() >= page.expiresAt) settle(page, "expired", "expired");
    return page.state;
}

function sameToken(given: string, expected: string): boolean {
    const a = Buffer.from(given, "utf8");
    const b = Buffer.from(expected, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
}

/** The body of a form, or undefined when it is longer than a form of ours can be. */
function readForm(request: IncomingMessage): Promise<URLSearchParams | undefined> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        request.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size <= MAX_FORM_BYTES) chunks.push(chunk);
        });
        request.on("end", () => {
            resolve(size > MAX_FORM_BYTES ? undefined : new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
        });
        request.on("error", reject);
        request.on("aborted", () => reject(new Error("the request was cut off")));
    });
}

/** One answer. Everything from the state check to `settle` runs without a pause, so two posts cannot both win. */
function take(page: Page, form: URLSearchParams): Reply {
    if (!sameToken(form.get("csrf") ?? "", page.csrf)) return { status: 403, title: "Forbidden" };
    const state = stateOf(page);
    if (state === "answered") return { status: 409, title: "Already decided" };
    if (state !== "pending") return { status: 410, title: "This question is no longer open" };
    const decision = form.get("decision");
    const offered =
        decision === "allow" ||
        decision === "decline" ||
        (decision === "allow-session" && page.approval?.allowSession === true);
    if (!offered) return { status: 400, title: "Not one of the answers" };
    settle(page, "answered", decision);
    return { status: 200, title: "Answer recorded: you can close this page" };
}

function send(response: ServerResponse, reply: Reply, head: boolean): void {
    const bytes = Buffer.from(reply.html ?? htmlPage(reply.title, `<h1>${reply.title}</h1>`), "utf8");
    const policy = reply.buttons === true ? APPROVAL_PAGE_POLICY : PAGE_POLICY;
    response.writeHead(reply.status, {
        "Cache-Control": "no-store",
        "Content-Security-Policy": `${policy}; frame-ancestors 'none'`,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": reply.buttons === true ? "same-origin" : "no-referrer",
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(bytes.length),
        ...(reply.allow === undefined ? {} : { Allow: reply.allow }),
    });
    response.end(head ? undefined : bytes);
}

export function createPreviewServer(options: { ttlMs?: number } = {}): PreviewServer {
    const pages = new Map<string, Page>();
    let running: Promise<Running> | undefined;
    // Counts the closes, so a page that was still being made when the server closed is not served afterwards.
    let closes = 0;

    async function route(request: IncomingMessage, at: Running): Promise<Reply> {
        if (request.headers.host !== at.host) return { status: 403, title: "Forbidden" };
        const match = PATH.exec(request.url ?? "");
        if (match === null) return { status: 404, title: "Not found" };
        const [, kind, key] = match as unknown as [string, string, string];
        const reading = kind === "p";
        const method = request.method ?? "";
        if (reading ? method !== "GET" && method !== "HEAD" : method !== "POST") {
            return { status: 405, title: "Method not allowed", allow: reading ? "GET, HEAD" : "POST" };
        }
        if (!reading && request.headers.origin !== at.origin) return { status: 403, title: "Forbidden" };
        const page = pages.get(key);
        if (reading) {
            const state = page === undefined ? "expired" : stateOf(page);
            if (page === undefined || state === "expired" || state === "cancelled") {
                return { status: 404, title: "Not found" };
            }
            if (state === "answered") return { status: 200, title: "Already decided" };
            return { status: 200, title: "Preview", html: page.html, buttons: page.approval !== undefined };
        }
        if (page === undefined || page.approval === undefined) return { status: 404, title: "Not found" };
        const type = (request.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
        if (type !== FORM_TYPE) return { status: 415, title: "Not a form" };
        const form = await readForm(request);
        return form === undefined ? { status: 413, title: "Too large" } : take(page, form);
    }

    async function start(): Promise<Running> {
        const { createServer } = await import("node:http");
        return new Promise((resolve, reject) => {
            const server = createServer();
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
                server.off("error", reject);
                // A failure after start-up (a reset connection) must not become an uncaught error in the host.
                server.on("error", () => undefined);
                // The server never keeps the host from exiting; a page that is waiting does, through its timer.
                server.unref();
                const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
                const at: Running = { server, host, origin: `http://${host}` };
                server.on("request", (request, response) => {
                    route(request, at)
                        .then((reply) => send(response, reply, request.method === "HEAD"))
                        .catch(() => response.destroy());
                });
                resolve(at);
            });
        });
    }

    function listening(): Promise<Running> {
        if (running === undefined) {
            const started = start();
            running = started;
            started.catch(() => {
                if (running === started) running = undefined;
            });
        }
        return running;
    }

    function drop(page: Page): void {
        settle(page, "cancelled", "dismissed");
        pages.delete(page.key);
    }

    function makeRoom(): void {
        while (pages.size >= MAX_PAGES) {
            const all = [...pages.values()];
            const oldest = all.find((page) => page.state !== "pending") ?? all[0];
            if (oldest === undefined) return;
            drop(oldest);
        }
    }

    function sessionOf(page: Page, url: string): PreviewSession {
        const cancel = (): void => {
            settle(page, "cancelled", "dismissed");
        };
        return {
            url,
            waitForAnswer(signal) {
                if (signal === undefined) return page.answer;
                if (signal.aborted) {
                    cancel();
                    return page.answer;
                }
                signal.addEventListener("abort", cancel, { once: true });
                return page.answer.finally(() => signal.removeEventListener("abort", cancel));
            },
            cancel,
            close: () => drop(page),
        };
    }

    return {
        async open(request) {
            const ttl = request.ttlMs ?? options.ttlMs ?? DEFAULT_PREVIEW_TTL_MS;
            if (!Number.isFinite(ttl) || ttl < 1) throw new TypeError("preview: ttlMs must be at least 1 ms");
            const lifetime = Math.min(ttl, MAX_TTL_MS);
            const generation = closes;
            const key = randomBytes(32).toString("base64url");
            const csrf = randomBytes(32).toString("base64url");
            const approval = request.approval === undefined ? undefined : { ...request.approval };
            const html = await renderPreviewPage(request.preview, {
                header: request.header,
                ...(approval === undefined ? {} : { form: { action: `/answer/${key}`, csrf, ...approval } }),
            });
            const at = await listening();
            if (generation !== closes) throw new Error("preview: the server was closed while the page was being made");
            makeRoom();
            let resolve: Page["resolve"] = () => {};
            const answer = new Promise<PreviewAnswer>((done) => {
                resolve = done;
            });
            const page: Page = {
                key,
                csrf,
                html,
                approval,
                state: "pending",
                expiresAt: Date.now() + lifetime,
                timer: setTimeout(() => settle(page, "expired", "expired"), lifetime),
                answer,
                resolve,
            };
            pages.set(key, page);
            return sessionOf(page, `${at.origin}/p/${key}`);
        },

        async close() {
            closes += 1;
            const current = running;
            running = undefined;
            for (const page of [...pages.values()]) drop(page);
            if (current === undefined) return;
            let started: Running;
            try {
                started = await current;
            } catch {
                return;
            }
            await new Promise<void>((resolve) => {
                started.server.close(() => resolve());
                started.server.closeAllConnections();
            });
        },
    };
}
