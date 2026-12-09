// Everything a tool test needs: fake APIs and a fake token endpoint on this machine, a real Jig runtime (fake-jig.ts), and
// the connector in that runtime. `call` runs a tool call the way a host that asks between two calls does: the runtime
// assesses it, the person says yes to the preview it shows, and the call runs with that answer. Nothing is decided here:
// what is denied, asked or blocked is the runtime's own judgment.
//
// Two ways to configure it. `section` builds a small collection of one request in a folder of its own (`base`, in the
// environment `Staging`), signed in the way a test asks, and is what the tests of the sending engine use together with the
// ad-hoc `call` action. `acmeSection` (see acme.ts) copies the fixture collections of an example company.
//
// Every request goes to this machine, so a section pins the fake APIs' hosts (`127.0.0.1:<port>`) and lists their ports in
// `allowPlainLocal`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CallClass, EngineTool, Facts, Preview } from "@clawdbuilder/jig-protocol";
import type { ExecuteResult, Runtime } from "@clawdbuilder/jig-runtime";
import { createApiConnector } from "../../src/index.ts";
import type { ApiOptions } from "../../src/tool.ts";
import { startFakeApi } from "./fake-api.ts";
import type { FakeApi } from "./fake-api.ts";
import { installFakeJig, secretRef } from "./fake-jig.ts";
import type { FakeJig } from "./fake-jig.ts";

/** The collection's name for its test environment, and the collection that `section` writes. */
export const ENVIRONMENT = "Staging";
export const COLLECTION = "base";
export const SECRET = "tok-4f9c2a71d3e8";
export const SECRET_REFERENCE = secretRef("API_TOKEN");
export const USER = "svc-user@example.test";
export const USER_REFERENCE = secretRef("API_USER");
export const PASSWORD = "P@ss w&rd=1%-CANARY";
export const PASSWORD_REFERENCE = secretRef("API_PASSWORD");
export const CLIENT_SECRET = "client-secret-CANARY-77";
export const CLIENT_SECRET_REFERENCE = secretRef("API_CLIENT_SECRET");

/** For tests that make a reply late: a second of `timeoutSec` lasts this long, many times what a request on this machine takes. */
export const SHORT = 0.4;

/** The clock the token cache reads. */
export interface Clock {
    now: number;
}

export interface CallOptions {
    /** True shows the preview and runs with it even where the rules would not ask; false runs the tool without asking anyone
     *  and without a preview, as when a rule lets a write through. Default: as the runtime decides. */
    ask?: boolean;
    /** Runs after the preview was approved and before the tool runs: what changes while the user reads. It gets the input
     *  the tool will run with, which a later hook could change. */
    between?: (input: Record<string, unknown>) => void | Promise<void>;
    signal?: AbortSignal;
}

export interface CallResult {
    /** The tool call id, which the facts and the approved preview are kept under. */
    id: string;
    /** The text the model gets. Empty when the call failed or was blocked. */
    text: string;
    /** The error the tool threw, which Pi turns into a failed result. */
    error?: Error;
    /** Set when Jig blocked the call without running the tool, and why. */
    blocked?: string;
    cls?: CallClass;
    /** The preview that was approved, when the call asked. */
    preview?: Preview;
    details?: unknown;
    facts?: Facts;
    /** The runtime's whole answer, when the call went through it. */
    result?: ExecuteResult;
}

/** What a refresh said, as v1's command did: its text, and whether it failed. */
export interface Notice {
    text: string;
    level: string;
}

export interface Harness {
    /** The fake API that the test environment points to. */
    api: FakeApi;
    /** A second fake API, for production. */
    prod: FakeApi;
    /** The fake OAuth token endpoint. */
    auth: FakeApi;
    /** The tokens the token endpoint issued, in order. */
    issued: string[];
    jig: FakeJig;
    clock: Clock;
    /** A folder for this test's files; it is emptied by `reset`. */
    dir: string;
    readonly runtime: Runtime;
    /** The tool as the runtime holds it, which is also its declaration. Made again by `reset`. */
    readonly tool: EngineTool;
    readonly declaration: EngineTool;
    /** The options the connector was made with; a test may set `postmanApi` to point the cloud fetch at a fake server, and
     *  calls `load` after a change. */
    options: ApiOptions;
    /** A new runtime and a new connector, as at a restart. */
    load(): void;
    /** The ports of the three fake servers, for `allowPlainLocal`. */
    readonly ports: number[];
    /** The hosts of the three fake servers (`127.0.0.1:<port>`), for an environment's `hosts`. */
    readonly hosts: string[];
    /** An environment mapping to `environment` that may reach the three fake servers, with `extra` fields. */
    env(environment: string, extra?: Record<string, unknown>): Record<string, unknown>;
    /** `/api refresh [collection]` as v1 typed it: the `refresh` action, approved, and what it said. */
    command(line: string): Promise<Notice[]>;
    /** An `api` section of one collection, `base`, in the environment `Staging` (Jig's `staging`), signed in as asked:
     *  `{ none: true }`, `{ bearer: ref }`, `{ oauthPassword: ... }`, `{ signIn: name }` or `{ transport: name }`. Its files
     *  are written to `dir`. `extra.environment` names the Jig environment instead. */
    section(signIn?: Record<string, unknown>, extra?: Record<string, unknown>): Record<string, unknown>;
    /** The OAuth settings that point at the fake token endpoint. */
    oauth(extra?: Record<string, unknown>): Record<string, unknown>;
    /** Sets the `api` section as jig.json holds it, and the secrets that the references of these tests name. */
    configure(section?: Record<string, unknown>): void;
    /** Back to the defaults: no request or fact recorded, the default configuration. */
    reset(): void;
    /** The tool input that `call` makes of a shorter ad-hoc form, for a test that asks the declaration directly. */
    input(given: Record<string, unknown>): Record<string, unknown>;
    /** A tool call. An input without an `action` is an ad-hoc call to the test API: `{ method, path, body?, headers?,
     *  timeoutSec? }`, or to another address of the environment with `origin`. */
    call(input: Record<string, unknown>, options?: CallOptions): Promise<CallResult>;
    close(): Promise<void>;
}

export async function setupHarness(options: { timeoutScale?: number } = {}): Promise<Harness> {
    const api = await startFakeApi();
    const prod = await startFakeApi();
    const auth = await startFakeApi();
    const clock: Clock = { now: 1_700_000_000_000 };
    const apiOptions: ApiOptions = {
        now: () => clock.now,
        // One tag for every result, so that `ok` can take the markers away and a test can match what is between them.
        tag: () => TEST_TAG,
        ...(options.timeoutScale === undefined ? {} : { timeoutScale: options.timeoutScale }),
    };
    const jig = installFakeJig(() => [createApiConnector(apiOptions)]);
    // The token cache of the runtime's request logic reads the same clock as the connector.
    jig.setNow(() => clock.now);
    const issued: string[] = [];
    let dir = fs.mkdtempSync(path.join(os.tmpdir(), "jig-api-test-"));

    /** A token endpoint that issues a new token for every request. */
    const issueTokens = (): void => {
        auth.respond = () => {
            const token = `TOKEN-CANARY-${issued.length + 1}-9f3a`;
            issued.push(token);
            return { body: JSON.stringify({ access_token: token, token_type: "Bearer", expires_in: 3600 }) };
        };
    };
    issueTokens();

    const oauth = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
        tokenUrl: `${auth.origin}/oauth/token`,
        clientId: "portal",
        clientSecret: CLIENT_SECRET_REFERENCE,
        username: USER_REFERENCE,
        password: PASSWORD_REFERENCE,
        ...extra,
    });

    const section = (
        signIn: Record<string, unknown> = { none: true },
        extra: Record<string, unknown> = {},
    ): Record<string, unknown> => {
        const baseUrl = typeof extra.baseUrl === "string" ? extra.baseUrl : api.origin;
        const values: Array<Record<string, unknown>> = [
            { key: "baseUrl", value: baseUrl, type: "default", enabled: true },
        ];
        const secrets: Record<string, string> = {};
        const secretValue = (key: string): void => void values.push({ key, value: "", type: "secret", enabled: true });
        let auth_: Record<string, unknown> = { type: "noauth" };
        const hosts = [new URL(baseUrl).host, new URL(auth.origin).host];
        let mapping: Record<string, unknown> = {
            environment: typeof extra.environment === "string" ? extra.environment : "staging",
            hosts,
        };

        if (typeof signIn.bearer === "string") {
            auth_ = { type: "bearer", bearer: [{ key: "token", value: "{{token}}", type: "string" }] };
            secretValue("token");
            secrets.token = signIn.bearer;
        } else if (isRecord(signIn.oauthPassword)) {
            const settings = signIn.oauthPassword;
            const token = new URL(String(settings.tokenUrl));
            values.push({ key: "authUrl", value: token.origin, type: "default", enabled: true });
            values.push({ key: "clientId", value: String(settings.clientId), type: "default", enabled: true });
            const attributes: Array<Record<string, string>> = [
                { key: "grant_type", value: "password_credentials" },
                { key: "accessTokenUrl", value: `{{authUrl}}${token.pathname}${token.search}` },
                { key: "clientId", value: "{{clientId}}" },
                { key: "username", value: "{{username}}" },
                { key: "password", value: "{{password}}" },
            ];
            if (typeof settings.scope === "string") attributes.push({ key: "scope", value: settings.scope });
            for (const [name, reference] of [
                ["username", settings.username],
                ["password", settings.password],
                ["clientSecret", settings.clientSecret],
            ] as const) {
                if (typeof reference === "string") {
                    secretValue(name);
                    secrets[name] = reference;
                }
            }
            if (typeof settings.clientSecret === "string")
                attributes.push({ key: "clientSecret", value: "{{clientSecret}}" });
            auth_ = { type: "oauth2", oauth2: attributes };
        } else if (typeof signIn.signIn === "string") {
            mapping = { ...mapping, signIn: signIn.signIn };
        } else if (typeof signIn.transport === "string") {
            mapping = { ...mapping, transport: signIn.transport };
        }

        const collection = {
            info: { name: "Base", schema: "https://schema.postman.com/json/collection/v2.1.0/collection.json" },
            auth: auth_,
            item: [{ name: "Ping", request: { method: "GET", url: { raw: "{{baseUrl}}/ping" } } }],
        };
        const collectionFile = path.join(dir, "base.postman_collection.json");
        const environmentFile = path.join(dir, "base-staging.postman_environment.json");
        fs.writeFileSync(collectionFile, JSON.stringify(collection));
        fs.writeFileSync(environmentFile, JSON.stringify({ name: "Staging", values }));
        const adHoc = Array.isArray(extra.adHoc)
            ? extra.adHoc
            : [typeof extra.environment === "string" ? extra.environment : "staging"];
        return {
            collections: {
                [COLLECTION]: { postman: collectionFile, environments: { [ENVIRONMENT]: environmentFile } },
            },
            environments: { [ENVIRONMENT]: mapping },
            secrets,
            adHoc,
            allowPlainLocal: [api.port, prod.port, auth.port],
            ...(Array.isArray(extra.reads) ? { reads: extra.reads } : {}),
        };
    };

    const configure = (value?: Record<string, unknown>): void => {
        jig.setSection("api", value ?? section());
        jig.secrets.set(SECRET_REFERENCE, SECRET);
        jig.secrets.set(USER_REFERENCE, USER);
        jig.secrets.set(PASSWORD_REFERENCE, PASSWORD);
        jig.secrets.set(CLIENT_SECRET_REFERENCE, CLIENT_SECRET);
    };
    configure();
    let counter = 0;

    /** The input of an ad-hoc call to the test API, from the shorter form most tests use. */
    const adHoc = (given: Record<string, unknown>): Record<string, unknown> => {
        const { path: target, origin, ...rest } = given;
        return {
            action: "call",
            environment: ENVIRONMENT,
            collection: COLLECTION,
            url: `${typeof origin === "string" ? origin : api.origin}${String(target)}`,
            ...rest,
        };
    };

    const BLOCKED = /^Blocked by Jig: (?:api cannot run with this input: )?/;

    function resultOf(id: string, result: ExecuteResult, extra: Partial<CallResult>): CallResult {
        if (result.facts !== undefined) jig.facts.set(id, [result.facts]);
        const facts = result.facts === undefined ? {} : { facts: result.facts };
        if (!result.isError) return { id, text: result.text, ...extra, details: result.data ?? {}, ...facts, result };
        if (result.outcome === "blocked" && result.errorKind !== "refused") {
            return { id, text: "", blocked: result.text.replace(BLOCKED, ""), ...extra, result };
        }
        return { id, text: "", error: new Error(result.text), ...extra, ...facts, result };
    }

    /** Runs the tool itself, as a host whose rules let the call through does, with `seen` as the approved preview. */
    async function direct(
        id: string,
        input: Record<string, unknown>,
        callOptions: CallOptions,
        extra: Partial<CallResult>,
        seen?: Preview,
    ): Promise<CallResult> {
        await callOptions.between?.(input);
        try {
            const result = await harness.tool.execute(input, {
                callId: id,
                cwd: jig.root,
                signal: callOptions.signal ?? new AbortController().signal,
                jig: jig.runtime.api,
                ...(seen === undefined ? {} : { seen }),
            });
            if (result.facts !== undefined) jig.facts.set(id, [result.facts]);
            if (result.isError === true) return { id, text: "", error: new Error(result.text), ...extra };
            const facts = result.facts === undefined ? {} : { facts: result.facts };
            return { id, text: result.text, ...extra, details: result.data ?? {}, ...facts };
        } catch (error) {
            return { id, text: "", error: error as Error, ...extra };
        }
    }

    const harness: Harness = {
        api,
        prod,
        auth,
        issued,
        jig,
        clock,
        get dir() {
            return dir;
        },
        get runtime() {
            return jig.runtime;
        },
        get tool() {
            const tool = jig.runtime.tools.get("api");
            if (tool === undefined) throw new Error("the connector did not declare its tool");
            return tool;
        },
        get declaration() {
            return harness.tool;
        },
        section,
        oauth,
        configure,
        options: apiOptions,
        get ports() {
            return [api.port, prod.port, auth.port];
        },
        get hosts() {
            return [api.origin, prod.origin, auth.origin].map((origin) => new URL(origin).host);
        },
        env: (environment, extra = {}) => ({ environment, hosts: harness.hosts, ...extra }),
        load() {
            jig.load();
        },
        async command(line) {
            const [name, word, wanted, ...rest] = line
                .replace(/^\//, "")
                .split(/\s+/)
                .filter((part) => part !== "");
            if (name !== "api" || word !== "refresh" || rest.length > 0) throw new Error(`not a refresh: ${line}`);
            const result = await harness.call({
                action: "refresh",
                ...(wanted === undefined ? {} : { collection: wanted }),
            });
            const text = result.blocked ?? result.error?.message ?? result.text;
            const failed = result.blocked !== undefined || result.error !== undefined;
            return [{ text, level: failed ? "warning" : "info" }];
        },
        input: (given) => (given.action === undefined ? adHoc(given) : given),
        reset() {
            api.reset();
            prod.reset();
            auth.reset();
            issued.length = 0;
            issueTokens();
            jig.reset();
            fs.rmSync(dir, { recursive: true, force: true });
            dir = fs.mkdtempSync(path.join(os.tmpdir(), "jig-api-test-"));
            clock.now = 1_700_000_000_000;
            configure();
            jig.load();
        },
        async call(given, callOptions = {}) {
            const input = harness.input(given);
            const id = `call-${++counter}`;
            let cls: CallClass | undefined;
            try {
                cls = harness.tool.classify(input);
            } catch {
                cls = undefined;
            }
            const shown = cls === undefined ? {} : { cls };
            if (callOptions.ask === false && cls !== undefined) return direct(id, input, callOptions, shown);
            const runtime = jig.runtime;
            const request = {
                callId: id,
                tool: "api",
                input,
                cwd: jig.root,
                ...(callOptions.signal ? { signal: callOptions.signal } : {}),
            };
            const assessed = await runtime.assess(request);
            if (assessed.decision === "invalid") {
                return { id, text: "", blocked: assessed.message.replace(BLOCKED, ""), ...shown };
            }
            if (assessed.decision === "allow" && callOptions.ask === true) {
                // Shown although the rules would not ask: the person approves what the tool's own preview says.
                let preview: Preview;
                try {
                    preview = (await harness.tool.preview?.(
                        input,
                        callOptions.signal ?? new AbortController().signal,
                    )) ?? { summary: "" };
                } catch (error) {
                    return { id, text: "", blocked: (error as Error).message, ...shown };
                }
                jig.approved.set(id, preview);
                return direct(id, input, callOptions, { ...shown, preview }, preview);
            }
            if (assessed.decision !== "ask") {
                await callOptions.between?.(input);
                return resultOf(id, await runtime.executeCall(request), shown);
            }
            const preview = assessed.preview;
            jig.approved.set(id, preview);
            await callOptions.between?.(input);
            const result = await runtime.executeCall({
                ...request,
                answered: {
                    question: assessed.question,
                    preview,
                    decision: "allow",
                    kind: assessed.request.kind,
                    waitedMs: 0,
                },
            });
            return resultOf(id, result, { ...shown, preview });
        },
        close: async () => {
            await jig.remove();
            fs.rmSync(dir, { recursive: true, force: true });
            await Promise.all([api.close(), prod.close(), auth.close()]);
        },
    };
    jig.load();
    return harness;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The tag of the markers around everything a result quotes, in every test. */
export const TEST_TAG = "testmark";

const MARKER_LINE = new RegExp(
    `^(?:--- (?:begin|end) untrusted .* ${TEST_TAG} ---|.*between the two markers tagged ${TEST_TAG}.*)$`,
);

/** A result's text without the warning and the markers around what it quotes: what v1 showed. framing.test.ts checks them. */
export function unframed(text: string): string {
    return text
        .split("\n")
        .filter((line) => !MARKER_LINE.test(line))
        .join("\n");
}

/** The text of a call that must have worked, without its markers; a failure or a block fails the test with the message. */
export function ok(result: CallResult): string {
    if (result.blocked !== undefined)
        throw new Error(`expected the call to work, but it was blocked: ${result.blocked}`);
    if (result.error !== undefined)
        throw new Error(`expected the call to work, but it failed: ${result.error.message}`);
    return unframed(result.text);
}
