// One process of the program that polls watches (`jig-gateway --watch`), and the lines said to it and by it. It is asked
// things until it is retired, and each question ends in exactly one answer: what it said, that it must be asked of a new
// process (the settings changed), or that the process was lost with the question open. watch-child.ts decides when there is
// one at all.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { MAX_WATCH_LINE_BYTES, WATCH_PROTOCOL } from "@clawdbuilder/jig-protocol";
import type { WatchChildHello, WatchChildRequest } from "@clawdbuilder/jig-protocol";
import { isFields, parseHello } from "./watch-reply.ts";
import { encodeLine, LineReader } from "./wire.ts";

export interface WatchProcessTuning {
    /** How long the first line may take: the connectors load before it. */
    helloMs: number;
    /** How long one question may take before it is given up. */
    pollTimeoutMs: number;
    /** How long after that the process is ended, since it does not answer at all. */
    hangMs: number;
    /** How long it has to end by itself once told to, and again after SIGTERM. */
    stopMs: number;
}

export interface WatchProcessOptions {
    entry: string;
    configDir: string;
    cwd: string;
    env: Record<string, string>;
    tuning: WatchProcessTuning;
    /** Called once, when it is gone or of no more use. `problem`: why, when it was not told to end. */
    onEnd: (problem: string | undefined) => void;
}

export type ProcessAnswer =
    | { type: "reply"; reply: unknown }
    /** Ask another process: this one ended because the settings changed, or had too much to do. */
    | { type: "again" }
    | { type: "lost"; problem: string };

interface Question {
    settle: (answer: ProcessAnswer) => void;
    timers: ReturnType<typeof setTimeout>[];
}

type Asked = Extract<WatchChildRequest, { op: "validate" | "poll" }>;

export class WatchProcess {
    readonly startedMs = Date.now();
    /** Its first line, checked. Rejects with the reason it cannot be used. */
    readonly hello: Promise<WatchChildHello>;
    private readonly options: WatchProcessOptions;
    private readonly child: ChildProcess;
    private readonly questions = new Map<string, Question>();
    /** Resolves once the process is gone. */
    readonly gone: Promise<void>;
    private readonly helloTimer: ReturnType<typeof setTimeout>;
    private resolveHello: (hello: WatchChildHello) => void = () => {};
    private rejectHello: (error: Error) => void = () => {};
    private greeted = false;
    /** Takes no more questions, and is told to end once the open ones are answered. */
    private retired = false;
    private over = false;

    constructor(options: WatchProcessOptions) {
        this.options = options;
        this.hello = new Promise((resolve, reject) => {
            this.resolveHello = resolve;
            this.rejectHello = reject;
        });
        this.hello.catch(() => {});
        // Node itself with no flags. Its error output is dropped: nothing cleaned it.
        this.child = spawn(process.execPath, [options.entry, "--watch", "--config-dir", options.configDir], {
            cwd: options.cwd,
            env: options.env,
            stdio: ["pipe", "pipe", "ignore"],
            windowsHide: true,
        });
        this.helloTimer = setTimeout(() => this.fail("it did not start in time"), options.tuning.helloMs);
        this.gone = new Promise((resolve) => {
            this.child.once("error", (error: NodeJS.ErrnoException) => {
                this.fail(`it did not run (${error.code ?? "error"})`);
                if (this.child.pid === undefined) resolve();
            });
            // `close` comes after its last line was read. A program of its own may hold the pipe open after it is gone.
            this.child.once("close", () => resolve());
            this.child.once("exit", () => setTimeout(resolve, 1000).unref());
        });
        void this.gone.then(() => this.end(this.retired ? undefined : "it ended by itself"));
        // A process that is gone closes the pipe: its end says so.
        this.child.stdin?.on("error", () => undefined);
        const reader = new LineReader(MAX_WATCH_LINE_BYTES);
        this.child.stdout?.on("error", () => undefined);
        this.child.stdout?.on("data", (chunk: Buffer) => {
            if (this.over) return;
            try {
                for (const line of reader.push(chunk)) this.onLine(line);
            } catch {
                this.fail("it sent a line that is too long");
            }
        });
    }

    get open(): number {
        return this.questions.size;
    }

    /** Whether it takes a question now. */
    get usable(): boolean {
        return !this.retired && !this.over;
    }

    ask(request: Asked, signal?: AbortSignal): Promise<ProcessAnswer> {
        if (!this.usable || signal?.aborted === true) return Promise.resolve({ type: "again" });
        const { pollTimeoutMs, hangMs } = this.options.tuning;
        return new Promise((resolve) => {
            const cancel = (): void => this.say({ op: "cancel", id: request.id });
            const question: Question = {
                settle: (answer) => {
                    this.questions.delete(request.id);
                    for (const timer of question.timers) clearTimeout(timer);
                    signal?.removeEventListener("abort", cancel);
                    resolve(answer);
                },
                timers: [
                    setTimeout(cancel, pollTimeoutMs),
                    setTimeout(() => this.fail("it stopped answering"), pollTimeoutMs + hangMs),
                ],
            };
            this.questions.set(request.id, question);
            signal?.addEventListener("abort", cancel, { once: true });
            this.say(request);
        });
    }

    /** Takes no more questions, and ends once the open ones are answered. */
    retire(): void {
        if (this.retired) return;
        this.retired = true;
        this.endWhenIdle();
    }

    /** Ends it now: told to, then by SIGTERM, then by SIGKILL. Resolves once it is gone. */
    async stop(): Promise<void> {
        this.retired = true;
        this.say({ op: "shutdown" });
        this.child.stdin?.end();
        this.settleAll({ type: "again" });
        const { stopMs } = this.options.tuning;
        if (await this.goneWithin(stopMs)) return;
        this.child.kill("SIGTERM");
        if (await this.goneWithin(stopMs / 2)) return;
        this.child.kill("SIGKILL");
        await this.gone;
    }

    private async goneWithin(ms: number): Promise<boolean> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), ms);
        });
        const gone = await Promise.race([this.gone.then(() => true), late]);
        clearTimeout(timer);
        return gone;
    }

    private say(request: WatchChildRequest): void {
        if (!this.over && this.child.stdin?.writable === true) this.child.stdin.write(encodeLine(request));
    }

    private endWhenIdle(): void {
        if (!this.retired || this.over || this.questions.size > 0) return;
        void this.stop();
    }

    private onLine(line: string): void {
        let value: unknown;
        try {
            value = JSON.parse(line);
        } catch {
            value = undefined;
        }
        if (!this.greeted) {
            this.greet(value);
            return;
        }
        if (!isFields(value)) {
            this.fail("it sent a line that is not JSON");
            return;
        }
        const { op, id } = value;
        if (op === "restart") {
            // Every open question is asked again elsewhere: those sent after this line get no answer here.
            this.retired = true;
            this.settleAll({ type: "again" });
            this.endWhenIdle();
            return;
        }
        // A late answer, to a question that was given up.
        const question = typeof id === "string" ? this.questions.get(id) : undefined;
        if (op === "result") question?.settle({ type: "reply", reply: value.reply });
        else if (op === "error" && question !== undefined) {
            const busy = value.code === "busy";
            question.settle(busy ? { type: "again" } : { type: "lost", problem: "it did not take the request" });
        } else if (op === "error") this.fail("it did not understand a request");
        this.endWhenIdle();
    }

    private greet(value: unknown): void {
        const hello = parseHello(value);
        if (hello === undefined) {
            this.fail("its first line was not the one expected");
            return;
        }
        if (hello.watchProtocol !== WATCH_PROTOCOL) {
            // An update replaced the program under this daemon.
            this.fail(
                `it is of another version (jig ${hello.version}, watch protocol ${hello.watchProtocol}; this daemon speaks ${WATCH_PROTOCOL}). Run \`jig-v2 daemon restart\``,
            );
            return;
        }
        if (path.resolve(hello.configDir) !== path.resolve(this.options.configDir)) {
            this.fail(`it read the settings in ${hello.configDir}, not ${this.options.configDir}`);
            return;
        }
        this.greeted = true;
        clearTimeout(this.helloTimer);
        this.resolveHello(hello);
    }

    private settleAll(answer: ProcessAnswer): void {
        for (const question of [...this.questions.values()]) question.settle(answer);
    }

    /** It cannot be used any more, and is ended at once. */
    private fail(problem: string): void {
        this.end(problem);
        this.child.kill("SIGKILL");
    }

    private end(problem: string | undefined): void {
        if (this.over) return;
        this.over = true;
        clearTimeout(this.helloTimer);
        this.rejectHello(new Error(problem ?? "it was told to end"));
        this.settleAll(problem === undefined ? { type: "again" } : { type: "lost", problem });
        this.options.onEnd(problem);
    }
}
