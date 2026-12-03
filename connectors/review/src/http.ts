// What every response of the review server shares: the security headers, JSON in and out with a size limit, the session
// cookie, and the page's static files from the built `web/dist`.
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

export const MAX_BODY_BYTES = 1024 * 1024;

/**
 * Sent with every response. The policy lets a page load only its own files and talk to nobody but this server; the rest
 * keep a browser from guessing a type, caching what is private, or sending the address on as a referrer.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
    "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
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

/** The request's body as JSON; an empty body is `undefined`. Too big is 413, not JSON is 400. */
export async function readJson(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY_BYTES) throw new HttpError(413, "The request is too big.");
        chunks.push(chunk as Buffer);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (text.trim() === "") return undefined;
    try {
        return JSON.parse(text);
    } catch {
        throw new HttpError(400, "The request body is not JSON.");
    }
}

export function readCookie(header: string | undefined, name: string): string | undefined {
    for (const part of (header ?? "").split(";")) {
        const [key, ...value] = part.trim().split("=");
        if (key === name) return value.join("=");
    }
    return undefined;
}

/** Compares a secret in constant time. */
export function sameSecret(given: string | undefined, secret: string): boolean {
    if (given === undefined) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---- the page's files --------------------------------------------------------------------------------------------

/**
 * Where the built page is: `../web/dist` beside the sources, or `./review-web` beside the bundled gateway
 * (`dist/jig-gateway.mjs` of the Claude Code plugin), whichever holds an `index.html`.
 */
export function webRoot(from: string = import.meta.url): string | undefined {
    const candidates = [new URL("../web/dist", from), new URL("./review-web", from)].map((url) => fileURLToPath(url));
    return candidates.find((dir) => existsSync(path.join(dir, "index.html")));
}

const TYPES: Readonly<Record<string, string>> = {
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
};

function isOutside(file: string, dir: string): boolean {
    const relative = path.relative(dir, file);
    return relative.startsWith("..") || path.isAbsolute(relative);
}

/** index.html with the saved theme put in before first paint, and no placeholder left in the served page. */
async function indexPage(root: string, theme: string): Promise<string> {
    const attribute = theme === "light" || theme === "dark" ? ` data-theme="${theme}"` : "";
    const choice = theme === "light" || theme === "dark" ? theme : "system";
    return (await readFile(path.join(root, "index.html"), "utf8"))
        .replace(' data-theme-placeholder="true"', attribute)
        .replaceAll("__JIG_THEME_DEFAULT__", choice);
}

/** Serves a file of the built page; a path the page's own router knows gets the index, so a reload keeps the place. */
export async function serveStatic(
    res: ServerResponse,
    pathname: string,
    theme: string,
    root = webRoot(),
): Promise<void> {
    if (root === undefined) {
        send(res, 500, "The review page is not built: run npm --prefix connectors/review/web run build.");
        return;
    }
    let relative: string;
    try {
        relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
    } catch {
        send(res, 404, "Not found");
        return;
    }
    const file = path.join(root, relative);
    if (isOutside(file, root) || relative.includes("\0")) {
        send(res, 404, "Not found");
        return;
    }
    if (relative !== "index.html") {
        try {
            const body = await readFile(file);
            send(res, 200, body, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
            return;
        } catch {
            // Not a file of the page: the page's router decides.
        }
    }
    send(res, 200, await indexPage(root, theme), { "Content-Type": TYPES[".html"] as string });
}
