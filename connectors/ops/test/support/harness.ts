// Everything a tool test needs: the fake Jig API, the fake kubectl, helm and gh, and the connector registered with that
// API the way a runtime registers it. `call` then runs a tool call the way Jig runs one: classify it, block it when the
// tool says the input is invalid, decide by the default rules table, build the preview and hand it to the call as the
// approved one when the call would ask, and only then execute.
import type { CallClass, CallContext, ConnectorModule, EngineTool, Preview } from "@clawdbuilder/jig-protocol";
import { createOpsConnector } from "../../src/index.ts";
import type { OpsOptions } from "../../src/index.ts";
import { fakeClock } from "./clock.ts";
import type { FakeClock } from "./clock.ts";
import { installFakeGh } from "./fake-gh.ts";
import type { FakeGh } from "./fake-gh.ts";
import { installFakeJig } from "./fake-jig.ts";
import type { FakeJig } from "./fake-jig.ts";
import { installFakePrograms } from "./fake-programs.ts";
import type { FakePrograms } from "./fake-programs.ts";
import { section } from "./section.ts";
import type { Raw } from "./section.ts";

export interface CallOptions {
    signal?: AbortSignal;
    /** The progress notes of the call are collected here. */
    updates?: string[];
    /** Do not ask, as if a rule allowed the call: the tool is given no approved preview. */
    allowed?: boolean;
    /** Runs after the user approved the preview and before the tool executes: the place to change the world. */
    between?: () => void | Promise<void>;
    /** The working folder of the call. Default: the test's own folder. */
    cwd?: string;
}

export interface CallResult {
    /** The tool call id. */
    id: string;
    /** The text the model gets. Empty when the call failed or was blocked. */
    text: string;
    /** The error the tool threw, which the agent turns into a failed result. */
    error?: Error;
    /** Set when Jig would have blocked the call without running the tool, and what the model reads then. */
    blocked?: string;
    cls?: CallClass;
    /** The preview the user was shown, when the call asked. */
    preview?: Preview;
    details?: unknown;
}

export interface ToolHarness {
    tool: EngineTool;
    /** The same object as `tool`: in Jig a tool is its own declaration. */
    declaration: EngineTool;
    call(input: Record<string, unknown>, options?: CallOptions): Promise<CallResult>;
}

export interface Harness {
    cluster: FakePrograms;
    /** The fake `gh` the GitHub Actions adapter starts. */
    gh: FakeGh;
    jig: FakeJig;
    clock: FakeClock;
    connector: ConnectorModule;
    /** The environment variables the connector reads (`KUBECONFIG`, `ops.passEnv`). Change it in a test; empty by default. */
    env: Record<string, string>;
    /** The context of a call made without the harness, as when the tool is run without Jig's check. */
    context(options?: { signal?: AbortSignal; cwd?: string }): CallContext;
    runtime: ToolHarness;
    deploy: ToolHarness;
    ci: ToolHarness;
    /** Sets the `ops` section as jig.json holds it. */
    configure(raw?: Raw): void;
    close(): void;
}

/** What Jig's default rules table does with a call: a read is allowed, a write to a test environment asks, a write to
 *  this machine is allowed, and a write to production is denied by the floor. */
function decide(cls: CallClass, kind: string): "allow" | "ask" | "deny" {
    if (cls.atLeast === "deny") return "deny";
    if (cls.effect === "read" || kind === "local") return cls.atLeast === "ask" ? "ask" : "allow";
    return kind === "production" ? "deny" : "ask";
}

/** What health checks use unless a test gives another: a test never reaches the network. */
const NO_NETWORK = async (): Promise<Response> => {
    throw new Error("a test tried to use the network: give the harness a fetch");
};

/** The connector's options, and the network of the fake Jig API: what its `http.request` reaches. */
export interface HarnessOptions extends OpsOptions {
    fetch?: typeof fetch;
}

export function setupHarness(given: HarnessOptions = {}): Harness {
    const { fetch: network, ...options } = given;
    const jig = installFakeJig();
    const cluster = installFakePrograms();
    const gh = installFakeGh();
    jig.useProgramsIn([cluster.bin, gh.bin], cluster.env);
    const clock = fakeClock();

    // The network of a request is the fake Jig's.
    jig.setFetch(network ?? NO_NETWORK);
    const env: Record<string, string> = {};
    const connector = createOpsConnector({ now: clock.now, sleep: clock.deps.sleep, env, ...options });
    for (const spec of connector.sections ?? []) {
        jig.api.config.registerSection(spec.name, spec.validate, {
            ...(spec.replace ? { replace: spec.replace } : {}),
        });
    }
    connector.register?.(jig.api);

    const configure = (raw: Raw = section()): void => jig.setSection("ops", raw);
    configure();
    let counter = 0;

    function harnessOf(name: string): ToolHarness {
        const tool = connector.tools.find((candidate) => candidate.tool === name);
        if (tool === undefined) throw new Error(`the connector has no ${name} tool`);
        return {
            tool,
            declaration: tool,
            async call(given, callOptions = {}) {
                const id = `call-${++counter}`;
                const blockedBy = (error: unknown): CallResult => {
                    // What Jig does when a tool says its input is invalid: it blocks, and nobody is asked.
                    const reason = error instanceof Error ? error.message : String(error);
                    if (error instanceof TypeError)
                        return {
                            id,
                            text: "",
                            blocked: `Blocked by jig-core: ${name} cannot run with this input: ${reason}`,
                        };
                    return { id, text: "", blocked: `jig-core could not decide: ${reason}` };
                };
                // Jig hands the tool a copy of the input it classified.
                const input = structuredClone(given);
                const cwd = callOptions.cwd ?? process.cwd();

                let cls: CallClass | undefined;
                try {
                    cls = tool.classify(input, cwd);
                } catch (error) {
                    return blockedBy(error);
                }
                // A tool that does not classify a call leaves it unknown, and an unknown call asks. These tools always classify.
                if (cls === undefined) return { id, text: "", blocked: "the tool did not classify the call" };

                const decision = decide(cls, jig.api.environments.kindOf(cls.environment));
                if (decision === "deny")
                    return { id, text: "", cls, blocked: "Denied by the floor: a write to production" };

                let preview: Preview | undefined;
                let seen: Preview | undefined;
                if (decision === "ask" && callOptions.allowed !== true) {
                    try {
                        preview =
                            tool.preview === undefined
                                ? { summary: `${name} ${cls.action ?? ""}` }
                                : await tool.preview(input, callOptions.signal ?? new AbortController().signal, cwd);
                        seen = preview;
                        jig.approve(id, preview);
                    } catch (error) {
                        if (error instanceof TypeError) return blockedBy(error);
                        // "Preview unavailable": the user is still asked, and nothing is recorded as approved.
                    }
                }
                await callOptions.between?.();

                try {
                    const result = await tool.execute(input, {
                        callId: id,
                        cwd,
                        signal: callOptions.signal ?? new AbortController().signal,
                        ...(seen === undefined ? {} : { seen }),
                        progress: (text) => void callOptions.updates?.push(text),
                        jig: jig.api,
                    });
                    if (result.facts !== undefined) jig.api.addFacts(id, result.facts);
                    return { id, text: result.text, cls, preview, details: result.data };
                } catch (error) {
                    return { id, text: "", error: error as Error, cls, preview };
                }
            },
        };
    }

    return {
        cluster,
        gh,
        jig,
        clock,
        connector,
        env,
        context: (given = {}) => ({
            callId: "direct",
            cwd: given.cwd ?? process.cwd(),
            signal: given.signal ?? new AbortController().signal,
            jig: jig.api,
        }),
        runtime: harnessOf("runtime"),
        deploy: harnessOf("deploy"),
        ci: harnessOf("ci"),
        configure,
        close() {
            void connector.close?.();
            cluster.remove();
            gh.remove();
        },
    };
}

/** The text of a call that must have worked; a failure or a block fails the test with the message. */
export function ok(result: CallResult): string {
    if (result.blocked !== undefined)
        throw new Error(`expected the call to work, but it was blocked: ${result.blocked}`);
    if (result.error !== undefined)
        throw new Error(`expected the call to work, but it failed: ${result.error.message}`);
    return result.text;
}

/**
 * Whether a signal a program was started with follows the call's: not stopped yet, and stopped once the call is. The
 * connector links each call's signal to its own close(), so the program gets a signal of its own that follows both.
 */
export function follows(signal: AbortSignal | undefined, controller: AbortController): boolean {
    if (signal === undefined || signal.aborted) return false;
    controller.abort();
    return signal.aborted;
}
