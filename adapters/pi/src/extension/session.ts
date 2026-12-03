// One Pi session's Jig: a runtime made at `session_start` from the session's folder and id, with Jig's status tool and
// the built-in connectors. Everything lives on the session object; a second `session_start` stops the first one.
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { GATEWAY_VERSION, jigTool } from "@clawdbuilder/jig-gateway";
import type { GatewayOutcome, StatusSource } from "@clawdbuilder/jig-gateway";
import { describeProblem } from "@clawdbuilder/jig-policy";
import type { ConnectorModule, EngineTool } from "@clawdbuilder/jig-protocol";
import { createRuntime, errorMessage, oneLine } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import type { PiContext, PiExtensionApi, PiSourceInfo, PiToolInfo } from "./pi-types.ts";
import { canAsk, createAskApproval, createUiLock } from "./ui.ts";
import type { UiLock } from "./ui.ts";

export const PI_AGENT = "pi";
export const STATUS_KEY = "jig";
export const CONFIG_CHANGED = "jig: config changed — run /reload";
export const CONFIG_PROBLEM = "jig: config problem (read-only) — run jig doctor";
export const NO_SANDBOX =
    "no OS sandbox is active in Pi yet: file tools and shell rules are enforced, but bash can reach user-owned files";
/** Sections the gateway reads and Pi does not load yet. */
const NOT_LOADED = ["connectors", "upstreams"];
/** Calls whose results are masked, remembered from `tool_call` until `tool_result`. */
const MAX_REMEMBERED = 500;

/** What the extension was made with. */
export interface ExtensionSettings {
    env: NodeJS.ProcessEnv;
    home: string;
    /** Whether `home` was given rather than read from the environment: only then does it move the XDG folders. */
    homeGiven: boolean;
    now: () => Date;
    /** The real path of the extension's own file: a tool is Jig's only when Pi says it came from here. */
    selfSource: string;
    connectors: () => ConnectorModule[];
    openBrowser?: ((url: string) => Promise<boolean>) | undefined;
    approvalTimeoutMs?: number | undefined;
}

export interface Session {
    readonly runtime: Runtime;
    readonly ctx: PiContext;
    /** Aborted when the session ends: every question still open is dismissed. */
    readonly abort: AbortController;
    readonly lock: UiLock;
    /** Keys of what the person allowed for this session in `tool_call` questions. */
    readonly sessionAllows: Set<string>;
    /** The latest calls of Jig's own tools, oldest first, for `jig status`. */
    readonly outcomes: GatewayOutcome[];
    readonly notes: string[];
    /** Remembers that a call's result must be masked. */
    rememberMasked(toolCallId: string): void;
    /** Whether a call's result must be masked; forgets the call. */
    takeMasked(toolCallId: string): boolean;
    /** Says in the footer when a configuration file changed since the session started. */
    checkConfig(): void;
    stop(): Promise<void>;
}

const realOf = (path: string): string => {
    try {
        return realpathSync(path);
    } catch {
        return resolve(path);
    }
};

/** Whether Pi says a tool came from the file `self`. A synthetic source (`builtin:`, `<inline>`) is never a file. */
export function isFromFile(info: PiSourceInfo | undefined, self: string): boolean {
    if (info === undefined || typeof info.path !== "string" || info.path === "") return false;
    const { path, baseDir } = info;
    if (path.startsWith("builtin:") || path.startsWith("<")) return false;
    // Pi keeps the path as it was listed, which may be relative, and the folder of the file it resolved.
    const file = typeof baseDir === "string" && baseDir !== "" ? join(baseDir, basename(path)) : path;
    return isAbsolute(file) && realOf(file) === self;
}

/** Whether Pi says a tool is its own built-in one of that name. */
export const isBuiltin = (info: PiToolInfo | undefined, name: string): boolean =>
    info?.sourceInfo?.path === `builtin:${name}`;

/** The tools Pi has now, by name. */
export function toolIndex(pi: PiExtensionApi): Map<string, PiToolInfo> {
    const index = new Map<string, PiToolInfo>();
    for (const info of pi.getAllTools()) if (typeof info?.name === "string") index.set(info.name, info);
    return index;
}

/** Whether a call of this name is one of Jig's own tools: Pi says it came from Jig's file, and the runtime runs it. */
export function ownsTool(session: Session, settings: ExtensionSettings, info: PiToolInfo | undefined, name: string) {
    return session.runtime.tools.has(name) && isFromFile(info?.sourceInfo, settings.selfSource);
}

/** The `jig` tool as Pi shows it. */
export function piJigTool(source: StatusSource): EngineTool {
    const base = jigTool(source);
    return {
        ...base,
        plugin: "pi",
        description:
            "Reads the state of Jig, which judges every tool call in this Pi session. action status: the latest " +
            "decisions and refusals of Jig's own tools, configuration problems, settings and notes. It changes nothing.",
        execute: async (input, call) => {
            const result = await base.execute(input, call);
            return { ...result, text: result.text.replace(/^Jig gateway /, "Jig for Pi ") };
        },
    };
}

/** A status source with nothing in it, for the tool's schema before any session. */
export const EMPTY_STATUS: StatusSource = {
    version: GATEWAY_VERSION,
    configFile: () => ({ file: "", exists: false }),
    configProblems: () => [],
    settings: () => [],
    notes: () => [],
    tools: () => [],
    outcomes: () => [],
};

function stampOf(file: string): number {
    try {
        return statSync(file).mtimeMs;
    } catch {
        return -1;
    }
}

function settingsLines(runtime: Runtime, sections: ReadonlySet<string>): string[] {
    const { config } = runtime.api;
    return [...sections].flatMap((name) => {
        const problems = config.problems(name);
        if (problems.length > 0) return problems.map((problem) => `${name} has a problem: ${problem}`);
        return config.section(name) === undefined ? [] : [`${name}: set up`];
    });
}

export function startSession(settings: ExtensionSettings, ctx: PiContext): Session {
    const abort = new AbortController();
    const lock = createUiLock();
    let made: Runtime | undefined;
    let sessionId: string | undefined;
    try {
        sessionId = ctx.sessionManager.getSessionId();
    } catch {
        // The runtime makes an id of its own.
    }
    const runtime = createRuntime({
        cwd: ctx.cwd,
        env: settings.env,
        ...(settings.homeGiven ? { home: settings.home } : {}),
        agentName: PI_AGENT,
        ...(typeof sessionId === "string" && sessionId !== "" ? { sessionId } : {}),
        now: settings.now,
        hasUI: canAsk(ctx),
        askApproval: createAskApproval({
            runtime: () => made,
            ctx,
            lock,
            session: abort.signal,
            env: settings.env,
            ...(settings.openBrowser === undefined ? {} : { openBrowser: settings.openBrowser }),
            ...(settings.approvalTimeoutMs === undefined ? {} : { timeoutMs: settings.approvalTimeoutMs }),
        }),
    });
    made = runtime;
    const notes: string[] = [NO_SANDBOX];
    const note = (text: string): void => {
        notes.push(oneLine(runtime.redactor.text(text), 500));
    };
    const outcomes: GatewayOutcome[] = [];
    const sections = new Set<string>();
    const status: StatusSource = {
        version: GATEWAY_VERSION,
        configFile: () => runtime.configFile,
        configProblems: () => runtime.config.problems.map(describeProblem),
        settings: () => settingsLines(runtime, sections),
        notes: () => notes,
        tools: () => [...runtime.tools.keys()],
        outcomes: () => outcomes,
    };
    runtime.registerConnector({ name: "jig", version: GATEWAY_VERSION, tools: [piJigTool(status)] });
    for (const connector of settings.connectors()) {
        try {
            runtime.registerConnector(connector);
            for (const section of connector.sections ?? []) sections.add(section.name);
        } catch (error) {
            note(`connector ${connector.name} did not start: ${errorMessage(error)}`);
        }
    }
    const { config } = runtime;
    for (const name of NOT_LOADED) {
        if (Object.hasOwn(config.sections, name) || Object.hasOwn(config.sectionDefaults, name)) {
            note(`"${name}" in jig.json is not loaded inside Pi yet: those tools are not offered here`);
        }
    }

    const setStatus = (text: string | undefined): void => {
        try {
            ctx.ui.setStatus(STATUS_KEY, text);
        } catch {
            // A screen that cannot show a status changes nothing.
        }
    };
    const problem = config.problems[0];
    if (problem !== undefined) {
        setStatus(CONFIG_PROBLEM);
        try {
            const line = runtime.redactor.text(describeProblem(problem));
            ctx.ui.notify(`Jig: ${line}. Only reads go on until it is fixed: run jig doctor.`, "warning");
        } catch {
            // As above.
        }
    }

    // Jig does not take a changed configuration in the middle of a session: it says so, and /reload takes it.
    const stamps = new Map([...new Set([...config.files, runtime.configFile.file])].map((f) => [f, stampOf(f)]));
    let changed = false;
    const masked = new Set<string>();
    let stopped: Promise<void> | undefined;
    return {
        runtime,
        ctx,
        abort,
        lock,
        sessionAllows: new Set(),
        outcomes,
        notes,
        rememberMasked(toolCallId) {
            if (masked.size >= MAX_REMEMBERED) masked.delete(masked.values().next().value as string);
            masked.add(toolCallId);
        },
        takeMasked: (toolCallId) => masked.delete(toolCallId),
        checkConfig() {
            if (changed) return;
            for (const [file, stamp] of stamps) {
                if (stampOf(file) === stamp) continue;
                changed = true;
                setStatus(CONFIG_CHANGED);
                return;
            }
        },
        stop() {
            stopped ??= (async () => {
                abort.abort();
                setStatus(undefined);
                await runtime.stop().catch(() => undefined);
            })();
            return stopped;
        },
    };
}
