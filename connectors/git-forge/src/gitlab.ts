// GitLab, through the `glab` command. glab keeps its own sign-in (`glab auth login`), so these tools never see a token:
// glab is started from an argument list through Jig, and what it prints is read. Every call is `glab api` with an explicit
// host and project path, so what is sent is exactly what the preview said: a body travels as JSON on standard input, and
// glab's own commands (which prompt, and choose for themselves) never decide anything. A write is sent once.
import type { RunResult } from "@clawdbuilder/jig-protocol";
import { parseApiOutput } from "./api-output.ts";
import type { ApiResponse } from "./api-output.ts";
import type { Call } from "./call.ts";
import type { GitlabHome } from "./forge.ts";
import { summaryOf } from "./run.ts";
import { sendOnce } from "./sent.ts";
import type { Sent } from "./sent.ts";

const T_READ = 30_000;
const T_WRITE = 90_000;

export interface GlabOptions {
    cwd: string;
    signal?: AbortSignal | undefined;
    /** Written to glab's standard input, for `--input -`. */
    input?: string;
    /** Written for a status a caller knows how to explain, such as the 409 of a merge whose head moved. */
    hints?: Readonly<Record<number, string>>;
}

export function glab(call: Call, args: readonly string[], options: GlabOptions, timeoutMs = T_READ) {
    const { cwd, signal, input } = options;
    return call.jig.exec.run("glab", args, {
        cwd,
        timeoutMs,
        ...(signal === undefined ? {} : { signal }),
        ...(input === undefined ? {} : { input }),
    });
}

// ---- errors -------------------------------------------------------------------------------------------------------

const SIGN_IN =
    /glab auth login|not logged in|\b401\b|unauthorized|bad credentials|no token|authentication required|invalid token/i;

/** The HTTP status glab reports on standard error, as in `glab: 404 Not Found (HTTP 404)`. */
export function statusOf(result: RunResult): number | undefined {
    const found = /\(HTTP (\d{3})\)|\bHTTP (\d{3})\b/.exec(result.stderr);
    return found ? Number(found[1] ?? found[2]) : undefined;
}

const STATUS_HINTS: Readonly<Record<number, string>> = {
    403: "GitLab refused it: your role, or the token's scope, does not allow this",
    404: "GitLab has nothing at that address: it is gone, or the account glab is signed in as cannot see it",
};

/** A one-line error for a failed glab call: what was run, glab's own first line of complaint, and how to mend it. */
export function glabFailure(
    what: string,
    result: RunResult,
    host: string,
    hints: Readonly<Record<number, string>> = {},
): Error {
    const reason = result.timedOut ? "timed out" : summaryOf(result.stderr || result.stdout) || `exit ${result.code}`;
    if (SIGN_IN.test(result.stderr)) {
        return new Error(
            `${what} failed: ${reason} (glab is not signed in for ${host}: ask the person to run glab auth login --hostname ${host})`,
        );
    }
    const status = statusOf(result) ?? 0;
    const hint = hints[status] ?? STATUS_HINTS[status];
    return new Error(`${what} failed: ${reason}${hint === undefined ? "" : ` (${hint})`}`);
}

/** The error for an answer with a status from 300 up, read with `-i`. */
function responseFailure(what: string, response: ApiResponse, host: string): Error {
    const message = parse<{ message?: string }>(response.body)?.message;
    const said = typeof message === "string" && message !== "" ? message : response.body;
    const stderr = `glab: ${said || "no answer"} (HTTP ${response.status})`;
    return glabFailure(what, { code: 1, stdout: "", stderr, timedOut: false }, host);
}

function parse<T>(text: string): T | undefined {
    try {
        return JSON.parse(text) as T;
    } catch {
        return undefined;
    }
}

// ---- reads --------------------------------------------------------------------------------------------------------

/** `projects/<path>`, with the slashes of the project's path encoded as GitLab's API wants them. */
export function projectBase(home: GitlabHome): string {
    return `projects/${encodeURIComponent(home.path)}`;
}

/** A query string from the values that are set. */
export function withQuery(path: string, params: Readonly<Record<string, string | number | undefined>>): string {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) if (value !== undefined) query.set(name, String(value));
    const text = query.toString();
    return text === "" ? path : `${path}?${text}`;
}

interface Request {
    method?: "GET" | "POST" | "PUT";
    /** A JSON body is sent on standard input. */
    hasBody?: boolean;
    /** Print the status line and the headers before the body: `-i`. */
    include?: boolean;
}

/** The arguments of `glab api`. The host is always named: glab guesses it otherwise. */
export function apiArgs(home: GitlabHome, endpoint: string, request: Request = {}): string[] {
    const method = request.method ?? "GET";
    return [
        "api",
        ...(request.include ? ["-i"] : []),
        "--hostname",
        home.host,
        ...(method === "GET" ? [] : ["-X", method]),
        ...(request.hasBody ? ["--input", "-"] : []),
        endpoint,
    ];
}

/** The parsed JSON of a successful read. Any other outcome is a one-line error naming the call. */
export async function glabJson<T>(
    call: Call,
    home: GitlabHome,
    what: string,
    endpoint: string,
    cwd: string,
): Promise<T> {
    const result = await glab(call, apiArgs(home, endpoint), { cwd, signal: call.signal });
    if (result.code !== 0 || result.timedOut) throw glabFailure(what, result, home.host);
    const value = parse<T>(result.stdout);
    if (value === undefined) throw new Error(`${what} returned output that is not JSON`);
    return value;
}

/** Every page of a list, up to `maxPages`. `more` is true when the list goes on past the last page read. */
export async function glabPages<T>(
    call: Call,
    home: GitlabHome,
    what: string,
    endpoint: string,
    maxPages: number,
    cwd: string,
): Promise<{ items: T[]; more: boolean }> {
    const items: T[] = [];
    const join = endpoint.includes("?") ? "&" : "?";
    for (let page = 1; page <= maxPages; page++) {
        const args = apiArgs(home, `${endpoint}${join}page=${page}`, { include: true });
        const result = await glab(call, args, { cwd, signal: call.signal });
        const response = parseApiOutput(result);
        if (response.status === 0) {
            throw new Error(`${what} failed: ${summaryOf(result.stderr || result.stdout) || "no answer"}`);
        }
        if (response.status < 200 || response.status >= 300) throw responseFailure(what, response, home.host);
        const list = parse<T[]>(response.body);
        if (!Array.isArray(list)) throw new Error(`${what} returned output that is not a list`);
        items.push(...list);
        if ((response.headers["x-next-page"] ?? "") === "") return { items, more: false };
    }
    return { items, more: true };
}

// ---- writes -------------------------------------------------------------------------------------------------------

export interface GlabRequest {
    what: string;
    method: "POST" | "PUT";
    endpoint: string;
    body: unknown;
}

/** Runs a request that changes something on GitLab, once, with its JSON body on standard input. */
export function glabWrite(call: Call, home: GitlabHome, request: GlabRequest, options: GlabOptions): Promise<Sent> {
    const { what, method, endpoint, body } = request;
    const args = apiArgs(home, endpoint, { method, hasBody: true });
    const input = JSON.stringify(body);
    return sendOnce({
        signal: options.signal,
        timeoutMs: T_WRITE,
        send: () => glab(call, args, { ...options, input }, T_WRITE),
        failure: (result) => glabFailure(what, result, home.host, options.hints),
    });
}

/** The JSON a successful write answered with; undefined for an empty answer or one that is not JSON. */
export function answerOf<T>(sent: Extract<Sent, { kind: "sent" }>): T | undefined {
    return parse<T>(sent.result.stdout);
}

/** A merge request's page on the web. */
export function mrUrl(home: GitlabHome, iid: number): string {
    return `https://${home.host}/${home.path}/-/merge_requests/${iid}`;
}
