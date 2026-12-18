// `jig work <TICKET> --repo <path>`: asks the Jig daemon to start a coding agent on a ticket, in a checkout, and says
// once it runs governed. The daemon checks everything again itself (the ticket, the checkout, its git settings, the
// agent's setup), starts the agent detached and keeps it going after this command, and after the daemon, ends.
import path from "node:path";
import { LAUNCHER_AGENT } from "@clawdbuilder/jig-claude-code";
import { canonicalTicketKey } from "@clawdbuilder/jig-protocol";
import { booleanFlag, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { UsageError } from "../errors.ts";
import { say, writeJson } from "../output.ts";
import { connectForRuns, sayStarted, startedWell, untilStarted } from "../runs-client.ts";
import { claudeProfile, startWork } from "../work-start.ts";

export async function workCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const [written] = args.positionals;
    if (written === undefined) throw new UsageError("name the ticket: jig-v2 work <TICKET> --repo <path>");
    const ticket = canonicalTicketKey(written);
    if (ticket === undefined) throw new UsageError(`"${written}" is not a ticket key`);
    const repoFlag = stringFlag(args, "repo");
    if (repoFlag === undefined)
        throw new UsageError("--repo <path> is needed: the top folder of the checkout to work in");
    const agent = stringFlag(args, "agent") ?? LAUNCHER_AGENT;
    const profileFlag = stringFlag(args, "claude-config-dir");
    if (profileFlag !== undefined && agent !== LAUNCHER_AGENT) {
        throw new UsageError(`--claude-config-dir is for ${LAUNCHER_AGENT} only`);
    }
    const profile = agent === LAUNCHER_AGENT ? claudeProfile(ctx, profileFlag) : undefined;
    const prompt = stringFlag(args, "prompt");
    const json = booleanFlag(args, "json");
    if (profile !== undefined && !json) say(ctx.io, `Claude Code profile: ${profile.dir} (from ${profile.from})`);
    const daemon = await connectForRuns(ctx);
    const started = await startWork(daemon, {
        agent,
        ticket,
        repo: path.resolve(ctx.cwd, repoFlag),
        ...(prompt === undefined ? {} : { prompt }),
        ...(profile === undefined ? {} : { profile }),
        ...(booleanFlag(args, "allow-dirty") ? { allowDirty: true } : {}),
        via: "cli",
    });
    const record = await untilStarted(daemon, started);
    if (json) writeJson(ctx.io, { schema: 1, run: record, ...(profile === undefined ? {} : { profile }) });
    else sayStarted(ctx, record);
    return startedWell(record) ? 0 : 1;
}
