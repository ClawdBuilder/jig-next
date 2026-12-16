// What the workbench can do about runs, built by the CLI because starting, stopping and continuing an agent go to the Jig
// daemon, which `packages/ui` never imports. The daemon is the same one `jig work` and `jig runs` ask, over the same control
// socket: a workbench the daemon serves asks its own process, and a `jig ui` of its own asks the daemon that runs beside it.
// Whichever it is, the controls exist only while that daemon answers and reads the same `jig.json`; otherwise the page is told
// why and shows the commands instead. Nothing here starts an agent but `startWork`, the function `jig work` calls, so the
// daemon's refusals (the profile is not set up, too many runs, one run for a ticket and for a checkout) come back as they are.
//
// What keeps a start safe, beyond the page's session (the server checked that, and the page's Origin):
//   - it takes two steps. `preview` checks the ticket, the folder and the profile, starts nothing, and gives a token that is
//     good for five minutes, once, and holds the exact ticket, folder, message and profile that were shown. `start` takes
//     nothing but the token, so nothing starts that was not shown;
//   - the token is spent the moment it is used, whatever comes next, so a second click starts nothing;
//   - the profile is looked up again at the start: a changed `jig.json` ends the review;
//   - the workbench never reads `CLAUDE_CONFIG_DIR`: a daemon's environment is not the person's shell.
import { randomBytes } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { LAUNCHER_AGENT } from "@clawdbuilder/jig-claude-code";
import type { RunRecord } from "@clawdbuilder/jig-protocol";
import type {
    UiRunPlan,
    UiRunPreview,
    UiRunRequest,
    UiRunResult,
    UiRuns,
    UiRunsController,
    UiRunsControl,
} from "@clawdbuilder/jig-ui";
import { expandHome } from "./context.ts";
import type { CliContext } from "./context.ts";
import { messageOf } from "./errors.ts";
import { asking, CACHE_MS, connectForRuns, RunsError, untilStarted } from "./runs-client.ts";
import type { RunsDaemon } from "./runs-client.ts";
import { shellWord } from "./shell-word.ts";
import { detailOf, listOf, runOf } from "./ui-runs-read.ts";
import { claudeProfile, resumeWork, startWork } from "./work-start.ts";
import type { Profile } from "./work-start.ts";

/** How long a review may be started after. */
export const TOKEN_LIFETIME_MS = 5 * 60_000;
const MAX_PENDING = 8;
/** How long a start or a reply waits to hear that the agent runs governed, before it answers with the run as it is. */
const START_WAIT_MS = 5000;

/** What a start does, said once, by agent: the page lays these under the facts of the review. */
const WILL: Readonly<Record<string, readonly string[]>> = {
    [LAUNCHER_AGENT]: [
        "It runs in the background with no terminal, and keeps going if you close this page.",
        "It may edit files in the checkout.",
        "Every question it would ask, Claude Code's or Jig's, is answered no.",
        "Jig's rules judge every call it makes. A call that would need your yes is refused, not asked.",
    ],
};

interface Pending {
    ticket: string;
    repo: string;
    prompt: string | undefined;
    profile: Profile;
    expires: number;
}

export interface RunsControllerOptions {
    /** What every command the page shows needs when `jig.json` is not in the usual place. */
    configFlag?: string;
    /** How the daemon is reached. Default: `connectForRuns`. For tests. */
    connect?: (ctx: CliContext, warnAbout: (message: string) => void) => Promise<RunsDaemon>;
    /** How long a start or a reply waits for the agent to show it runs governed. */
    startWaitMs?: number;
}

type Reached = { daemon: RunsDaemon; note?: string } | { problem: string };

const sentence = (text: string): string => {
    const clean = text
        .replace(/^warning: /, "")
        .replace(/^the daemon refused [a-z.]+: /, "")
        .trim();
    const first = `${clean.charAt(0).toUpperCase()}${clean.slice(1)}`;
    return /[.!?)`]$/.test(first) ? first : `${first}.`;
};

/** What a daemon that cannot be used is told as to the person, by the reason the client gave. */
function problemOf(error: unknown): string {
    if (error instanceof RunsError) {
        if (error.reason === "no-daemon") return "No Jig daemon runs for this state folder.";
        if (error.reason === "starting") return "The Jig daemon is starting. Try again in a moment.";
        return sentence(error.message);
    }
    return sentence(messageOf(error));
}

/** The status a refusal is answered with: a request that is wrong, a run that is not there, or a state that is not right. */
function statusOf(reason: string | undefined): 400 | 404 | 409 | 503 {
    if (reason === "bad-request") return 400;
    if (reason === "not-found") return 404;
    if (reason === "stopping" || reason === "no-daemon" || reason === "starting" || reason === "unreachable")
        return 503;
    return 409;
}

export function createRunsController(ctx: CliContext, options: RunsControllerOptions = {}): UiRunsController {
    const connect = options.connect ?? connectForRuns;
    const startWait = options.startWaitMs ?? START_WAIT_MS;
    const pending = new Map<string, Pending>();

    const prune = (): void => {
        const now = ctx.now().getTime();
        for (const [token, one] of pending) if (one.expires <= now) pending.delete(token);
        // Oldest first: a new review makes room by ending the oldest.
        while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value as string);
    };

    async function reach(): Promise<Reached> {
        const notes: string[] = [];
        try {
            const daemon = await connect(ctx, (message) => notes.push(message));
            return { daemon, ...(notes[0] === undefined ? {} : { note: sentence(notes[0]) }) };
        } catch (error) {
            return { problem: problemOf(error) };
        }
    }

    const refuse = (status: 400 | 404 | 409 | 410 | 500 | 503, message: string): UiRunResult => ({
        ok: false,
        status,
        message,
    });

    /** What the daemon refused, in the person's words, with the way round a refusal the page cannot go. */
    function refusal(error: unknown, again: string): UiRunResult {
        if (!(error instanceof RunsError)) return refuse(500, "The daemon could not be asked. Nothing was changed.");
        const flag = options.configFlag === undefined ? "" : ` ${options.configFlag}`;
        const way =
            error.reason === "dirty"
                ? ` The workbench does not start on uncommitted changes. To allow it, run \`${again}${flag} --allow-dirty\` in a terminal.`
                : "";
        return refuse(statusOf(error.reason), `${problemOf(error)}${way}`);
    }

    /** The run as it stands once the agent has had a moment to show it runs governed. A daemon that stops answering now
     *  does not undo a start: the run is as it was last seen. */
    async function settled(daemon: RunsDaemon, started: RunRecord): Promise<RunRecord> {
        try {
            return await untilStarted(daemon, started, startWait);
        } catch {
            return started;
        }
    }

    const done = (record: RunRecord, note?: string): UiRunResult => ({
        ok: true,
        run: runOf(record),
        ...(note === undefined ? {} : { note }),
    });

    /** The note for a run that is not yet known to run governed. */
    const unsure = (record: RunRecord): string | undefined =>
        record.status === "starting"
            ? "It has not yet shown that it runs under Jig's rules. Its state on this page changes when it does."
            : undefined;

    /** The folder a start would use: where it is for real, or why it cannot be. */
    function folderOf(repo: string): { repo: string } | { problem: string } {
        const full = path.resolve(expandHome(repo, ctx.home));
        let real: string;
        try {
            real = realpathSync(full);
        } catch {
            return { problem: `There is no folder ${full}.` };
        }
        try {
            if (!statSync(real).isDirectory()) return { problem: `${real} is not a folder.` };
        } catch {
            return { problem: `${real} cannot be looked at.` };
        }
        return { repo: real };
    }

    /** The profile a start uses, or why none can be named. */
    function profileOf(): Profile | { problem: string } {
        try {
            return claudeProfile(ctx, undefined, { environment: false });
        } catch (error) {
            return { problem: sentence(messageOf(error)) };
        }
    }

    return {
        async list(): Promise<UiRuns> {
            const reached = await reach();
            const control: UiRunsControl =
                "problem" in reached
                    ? { available: false, reason: reached.problem }
                    : {
                          available: true,
                          agent: LAUNCHER_AGENT,
                          ...(reached.note === undefined ? {} : { note: reached.note }),
                      };
            return {
                ...listOf(ctx.stateDir),
                control,
                cacheMs: CACHE_MS,
                ...(options.configFlag === undefined ? {} : { configFlag: options.configFlag }),
            };
        },

        detail: (id) => detailOf(ctx.stateDir, id),

        async stop(id): Promise<UiRunResult> {
            const reached = await reach();
            if ("problem" in reached) return refuse(503, reached.problem);
            try {
                const { daemon } = reached;
                return done(await asking(() => daemon.runs.stop(id)));
            } catch (error) {
                return refusal(error, "jig runs stop");
            }
        },

        async reply(id, message): Promise<UiRunResult> {
            const reached = await reach();
            if ("problem" in reached) return refuse(503, reached.problem);
            try {
                const started = await resumeWork(reached.daemon, { runId: id, prompt: message, via: "socket" });
                const run = await settled(reached.daemon, started);
                return done(run, unsure(run) ?? reached.note);
            } catch (error) {
                return refusal(error, `jig runs resume ${id.slice(0, 8)}`);
            }
        },

        async preview(request: UiRunRequest): Promise<UiRunPreview> {
            const problems: string[] = [];
            const folder = folderOf(request.repo);
            if ("problem" in folder) problems.push(folder.problem);
            const profile = profileOf();
            if ("problem" in profile) problems.push(profile.problem);
            const reached = await reach();
            if ("problem" in reached) problems.push(reached.problem);
            if (problems.length > 0 || "problem" in folder || "problem" in profile) return { problems };
            prune();
            const token = randomBytes(24).toString("base64url");
            pending.set(token, {
                ticket: request.ticket,
                repo: folder.repo,
                prompt: request.prompt,
                profile,
                expires: ctx.now().getTime() + TOKEN_LIFETIME_MS,
            });
            const plan: UiRunPlan = {
                agent: LAUNCHER_AGENT,
                ticket: request.ticket,
                checkout: folder.repo,
                ...(request.prompt === undefined ? {} : { message: request.prompt }),
                profile: { dir: profile.dir, from: profile.from },
                will: [...(WILL[LAUNCHER_AGENT] ?? [])],
            };
            return { problems: [], plan, token };
        },

        async start(token): Promise<UiRunResult> {
            // Single use: it is gone whatever comes next, so a refused start asks for a new review.
            const one = pending.get(token);
            pending.delete(token);
            if (one === undefined || one.expires <= ctx.now().getTime()) {
                return refuse(410, "This review has expired or was already used. Review the start again.");
            }
            const profile = profileOf();
            if ("problem" in profile) return refuse(409, `${profile.problem} Nothing was started.`);
            if (profile.dir !== one.profile.dir) {
                return refuse(
                    409,
                    "The Claude Code profile changed since you reviewed this start. Nothing was started. Review it again.",
                );
            }
            const reached = await reach();
            if ("problem" in reached) return refuse(503, reached.problem);
            try {
                const started = await startWork(reached.daemon, {
                    agent: LAUNCHER_AGENT,
                    ticket: one.ticket,
                    repo: one.repo,
                    ...(one.prompt === undefined ? {} : { prompt: one.prompt }),
                    profile: one.profile,
                    via: "socket",
                });
                const run = await settled(reached.daemon, started);
                return done(run, unsure(run) ?? reached.note);
            } catch (error) {
                return refusal(error, `jig work ${one.ticket} --repo ${shellWord(one.repo)}`);
            }
        },
    };
}
