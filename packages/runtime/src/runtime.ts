// `createRuntime`: one Jig runtime, made from what it is given. It keeps everything on itself. Two runtimes in one process
// share nothing, and none is published for other code to find.
import { createRedactor, resolveConfigFile, stateDir as defaultStateDir } from "@clawdbuilder/jig-policy";
import type { ConnectorModule, EngineTool, JigApi } from "@clawdbuilder/jig-protocol";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { assessCall, executeCall } from "./execute.ts";
import type { Host } from "./execute.ts";
import { execRun } from "./exec.ts";
import type { ExecContext } from "./exec-resolve.ts";
import { createGates } from "./gates.ts";
import { createHttp } from "./http.ts";
import { buildJigApi } from "./jig-api.ts";
import { createMasker } from "./mask/index.ts";
import type { Masker } from "./mask/index.ts";
import { createPolicyStore } from "./policy-store.ts";
import { PROBE_TIMEOUT_MS, probeConnection } from "./probe.ts";
import { createPreviewServer } from "./preview-server.ts";
import type { Runtime, RuntimeOptions } from "./runtime-types.ts";
import { createSecrets } from "./secrets.ts";
import { createSignIn } from "./signin.ts";
import type { RuntimeState } from "./state.ts";
import { isObject, printable } from "./text.ts";
import { createTransports } from "./transports.ts";
import { createTunnels } from "./tunnels.ts";
import { checkWatch, pollWatch, WATCH_POLL_TIMEOUT_MS } from "./watch-poll.ts";
import { createWatchKinds, labelsOf } from "./watches.ts";

/** How long `stop()` waits for the connectors to close what they hold open. */
export const CLOSE_GRACE_MS = 5000;

/** Closes the connectors and the preview pages, and waits for them at most `graceMs`. Nothing here throws. */
async function closeAll(closers: ReadonlyArray<() => unknown>, graceMs: number): Promise<void> {
    const closing = Promise.allSettled(closers.map((close) => Promise.resolve().then(close)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((done) => {
        timer = setTimeout(done, graceMs);
        timer.unref?.();
    });
    try {
        await Promise.race([closing, grace]);
    } finally {
        clearTimeout(timer);
    }
}

/** A masker that knows the mask fields the configuration has now: a new one is made when the configuration is read again. */
function currentMasker(state: Pick<RuntimeState, "config" | "stateDir" | "now">): Masker {
    let made: { fields: readonly string[]; masker: Masker } | undefined;
    const masker = (): Masker => {
        const fields = state.config().maskFields;
        if (made?.fields !== fields) {
            const options = { stateDir: state.stateDir, extraFields: fields, now: state.now };
            made = { fields, masker: createMasker(options) };
        }
        return made.masker;
    };
    return {
        text: (input) => masker().text(input),
        value: <T>(input: T): T => masker().value(input),
    };
}

/** The environment folders are looked up in: a home the caller named also moves the default XDG folders under it. */
function folderEnv(env: NodeJS.ProcessEnv, home: string | undefined): NodeJS.ProcessEnv {
    if (home === undefined) return env;
    return {
        ...env,
        XDG_CONFIG_HOME: env.XDG_CONFIG_HOME || join(home, ".config"),
        XDG_STATE_HOME: env.XDG_STATE_HOME || join(home, ".local", "state"),
    };
}

function createState(options: RuntimeOptions): { state: RuntimeState; configFile: Runtime["configFile"] } {
    if (typeof options?.cwd !== "string" || options.cwd === "") {
        throw new TypeError("createRuntime: cwd is required");
    }
    const env = options.env ?? process.env;
    const home = options.home ?? (env.HOME || homedir());
    const folders = folderEnv(env, options.home);
    const configFile = resolveConfigFile({
        env: folders,
        ...(options.configDir === undefined ? {} : { explicitDir: options.configDir }),
        ...(options.fallbackConfigDirs === undefined ? {} : { fallbackDirs: options.fallbackConfigDirs }),
    });
    const stateDir = options.stateDir ? resolve(options.stateDir) : defaultStateDir(folders);
    const cwd = resolve(options.cwd);
    const now = options.now ?? (() => new Date());
    const redactor = createRedactor();
    const transports = createTransports();
    const signIn = createSignIn({ redactor });

    // Read when it is used: a connector may register a sandbox after the runtime is made.
    const exec: ExecContext = {
        env,
        cwd,
        guard: {
            writable(real) {
                try {
                    return state.sandbox?.active === true && state.sandbox.canWrite(real);
                } catch {
                    // A sandbox that cannot answer counts as one that lets the shell write: the program is refused.
                    return true;
                }
            },
        },
        registerCredential: (value) => redactor.register(value),
    };
    const store = createPolicyStore({
        file: configFile.file,
        ...(options.sectionOverrides === undefined ? {} : { sectionOverrides: options.sectionOverrides }),
        transports,
        http: () => state.http,
    });
    const secrets = createSecrets({
        config: () => store.current().secrets,
        env,
        home,
        redactor,
        run: (file, args, runOptions) => execRun(file, args, runOptions, exec),
        // The daily mask key would turn tokens back into guesses, so no reference may read it.
        deniedDirs: () => [join(stateDir, "mask")],
    });
    const http = createHttp({
        secrets,
        signIn,
        transports,
        redact: (value) => redactor.register(value),
        now: () => now().getTime(),
    });
    const state: RuntimeState = {
        env,
        cwd,
        home,
        configDir: configFile.dir,
        stateDir,
        sessionId: options.sessionId ?? randomUUID(),
        agentName: options.agentName,
        now,
        redactor,
        masker: currentMasker({ config: () => store.current(), stateDir, now }),
        store,
        secrets,
        signIn,
        transports,
        tunnels: createTunnels(),
        http,
        gates: createGates(),
        exec,
        declarations: new Map(),
        calls: new Map(),
        sessionAllows: new Set(),
        watchKinds: createWatchKinds(),
        watchBackend:
            typeof options.watches === "function"
                ? options.watches({ stateDir, configDir: configFile.dir })
                : options.watches,
        sandbox: options.sandbox,
        ticket: undefined,
        registering: undefined,
        recordsProblem: undefined,
        config: () => store.current(),
    };
    return { state, configFile };
}

export function createRuntime(options: RuntimeOptions): Runtime {
    const { state, configFile } = createState(options);
    const api: JigApi = buildJigApi(state);
    const tools = new Map<string, EngineTool>();
    const connectors = new Set<string>();
    // In the order they were registered: only a connector that registered whole has anything to close.
    const registered: ConnectorModule[] = [];
    let stopped: Promise<void> | undefined;
    const previews = createPreviewServer();
    const host: Host = {
        state,
        api,
        tools,
        askApproval: options.askApproval?.bind(options),
        hasUI: options.askApproval !== undefined && options.hasUI !== false,
        inTurn: (job) => api.approvals.inTurn(job),
    };

    const watchHost = { ...host, timeoutMs: options.watchPollTimeoutMs ?? WATCH_POLL_TIMEOUT_MS };

    function registerConnector(connector: ConnectorModule): void {
        if (!isObject(connector) || typeof connector.name !== "string" || connector.name === "") {
            throw new TypeError("registerConnector: the connector needs a name");
        }
        const who = `connector "${printable(connector.name)}"`;
        if (connectors.has(connector.name)) throw new Error(`${who} is already registered`);
        const names = connector.tools.map((tool) => tool.tool);
        const taken = names.find((name, index) => tools.has(name) || names.indexOf(name) !== index);
        if (taken !== undefined) throw new Error(`${who}: there is already a tool named "${printable(taken)}"`);
        for (const tool of connector.tools) {
            if (typeof tool.execute !== "function") {
                throw new TypeError(`${who}: the tool "${printable(tool.tool)}" needs an execute function`);
            }
        }
        state.registering = connector.name;
        try {
            for (const section of connector.sections ?? []) {
                const { name, replace, oneOf, union, first } = section;
                api.config.registerSection(name, (raw) => section.validate(raw), {
                    ...(replace === undefined ? {} : { replace }),
                    ...(oneOf === undefined ? {} : { oneOf }),
                    ...(union === undefined ? {} : { union }),
                    ...(first === undefined ? {} : { first }),
                });
            }
            for (const tool of connector.tools) api.declareTool(tool);
            connector.register?.(api);
        } catch (error) {
            state.watchKinds.forget(connector.name);
            throw error;
        } finally {
            state.registering = undefined;
        }
        // Only now can they be called: a connector whose `register` failed brings no tool.
        for (const tool of connector.tools) tools.set(tool.tool, tool);
        connectors.add(connector.name);
        registered.push(connector);
    }

    for (const connector of options.connectors ?? []) registerConnector(connector);

    return {
        api,
        get config() {
            return state.config();
        },
        configFile,
        stateDir: state.stateDir,
        sessionId: state.sessionId,
        tools,
        redactor: state.redactor,
        masker: state.masker,
        previews,
        registerConnector,
        assess: (request) => assessCall(host, request),
        probe: (connector, target) =>
            probeConnection(
                { ...host, registered, timeoutMs: options.probeTimeoutMs ?? PROBE_TIMEOUT_MS },
                connector,
                target,
            ),
        executeCall: (request) => executeCall(host, request),
        watches: state.watchBackend,
        watchOwner: () => labelsOf(state),
        watchKinds: () => state.watchKinds.list(),
        watchProblems: () => state.watchKinds.problems(),
        watchValidate: (request) => checkWatch(watchHost, request),
        watchPoll: (request, signal) => pollWatch(watchHost, request, signal),
        stop: () => {
            stopped ??= closeAll(
                [() => previews.close(), ...registered.map((connector) => () => connector.close?.())],
                options.closeGraceMs ?? CLOSE_GRACE_MS,
            );
            return stopped;
        },
    };
}
