// `jig doctor`: what is wrong with the settings and with each agent's setup, and what to do about each thing. It changes
// nothing, starts no upstream server and imports no connector.
import {
    conditionProblem,
    configuredAgentConfigDir,
    describeProblem,
    gitSectionOf,
    loadPolicyConfig,
    readGitRules,
    usagePricesOf,
} from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { DoctorLine } from "@clawdbuilder/jig-protocol";
import { agentProfileMeta } from "../agent-profiles.ts";
import { adapterNamed, adapterNames, agentReport, detectAll } from "../adapters.ts";
import type { Detection } from "../adapters.ts";
import { booleanFlag, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { daemonDoctorLines } from "../daemon-report.ts";
import { messageOf } from "../errors.ts";
import { count, field, heading, say, writeJson } from "../output.ts";
import { connectorReport, upstreamReport } from "../settings.ts";
import type { SectionReport, UpstreamReport } from "../settings.ts";
import { watchDoctorLines } from "../watch-report.ts";

export type AgentDoctorLine = DoctorLine & { agent?: string };

const CONFIG_LABEL = "Jig configuration";

/** The label and the wording are those an adapter uses for the same facts, so that each is said once. */
function configLines(jig: LoadedPolicyConfig): DoctorLine[] {
    const extended = jig.files.filter((file) => file !== jig.configFile);
    const lines: DoctorLine[] = jig.problems.map((problem) => ({
        status: "error",
        label: CONFIG_LABEL,
        detail: describeProblem(problem),
        fix: `Fix ${problem.source}. Until then only reads go on`,
    }));
    if (lines.length === 0 && !jig.exists) {
        const detail = `there is no ${jig.configFile}, so the defaults apply`;
        lines.push({ status: "warn", label: CONFIG_LABEL, detail, fix: "Run `jig setup`" });
    } else if (lines.length === 0) {
        const more = extended.length === 0 ? "" : ` and ${extended.length} extended file(s)`;
        lines.push({ status: "ok", label: CONFIG_LABEL, detail: `${jig.configFile}${more}` });
    }
    const broken = new Set(jig.problems.map((problem) => problem.source));
    for (const file of extended) {
        if (!broken.has(file)) lines.push({ status: "ok", label: "Extended policy file", detail: file });
    }
    return lines;
}

/** A section the gateway would leave out. Defaults that are not complete on their own are not yet your mistake. */
function sectionProblemLines(label: string, report: SectionReport<unknown>): DoctorLine[] {
    return report.problems.map((detail) => ({
        status: report.yours ? "error" : "warn",
        label,
        detail,
        fix: "Fix the section; until then the gateway leaves all of it out",
    }));
}

/**
 * The git rules the hook enforces: what is set, or why a rule cannot be read. A rule that cannot be read refuses the git
 * commands it would judge, so it is an error here and not a quiet pass.
 */
function gitRuleLines(jig: LoadedPolicyConfig): DoctorLine[] {
    const rules = readGitRules(gitSectionOf(jig));
    const problems = Object.values(rules.problems).flat();
    if (problems.length > 0) {
        return problems.map((detail) => ({
            status: "error",
            label: "Git rules",
            detail,
            fix: "Fix it in the git section of jig.json. Until then Jig refuses the git commands this rule would judge",
        }));
    }
    const set: string[] = [];
    if (rules.rules.branchName !== undefined) set.push("branch names");
    if (rules.rules.commitMessage !== undefined) set.push("commit messages");
    if (rules.rules.prTitle !== undefined) set.push("pull request titles (by the pr tool)");
    if (rules.protected.length > 0) set.push(count(rules.protected.length, "protected branch", "protected branches"));
    return set.length === 0
        ? []
        : [{ status: "ok", label: "Git rules", detail: `enforced for agents: ${set.join(", ")}` }];
}

/** The prices `usage` in jig.json adds. An entry that is wrong is left out of the price table: its model is counted as unpriced. */
function usageLines(jig: LoadedPolicyConfig): DoctorLine[] {
    const { overrides, problems } = usagePricesOf(jig);
    if (problems.length > 0) {
        return problems.map((problem) => ({
            status: "warn",
            label: "Usage prices",
            detail: `${problem.key}: ${problem.message}`,
            fix: "Fix the entry in the usage section of jig.json. Until then Jig leaves it out and counts that model's turns as unpriced",
        }));
    }
    const named = Object.keys(overrides).length;
    return named === 0
        ? []
        : [{ status: "ok", label: "Usage prices", detail: `${count(named, "model")} priced by jig.json` }];
}

function pinLine({ name, pinMode, pin }: UpstreamReport): DoctorLine {
    const label = `Upstream ${name}`;
    if (pin.state === "pinned") {
        return { status: "ok", label, detail: `its tools are pinned (${count(pin.tools.length, "tool")})` };
    }
    const accept = `Run \`jig pin ${name} --accept\``;
    if (pin.state === "unreadable") {
        const detail = `the pin at ${pin.file} cannot be read, so the gateway exposes none of its tools`;
        return { status: "error", label, detail, fix: `Check the file, then ${accept.toLowerCase()}` };
    }
    if (pinMode === "tofu") {
        const detail = "not pinned yet; the gateway pins its tools on first use";
        return { status: "info", label, detail };
    }
    const detail = "its tools are not pinned, so the gateway exposes none of them";
    return { status: "warn", label, detail, fix: accept };
}

function sectionLines(jig: LoadedPolicyConfig, stateDir: string): DoctorLine[] {
    const upstreams = upstreamReport(jig, stateDir);
    const connectors = connectorReport(jig);
    return [
        ...sectionProblemLines("Upstreams", upstreams),
        ...upstreams.entries.map(pinLine),
        ...sectionProblemLines("Connectors", connectors),
        ...connectors.entries.map(
            ({ name, module }): DoctorLine => ({
                status: "info",
                label: `Connector ${name}`,
                detail: `${module} (not loaded by doctor: loading a connector runs its code)`,
            }),
        ),
    ];
}

async function agentLines(
    ctx: CliContext,
    { registered }: Detection,
    envForAgent?: (agent: string) => NodeJS.ProcessEnv,
): Promise<AgentDoctorLine[]> {
    const agent = registered.adapter.name;
    try {
        const env = envForAgent?.(agent) ?? ctx.env;
        const { cwd, configDir, stateDir } = ctx;
        const lines = await registered.adapter.doctor({ env, cwd, configDir, stateDir });
        return lines.map((line) => ({ ...line, agent }));
    } catch (error) {
        return [{ agent, status: "error", label: agent, detail: `could not be checked: ${messageOf(error)}` }];
    }
}

const sameFact = (line: DoctorLine): string => JSON.stringify([line.status, line.label, line.detail]);

function printLines(ctx: CliContext, lines: readonly AgentDoctorLine[]): void {
    heading(ctx.io, "Jig doctor", true);
    let group: string | undefined;
    for (const line of lines) {
        if (line.agent !== group) say(ctx.io);
        group = line.agent;
        const label = line.agent === undefined ? line.label : `[${line.agent}] ${line.label}`;
        field(ctx.io, line.status, line.detail === undefined ? label : `${label}: ${line.detail}`, 7, line.status);
        // Adapter suggestions use the generic name. Keep the source and JSON intact.
        if (line.fix !== undefined) field(ctx.io, "       fix:", line.fix.replaceAll("`jig ", "`jig-v2 "), 12, "hint");
    }
    const errors = lines.filter((line) => line.status === "error").length;
    const warnings = lines.filter((line) => line.status === "warn").length;
    say(ctx.io);
    say(
        ctx.io,
        `${count(errors, "error")}, ${count(warnings, "warning")}`,
        errors ? "error" : warnings ? "warn" : "ok",
    );
}

export interface DoctorReport {
    jig: LoadedPolicyConfig;
    /** The agents that were checked. */
    agents: Detection[];
    lines: AgentDoctorLine[];
    ok: boolean;
}

/** Every doctor line: the settings', and each given agent's. Shared by `doctor` and `ui`. */
export interface CollectDoctorOptions {
    /** The environment one agent's doctor is checked with: the profile saved in jig.json, overlaying ctx.env. */
    envForAgent?: (agent: string) => NodeJS.ProcessEnv;
}

export async function collectDoctor(
    ctx: CliContext,
    agents: readonly Detection[],
    options: CollectDoctorOptions = {},
): Promise<DoctorReport> {
    const jig = loadPolicyConfig({ file: ctx.configFile.file });
    const envForAgent =
        options.envForAgent ??
        ((agent: string): NodeJS.ProcessEnv => {
            const dir = configuredAgentConfigDir(jig, agent, ctx.home);
            const meta = agentProfileMeta(ctx.env, ctx.home, agent);
            return dir === undefined || meta === undefined ? ctx.env : { ...ctx.env, [meta.envVar]: dir };
        });
    const lines: AgentDoctorLine[] = [...configLines(jig)];
    const condition = conditionProblem(ctx.env);
    if (condition !== undefined) lines.push({ status: "warn", label: "JIG_CONDITION", detail: condition });
    lines.push(...sectionLines(jig, ctx.stateDir));
    lines.push(...gitRuleLines(jig));
    lines.push(...usageLines(jig));
    lines.push(
        ...daemonDoctorLines(jig, ctx.stateDir, {
            configDir: ctx.configDir,
            home: ctx.home,
            env: ctx.env,
            cwd: ctx.cwd,
            platform: process.platform,
            ...(ctx.cliEntry === undefined ? {} : { cliEntry: ctx.cliEntry }),
        }),
    );
    lines.push(...watchDoctorLines(ctx));
    if (agents.length === 0) {
        const detail = `no supported agent was detected (looked for: ${adapterNames(ctx.adapters)})`;
        lines.push({
            status: "info",
            label: "Agents",
            detail,
            fix: "Check one anyway with `jig doctor --agent <name>`",
        });
    }
    const said = new Set(lines.map(sameFact));
    for (const found of await Promise.all(agents.map((agent) => agentLines(ctx, agent, envForAgent)))) {
        lines.push(...found.filter((line) => !said.has(sameFact(line))));
    }
    const ok = lines.every((line) => line.status !== "error");
    return { jig, agents: [...agents], lines, ok };
}

/** The agents to check: the named one whether or not it is found, else every one that is found. */
export async function chosenAgents(ctx: CliContext, name: string | undefined): Promise<Detection[]> {
    if (name !== undefined) return detectAll([adapterNamed(ctx.adapters, name)], ctx.env);
    const all = await detectAll(ctx.adapters, ctx.env);
    return all.filter((one) => one.installation !== undefined || one.problem !== undefined);
}

export async function doctorCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const { jig, agents, lines, ok } = await collectDoctor(ctx, await chosenAgents(ctx, stringFlag(args, "agent")));
    if (booleanFlag(args, "json")) {
        writeJson(ctx.io, {
            schema: 1,
            ok,
            configFile: jig.configFile,
            extendsFiles: jig.files.filter((file) => file !== jig.configFile),
            agents: agents.map((one) => {
                const report = agentReport(one);
                const dir = configuredAgentConfigDir(jig, one.registered.adapter.name, ctx.home);
                return dir === undefined || one.installation === undefined ? report : { ...report, configDir: dir };
            }),
            lines,
        });
    } else printLines(ctx, lines);
    return ok ? 0 : 1;
}
