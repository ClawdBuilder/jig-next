// Everything a tool test needs: a real Jig runtime (fake-jig.ts), a fake database behind the driver seam, and the connector
// in that runtime. `call` runs a tool call the way a host that asks between two calls does: the runtime assesses it, the
// person says yes to the preview it shows, and the call runs with that answer. Nothing is decided here: what is denied,
// asked or blocked is the runtime's own judgment.
import type { CallClass, EngineTool, Facts, Preview } from "@clawdbuilder/jig-protocol";
import type { ExecuteResult, Runtime } from "@clawdbuilder/jig-runtime";
import type { ConnectTarget } from "../src/backend.ts";
import { createMongoConnector } from "../src/index.ts";
import type { MongoOptions } from "../src/index.ts";
import type { SessionDeps } from "../src/session.ts";
import { fakeBackend } from "./fake-backend.ts";
import { TEST_TAG } from "./frame.ts";
import type { FakeBackend } from "./fake-backend.ts";
import { installFakeJig } from "./fake-jig.ts";
import type { FakeJig } from "./fake-jig.ts";
import { defaultSection, PRODUCTION_PASSWORD, STAGING_PASSWORD } from "./section.ts";

export { defaultSection, PRODUCTION_PASSWORD, STAGING_PASSWORD };

export interface CallOptions {
    /** False runs the tool without asking anyone and without a preview, as when a rule lets a write through. */
    ask?: boolean;
    /** Runs after the preview was shown and before the tool runs: what changes while the person reads. */
    between?: () => void | Promise<void>;
    signal?: AbortSignal;
}

export interface CallResult {
    id: string;
    /** The text the model gets. Empty when the call failed or was blocked. */
    text: string;
    error?: Error;
    /** Set when Jig blocked the call without running the tool, and why. */
    blocked?: string;
    cls?: CallClass;
    preview?: Preview;
    details?: Record<string, unknown>;
    facts?: Facts;
    /** The runtime's whole answer, when the call went through it. */
    result?: ExecuteResult;
}

export interface Harness {
    jig: FakeJig;
    backend: FakeBackend;
    /** What the connector asked the driver seam to connect to, in order. */
    connects: ConnectTarget[];
    readonly runtime: Runtime;
    readonly tool: EngineTool;
    /** The tool as Jig's policy sees it: the same object. */
    readonly declaration: EngineTool;
    /** Sets the `mongo` section as jig.json holds it, and the secrets the references name. */
    configure(section?: Record<string, unknown>): void;
    /** A new runtime and a new connector, as at a restart, with these options. */
    load(options?: MongoOptions): void;
    reset(): void;
    call(input: Record<string, unknown>, options?: CallOptions): Promise<CallResult>;
    /** Stops the runtime: the connector closes its connections. */
    close(): Promise<void>;
}

/** The start Jig puts on a refusal made before the tool ran. */
const BLOCKED = /^Blocked by Jig: (?:mongo cannot run with this input: )?/;

function resultOf(id: string, result: ExecuteResult, extra: Partial<CallResult>): CallResult {
    const facts = result.facts === undefined ? {} : { facts: result.facts };
    if (!result.isError) {
        const details = (result.data ?? {}) as Record<string, unknown>;
        return { id, text: result.text, ...extra, details, ...facts, result };
    }
    if (result.outcome === "blocked" && result.errorKind !== "refused") {
        return { id, text: "", blocked: result.text.replace(BLOCKED, ""), ...extra, result };
    }
    return { id, text: "", error: new Error(result.text), ...extra, ...facts, result };
}

export function setupHarness(options: MongoOptions = {}): Harness {
    const backend = fakeBackend();
    const connects: ConnectTarget[] = [];
    let loadOptions = options;
    const connect = async (target: ConnectTarget) => {
        connects.push(target);
        return backend;
    };
    const jig = installFakeJig(() => [createMongoConnector({ connect, tag: () => TEST_TAG, ...loadOptions })]);
    let counter = 0;

    async function direct(id: string, input: Record<string, unknown>, callOptions: CallOptions, cls?: CallClass) {
        await callOptions.between?.();
        const runtime = jig.runtime;
        try {
            const result = await harness.tool.execute(input, {
                callId: id,
                cwd: jig.root,
                signal: callOptions.signal ?? new AbortController().signal,
                jig: runtime.api,
            });
            if (result.facts !== undefined) jig.facts.set(id, [result.facts]);
            if (result.isError === true) return { id, text: "", error: new Error(result.text), cls };
            const details = (result.data ?? {}) as Record<string, unknown>;
            return {
                id,
                text: result.text,
                cls,
                details,
                ...(result.facts === undefined ? {} : { facts: result.facts }),
            };
        } catch (error) {
            return { id, text: "", error: error as Error, cls };
        }
    }

    const harness: Harness = {
        jig,
        backend,
        connects,
        get runtime() {
            return jig.runtime;
        },
        get declaration() {
            return harness.tool;
        },
        get tool() {
            const tool = jig.runtime.tools.get("mongo");
            if (tool === undefined) throw new Error("the connector did not declare its tool");
            return tool;
        },
        configure(section = defaultSection()) {
            jig.setSection("mongo", section);
            jig.secrets.set(STAGING_PASSWORD.reference, STAGING_PASSWORD.value);
            jig.secrets.set(PRODUCTION_PASSWORD.reference, PRODUCTION_PASSWORD.value);
        },
        load(given = options) {
            loadOptions = given;
            jig.load();
        },
        reset() {
            backend.reset();
            jig.reset();
            connects.length = 0;
            harness.configure();
            harness.load();
        },
        async call(input, callOptions = {}) {
            const id = `call-${++counter}`;
            const runtime = jig.runtime;
            let cls: CallClass | undefined;
            try {
                cls = harness.tool.classify(input);
            } catch {
                cls = undefined;
            }
            const shown = cls === undefined ? {} : { cls };
            if (callOptions.ask === false) return direct(id, input, callOptions, cls);
            const request = {
                callId: id,
                tool: "mongo",
                input,
                cwd: jig.root,
                ...(callOptions.signal ? { signal: callOptions.signal } : {}),
            };
            const assessed = await runtime.assess(request);
            if (assessed.decision === "invalid") return { id, text: "", blocked: assessed.message, ...shown };
            if (assessed.decision !== "ask") {
                await callOptions.between?.();
                const result = await runtime.executeCall(request);
                if (result.facts !== undefined) jig.facts.set(id, [result.facts]);
                return resultOf(id, result, shown);
            }
            const preview = assessed.preview;
            await callOptions.between?.();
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
            if (result.facts !== undefined) jig.facts.set(id, [result.facts]);
            return resultOf(id, result, { ...shown, preview });
        },
        close: () => jig.remove(),
    };
    harness.configure();
    harness.load();
    return harness;
}

/** The text of a call that must have worked; a failure or a block fails the test with the message. */
export function ok(result: CallResult): string {
    if (result.blocked !== undefined)
        throw new Error(`expected the call to work, but it was blocked: ${result.blocked}`);
    if (result.error !== undefined)
        throw new Error(`expected the call to work, but it failed: ${result.error.message}`);
    return result.text;
}

export type { SessionDeps };
