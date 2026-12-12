// The tool contract of the engine: what a tool is, what it is handed when it runs and what it gives back, and a connector that brings
// tools. A tool written to this contract names no agent, so jig-core's engine and an agent's own wrapper can both run it.
import type { JigApi } from "./api.ts";
import type { OnboardingMethod, OnboardingSetup } from "./onboarding.ts";
import type { Facts, Preview, ToolDeclaration } from "./policy.ts";

/** A JSON Schema object, as the tool's parameters. A TypeBox schema is one. */
export type JsonSchema = Record<string, unknown>;

/** What a tool is handed when it runs. */
export interface CallContext {
    /** The agent's id for this call. */
    callId: string;
    /** The working folder of this call, from the host. */
    cwd: string;
    /** Cancelled when the agent cancels the call. */
    signal: AbortSignal;
    /** The preview the question showed, when the call asked. A tool compares it with what it would do now. */
    seen?: Preview;
    /** Says a line while the call runs, where the agent shows one. Missing where it does not. */
    progress?(text: string): void;
    /** Secrets, http, masking and the rest, as a tool reaches them today. */
    jig: JigApi;
}

/** What a tool gives back. An error is a result with `isError`, or a thrown error; a refusal by the tool's own rules is a `RefusedError`. */
export interface ToolResult {
    /** What the model reads. */
    text: string;
    /** The same result as structured data, when the tool has it. It is cleaned like the text and never read to understand the text. */
    data?: unknown;
    isError?: boolean;
    /** Named numbers, flags or short codes for this call's record: what a tool in Pi adds with `jig().addFacts`. */
    facts?: Facts;
}

/**
 * A tool and its declaration in one object: it is what `declareTool` takes (`classify`, `preview` and the rest of `ToolDeclaration`), and
 * it says how the tool is shown and run. `label`, `description`, `input` and `execute` are all the model and the host need.
 */
export interface EngineTool extends ToolDeclaration {
    /** The short name a person sees. */
    label: string;
    /** What the model reads. It has to be true in every agent. */
    description: string;
    /** Pi only: the line in Pi's list of tools. */
    promptSnippet?: string;
    /** Pi only: rules of use that hold in Pi. */
    promptGuidelines?: string[];
    /** The parameters. */
    input: JsonSchema;
    /** Runs alone and in order: Pi's `executionMode: "sequential"`. */
    sequential?: boolean;
    /** Works on the folder you are in: where there is no such folder, its form has a `dir` parameter that becomes `call.cwd`. */
    usesFolder?: boolean;
    execute(input: Record<string, unknown>, call: CallContext): Promise<ToolResult>;
}

/**
 * Whether an error is a tool refusing by its own rules: the kit's `RefusedError`. It is told by its name, because a plugin that was
 * loaded on its own has its own copy of the class, and `instanceof` would not see it.
 */
export function isRefusal(error: unknown): boolean {
    return error instanceof Error && error.name === "RefusedError";
}

/** What `config.registerSection` takes, as data: a connector's own section of `jig.json`. */
export interface ConnectorSectionSpec {
    /** The section's key in `jig.json`. */
    readonly name: string;
    /** Error messages that name the key; none when the section is valid. */
    validate(raw: unknown): readonly string[];
    /** The next four are the options of the same name of `registerSection`: how a person's section lies over a company's. */
    readonly replace?: readonly string[];
    readonly oneOf?: readonly (readonly string[])[];
    readonly union?: readonly string[];
    readonly first?: readonly string[];
    /** The section's sign-in methods. */
    readonly methods?: readonly OnboardingMethod[];
    /** What the section needs from a person, in the connector's words. */
    readonly setup?: OnboardingSetup;
}

/** What a probe is asked to test. A connector reads the parts it needs and ignores the rest. */
export interface ConnectorProbeTarget {
    /** The Jig environment of one connection (a Mongo connection, a log environment). */
    environment?: string;
    /** One of the several connections an environment has, when it has several. */
    cluster?: string;
}

/** What a probe found. `summary` is one line a person reads on the page; `detail` may add more. The runtime cleans both
 *  (redacts, masks where the environment masks, cuts) before anyone sees them, so a probe still holds no secret. */
export interface ConnectorProbeResult {
    ok: boolean;
    summary: string;
    detail?: string;
}

/**
 * How a connector tests a saved connection: one small read that shows the connection works, which a person asks for in
 * the workbench ("Test connection"). The runtime judges it like a read tool call in `environment()`, then runs it with a
 * timeout, cleans what it says and writes one record line for it. It must only read, and must close what it opens.
 */
export interface ConnectorProbe {
    /** The tool name the probe is judged and recorded as (the connector's tool, such as "jira"). */
    readonly tool: string;
    /** The Jig environment the probe reads in, so that policy judges it like a read there. Throws a plain Error when the
     *  target names nothing that is configured. */
    environment(target: ConnectorProbeTarget, api: JigApi): string;
    run(target: ConnectorProbeTarget, api: JigApi, signal: AbortSignal): Promise<ConnectorProbeResult>;
}

/** A connector as data: the tools, sections, skills and skill overlays it brings, for a host of any agent to register. */
export interface ConnectorModule {
    readonly name: string;
    readonly version: string;
    readonly tools: readonly EngineTool[];
    readonly sections?: readonly ConnectorSectionSpec[];
    /** The folder that holds the connector's skills. */
    readonly skillsDir?: string;
    /** The folder that holds the connector's skill overlays. */
    readonly overlaysDir?: string;
    /** How a saved connection of this connector is tested from the workbench. Left out: it cannot be tested. */
    readonly probe?: ConnectorProbe;
    /** For what the fields above cannot say, such as a kind of watch. */
    register?(api: JigApi): void;
    /** Ends what the connector holds open, such as database connections and the programs that route them. The runtime
     *  calls it once, from `stop()`, for a connector it registered. It should not throw, and should end within a few
     *  seconds: the runtime stops waiting for it after a grace period. */
    close?(): void | Promise<void>;
}
