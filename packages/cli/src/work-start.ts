// What `jig work` and the workbench's Start both do, so that they cannot differ: which Claude Code profile a run uses, and the
// one request that asks the daemon to start it. The daemon checks everything again itself (the ticket, the checkout, its git
// settings, the profile, how many runs go, one run for a ticket and for a checkout), so the same refusals come back to
// whichever asked.
import { realpathSync } from "node:fs";
import path from "node:path";
import { folderOption, readClaudeLaunchSettings } from "@clawdbuilder/jig-claude-code";
import type { RunRecord } from "@clawdbuilder/jig-protocol";
import type { CliContext } from "./context.ts";
import { asking, RunsError } from "./runs-client.ts";
import type { RunsDaemon } from "./runs-client.ts";

export interface Profile {
    /** Claude Code's profile folder the run uses. */
    dir: string;
    /** Where it came from. */
    from: string;
}

export interface ProfileOptions {
    /**
     * Whether this shell's `CLAUDE_CONFIG_DIR` may name the profile. `jig work` says yes: it runs in the person's shell. The
     * workbench says no: it may be served by a daemon whose environment is not the person's shell.
     */
    environment?: boolean;
}

/** Claude Code's profile for a run: the flag, else `agents.claude-code.configDir`, else this shell's
 *  `CLAUDE_CONFIG_DIR`, else `~/.claude`. The daemon's own environment never decides it. */
export function claudeProfile(ctx: CliContext, flag: string | undefined, options: ProfileOptions = {}): Profile {
    const real = (dir: string): string => {
        try {
            return realpathSync(dir);
        } catch {
            return dir;
        }
    };
    const given = folderOption(flag, ctx.home);
    if (given !== undefined) return { dir: real(path.resolve(ctx.cwd, given)), from: "--claude-config-dir" };
    const { settings, problems } = readClaudeLaunchSettings(ctx.configDir, ctx.home);
    if (problems.length > 0) throw new RunsError(`jig.json: ${problems.join("; ")}`);
    if (settings.configDir !== undefined) {
        return { dir: real(settings.configDir), from: "agents.claude-code.configDir in jig.json" };
    }
    if (options.environment !== false) {
        const named = folderOption(ctx.env.CLAUDE_CONFIG_DIR, ctx.home);
        if (named !== undefined) return { dir: real(path.resolve(ctx.cwd, named)), from: "CLAUDE_CONFIG_DIR" };
    }
    return { dir: real(path.join(ctx.home, ".claude")), from: "the default" };
}

export interface WorkRequest {
    agent: string;
    /** The ticket key, as `canonicalTicketKey` writes it. */
    ticket: string;
    /** The checkout's absolute path. */
    repo: string;
    prompt?: string;
    /** Left out for an agent with no profile. */
    profile?: Profile;
    allowDirty?: boolean;
    via: "cli" | "socket";
}

/** Asks the daemon to start the run. A refusal rejects with a `RunsError` that keeps the daemon's reason. */
export function startWork(daemon: RunsDaemon, request: WorkRequest): Promise<RunRecord> {
    return asking(() =>
        daemon.runs.start({
            agent: request.agent,
            ticket: request.ticket,
            repo: request.repo,
            ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
            ...(request.profile === undefined ? {} : { profile: { claudeConfigDir: request.profile.dir } }),
            ...(request.allowDirty === true ? { allowDirty: true } : {}),
            via: request.via,
        }),
    );
}

export interface ResumeRequest {
    runId: string;
    prompt?: string;
    allowDirty?: boolean;
    via: "cli" | "socket";
}

/** Asks the daemon to continue a run that ended, in its checkout and with its profile. */
export function resumeWork(daemon: RunsDaemon, request: ResumeRequest): Promise<RunRecord> {
    return asking(() =>
        daemon.runs.resume({
            runId: request.runId,
            ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
            ...(request.allowDirty === true ? { allowDirty: true } : {}),
            via: request.via,
        }),
    );
}
