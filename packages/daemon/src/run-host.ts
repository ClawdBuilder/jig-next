// The agents the daemon starts and watches. It knows no agent: a launcher its caller hands in says how to start one, how
// to read its output and whether its first line shows it governed. The daemon checks every request itself, starts the
// agent detached with its output going to files, reads those files, and records how the run went.
//
// A run is `starting` until the agent's first line passes the launcher's check, then `running`. It ends `completed`
// or `failed` by what the agent said last, or `stopped`. A stop sends SIGTERM to the agent's process group and, ten
// seconds later, SIGKILL; before each signal the process is checked to still be the agent, by pid, start time and boot.
// When the daemon stops, its agents go on: a new daemon finds them by the same three and watches them again.
import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import type {
    AgentLauncher,
    LaunchCommand,
    LaunchSpec,
    RunEvent,
    RunRecord,
    RunWake,
} from "@clawdbuilder/jig-protocol";
import type { RunSettings } from "./config.ts";
import { readProcessIdentity, sameProcess } from "./process-identity.ts";
import type { IdentityReader } from "./process-identity.ts";
import { buildRunEnv, RunEnvError } from "./run-env.ts";
import { checkRepo, gitRunner, resolveGit, secretFolders } from "./run-git.ts";
import type { CheckRepoInput, GitRunner } from "./run-git.ts";
import { parseResumeParams, parseRunId, parseStartParams, resumePrompt } from "./run-params.ts";
import { RunRefusal } from "./run-refusal.ts";
import type { RunPatch, RunRegistry } from "./run-registry.ts";
import { spawnAgent, writeSummary } from "./run-spawn.ts";
import { StreamTail } from "./run-stream.ts";
import { writeRunTurn } from "./run-turn.ts";
import { cleanUsage, commandOf, defaultSignal, end, reasonCode, sendEnded, specOfRecord } from "./run-outcome.ts";
import { isActiveRun, runStreamFiles, SESSION_ID } from "./runs-files.ts";

export interface RunHostTuning {
    /** The environment agents' environments are built from. Default: the daemon's. */
    env?: NodeJS.ProcessEnv;
    /** The folder the daemon was started from, kept off agents' `PATH`. Default: the daemon's working folder. */
    startCwd?: string;
    home?: string;
    identity?: IdentityReader;
    /** Sends a signal to a process group. Default: `process.kill(-pid, signal)`. */
    signal?: (pid: number, signal: NodeJS.Signals) => void;
    git?: GitRunner;
    shells?: readonly string[];
    /** How often output is read. */
    tickMs?: number;
    /** How often an agent this daemon did not start is looked for. */
    watchMs?: number;
    startTimeoutMs?: number;
    stopGraceMs?: number;
    maxLineBytes?: number;
    /** Called after a run ends, with its final record. */
    onEnded?: (record: RunRecord) => void;
}

export interface RunHostOptions extends RunHostTuning {
    stateDir: string;
    configDir: string;
    settings: RunSettings;
    launchers: Readonly<Record<string, AgentLauncher>>;
    registry: RunRegistry;
    log: (message: string) => void;
    now: () => Date;
}

interface Watch {
    runId: string;
    launcher: AgentLauncher | undefined;
    spec: LaunchSpec;
    command: LaunchCommand | undefined;
    tail: StreamTail;
    child?: ChildProcess;
    exit?: { code: number | null; signal: NodeJS.Signals | null };
    result?: RunEvent;
    /** The model the agent's first line named, for the turn record. */
    model?: unknown;
    halted?: { status: "stopped" | "failed"; exitReason: string };
    killTimer?: ReturnType<typeof setTimeout>;
    startedMs: number;
    checkedMs: number;
    /** The process was gone, or another one, when this daemon first looked. */
    lostOnArrival: boolean;
}

export class RunHost {
    private readonly options: RunHostOptions;
    private readonly registry: RunRegistry;
    private readonly identity: IdentityReader;
    private readonly watches = new Map<string, Watch>();
    private readonly timer: ReturnType<typeof setInterval>;
    private closed = false;
    private secretRoots: string[] | undefined;

    constructor(options: RunHostOptions) {
        this.options = options;
        this.registry = options.registry;
        this.identity = options.identity ?? ((pid) => readProcessIdentity(pid));
        this.timer = setInterval(() => this.tick(), options.tickMs ?? 250);
        this.timer.unref();
    }

    private get env(): NodeJS.ProcessEnv {
        return this.options.env ?? process.env;
    }

    private get home(): string {
        return this.options.home ?? this.env.HOME ?? "/";
    }

    private log(runId: string, message: string): void {
        this.options.log(`run ${runId}: ${message}`);
    }

    // ---- requests --------------------------------------------------------------------------------------------------

    start(params: Record<string, unknown>): Promise<RunRecord> {
        return this.registry.mutex.run(async () => {
            this.ensureOpen();
            const start = parseStartParams(params, Object.keys(this.options.launchers));
            const launcher = this.options.launchers[start.agent] as AgentLauncher;
            const checked = await checkRepo(
                this.repoCheck(start.repo, start.profile, start.allowDirty ? "allow" : "refuse"),
            );
            const busy = this.registry.busy(start.ticket, checked.repo);
            if (busy !== undefined) throw busy;
            const spec: LaunchSpec = {
                runId: randomUUID(),
                repo: checked.repo,
                ticket: start.ticket,
                prompt: start.prompt,
                profile: start.profile,
            };
            return this.launch(launcher, spec, start.via, checked.branch);
        });
    }

    resume(params: Record<string, unknown>, wake?: RunWake): Promise<RunRecord> {
        return this.registry.mutex.run(async () => {
            this.ensureOpen();
            const asked = parseResumeParams(params);
            const old = this.registry.get(asked.runId);
            if (old === undefined) throw new RunRefusal("not-found", `no run ${asked.runId}`);
            if (isActiveRun(old)) throw new RunRefusal("not-ended", `run ${old.runId} is still ${old.status}`);
            if (old.agentSessionId === undefined) {
                throw new RunRefusal("not-found", `run ${old.runId} has no agent session to resume`);
            }
            const launcher = this.options.launchers[old.agent];
            if (launcher === undefined)
                throw new RunRefusal("no-launcher", `this daemon has no launcher for ${old.agent}`);
            const dirty = asked.allowDirty
                ? "allow"
                : old.branch === undefined
                  ? "refuse"
                  : { allowOnBranch: old.branch };
            const checked = await checkRepo(this.repoCheck(old.repo, old.profile, dirty));
            if (checked.repo !== old.repo) {
                throw new RunRefusal("repo", `${old.repo} is now ${checked.repo}: a resume needs the same folder`);
            }
            const busy = this.registry.busy(old.ticket, checked.repo);
            if (busy !== undefined) throw busy;
            const spec: LaunchSpec = {
                runId: randomUUID(),
                repo: checked.repo,
                ticket: old.ticket,
                prompt: asked.prompt ?? resumePrompt(old.ticket.key),
                resumeSessionId: old.agentSessionId,
                profile: old.profile,
            };
            return this.launch(launcher, spec, asked.via, checked.branch, old.runId, wake);
        });
    }

    get(params: Record<string, unknown>): RunRecord {
        const runId = parseRunId(params);
        const record = this.registry.get(runId);
        if (record === undefined) throw new RunRefusal("not-found", `no run ${runId}`);
        return record;
    }

    stop(params: Record<string, unknown>): Promise<RunRecord> {
        return this.registry.mutex.run(() => {
            const record = this.get(params);
            if (!isActiveRun(record))
                throw new RunRefusal("ended", `run ${record.runId} has already ended (${record.status})`);
            const watch = this.watches.get(record.runId);
            if (watch === undefined) {
                return this.registry.update(record.runId, end("stopped", "stopped", this.options.now())) ?? record;
            }
            this.halt(watch, "stopped", "stopped");
            return this.registry.get(record.runId) ?? record;
        });
    }

    /** Watches again the runs an earlier daemon left going. Call once, before the daemon says it is ready. */
    reattach(): void {
        for (const record of this.registry.active()) {
            if (record.process === undefined) {
                this.registry.update(record.runId, end("failed", "daemon-lost-before-spawn", this.options.now()));
                this.log(record.runId, "had not started when its daemon went away");
                continue;
            }
            const launcher = this.options.launchers[record.agent];
            const spec = specOfRecord(record);
            const watch = this.watch(record, launcher, spec, commandOf(launcher, spec));
            watch.startedMs = Date.parse(record.startedAt ?? record.createdAt);
            if (!sameProcess(record.process, this.identity(record.process.pid))) {
                watch.lostOnArrival = true;
                this.finish(watch);
                continue;
            }
            this.watches.set(record.runId, watch);
            this.log(record.runId, `watched again (pid ${record.process.pid})`);
        }
    }

    /** Stops watching. Never signals an agent: they outlive the daemon. */
    close(): void {
        this.closed = true;
        clearInterval(this.timer);
        for (const watch of this.watches.values()) {
            if (watch.killTimer !== undefined) clearTimeout(watch.killTimer);
            watch.tail.close();
        }
        this.watches.clear();
    }

    // ---- starting --------------------------------------------------------------------------------------------------

    private ensureOpen(): void {
        if (this.closed) throw new RunRefusal("stopping", "the daemon is stopping");
    }

    private forbidden(profile: Readonly<Record<string, string>>): string[] {
        const { stateDir, configDir } = this.options;
        this.secretRoots ??= secretFolders({ home: this.home, stateDir, configDir, env: this.env });
        const profilePaths = Object.values(profile).filter((value) => path.isAbsolute(value));
        return [stateDir, configDir, ...profilePaths, ...this.secretRoots];
    }

    private repoCheck(repo: string, profile: Readonly<Record<string, string>>, dirty: CheckRepoInput["dirty"]) {
        let git = this.options.git;
        if (git === undefined) {
            const found = path.isAbsolute(repo) ? resolveGit(this.env.PATH, path.resolve(repo)) : undefined;
            if (found === undefined) throw new RunRefusal("repo", "git was not found on the daemon's PATH");
            git = gitRunner(found, this.home);
        }
        return { repo, home: this.home, forbidden: this.forbidden(profile), git, dirty };
    }

    private runEnv(spec: LaunchSpec, additions: Readonly<Record<string, string>>): Record<string, string> {
        try {
            return buildRunEnv({
                env: this.env,
                startCwd: this.options.startCwd ?? process.cwd(),
                repo: spec.repo,
                stateDir: this.options.stateDir,
                configDir: this.options.configDir,
                runId: spec.runId,
                ticket: spec.ticket.key,
                additions,
                ...(this.options.shells === undefined ? {} : { shells: this.options.shells }),
            });
        } catch (error) {
            if (error instanceof RunEnvError) throw new RunRefusal("preflight", error.message);
            throw error;
        }
    }

    private async launch(
        launcher: AgentLauncher,
        spec: LaunchSpec,
        via: RunRecord["startedBy"]["via"],
        branch: string | undefined,
        resumedFrom?: string,
        wake?: RunWake,
    ): Promise<RunRecord> {
        const problems = await launcher.preflight(spec, this.runEnv(spec, {}));
        if (problems.length > 0) throw new RunRefusal("preflight", problems.join("; "));
        this.ensureOpen();
        const command = launcher.command(spec, this.runEnv(spec, {}));
        if (
            !path.isAbsolute(command.file) ||
            command.args.some((arg) => typeof arg !== "string" || arg.includes("\0"))
        ) {
            throw new RunRefusal(
                "preflight",
                "the launcher gave a command that is not an absolute program with plain arguments",
            );
        }
        const env = this.runEnv(spec, command.env);
        const record = this.registry.reserve({
            runId: spec.runId,
            agent: launcher.agent,
            ticket: spec.ticket,
            repo: spec.repo,
            profile: spec.profile,
            startedBy: { via },
            ...(branch === undefined ? {} : { branch }),
            ...(resumedFrom === undefined ? {} : { resumedFrom }),
            ...(wake === undefined ? {} : { wake }),
        });
        const watch = this.watch(record, launcher, spec, command);
        let child: ChildProcess;
        try {
            child = spawnAgent({
                stateDir: this.options.stateDir,
                runId: spec.runId,
                cwd: spec.repo,
                prompt: spec.prompt,
                command,
                env,
            });
        } catch (error) {
            this.log(spec.runId, `could not start: ${(error as Error).message}`);
            return this.registry.update(spec.runId, end("failed", "spawn-failed", this.options.now())) ?? record;
        }
        child.on("error", (error) => this.log(spec.runId, `the agent's process: ${error.message}`));
        const pid = child.pid;
        if (pid === undefined)
            return this.registry.update(spec.runId, end("failed", "spawn-failed", this.options.now())) ?? record;
        // In the same tick as the spawn: a daemon that dies after this still finds its agent.
        const session =
            command.sessionId !== undefined && SESSION_ID.test(command.sessionId) ? command.sessionId : undefined;
        const started = this.registry.update(spec.runId, {
            process: this.identity(pid) ?? { pid, startTime: "", bootId: "" },
            startedAt: this.options.now().toISOString(),
            ...(session === undefined ? {} : { agentSessionId: session }),
        });
        watch.child = child;
        child.once("exit", (code, signal) => {
            watch.exit = { code, signal };
        });
        this.watches.set(spec.runId, watch);
        this.log(spec.runId, `started ${launcher.agent} on ${spec.ticket.key} in ${spec.repo} (pid ${pid})`);
        return started ?? record;
    }

    private watch(
        record: RunRecord,
        launcher: AgentLauncher | undefined,
        spec: LaunchSpec,
        command: LaunchCommand | undefined,
    ): Watch {
        return {
            runId: record.runId,
            launcher,
            spec,
            command,
            tail: new StreamTail(runStreamFiles(this.options.stateDir, record.runId).stream, this.options.maxLineBytes),
            startedMs: Date.now(),
            checkedMs: 0,
            lostOnArrival: false,
        };
    }

    // ---- watching --------------------------------------------------------------------------------------------------

    private tick(): void {
        if (this.closed) return;
        for (const watch of [...this.watches.values()]) {
            try {
                this.step(watch);
            } catch (error) {
                this.log(watch.runId, `watching failed: ${(error as Error).message}`);
            }
        }
    }

    private step(watch: Watch): void {
        watch.tail.read((line) => this.onLine(watch, line));
        const record = this.registry.get(watch.runId);
        if (record === undefined || !isActiveRun(record)) {
            this.forget(watch);
            return;
        }
        if (watch.halted === undefined && watch.tail.fileSize() > this.options.settings.streamCapMiB * 1024 * 1024) {
            this.halt(watch, "failed", "stream-cap");
        }
        const startTimeout = this.options.startTimeoutMs ?? 30_000;
        if (watch.halted === undefined && record.status === "starting" && Date.now() - watch.startedMs > startTimeout) {
            this.halt(watch, "failed", "no-init");
        }
        if (watch.child !== undefined) {
            if (watch.exit !== undefined) this.finish(watch);
            return;
        }
        if (Date.now() - watch.checkedMs < (this.options.watchMs ?? 2000)) return;
        watch.checkedMs = Date.now();
        if (record.process === undefined || !sameProcess(record.process, this.identity(record.process.pid))) {
            this.finish(watch);
        }
    }

    private onLine(watch: Watch, line: string): void {
        let event: RunEvent | undefined;
        try {
            event = watch.launcher?.parseLine(line);
        } catch {
            return;
        }
        if (event?.kind === "result") watch.result = event;
        if (event?.kind === "init") watch.model = event.detail?.model;
        if (event?.kind !== "init" || watch.launcher === undefined || watch.halted !== undefined) return;
        if (this.registry.get(watch.runId)?.status !== "starting") return;
        let problem: string | undefined;
        try {
            problem =
                watch.command === undefined ? "no-command" : watch.launcher.attest(event, watch.spec, watch.command);
        } catch {
            problem = "attest-failed";
        }
        if (problem !== undefined) {
            this.halt(watch, "failed", reasonCode(`not-governed:${problem}`));
            return;
        }
        const session = event.sessionId !== undefined && SESSION_ID.test(event.sessionId) ? event.sessionId : undefined;
        this.registry.update(watch.runId, {
            status: "running",
            ...(session === undefined ? {} : { agentSessionId: session }),
        });
        this.log(watch.runId, "running, governed");
    }

    /** Sends a signal to the agent's group, only if its process is still the agent. */
    private signal(watch: Watch, signal: NodeJS.Signals): boolean {
        const recorded = this.registry.get(watch.runId)?.process;
        if (recorded === undefined) return false;
        if (!sameProcess(recorded, this.identity(recorded.pid))) {
            this.log(watch.runId, `process ${recorded.pid} is not the agent any more, so it was not sent ${signal}`);
            return false;
        }
        try {
            (this.options.signal ?? defaultSignal)(recorded.pid, signal);
            return true;
        } catch (error) {
            this.log(watch.runId, `${signal} failed: ${(error as Error).message}`);
            return false;
        }
    }

    private halt(watch: Watch, status: "stopped" | "failed", exitReason: string): void {
        if (watch.halted !== undefined) return;
        watch.halted = { status, exitReason };
        this.log(watch.runId, `stopping (${exitReason})`);
        if (!this.signal(watch, "SIGTERM")) return;
        watch.killTimer = setTimeout(() => {
            watch.killTimer = undefined;
            if (!this.closed && this.watches.has(watch.runId)) this.signal(watch, "SIGKILL");
        }, this.options.stopGraceMs ?? 10_000);
        watch.killTimer.unref();
    }

    private forget(watch: Watch): void {
        if (watch.killTimer !== undefined) clearTimeout(watch.killTimer);
        watch.tail.close();
        this.watches.delete(watch.runId);
    }

    private finish(watch: Watch): void {
        watch.tail.read((line) => this.onLine(watch, line), true);
        this.forget(watch);
        const record = this.registry.get(watch.runId);
        if (record === undefined || !isActiveRun(record)) return;
        const { result, exit } = watch;
        const outcome = this.outcome(watch);
        const usage = cleanUsage(result?.usage);
        const patch: RunPatch = {
            ...end(outcome.status, outcome.exitReason, this.options.now()),
            ...(typeof exit?.code === "number" ? { exitCode: exit.code } : {}),
            ...(typeof exit?.signal === "string" ? { exitSignal: exit.signal } : {}),
            ...(usage === undefined ? {} : { usage }),
            ...(Number.isSafeInteger(result?.denials) && (result?.denials as number) >= 0
                ? { denials: result?.denials as number }
                : {}),
            ...(watch.tail.skipped > 0 ? { skippedLines: watch.tail.skipped } : {}),
        };
        const ended = this.registry.update(watch.runId, patch);
        try {
            writeSummary(this.options.stateDir, watch.runId, result);
            if (ended !== undefined && usage !== undefined) {
                writeRunTurn(this.options.stateDir, ended, usage, watch.model, this.options.now());
            }
        } catch (error) {
            this.log(watch.runId, `its summary or turn record was not written: ${(error as Error).message}`);
        }
        this.log(watch.runId, `${outcome.status}${outcome.exitReason === undefined ? "" : ` (${outcome.exitReason})`}`);
        if (ended !== undefined) sendEnded(this.options.onEnded, ended);
    }

    private outcome(watch: Watch): { status: "completed" | "failed" | "stopped"; exitReason?: string } {
        if (watch.halted !== undefined) return watch.halted;
        if (watch.result !== undefined) {
            if (watch.result.ok === true) return { status: "completed" };
            return { status: "failed", exitReason: reasonCode(watch.result.failure ?? "agent-error") };
        }
        return { status: "stopped", exitReason: watch.lostOnArrival ? "daemon-lost" : "exited-without-result" };
    }
}
