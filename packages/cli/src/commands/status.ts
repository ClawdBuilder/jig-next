// `jig status`: where Jig's settings and state are, what they turn on, and what today's records count. It only reads.
import { readWatchRecords } from "@clawdbuilder/jig-daemon/watches-files";
import { describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import { agentReport, detectAll } from "../adapters.ts";
import type { Detection } from "../adapters.ts";
import { booleanFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { daemonAutostart, daemonSummary, describeAutostart, describeDaemon } from "../daemon-report.ts";
import { count, say, warn, writeJson } from "../output.ts";
import { describePin, pinReport } from "../pin-files.ts";
import { connectorReport, upstreamReport } from "../settings.ts";
import { describeWatches, watchCounts } from "../watch-report.ts";
import { readRecords, summarizeRecords } from "./records-read.ts";

async function collect(ctx: CliContext) {
    const jig = loadPolicyConfig({ file: ctx.configFile.file });
    const agents = await detectAll(ctx.adapters, ctx.env);
    const now = ctx.now();
    const today = readRecords(ctx.stateDir, { days: 1, now });
    const { calls, decisions, blocked, errors, turns } = summarizeRecords(today.records);
    return {
        jig,
        agents,
        skippedFiles: today.skippedFiles,
        upstreams: upstreamReport(jig, ctx.stateDir),
        connectors: connectorReport(jig),
        daemon: daemonSummary(ctx.stateDir),
        autostart: daemonAutostart({
            stateDir: ctx.stateDir,
            configDir: ctx.configDir,
            home: ctx.home,
            env: ctx.env,
            ...(ctx.service?.platform === undefined ? {} : { platform: ctx.service.platform }),
        }),
        watches: watchCounts(readWatchRecords(ctx.stateDir)),
        records: { date: now.toISOString().slice(0, 10), calls, decisions, blocked, errors, turns },
    };
}

type Collected = Awaited<ReturnType<typeof collect>>;

function agentLine({ registered, installation, problem }: Detection): string {
    const name = registered.adapter.name;
    if (problem !== undefined) return `${name}: could not be looked for (${problem})`;
    if (installation === undefined) return `${name}: not detected`;
    const version = installation.version === undefined ? "" : ` ${installation.version}`;
    const detail = installation.detail === undefined ? "" : ` (${installation.detail})`;
    return `${name}${version}: detected${detail}`;
}

function print(
    ctx: CliContext,
    { jig, agents, upstreams, connectors, daemon, autostart, watches, records }: Collected,
): void {
    const out = (line = "") => say(ctx.io, line);
    const extended = jig.files.filter((file) => file !== jig.configFile);
    out(`config    ${jig.configFile}${jig.exists ? "" : " (not there: the defaults apply)"}`);
    for (const file of extended) out(`extends   ${file}`);
    out(`problems  ${jig.problems.length}${jig.problems.length === 0 ? "" : " (see `jig doctor`)"}`);
    out(`state     ${ctx.stateDir}`);
    out(`daemon    ${describeDaemon(daemon)}`);
    if (autostart !== null) out(`autostart ${describeAutostart(autostart)}`);
    out(`watches   ${describeWatches(watches)}`);
    out(`secrets   ${jig.secrets.backends.join(", ") || "no backend is on"}`);
    for (const agent of agents) out(`agent     ${agentLine(agent)}`);
    for (const { name, environment, pin } of upstreams.entries) {
        out(`upstream  ${name} (${environment ?? "no environment"}): ${describePin(pin)}`);
    }
    for (const { name, module } of connectors.entries) out(`connector ${name}: ${module}`);
    const sectionProblems = upstreams.problems.length + connectors.problems.length;
    if (sectionProblems > 0) out(`sections  ${count(sectionProblems, "problem")} (see \`jig doctor\`)`);
    const { date, calls, decisions, blocked, errors, turns } = records;
    out(
        `today     ${date} (UTC): ${count(calls, "call")}, ${count(decisions, "decision")}, ${blocked} blocked, ${count(errors, "error")}, ${count(turns, "turn")}`,
    );
}

export async function statusCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const collected = await collect(ctx);
    for (const file of collected.skippedFiles) warn(ctx.io, `warning: ${file} is too large or unreadable; not counted`);
    if (!booleanFlag(args, "json")) {
        print(ctx, collected);
        return 0;
    }
    const { jig, agents, upstreams, connectors, daemon, autostart, watches, records } = collected;
    writeJson(ctx.io, {
        schema: 1,
        configFile: { path: jig.configFile, exists: jig.exists, source: ctx.configFile.source },
        extendsFiles: jig.files.filter((file) => file !== jig.configFile),
        problemCount: jig.problems.length,
        problems: jig.problems.map(describeProblem),
        stateDir: ctx.stateDir,
        secretBackends: jig.secrets.backends,
        agents: agents.map(agentReport),
        upstreams: upstreams.entries.map(({ pin, ...entry }) => ({ ...entry, pin: pinReport(pin) })),
        upstreamProblems: upstreams.problems,
        connectors: connectors.entries,
        connectorProblems: connectors.problems,
        daemon,
        autostart,
        watches,
        records,
    });
    return 0;
}
