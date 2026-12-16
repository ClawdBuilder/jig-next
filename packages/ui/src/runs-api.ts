// The routes that show and change runs, the agents the Jig daemon started. Reading is a GET behind the session, like every
// other read. Everything that changes a run is a POST held to the rules of guard.ts (the exact Origin, a session, a source
// that has runs, a JSON body of limited size), and no GET ever starts, stops or continues anything.
//
// Starting an agent is the most dangerous write the page has, so it takes two requests. `POST /api/runs/preview` checks
// the ticket, the folder and the message and answers what would happen, with a single-use token; `POST /api/runs/start`
// carries nothing but that token, so what starts is exactly what the person was shown. Stopping a run and replying to one
// (a resume, which starts the agent again in the same checkout, with the same profile) need the session alone: they only
// touch a run that is already there.
//
// This file checks the shape of a request and nothing else. The controller the CLI builds judges it, and the daemon judges
// it again: whoever holds its token may send it anything.
import type { IncomingMessage, ServerResponse } from "node:http";
import { canonicalTicketKey, isRunId } from "@clawdbuilder/jig-protocol";
import type { Tokens } from "./auth.ts";
import { guardedJson } from "./guard.ts";
import { HttpError, MAX_RUN_BODY_BYTES, MAX_RUN_ID_BODY_BYTES, sendJson } from "./http.ts";
import type { UiRunRequest, UiRunResult, UiRunsController, UiSource } from "./types.ts";

export const RUNS_PATH = "/api/runs";
export const RUN_PATH = "/api/runs/detail";
export const STOP_PATH = "/api/runs/stop";
export const REPLY_PATH = "/api/runs/reply";
export const PREVIEW_PATH = "/api/runs/preview";
export const START_PATH = "/api/runs/start";
const POST_PATHS: ReadonlySet<string> = new Set([STOP_PATH, REPLY_PATH, PREVIEW_PATH, START_PATH]);

/** The longest message, in bytes: the daemon's own limit for a prompt, which it checks again. */
export const MAX_MESSAGE_BYTES = 32 * 1024;
const MAX_TOKEN_CHARS = 200;
const MAX_FOLDER_CHARS = 4096;

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** The fields of a body, and nothing else: a field that is not named is a bad request, never ignored. */
function fieldsOf(body: unknown, allowed: readonly string[]): Record<string, unknown> {
    if (!isObject(body)) throw new HttpError(400, "That is not a request this page makes.");
    for (const key of Object.keys(body)) {
        if (!allowed.includes(key)) throw new HttpError(400, "That is not a request this page makes.");
    }
    return body;
}

function runIdOf(value: unknown): string {
    if (!isRunId(value)) throw new HttpError(400, "That is not a run.");
    return value;
}

/** A message to the agent: some text, on any number of lines, without a NUL, of limited size. */
function messageOf(value: unknown): string {
    if (typeof value !== "string" || value.trim() === "") throw new HttpError(400, "Write a message first.");
    if (value.includes("\0")) throw new HttpError(400, "A message cannot hold a NUL character.");
    if (Buffer.byteLength(value) > MAX_MESSAGE_BYTES) {
        throw new HttpError(400, `A message can be at most ${MAX_MESSAGE_BYTES / 1024} KiB.`);
    }
    return value;
}

/** The ticket, the folder and the first message of a start. */
function startOf(body: unknown): UiRunRequest {
    const fields = fieldsOf(body, ["ticket", "repo", "prompt"]);
    const ticket = canonicalTicketKey(fields.ticket);
    if (ticket === undefined) throw new HttpError(400, "That is not a ticket key. Write one such as ORDERS-12.");
    const { repo, prompt } = fields;
    if (
        typeof repo !== "string" ||
        repo.length === 0 ||
        repo.length > MAX_FOLDER_CHARS ||
        /[\x00-\x1f\x7f]/.test(repo) ||
        !/^(?:\/|~\/|~$)/.test(repo)
    ) {
        throw new HttpError(400, "Give the checkout's full path: it starts with / or ~/ and is on one line.");
    }
    return { ticket, repo, ...(prompt === undefined ? {} : { prompt: messageOf(prompt) }) };
}

export class RunsApi {
    private readonly source: UiSource;
    private readonly tokens: Tokens;
    private readonly origin: () => string;

    public constructor(source: UiSource, tokens: Tokens, origin: () => string) {
        this.source = source;
        this.tokens = tokens;
        this.origin = origin;
    }

    /** Whether the source has runs at all: what `/api/meta` tells the page, which then shows its Runs view. */
    public available(): boolean {
        return this.source.runs !== undefined;
    }

    public handles(pathname: string): boolean {
        return POST_PATHS.has(pathname);
    }

    private body(req: IncomingMessage, res: ServerResponse, max: number) {
        return guardedJson({ tokens: this.tokens, origin: this.origin }, req, res, this.available(), max);
    }

    /** `GET /api/runs`: the runs and what the page may do about them. */
    public async list(res: ServerResponse): Promise<void> {
        const { runs } = this.source;
        if (runs === undefined) return sendJson(res, 404, { error: "Not found" });
        return sendJson(res, 200, await runs.list());
    }

    /** `GET /api/runs/detail?id=`: one run, with its last words and errors. */
    public async detail(res: ServerResponse, params: URLSearchParams): Promise<void> {
        const { runs } = this.source;
        if (runs === undefined) return sendJson(res, 404, { error: "Not found" });
        const id = runIdOf(params.get("id"));
        const found = await runs.detail(id);
        if (found === undefined) return sendJson(res, 404, { error: "There is no such run." });
        return sendJson(res, 200, found);
    }

    public async post(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
        const runs = this.source.runs;
        if (pathname === PREVIEW_PATH) return this.preview(req, res, runs);
        if (pathname === START_PATH) return this.start(req, res, runs);
        if (pathname === REPLY_PATH) return this.reply(req, res, runs);
        return this.stop(req, res, runs);
    }

    private answer(res: ServerResponse, result: UiRunResult): void {
        if (!result.ok) {
            sendJson(res, result.status, { error: result.message });
            return;
        }
        const { ok: _done, ...answer } = result;
        sendJson(res, 200, answer);
    }

    /** Checks a start and says what it would do. Nothing starts, and a refusal is an answer with problems. */
    private async preview(
        req: IncomingMessage,
        res: ServerResponse,
        runs: UiRunsController | undefined,
    ): Promise<void> {
        const read = await this.body(req, res, MAX_RUN_BODY_BYTES);
        if (read === undefined || runs === undefined) return;
        const request = startOf(read.json);
        try {
            return sendJson(res, 200, await runs.preview(request));
        } catch {
            throw new HttpError(500, "The start could not be checked. Nothing was started.");
        }
    }

    /** Starts what a preview offered: the body is the token and nothing else. */
    private async start(req: IncomingMessage, res: ServerResponse, runs: UiRunsController | undefined): Promise<void> {
        const read = await this.body(req, res, MAX_RUN_ID_BODY_BYTES);
        if (read === undefined || runs === undefined) return;
        const { token } = fieldsOf(read.json, ["token"]);
        if (typeof token !== "string" || token === "" || token.length > MAX_TOKEN_CHARS) {
            throw new HttpError(400, "That is not a review of a start.");
        }
        let result: UiRunResult;
        try {
            result = await runs.start(token);
        } catch {
            throw new HttpError(500, "The run could not be started. Look at the Runs page before you try again.");
        }
        return this.answer(res, result);
    }

    private async stop(req: IncomingMessage, res: ServerResponse, runs: UiRunsController | undefined): Promise<void> {
        const read = await this.body(req, res, MAX_RUN_ID_BODY_BYTES);
        if (read === undefined || runs === undefined) return;
        const id = runIdOf(fieldsOf(read.json, ["id"]).id);
        let result: UiRunResult;
        try {
            result = await runs.stop(id);
        } catch {
            throw new HttpError(500, "The run could not be stopped. Look at the Runs page before you try again.");
        }
        return this.answer(res, result);
    }

    private async reply(req: IncomingMessage, res: ServerResponse, runs: UiRunsController | undefined): Promise<void> {
        const read = await this.body(req, res, MAX_RUN_BODY_BYTES);
        if (read === undefined || runs === undefined) return;
        const fields = fieldsOf(read.json, ["id", "message"]);
        const id = runIdOf(fields.id);
        const message = messageOf(fields.message);
        let result: UiRunResult;
        try {
            result = await runs.reply(id, message);
        } catch {
            throw new HttpError(500, "The reply could not be sent. Look at the Runs page before you try again.");
        }
        return this.answer(res, result);
    }
}
