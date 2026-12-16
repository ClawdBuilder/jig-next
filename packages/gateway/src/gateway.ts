// One gateway: a runtime of its own with the connectors and upstreams the settings name. Whatever does not start is left
// out with a note for `jig status`; the rest goes on.
import { describeProblem } from "@clawdbuilder/jig-policy";
import type { ConnectorModule, SandboxProvider } from "@clawdbuilder/jig-protocol";
import { createRuntime, errorMessage, oneLine } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import type { JsonSchemaType } from "@modelcontextprotocol/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApprovalStates, DEFAULT_APPROVAL_TTL_MS } from "./approval-state.ts";
import { openBrowserUrl } from "./browser.ts";
import { createCalls } from "./calls.ts";
import type { CallOrigin, GatewayCallResult } from "./calls.ts";
import { CONNECTORS_SECTION, loadConnectorModule, validateConnectorsSection } from "./connectors.ts";
import { jigTool } from "./jig-tool.ts";
import type { StatusSource } from "./jig-tool.ts";
import { describeTool } from "./tool-list.ts";
import type { ToolListEntry } from "./tool-list.ts";
import { parseUpstreamsSection, UPSTREAMS_SECTION, validateUpstreamsSection } from "./upstream-config.ts";
import { openUpstream } from "./upstream.ts";
import type { ConnectUpstream } from "./upstream.ts";
import { createWorkbench } from "./workbench.ts";

export const GATEWAY_VERSION: string = (
    JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

const INSTRUCTIONS = [
    "These tools go through Jig, which judges every call.",
    "A call that needs approval asks the person while the call waits, through a form from your client or, when the person",
    "has the Jig workbench open, there; production writes are always denied. A refusal says why: do not retry a call the",
    "person declined, and do not work around a refusal.",
    'The jig tool with action "status" shows recent refusals, configuration problems and what did not start.',
].join(" ");

export interface GatewayOptions {
    /** The agent's working folder. */
    cwd: string;
    /** The folder of `jig.json`. Default: as `resolveConfigFile` finds it. */
    configDir?: string;
    fallbackConfigDirs?: readonly string[];
    /** Records, spill files, the daily mask key and upstream pins. */
    stateDir?: string;
    env?: NodeJS.ProcessEnv;
    home?: string;
    /** The connectors built into this gateway. */
    connectors?: readonly ConnectorModule[];
    /** Default: the client's name, for each call. */
    agentName?: string;
    sessionId?: string;
    now?: () => Date;
    /** Actions this gateway refuses and leaves out of the list, by tool name. */
    notOffered?: Readonly<Record<string, readonly string[]>>;
    /** Opens a preview page. Default: the platform's opener. */
    openBrowser?: (url: string) => Promise<boolean>;
    /** Connects to an upstream. Default: starts it and talks over stdio. */
    connectClient?: ConnectUpstream;
    /** How long a question may stay unanswered. Default: 10 minutes. */
    approvalTtlMs?: number;
    /** How long a preview page lives. Default: 5 minutes. */
    lookTtlMs?: number;
    /**
     * Whether "Look in browser" serves a page whose buttons answer the question. Default true. False for an agent whose
     * shell no OS sandbox keeps off loopback, where a command could press them: the page only shows the preview, and the
     * form asks again without that choice.
     */
    lookApproval?: boolean;
    /**
     * Whether a question may be asked in the workbench (`jig ui`) while one is open and a passkey is trusted. Default
     * true. The workbench answers only with a passkey this gateway verifies itself, so no OS sandbox is needed for it; a
     * host that wants every question on the client's form turns it off.
     */
    workbenchApproval?: boolean;
    /** The OS sandbox around the agent's shell and sandboxed test runs, when there is one. */
    sandbox?: SandboxProvider;
    /** Stops resources the caller owns (such as a sandbox proxy) when the gateway stops. */
    onStop?: () => Promise<void>;
    /** Extra status notes to record at start (such as why a sandbox or connector is inactive). */
    startupNotes?: readonly string[];
}

export interface Gateway {
    readonly version: string;
    readonly runtime: Runtime;
    /** The tools to list. */
    readonly entries: readonly ToolListEntry[];
    readonly instructions: string;
    /** What did not start, and what the person should know about what did. */
    readonly notes: readonly string[];
    call(name: string, args: unknown, origin: CallOrigin): Promise<GatewayCallResult>;
    /** Ends waiting calls, closes the preview server and every upstream. Safe to call twice. */
    stop(): Promise<void>;
}

interface Assembly {
    options: GatewayOptions;
    runtime: Runtime;
    entries: Map<string, ToolListEntry>;
    sections: Set<string>;
    notes: string[];
    closers: Array<() => Promise<void>>;
    note(text: string): void;
}

/** Registers a connector and lists its tools. False when the runtime did not take it. */
function register(assembly: Assembly, connector: ConnectorModule): boolean {
    const { runtime, entries, note } = assembly;
    try {
        runtime.registerConnector(connector);
    } catch (error) {
        note(`connector ${connector.name} did not start: ${errorMessage(error)}`);
        return false;
    }
    for (const section of connector.sections ?? []) assembly.sections.add(section.name);
    for (const tool of connector.tools) {
        try {
            const hidden = assembly.options.notOffered?.[tool.tool];
            const entry = describeTool(tool, connector.name, hidden);
            // The server compiles every listed schema for each connection: one it cannot compile would fail them all.
            fromJsonSchema(entry.inputSchema as JsonSchemaType);
            entries.set(tool.tool, entry);
        } catch (error) {
            note(`connector ${connector.name}: the tool ${tool.tool} is not listed: ${errorMessage(error)}`);
        }
    }
    return true;
}

/** Says at start that a section of the gateway's own is left out, and why. */
function noteSection({ runtime, note }: Assembly, name: string): void {
    for (const problem of runtime.api.config.problems(name)) note(`${name} is left out: ${problem}`);
}

async function loadExternal(assembly: Assembly): Promise<void> {
    noteSection(assembly, CONNECTORS_SECTION);
    const section = assembly.runtime.api.config.section(CONNECTORS_SECTION) as Record<string, string> | undefined;
    for (const specifier of Object.values(section ?? {})) {
        const loaded = await loadConnectorModule(specifier, assembly.runtime.configFile.dir);
        if ("error" in loaded) assembly.note(loaded.error);
        else register(assembly, loaded.connector);
    }
}

async function startUpstreams(assembly: Assembly): Promise<void> {
    const { runtime, options, note } = assembly;
    noteSection(assembly, UPSTREAMS_SECTION);
    const servers = parseUpstreamsSection(runtime.api.config.section(UPSTREAMS_SECTION));
    for (const [name, config] of Object.entries(servers)) {
        const opened = await openUpstream({
            name,
            config,
            runtime,
            version: GATEWAY_VERSION,
            env: options.env ?? process.env,
            configDir: runtime.configFile.dir,
            agentFolder: resolve(options.cwd),
            taken: new Set(runtime.tools.keys()),
            connectClient: options.connectClient,
        });
        if (!opened.ok) {
            note(opened.reason);
            continue;
        }
        for (const line of opened.notes) note(line);
        if (register(assembly, opened.connector)) assembly.closers.push(opened.close);
        else await opened.close().catch(() => undefined);
    }
}

/** One line for each section that is set up or has a problem. */
function settingsLines({ runtime, sections }: Assembly): string[] {
    const { config } = runtime.api;
    return [...sections].flatMap((name) => {
        const value = config.section(name);
        const problems = config.problems(name);
        if (problems.length > 0) return problems.map((problem) => `${name} has a problem: ${problem}`);
        return value === undefined ? [] : [`${name}: set up`];
    });
}

function runtimeFor(options: GatewayOptions, now: () => Date): Runtime {
    const { cwd, configDir, fallbackConfigDirs, stateDir, env, home, agentName, sessionId, sandbox } = options;
    const given = { configDir, fallbackConfigDirs, stateDir, env, home, agentName, sessionId, sandbox };
    const set = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
    return createRuntime({ ...set, cwd, now });
}

export async function createGateway(options: GatewayOptions): Promise<Gateway> {
    const now = options.now ?? (() => new Date());
    const runtime = runtimeFor(options, now);
    const notes: string[] = [];
    const assembly: Assembly = {
        options,
        runtime,
        entries: new Map(),
        sections: new Set([UPSTREAMS_SECTION, CONNECTORS_SECTION]),
        notes,
        closers: options.onStop === undefined ? [] : [options.onStop],
        note: (text) => notes.push(oneLine(runtime.redactor.text(text), 500)),
    };
    for (const line of options.startupNotes ?? []) assembly.note(line);
    const stopping = new AbortController();
    const approvals = createApprovalStates({
        now: () => now().getTime(),
        ...(options.approvalTtlMs === undefined ? {} : { ttlMs: options.approvalTtlMs }),
    });
    const workbench =
        options.workbenchApproval === false
            ? undefined
            : createWorkbench({
                  stateDir: runtime.stateDir,
                  ttlMs: options.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS,
                  now: () => now().getTime(),
                  redact: (text) => runtime.redactor.text(text),
              });
    const calls = createCalls({
        runtime,
        entries: assembly.entries,
        approvals,
        cwd: resolve(options.cwd),
        agentName: options.agentName,
        now,
        stopping: stopping.signal,
        openBrowser:
            options.openBrowser ??
            ((url) => openBrowserUrl(url, { env: options.env ?? process.env, agentFolders: [resolve(options.cwd)] })),
        ttlMs: options.lookTtlMs,
        lookApproval: options.lookApproval !== false,
        workbench,
    });
    const status: StatusSource = {
        version: GATEWAY_VERSION,
        configFile: () => runtime.configFile,
        configProblems: () => runtime.config.problems.map(describeProblem),
        settings: () => settingsLines(assembly),
        notes: () => notes,
        tools: () => [...assembly.entries.keys()],
        outcomes: () => calls.outcomes,
    };

    let stopped: Promise<void> | undefined;
    const stop = (): Promise<void> => {
        stopped ??= (async () => {
            stopping.abort();
            workbench?.settleAll();
            const reason = "the gateway stopped before the question was answered";
            await calls.unanswered(approvals.drain(), "dismissed", reason);
            await runtime.stop();
            await Promise.allSettled(assembly.closers.map((close) => close()));
        })();
        return stopped;
    };

    try {
        runtime.api.config.registerSection(UPSTREAMS_SECTION, validateUpstreamsSection);
        runtime.api.config.registerSection(CONNECTORS_SECTION, validateConnectorsSection);
        register(assembly, { name: "jig", version: GATEWAY_VERSION, tools: [jigTool(status)] });
        for (const connector of options.connectors ?? []) register(assembly, connector);
        await loadExternal(assembly);
        for (const problem of runtime.watchProblems()) assembly.note(problem);
        await startUpstreams(assembly);
    } catch (error) {
        await stop();
        throw error;
    }

    return {
        version: GATEWAY_VERSION,
        runtime,
        get entries() {
            return [...assembly.entries.values()];
        },
        instructions: INSTRUCTIONS,
        notes,
        call: calls.call,
        stop,
    };
}
