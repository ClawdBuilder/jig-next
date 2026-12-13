// The routes that touch connections: testing a saved one, and the four that change one (a form to fill, a preview of the
// change, its save, and a test of a draft), and one that only says a git rule in words while it is typed (it reads nothing
// and writes nothing, but it runs the person's own pattern, so it is held to the same rules). They are held to the same rules, in this order, so that the page itself is
// the only thing that can reach them:
//   1. the exact Origin `http://localhost:<port>` (a page on any other origin is refused, and a preflight is a 405);
//   2. a session token, which only this server's own page is given;
//   3. a source that has the method, else 404 and the page shows no control for it;
//   4. a JSON body of limited size, whose parts are checked before the source sees them.
// The source does the work and judges what it was sent: this file only checks the shape of the request. One test runs at
// a time, a saved connection's or a draft's, so a button pressed twice does not open two connections.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Tokens } from "./auth.ts";
import {
    HttpError,
    MAX_DRAFT_BODY_BYTES,
    MAX_SAVE_BODY_BYTES,
    MAX_TEST_BODY_BYTES,
    readJson,
    send,
    sendJson,
} from "./http.ts";
import type { UiConnectionFormQuery, UiConnectionKind, UiSource } from "./types.ts";

export const TEST_PATH = "/api/connections/test";
export const TEST_DRAFT_PATH = "/api/connections/test-draft";
export const PREVIEW_PATH = "/api/connections/preview";
export const SAVE_PATH = "/api/connections/save";
export const FORM_PATH = "/api/connections/form";
export const EXPLAIN_PATH = "/api/connections/explain-git";
const POST_PATHS: ReadonlySet<string> = new Set([TEST_PATH, TEST_DRAFT_PATH, PREVIEW_PATH, SAVE_PATH, EXPLAIN_PATH]);

const MAX_TOKEN_CHARS = 200;

/** The id of a connection card: a name, and for a connection of one environment its name (`mongo:staging`). */
const CONNECTION_ID = /^[a-z][a-z0-9-]{0,31}(:[A-Za-z0-9_.-]{1,64})?$/;
const FORM_KINDS: readonly UiConnectionKind[] = ["jira", "mongo", "logs", "git"];

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** What the page may be told about this source: whether it can change connections, test a draft, and explain a git rule. */
export interface ConnectionCapabilities {
    edit: boolean;
    testDraft: boolean;
    explain: boolean;
}

export class ConnectionsApi {
    private testing = false;
    private readonly source: UiSource;
    private readonly tokens: Tokens;
    private readonly origin: () => string;

    public constructor(source: UiSource, tokens: Tokens, origin: () => string) {
        this.source = source;
        this.tokens = tokens;
        this.origin = origin;
    }

    public handles(pathname: string): boolean {
        return POST_PATHS.has(pathname);
    }

    public capabilities(): ConnectionCapabilities {
        const { source } = this;
        return {
            edit:
                source.connectionForm !== undefined &&
                source.previewConnection !== undefined &&
                source.saveConnection !== undefined,
            testDraft: source.testConnectionDraft !== undefined,
            explain: source.explainGitRule !== undefined,
        };
    }

    /** The body of a POST that passed the first three rules, or undefined when the answer is already sent. */
    private async body(req: IncomingMessage, res: ServerResponse, available: boolean, max: number): Promise<unknown> {
        if (req.headers.origin !== this.origin()) {
            send(res, 403, "Forbidden");
            return undefined;
        }
        if (!this.tokens.isSession(req.headers.authorization)) {
            sendJson(res, 401, { error: "Open the workbench from the address `jig ui` printed." });
            return undefined;
        }
        if (!available) {
            sendJson(res, 404, { error: "Not found" });
            return undefined;
        }
        const type = req.headers["content-type"] ?? "";
        if (!/^application\/json(?:;|$)/i.test(type)) throw new HttpError(415, "The request must be JSON.");
        return { json: await readJson(req, max) };
    }

    public async post(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
        const { source } = this;
        if (pathname === TEST_PATH) return this.test(req, res, source.testConnection?.bind(source));
        if (pathname === TEST_DRAFT_PATH) return this.testDraft(req, res, source.testConnectionDraft?.bind(source));
        if (pathname === EXPLAIN_PATH) return this.explain(req, res);
        const available = this.capabilities().edit;
        if (pathname === PREVIEW_PATH) return this.preview(req, res, available);
        return this.save(req, res, available);
    }

    /** Tests one saved connection, named by the id of its card. */
    private async test(
        req: IncomingMessage,
        res: ServerResponse,
        test: UiSource["testConnection"] | undefined,
    ): Promise<void> {
        const read = await this.body(req, res, test !== undefined, MAX_TEST_BODY_BYTES);
        if (read === undefined || test === undefined) return;
        const body = (read as { json: unknown }).json;
        const id = isObject(body) ? body.id : undefined;
        if (typeof id !== "string" || !CONNECTION_ID.test(id)) throw new HttpError(400, "That is not a connection.");
        return this.exclusively(res, () => test(id));
    }

    /** Tests a draft that is not saved. What it holds is passed on whole: the source checks it. */
    private async testDraft(
        req: IncomingMessage,
        res: ServerResponse,
        test: UiSource["testConnectionDraft"] | undefined,
    ): Promise<void> {
        const read = await this.body(req, res, test !== undefined, MAX_DRAFT_BODY_BYTES);
        if (read === undefined || test === undefined) return;
        const draft = draftOf((read as { json: unknown }).json);
        return this.exclusively(res, () => test(draft));
    }

    private async exclusively(res: ServerResponse, run: () => unknown): Promise<void> {
        if (this.testing) throw new HttpError(409, "Another connection is being tested. Try again when it is done.");
        this.testing = true;
        try {
            return sendJson(res, 200, await run());
        } catch {
            // The source says what a connection did as `ok: false`; a throw is a fault of the source's own.
            throw new HttpError(500, "The test could not run.");
        } finally {
            this.testing = false;
        }
    }

    /** Says a git rule in words, for the form while it is typed. Nothing is read, written or kept. */
    private async explain(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const { explainGitRule } = this.source;
        const read = await this.body(req, res, explainGitRule !== undefined, MAX_DRAFT_BODY_BYTES);
        if (read === undefined || explainGitRule === undefined) return;
        const body = (read as { json: unknown }).json;
        const request = isObject(body) ? body.request : undefined;
        if (!isObject(request)) throw new HttpError(400, "That is not a rule to explain.");
        try {
            return sendJson(res, 200, await explainGitRule.call(this.source, request));
        } catch {
            throw new HttpError(500, "The rule could not be explained.");
        }
    }

    /** What a change would do, written nowhere. A change the source refuses is an answer with problems, not an error. */
    private async preview(req: IncomingMessage, res: ServerResponse, available: boolean): Promise<void> {
        const read = await this.body(req, res, available, MAX_DRAFT_BODY_BYTES);
        const { previewConnection } = this.source;
        if (read === undefined || previewConnection === undefined) return;
        const draft = draftOf((read as { json: unknown }).json);
        try {
            return sendJson(res, 200, await previewConnection.call(this.source, draft));
        } catch {
            throw new HttpError(500, "The change could not be checked.");
        }
    }

    /** Writes what a preview offered. */
    private async save(req: IncomingMessage, res: ServerResponse, available: boolean): Promise<void> {
        const read = await this.body(req, res, available, MAX_SAVE_BODY_BYTES);
        const { saveConnection } = this.source;
        if (read === undefined || saveConnection === undefined) return;
        const body = (read as { json: unknown }).json;
        const token = isObject(body) ? body.token : undefined;
        if (typeof token !== "string" || token === "" || token.length > MAX_TOKEN_CHARS) {
            throw new HttpError(400, "That is not a review of a change.");
        }
        let saved: Awaited<ReturnType<NonNullable<UiSource["saveConnection"]>>>;
        try {
            saved = await saveConnection.call(this.source, token);
        } catch {
            throw new HttpError(500, "The change could not be saved. Nothing was changed.");
        }
        if (!saved.ok) return sendJson(res, saved.status, { error: saved.message });
        const { ok: _done, ...answer } = saved;
        return sendJson(res, 200, answer);
    }

    /** The form of a card to change (`id`), or of a new connection of a kind (`connector`). */
    public async form(res: ServerResponse, params: URLSearchParams): Promise<void> {
        const { connectionForm } = this.source;
        if (connectionForm === undefined) return sendJson(res, 404, { error: "Not found" });
        const id = params.get("id");
        const connector = params.get("connector");
        let query: UiConnectionFormQuery;
        if (id !== null && connector === null && CONNECTION_ID.test(id)) query = { id };
        else if (connector !== null && id === null && (FORM_KINDS as readonly string[]).includes(connector)) {
            query = { connector: connector as UiConnectionKind };
        } else throw new HttpError(400, "That is not a connection.");
        const form = await connectionForm.call(this.source, query);
        if (form === undefined) return sendJson(res, 404, { error: "There is no form for that connection." });
        return sendJson(res, 200, form);
    }
}

/** The `draft` of a request's body: an object, which the source checks field by field. */
function draftOf(body: unknown): unknown {
    const draft = isObject(body) ? body.draft : undefined;
    if (!isObject(draft)) throw new HttpError(400, "That is not a change.");
    return draft;
}
