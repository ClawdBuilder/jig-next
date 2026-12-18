// What every response of the workbench shares: the security headers, JSON in and out with a size limit, and the page's
// static files from the built `web/dist`.
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** A request the server refuses, with the status it answers and one line for the page. */
export class HttpError extends Error {
    public readonly status: number;
    public constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

/** The body of `POST /api/session` is `{ "token": "..." }`. */
export const MAX_BODY_BYTES = 4 * 1024;
/** The body of `POST /api/approvals/answer`: an answer with a passkey assertion, which is a few KiB. */
export const MAX_ANSWER_BODY_BYTES = 64 * 1024;
/** The body of `POST /api/connections/test`: `{ "id": "mongo:staging" }`. */
export const MAX_TEST_BODY_BYTES = 1024;
/** The body of a preview or a test of a draft: the values of one connection's form. */
export const MAX_DRAFT_BODY_BYTES = 16 * 1024;
/** The body of `POST /api/connections/save`: `{ "token": "..." }`. */
export const MAX_SAVE_BODY_BYTES = 1024;
/** The body of `POST /api/runs/stop` and `/start`: a run's id, or the token of a review. */
export const MAX_RUN_ID_BODY_BYTES = 1024;
/** The body of `POST /api/runs/preview` and `/reply`: a message of at most 32 KiB, which JSON may spell out at six times its size. */
export const MAX_RUN_BODY_BYTES = 256 * 1024;
/** The body of `POST /api/agents/preview`: an agent, a profile choice, an action and an optional folder. */
export const MAX_SETUP_PREVIEW_BODY_BYTES = 16 * 1024;
/** The body of `POST /api/agents/apply`: `{ "token": "..." }`. */
export const MAX_SETUP_APPLY_BODY_BYTES = 1024;

/**
 * Sent with every response. The page loads only its own files and talks to nobody but this server, cannot be framed, and
 * nothing it is sent is cached, sniffed or passed on as a referrer.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
    "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
};

/** Writes a whole response with the security headers; a header given here wins over the shared one. */
export function send(
    res: ServerResponse,
    status: number,
    body: string | Buffer,
    headers: Readonly<Record<string, string>> = {},
): void {
    if (res.headersSent) {
        res.end();
        return;
    }
    res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8", ...headers });
    res.end(body);
}

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
    send(res, status, JSON.stringify(value), { "Content-Type": "application/json; charset=utf-8" });
}

/** The request's body as JSON, at most `maxBytes`. Too big is 413, not JSON is 400. */
export async function readJson(req: IncomingMessage, maxBytes: number = MAX_BODY_BYTES): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > maxBytes) throw new HttpError(413, "The request is too big.");
        chunks.push(chunk as Buffer);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
        throw new HttpError(400, "The request body is not JSON.");
    }
}

/** Compares a secret in constant time. */
export function sameSecret(given: string | undefined, secret: string): boolean {
    if (given === undefined) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
}

// ---- the page's files --------------------------------------------------------------------------------------------

/**
 * Where the built page is: `../web/dist` beside the sources, or `./ui-web` beside the bundled CLI (`dist/` of
 * @clawdbuilder/jig-cli, whose chunks all sit in that one folder), whichever holds an `index.html`.
 */
export function defaultWebRoot(from: string = import.meta.url): string | undefined {
    const candidates = [new URL("../web/dist", from), new URL("./ui-web", from)].map((url) => fileURLToPath(url));
    return candidates.find((dir) => existsSync(path.join(dir, "index.html")));
}

const TYPES: Readonly<Record<string, string>> = {
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
};

/** A path the built page can have: no "..", no quote, no NUL. */
const PLAIN_PATH = /^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/** Serves a file of the built page; any other path gets the index, so a reload keeps the page. */
export async function serveStatic(res: ServerResponse, pathname: string, root: string | undefined): Promise<void> {
    if (root === undefined) {
        send(res, 500, "The workbench page is not built: run npm --prefix packages/ui/web run build.");
        return;
    }
    if (pathname !== "/" && PLAIN_PATH.test(pathname) && !pathname.includes("..")) {
        const file = path.join(root, ...pathname.slice(1).split("/"));
        const relative = path.relative(root, file);
        if (!relative.startsWith("..") && !path.isAbsolute(relative) && path.basename(file) !== "index.html") {
            try {
                const body = await readFile(file);
                send(res, 200, body, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
                return;
            } catch {
                // Not a file of the page: the page decides.
            }
        }
    }
    if (path.extname(pathname) !== "") {
        send(res, 404, "Not found");
        return;
    }
    send(res, 200, await readFile(path.join(root, "index.html")), { "Content-Type": TYPES[".html"] as string });
}
