// The `JigApi` of one runtime: what a connector's `register` and a tool's `call.jig` reach. It is a plain object over this
// runtime's own state; it is never published anywhere. Company profiles, onboarding and status lines are optional parts of
// the contract that a host with a screen of its own provides; they are not here.
import {
    callRecord,
    defaultProtectedPaths,
    expandProtected,
    mergeProtected,
    writeRecord,
} from "@clawdbuilder/jig-policy";
import type { PolicyAddition, ProtectedPath } from "@clawdbuilder/jig-policy";
import type { JigApi, ProtectedPathInfo, WatchKind } from "@clawdbuilder/jig-protocol";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { execGit, execRun } from "./exec.ts";
import { sandboxActive } from "./state.ts";
import type { RuntimeState } from "./state.ts";

/** The longest a command run in the sandbox for a connector may take. */
const MAX_SANDBOX_RUN_MS = 2 * 60 * 60 * 1000;

function protectedPathsOf(state: RuntimeState): ProtectedPathInfo[] {
    const config = state.config();
    const defaults = defaultProtectedPaths({
        home: state.home,
        cwd: state.cwd,
        env: state.env,
        stateDir: state.stateDir,
        configDir: state.configDir,
        ...(state.agentName === undefined ? {} : { agentName: state.agentName }),
        pass: config.secrets.pass,
        extraPaths: [config.configFile, ...config.files],
    });
    const configured = (["personal", "company"] as const).flatMap((source) =>
        (["secret", "guarded"] as const).flatMap((kind) =>
            config.protectedPaths[source][kind].flatMap((shown): ProtectedPath[] => {
                const absolute = expandProtected(shown, state.home);
                return absolute === undefined ? [] : [{ path: absolute, shown, kind, source }];
            }),
        ),
    );
    return mergeProtected(defaults, configured).map((entry) => ({ ...entry }));
}

/** A queue that runs one job at a time, so two questions are never open at once. A job that fails holds nothing up. */
function createQueue(): <T>(job: () => Promise<T>) => Promise<T> {
    let last: Promise<unknown> = Promise.resolve();
    return <T>(job: () => Promise<T>): Promise<T> => {
        const turn = last.then(job, job);
        last = turn.catch(() => undefined);
        return turn;
    };
}

function configOf(state: RuntimeState): JigApi["config"] {
    const add = (config: PolicyAddition["config"]): void => {
        state.store.add({ source: `connector:${state.registering ?? "(at run time)"}`, config });
    };
    return {
        addEnvironments: (environments) => add({ environments: { ...environments } }),
        addRules: (rules) => add({ rules: [...rules] }),
        addClassifyRules: (rules) => add({ classify: [...rules] }),
        addProtectedPaths: (paths) =>
            add({ protectedPaths: { secret: [...(paths.secret ?? [])], guarded: [...(paths.guarded ?? [])] } }),
        addSecretCommands: (commands) =>
            add({
                secrets: {
                    commands: Object.fromEntries(Object.entries(commands).map(([name, words]) => [name, [...words]])),
                },
            }),
        enableSecretBackends: (backends) => add({ secrets: { backends: [...backends] } }),
        addMaskFields(fields) {
            if (!Array.isArray(fields)) throw new TypeError("addMaskFields: give a list of field names");
            add({ maskFields: [...fields] });
        },
        registerSection(name, validate, options) {
            if (name === "transports") throw new Error('registerSection: "transports" is Jig\'s own section');
            state.store.sections.register(name, validate, options);
        },
        addSectionDefaults(name, defaults) {
            state.store.sections.addDefaults(name, defaults);
        },
        section: (name) => state.store.section(name).value,
        problems: (name) => Object.freeze([...state.store.section(name).problems]),
    };
}

function sandboxOf(state: RuntimeState): JigApi["sandbox"] {
    const canRun = (): boolean => typeof state.sandbox?.run === "function" && sandboxActive(state.sandbox);
    return {
        register(provider) {
            if (typeof provider?.canWrite !== "function") {
                throw new TypeError("sandbox.register: the provider needs a canWrite function");
            }
            state.sandbox = provider;
        },
        get canRun() {
            return canRun();
        },
        canWrite(real) {
            try {
                return state.sandbox?.active === true && state.sandbox.canWrite(real);
            } catch {
                // A sandbox that cannot answer counts as one that lets the shell write, as exec.run counts it.
                return true;
            }
        },
        // Checked here and not left to the provider: a caller that asks for the sandbox never gets a command run elsewhere.
        async run(command, options) {
            const run = state.sandbox?.run;
            if (!canRun() || run === undefined) {
                throw new Error("no sandbox can run this command: none is registered, it is off, or it cannot run one");
            }
            if (typeof command !== "string" || command === "" || command.includes("\0")) {
                throw new TypeError("sandbox.run: the command must be text");
            }
            if (typeof options?.cwd !== "string" || !isAbsolute(options.cwd)) {
                throw new TypeError("sandbox.run: cwd must be an absolute path");
            }
            const timeoutMs = options.timeoutMs;
            if (
                timeoutMs !== undefined &&
                (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_SANDBOX_RUN_MS)
            ) {
                throw new TypeError("sandbox.run: timeoutMs must be from 1 ms to 2 hours");
            }
            if (options.writableRoots !== undefined) {
                if (
                    !Array.isArray(options.writableRoots) ||
                    options.writableRoots.some(
                        (root) => typeof root !== "string" || root.includes("\0") || !isAbsolute(root),
                    )
                ) {
                    throw new TypeError("sandbox.run: writableRoots must be absolute paths");
                }
            }
            return run.call(state.sandbox, command, options);
        },
    };
}

/** Events within one runtime. A payload is handed over as a frozen copy, so no listener changes what another sees. */
function eventsOf(): NonNullable<JigApi["events"]> {
    const listeners = new Map<string, Set<(payload: unknown) => void>>();
    return {
        emit(name, payload) {
            const shared = Object.freeze(structuredClone(payload));
            for (const listener of [...(listeners.get(name) ?? [])]) {
                try {
                    listener(shared);
                } catch {
                    // A listener's failure is its own.
                }
            }
        },
        on(name, listener) {
            const set = listeners.get(name) ?? new Set();
            listeners.set(name, set);
            set.add(listener);
            return () => {
                set.delete(listener);
            };
        },
    };
}

export function buildJigApi(state: RuntimeState): JigApi {
    const inTurn = createQueue();
    const watchKinds = new Set<WatchKind<never, never>>();
    return {
        version: 1,
        stateDir: state.stateDir,
        configDir: state.configDir,
        home: state.home,

        declareTool(declaration) {
            if (typeof declaration?.tool !== "string" || declaration.tool === "") {
                throw new TypeError("declareTool: the tool needs a name");
            }
            if (typeof declaration.plugin !== "string" || declaration.plugin === "") {
                throw new TypeError(`declareTool(${declaration.tool}): the plugin needs a name`);
            }
            if (typeof declaration.classify !== "function") {
                throw new TypeError(`declareTool(${declaration.tool}): classify must be a function`);
            }
            state.declarations.set(declaration.tool, declaration);
        },
        tools: {
            declared: () => [...state.declarations.values()].map(({ tool, plugin }) => ({ tool, plugin })),
        },
        records: {
            recall({ tool, action, plugin, ticket, entries, queries = 1 }) {
                try {
                    const count = (value: number, otherwise: number): number =>
                        Number.isFinite(value) ? Math.max(0, Math.floor(value)) : otherwise;
                    const now = state.now();
                    const record = callRecord(
                        {
                            session: state.sessionId,
                            ...(ticket === undefined ? {} : { ticket }),
                            tool,
                            action,
                            plugin,
                            environment: "local",
                            environmentKind: "local",
                            effect: "read",
                            decision: "allow",
                            decisionSource: "tool",
                            outcome: "ok",
                            toolCallId: `record-${randomUUID()}`,
                            facts: { entries: count(entries, 0), queries: count(queries, 1) },
                        },
                        now,
                        state.env,
                    );
                    writeRecord(record, now, state.env, state.stateDir);
                } catch {
                    // A record that cannot be written must not break the message.
                }
            },
        },

        approvedPreview: (callId) => state.calls.get(callId)?.approvedPreview,
        markRefused(callId) {
            const call = state.calls.get(callId);
            if (call !== undefined) call.refused = true;
        },
        takeRefused(callId) {
            const call = state.calls.get(callId);
            const refused = call?.refused === true;
            if (call !== undefined) call.refused = false;
            return refused;
        },
        addFacts(callId, facts) {
            const call = state.calls.get(callId);
            if (call !== undefined) Object.assign(call.facts, facts);
        },
        setTicket(key) {
            state.ticket = key === undefined || key === "" ? undefined : key;
        },
        events: eventsOf(),

        secrets: { resolve: (ref, signal) => state.secrets.resolve(ref, signal) },
        environments: {
            kindOf: (name) => state.config().environments.kindOf(name),
            list: () => state.config().environments.list(),
        },
        tunnels: {
            register: (name, provider) => state.tunnels.register(name, provider),
            open: (name, target, signal) => state.tunnels.open(name, target, signal),
        },
        transports: {
            register(name, transport) {
                state.transports.register(name, transport);
                state.store.syncRelays();
            },
            request(name, request, signal) {
                state.config();
                return state.transports.request(name, request, signal);
            },
        },
        signIn: {
            register: (name, service) => state.signIn.register(name, service),
            headers: (name, request, signal) => state.signIn.headers(name, request, signal),
        },
        http: {
            request(request, signal) {
                // The relays the configuration declares are registered before a request can name one.
                state.config();
                return state.http.request(request, signal);
            },
        },
        mask: {
            text: (input) => state.masker.text(input),
            value: <T>(input: T): T => state.masker.value(input),
        },
        // A connector may say which kinds it has; this runtime runs none, and says so when one is started.
        watches: {
            registerKind(kind) {
                watchKinds.add(kind as unknown as WatchKind<never, never>);
            },
            start() {
                throw new Error("this runtime does not run watches");
            },
            list: () => [],
            stop: () => false,
        },
        config: configOf(state),
        protectedPaths: { list: () => protectedPathsOf(state) },
        sandbox: sandboxOf(state),
        gates: { register: (gate) => state.gates.register(gate) },
        // The API a connector keeps from `register` has no call to act for. A tool's own `call.jig` has one (nested.ts).
        calls: {
            run() {
                return Promise.reject(new Error("calls.run: use the API your tool is handed with its call"));
            },
        },
        approvals: { inTurn },
        exec: {
            run: (file, args, options) => execRun(file, args, { cwd: state.cwd, ...options }, state.exec),
            git: (repo, args, options) => execGit(repo, args, options, state.exec),
        },
    };
}
