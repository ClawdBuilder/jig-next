// One Pi session's Jig: a runtime made at `session_start` from the session's folder and id, with Jig's status tool, the
// built-in connectors and the OS sandbox that Jig's `bash` and `workflow test` run in. Everything lives on the session
// object; a second `session_start` stops the first one.
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { GATEWAY_VERSION, jigTool, WATCHES_DESCRIPTION, watchSource } from "@clawdbuilder/jig-gateway";
import type { GatewayOutcome, StatusSource } from "@clawdbuilder/jig-gateway";
import { describeProblem, readRolePolicy } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig, ProtectedPath } from "@clawdbuilder/jig-policy";
import type { ConnectorModule, EngineTool } from "@clawdbuilder/jig-protocol";
import { createRuntime, errorMessage, oneLine } from "@clawdbuilder/jig-runtime";
import type { Runtime, WatchBackendFor } from "@clawdbuilder/jig-runtime";
import { createSandbox } from "@clawdbuilder/jig-sandbox";
import type { ManagedSandbox } from "@clawdbuilder/jig-sandbox";
import { startSandboxProxy } from "@clawdbuilder/jig-sandbox/proxy";
import { piAgentDir, piProtectedPaths } from "../paths.ts";
import type { PiContext, PiExtensionApi, PiSourceInfo, PiToolInfo } from "./pi-types.ts";
import { canAsk, createAskApproval, createUiLock } from "./ui.ts";
import type { UiLock } from "./ui.ts";

export const PI_AGENT = "pi";
export const STATUS_KEY = "jig";
export const CONFIG_CHANGED = "jig: config changed — run /reload";
export const CONFIG_PROBLEM = "jig: config problem (read-only) — run jig doctor";
/** The footer while Jig's `bash` runs without an OS sandbox because the person switched it off. */
export const NOT_SANDBOXED = "jig: bash not sandboxed";
/** The footer while Jig's `bash` refuses every command because the sandbox should run and cannot. */
export const NO_SANDBOX = "jig: bash blocked (no OS sandbox)";
/** The connector that needs a sandbox with a closed or filtered network: its page must be out of the shell's reach. */
export const REVIEW_CONNECTOR = "review";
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
    /** Makes the session's OS sandbox. Default: jig-sandbox with its filtered-network proxy. */
    sandbox: (input: PiSandboxInput) => ManagedSandbox;
    /** Makes the place where the session's background watches are kept. */
    watches: WatchBackendFor;
    openBrowser?: ((url: string) => Promise<boolean>) | undefined;
    approvalTimeoutMs?: number | undefined;
}

/** What the session gives the sandbox it makes. */
export interface PiSandboxInput {
    sessionRoot: string;
    home: string;
    env: NodeJS.ProcessEnv;
    config: LoadedPolicyConfig;
    configDir: string;
    stateDir: string;
    extraProtectedPaths: readonly ProtectedPath[];
    forbiddenRootContains: readonly string[];
    roleReadOnly: boolean;
}

/** jig-sandbox, with its proxy for `network.mode: "filtered"`. */
export const defaultPiSandbox = (input: PiSandboxInput): ManagedSandbox =>
    createSandbox({ ...input, proxyLauncher: { start: (options) => startSandboxProxy(options) } });

export interface Session {
    readonly runtime: Runtime;
    /** The environment the session's commands start from. */
    readonly env: NodeJS.ProcessEnv;
    /** False only when the person switched the sandbox off in jig.json: then `bash` runs without one, and says so. */
    readonly sandboxEnabled: boolean;
    /** The OS sandbox, while `sandboxEnabled`. Whether it runs is `sandbox.active`. */
    readonly sandbox: ManagedSandbox | undefined;
    /** Jig's tools that this session left out, and why: a call of one is refused with the reason. */
    readonly unavailable: ReadonlyMap<string, string>;
    readonly ctx: PiContext;
    /** Aborted when the session ends: every question still open is dismissed. */
    readonly abort: AbortController;
    readonly lock: UiLock;
    /** Keys of what the person allowed for this session in `tool_call` questions. */
    readonly sessionAllows: Set<string>;
    /** The latest calls of Jig's own tools, oldest first, for `jig status`. */
    readonly outcomes: GatewayOutcome[];
    readonly notes: string[];
    /** Adds a line to `jig status` once, however often it is said. */
    noteOnce(text: string): void;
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
            `decisions and refusals of Jig's own tools, configuration problems, settings and notes. ${WATCHES_DESCRIPTION}`,
        execute: async (input, call) => {
            const result = await base.execute(input, call);
            return { ...result, text: result.text.replace(/^Jig gateway /, "Jig for Pi ") };
        },
    };
}

/** A status source with nothing in it, for the tool's schema before any session. It has watches, so that the schema has the
 *  actions on them. */
export const EMPTY_STATUS: StatusSource = {
    version: GATEWAY_VERSION,
    configFile: () => ({ file: "", exists: false }),
    configProblems: () => [],
    settings: () => [],
    notes: () => [],
    tools: () => [],
    outcomes: () => [],
    watches: {
        backend: {
            start: () => Promise.reject(new Error("no session has started")),
            list: () => Promise.resolve([]),
            get: () => Promise.resolve(undefined),
            stop: () => Promise.resolve(false),
            resume: () => Promise.resolve(false),
        },
        owner: () => ({}),
        since: 0,
    },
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

/** Whether this child's role may not write: then its sandbox mounts the working folder read-only. A role policy that
 *  cannot be read counts as one that may not write. */
export function roleIsReadOnly(env: NodeJS.ProcessEnv): boolean {
    const reading = readRolePolicy(env);
    return reading.kind === "unreadable" || (reading.kind === "policy" && !reading.policy.writes);
}

/** Why `review` is left out, or nothing when it may run: its page must be out of reach of the shell. */
function reviewBlocker(sandboxEnabled: boolean, sandbox: ManagedSandbox | undefined): string | undefined {
    if (!sandboxEnabled) return "review needs Jig's OS sandbox, and sandbox.enabled is false in jig.json";
    if (sandbox?.active !== true)
        return `review needs Jig's OS sandbox, which is not active: ${sandbox?.note ?? "it did not start"}`;
    if (sandbox.effectiveMode === "open") {
        return 'review needs a sandbox whose network is not "open": with an open network the shell could reach the review page';
    }
    return undefined;
}

/** Makes the session's OS sandbox and waits until it has started or failed, so that `bash` and `workflow test` know
 *  at once whether it is on. Undefined when the person switched it off. */
async function startSandbox(
    settings: ExtensionSettings,
    ctx: PiContext,
    runtime: Runtime,
    note: (text: string) => void,
): Promise<ManagedSandbox | undefined> {
    if (!runtime.config.sandbox.enabled) {
        note("sandbox.enabled is false in jig.json: bash runs without an OS sandbox");
        return undefined;
    }
    const piDir = piAgentDir(settings.env, settings.home);
    let sandbox: ManagedSandbox | undefined;
    try {
        sandbox = settings.sandbox({
            sessionRoot: ctx.cwd,
            home: settings.home,
            env: settings.env,
            config: runtime.config,
            configDir: runtime.configFile.dir,
            stateDir: runtime.stateDir,
            extraProtectedPaths: piProtectedPaths({ piDir, home: settings.home }),
            forbiddenRootContains: [piDir],
            roleReadOnly: roleIsReadOnly(settings.env),
        });
        runtime.api.sandbox.register(sandbox);
        await sandbox.whenReady();
    } catch (error) {
        note(`the OS sandbox did not start: ${errorMessage(error)}`);
    }
    if (sandbox?.active === true) {
        note(`OS sandbox: ${sandbox.backend}, network ${sandbox.effectiveMode}; commands typed with ! run outside it`);
    } else {
        note(`bash refuses every command: ${sandbox?.note ?? "the OS sandbox is not active"}`);
    }
    return sandbox;
}

/** The footer for the sandbox: quiet while it runs with the network off, else what is different. */
function sandboxStatus(enabled: boolean, sandbox: ManagedSandbox | undefined): string | undefined {
    if (!enabled) return NOT_SANDBOXED;
    if (sandbox?.active !== true) return NO_SANDBOX;
    return sandbox.effectiveMode === "off" ? undefined : `jig: sandbox (${sandbox.effectiveMode})`;
}

/** Tells the person once, at the start, when `bash` refuses every command or runs without a sandbox. */
function warnAboutSandbox(ctx: PiContext, runtime: Runtime, enabled: boolean, sandbox: ManagedSandbox | undefined) {
    if (enabled && sandbox?.active === true) return;
    const why = enabled
        ? `Jig: bash refuses every command, because the OS sandbox is not active: ${sandbox?.note ?? "it did not start"}. Run jig doctor.`
        : "Jig: bash runs without an OS sandbox (sandbox.enabled is false in jig.json).";
    try {
        ctx.ui.notify(runtime.redactor.text(why), enabled ? "error" : "warning");
    } catch {
        // A screen that cannot show it changes nothing.
    }
}

export async function startSession(settings: ExtensionSettings, ctx: PiContext): Promise<Session> {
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
        watches: settings.watches,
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
    const notes: string[] = [];
    const note = (text: string): void => {
        notes.push(oneLine(runtime.redactor.text(text), 500));
    };
    const noteOnce = (text: string): void => {
        const line = oneLine(runtime.redactor.text(text), 500);
        if (!notes.includes(line)) notes.push(line);
    };

    // The OS sandbox, ready before any tool runs, so that `bash` and `workflow test` see whether it is on.
    const sandboxEnabled = runtime.config.sandbox.enabled;
    const sandbox = await startSandbox(settings, ctx, runtime, note);
    const unavailable = new Map<string, string>();
    const blocker = reviewBlocker(sandboxEnabled, sandbox);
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
        watches: watchSource(runtime, settings.now()),
    };
    runtime.registerConnector({ name: "jig", version: GATEWAY_VERSION, tools: [piJigTool(status)] });
    for (const connector of settings.connectors()) {
        if (connector.name === REVIEW_CONNECTOR && blocker !== undefined) {
            for (const tool of connector.tools) unavailable.set(tool.tool, blocker);
            note(blocker);
            continue;
        }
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
    const shown = sandboxStatus(sandboxEnabled, sandbox);
    if (problem === undefined && shown !== undefined) setStatus(shown);
    warnAboutSandbox(ctx, runtime, sandboxEnabled, sandbox);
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
        env: settings.env,
        sandboxEnabled,
        sandbox,
        unavailable,
        ctx,
        abort,
        lock,
        sessionAllows: new Set(),
        outcomes,
        notes,
        noteOnce,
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
                await sandbox?.stop().catch(() => undefined);
            })();
            return stopped;
        },
    };
}
