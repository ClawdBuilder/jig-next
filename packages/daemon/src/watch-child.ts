// Keeps the program that polls watches: `jig-gateway --watch`, the bundle beside the CLI, which holds the connectors this
// daemon never loads. It is started when there is something to ask, asked again elsewhere when the settings changed, ended
// after five minutes with nothing to watch and replaced after six hours. One that ends by itself, does not answer or
// cannot be understood is started again later and later, and given up after a few times, until a person says to try again.
//
// Its environment is built from nothing. No screen and no desktop bus are in it: with one, a locked secret store would ask
// for its passphrase in a window, every half minute, for something no one is looking at. Without, it fails and the watch
// pauses.
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { WatchCheckReply, WatchCheckRequest, WatchPollReply, WatchPollRequest } from "@clawdbuilder/jig-protocol";
import { daemonSearchPath } from "./env.ts";
import { DAEMON_DIR } from "./files.ts";
import { WatchProcess } from "./watch-process.ts";
import type { WatchProcessTuning } from "./watch-process.ts";
import { parseCheckReply, parsePollReply } from "./watch-reply.ts";
import type { WatchesStatus } from "./wire.ts";

/** Copied from the daemon's environment as they are: who the person is, and where their secret store is. */
const COPY = ["HOME", "USER", "LOGNAME", "LANG", "TZ", "PASSWORD_STORE_DIR", "GNUPGHOME", "SSH_AUTH_SOCK"];
const PATTERNS = [/^LC_[A-Z_]{1,32}$/, /^XDG_[A-Z_]{1,32}$/];
const MAX_VALUE = 4096;

export interface WatchEnvInput {
    /** The daemon's environment. */
    env: NodeJS.ProcessEnv;
    /** The folder the daemon was started from, kept off `PATH`. */
    startCwd: string;
    stateDir: string;
    configDir: string;
}

/** The environment of the program that polls. Everything not named here stays out: `NODE_OPTIONS` and the like, a session's
 *  own `JIG_*` values, tokens, and `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY` and `DBUS_SESSION_BUS_ADDRESS`. */
export function buildWatchEnv(input: WatchEnvInput): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(input.env)) {
        if (!COPY.includes(name) && !PATTERNS.some((pattern) => pattern.test(name))) continue;
        if (value !== undefined && value !== "" && value.length <= MAX_VALUE && !value.includes("\0"))
            out[name] = value;
    }
    const searchPath = daemonSearchPath(input.env.PATH, input.startCwd);
    if (searchPath !== "") out.PATH = searchPath;
    out.JIG_STATE_DIR = input.stateDir;
    out.JIG_CONFIG_DIR = input.configDir;
    return out;
}

export interface WatchChildTuning extends WatchProcessTuning {
    /** How long it stays with nothing to watch. */
    idleMs: number;
    /** How long one process is used. */
    recycleMs: number;
    /** The wait after the first failure; it doubles up to the longest one. */
    backoffMs: number;
    maxBackoffMs: number;
    /** This many failures in `failureWindowMs`, and it is not tried again. */
    maxFailures: number;
    failureWindowMs: number;
}

const MINUTE = 60_000;
export const WATCH_CHILD_DEFAULTS: Readonly<WatchChildTuning> = Object.freeze({
    helloMs: 30_000,
    pollTimeoutMs: MINUTE,
    hangMs: 15_000,
    // `jig daemon stop` waits ten seconds for all of the daemon.
    stopMs: 5000,
    idleMs: 5 * MINUTE,
    recycleMs: 6 * 60 * MINUTE,
    backoffMs: 1000,
    maxBackoffMs: 2 * MINUTE,
    maxFailures: 5,
    failureWindowMs: 10 * MINUTE,
});
/** How often one question is asked again because the settings changed, before it waits for its next turn. */
const MAX_ASKED = 5;

export interface WatchChildOptions {
    /** The gateway bundle. Undefined: this install has none, and nothing can be watched. */
    entry: string | undefined;
    stateDir: string;
    configDir: string;
    env: NodeJS.ProcessEnv;
    startCwd: string;
    log: (message: string) => void;
    /** Whether any watch is open: without one, the program ends after a while. */
    wanted: () => boolean;
    tuning?: Partial<WatchChildTuning>;
}

export type ChildAnswer<T> =
    | { type: "reply"; reply: T }
    /** Not asked after all, and no one's fault: ask again at the next turn. */
    | { type: "again" }
    /** The program failed with the question open. `message` is for the person. */
    | { type: "lost"; message: string };

/** Whether the program can be asked. `wait`: not before `untilMs`. `gone`: it is not tried again by itself. */
export type ChildReadiness =
    | { state: "ready" }
    | { state: "wait"; untilMs: number; message: string }
    | { state: "gone"; code: "no-program" | "child"; message: string };

export class WatchChild {
    private readonly options: WatchChildOptions;
    private readonly tuning: WatchChildTuning;
    private current: WatchProcess | undefined;
    private readonly processes = new Set<WatchProcess>();
    /** When it failed, oldest first. */
    private failures: number[] = [];
    /** Failures since it last answered. */
    private streak = 0;
    private problem = "";
    private notes: readonly string[] = [];
    private idleTimer: ReturnType<typeof setTimeout> | undefined;
    private closed = false;

    constructor(options: WatchChildOptions) {
        this.options = options;
        this.tuning = { ...WATCH_CHILD_DEFAULTS, ...options.tuning };
    }

    readiness(): ChildReadiness {
        if (this.options.entry === undefined) {
            return {
                state: "gone",
                code: "no-program",
                message: "this install of Jig has no gateway program, so it cannot poll watches",
            };
        }
        const now = Date.now();
        this.failures = this.failures.filter((at) => now - at < this.tuning.failureWindowMs);
        const message = `the watch program keeps failing: ${this.problem}`;
        if (this.failures.length >= this.tuning.maxFailures) return { state: "gone", code: "child", message };
        const last = this.failures.at(-1);
        if (last === undefined || this.streak === 0) return { state: "ready" };
        const wait = Math.min(this.tuning.backoffMs * 2 ** (this.streak - 1), this.tuning.maxBackoffMs);
        return now < last + wait ? { state: "wait", untilMs: last + wait, message } : { state: "ready" };
    }

    /** A person says to try again: what failed before no longer counts. */
    reset(): void {
        this.failures = [];
        this.streak = 0;
    }

    status(): Pick<WatchesStatus, "program" | "notes"> {
        const ready = this.readiness();
        if (ready.state === "gone" && ready.code === "no-program") return { program: "missing" };
        if (ready.state !== "ready") return { program: "failing", notes: [ready.message] };
        if (this.current?.usable !== true) return { program: "idle" };
        return { program: "running", ...(this.notes.length === 0 ? {} : { notes: this.notes }) };
    }

    /** Checks a watch that is to be kept. */
    validate(request: WatchCheckRequest, signal?: AbortSignal): Promise<ChildAnswer<WatchCheckReply>> {
        return this.ask((id) => ({ op: "validate", id, request }), parseCheckReply, signal);
    }

    poll(watchId: string, request: WatchPollRequest, signal?: AbortSignal): Promise<ChildAnswer<WatchPollReply>> {
        return this.ask((id) => ({ op: "poll", id, watchId, request }), parsePollReply, signal);
    }

    /** Ends every process. Resolves once none is left. */
    async close(): Promise<void> {
        this.closed = true;
        clearTimeout(this.idleTimer);
        await Promise.all([...this.processes].map((one) => one.stop()));
    }

    /** Looks whether the program is still needed, as often as it is called. */
    settle(): void {
        const idle = (): boolean => this.current?.open === 0 && !this.options.wanted();
        if (this.closed || !idle()) {
            clearTimeout(this.idleTimer);
            this.idleTimer = undefined;
            return;
        }
        this.idleTimer ??= setTimeout(() => {
            this.idleTimer = undefined;
            if (!idle()) return;
            this.options.log("the watch program is ended: nothing is watched");
            this.current?.retire();
            this.current = undefined;
        }, this.tuning.idleMs);
        this.idleTimer.unref();
    }

    private async ask<T>(
        requestOf: (id: string) => Parameters<WatchProcess["ask"]>[0],
        parse: (value: unknown) => T | undefined,
        signal: AbortSignal | undefined,
    ): Promise<ChildAnswer<T>> {
        try {
            for (let asked = 0; asked < MAX_ASKED; asked++) {
                if (this.closed || signal?.aborted === true || this.readiness().state !== "ready") break;
                let program: WatchProcess;
                try {
                    program = this.process();
                    const hello = await program.hello;
                    this.notes = hello.notes;
                } catch (error) {
                    if (this.closed) break;
                    return { type: "lost", message: `the watch program failed: ${(error as Error).message}` };
                }
                const answer = await program.ask(requestOf(randomUUID()), signal);
                if (answer.type === "again") continue;
                if (answer.type === "lost") {
                    return { type: "lost", message: `the watch program failed: ${answer.problem}` };
                }
                this.streak = 0;
                const reply = parse(answer.reply);
                if (reply !== undefined) return { type: "reply", reply };
                return { type: "lost", message: "the watch program gave an answer that could not be used" };
            }
            return { type: "again" };
        } finally {
            this.settle();
        }
    }

    /** The process to ask now: the one there is, or a new one. */
    private process(): WatchProcess {
        if (this.current?.usable === true) {
            if (Date.now() - this.current.startedMs < this.tuning.recycleMs) return this.current;
            // Its open questions are answered first; the next ones go to a new process.
            this.options.log("the watch program is replaced: it ran long enough");
            this.current.retire();
        }
        const started: WatchProcess = new WatchProcess({
            // `readiness` said there is one.
            entry: this.options.entry as string,
            configDir: this.options.configDir,
            cwd: path.join(this.options.stateDir, DAEMON_DIR),
            env: buildWatchEnv(this.options),
            tuning: this.tuning,
            onEnd: (problem) => this.ended(started, problem),
        });
        this.processes.add(started);
        void started.gone.then(() => this.processes.delete(started));
        this.current = started;
        started.hello.then(
            (hello) => {
                this.options.log(
                    `the watch program started (jig ${hello.version}, ${hello.kinds.length} kinds of watch)`,
                );
                for (const note of hello.notes) this.options.log(`the watch program says: ${note}`);
            },
            () => undefined,
        );
        return started;
    }

    private ended(one: WatchProcess, problem: string | undefined): void {
        if (this.current === one) this.current = undefined;
        if (problem === undefined || this.closed) return;
        this.problem = problem;
        this.streak += 1;
        this.failures.push(Date.now());
        this.options.log(`the watch program failed: ${problem}`);
    }
}
