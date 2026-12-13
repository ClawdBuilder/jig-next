// The seam between the daemon, which owns runs and knows no agent, and one agent's launcher, which knows how to start that
// agent governed. Types only: the daemon is handed launchers by its caller and never imports an adapter.
import type { RunUsage, TicketRef } from "./runs.ts";

/** What one start or resume asks for, after the daemon has checked it. */
export interface LaunchSpec {
    readonly runId: string;
    /** The checkout's real top-level folder, also the agent's working folder. */
    readonly repo: string;
    readonly ticket: TicketRef;
    readonly prompt: string;
    /** The agent session a resume continues. */
    readonly resumeSessionId?: string;
    /** The launcher's own settings for this run, such as a profile folder. Kept on the run, so a resume reuses them. */
    readonly profile: Readonly<Record<string, string>>;
}

/** How to start the agent. `env` holds only what the launcher adds to the environment the daemon built; the daemon
 *  refuses a name it does not allow. The prompt is never in `args`: the daemon gives it on standard input. */
export interface LaunchCommand {
    readonly file: string;
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    /** The session id the agent will report, when the launcher chose it. */
    readonly sessionId?: string;
}

/** One line of the agent's output, as much as the daemon needs of it. `init` is the agent saying how it started;
 *  `result` is the end of its work. Text in `summary` and `errors` is redacted by the launcher. */
export interface RunEvent {
    readonly kind: "init" | "result" | "other";
    readonly sessionId?: string;
    readonly ok?: boolean;
    readonly usage?: RunUsage;
    readonly denials?: number;
    readonly summary?: string;
    readonly errors?: readonly string[];
    /** A short code for why the agent could not start, such as `resume_target_not_found`. */
    readonly failure?: string;
    /** The init line as the launcher read it, for `attest`. */
    readonly detail?: Readonly<Record<string, unknown>>;
}

/** One agent's launcher. */
export interface AgentLauncher {
    readonly agent: string;
    /** Checks run before every start and resume. Each string is one problem; none means go. */
    preflight(spec: LaunchSpec, env: Readonly<Record<string, string>>): Promise<string[]>;
    /** Pure: the program, its arguments and the variables it adds. */
    command(spec: LaunchSpec, baseEnv: Readonly<Record<string, string>>): LaunchCommand;
    /** Pure, and never throws: undefined for a line it does not know. */
    parseLine(line: string): RunEvent | undefined;
    /** Whether the init line shows the agent governed: a problem in a short code, or undefined. */
    attest(init: RunEvent, spec: LaunchSpec, command: LaunchCommand): string | undefined;
}
