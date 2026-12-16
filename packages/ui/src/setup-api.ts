// The routes that set up or remove one detected agent from the workbench: a preview of the exact changes and the apply
// of the reviewed plan. Both are POSTs held to the rules of guard.ts (the exact Origin, a session, a source that has
// setup, a JSON body of limited size). No GET previews or applies setup, and the page sends an agent name, one profile
// choice, an optional folder or the single-use token only.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Tokens } from "./auth.ts";
import { guardedJson } from "./guard.ts";
import { HttpError, MAX_SETUP_APPLY_BODY_BYTES, MAX_SETUP_PREVIEW_BODY_BYTES, sendJson } from "./http.ts";
import type { UiSetupController, UiSetupProfile, UiSetupRequest, UiSetupResult, UiSource } from "./types.ts";

export const SETUP_PREVIEW_PATH = "/api/agents/preview";
export const SETUP_APPLY_PATH = "/api/agents/apply";
const POST_PATHS: ReadonlySet<string> = new Set([SETUP_PREVIEW_PATH, SETUP_APPLY_PATH]);

const AGENT = /^[a-z][a-z0-9-]{0,31}$/;
const PROFILES: readonly UiSetupProfile[] = ["separate", "usual"];
const ACTIONS = ["install", "remove"] as const;
const MAX_TOKEN_CHARS = 200;
const MAX_FOLDER_CHARS = 4096;
const CONTROL = /[\x00-\x1f\x7f]/;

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

/** The agent, profile choice, optional folder and optional action to preview: checked in shape here, in meaning below. */
function requestOf(body: unknown): UiSetupRequest {
    const fields = fieldsOf(body, ["agent", "profile", "dir", "action"]);
    const { agent, profile, dir, action } = fields;
    if (typeof agent !== "string" || !AGENT.test(agent)) throw new HttpError(400, "That is not an agent.");
    if (typeof profile !== "string" || !(PROFILES as readonly string[]).includes(profile)) {
        throw new HttpError(400, "The profile must be one of: separate, usual.");
    }
    const request: UiSetupRequest = { agent, profile: profile as UiSetupProfile };
    if (action !== undefined) {
        if (typeof action !== "string" || !(ACTIONS as readonly string[]).includes(action)) {
            throw new HttpError(400, "The action must be one of: install, remove.");
        }
        request.action = action as "install" | "remove";
    }
    if (dir !== undefined) {
        if (profile !== "separate") throw new HttpError(400, "A folder can only be given for a separate profile.");
        if (typeof dir !== "string" || dir.length > MAX_FOLDER_CHARS || CONTROL.test(dir)) {
            throw new HttpError(400, "That is not a profile folder.");
        }
        request.dir = dir;
    }
    return request;
}

export class SetupApi {
    private readonly source: UiSource;
    private readonly tokens: Tokens;
    private readonly origin: () => string;

    public constructor(source: UiSource, tokens: Tokens, origin: () => string) {
        this.source = source;
        this.tokens = tokens;
        this.origin = origin;
    }

    private controller(): UiSetupController | undefined {
        return this.source.agentSetup;
    }

    /** Whether the source can set an agent up: what `/api/meta` tells the page. */
    public available(): boolean {
        return this.controller() !== undefined;
    }

    public handles(pathname: string): boolean {
        return POST_PATHS.has(pathname);
    }

    private body(req: IncomingMessage, res: ServerResponse, max: number) {
        return guardedJson({ tokens: this.tokens, origin: this.origin }, req, res, this.available(), max);
    }

    public async post(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
        const setup = this.controller();
        if (pathname === SETUP_PREVIEW_PATH) return this.preview(req, res, setup);
        return this.apply(req, res, setup);
    }

    /** Checks what setting up or removing would do. A refusal is an answer with problems, not an error. */
    private async preview(
        req: IncomingMessage,
        res: ServerResponse,
        setup: UiSetupController | undefined,
    ): Promise<void> {
        const read = await this.body(req, res, MAX_SETUP_PREVIEW_BODY_BYTES);
        if (read === undefined || setup === undefined) return;
        const request = requestOf(read.json);
        let answer: Awaited<ReturnType<UiSetupController["preview"]>>;
        try {
            answer = await setup.preview(request);
        } catch {
            throw new HttpError(500, "The setup could not be checked. Nothing was changed.");
        }
        return sendJson(res, 200, answer);
    }

    /** Applies what a preview offered: the body is the token and nothing else. */
    private async apply(
        req: IncomingMessage,
        res: ServerResponse,
        setup: UiSetupController | undefined,
    ): Promise<void> {
        const read = await this.body(req, res, MAX_SETUP_APPLY_BODY_BYTES);
        if (read === undefined || setup === undefined) return;
        const { token } = fieldsOf(read.json, ["token"]);
        if (typeof token !== "string" || token === "" || token.length > MAX_TOKEN_CHARS) {
            throw new HttpError(400, "That is not a review of a setup.");
        }
        let result: UiSetupResult;
        try {
            result = await setup.apply(token);
        } catch {
            throw new HttpError(500, "The setup could not be applied. Nothing was changed.");
        }
        if (!result.ok) {
            sendJson(res, result.status, { error: result.message });
            return;
        }
        const { ok: _done, ...answer } = result;
        sendJson(res, 200, answer);
    }
}
