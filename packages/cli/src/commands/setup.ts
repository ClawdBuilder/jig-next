// `jig setup`: setting Jig up in one agent, and taking it out again. What would change is shown first. Nothing is written
// without a yes: from the person at a terminal, or from `--yes`.
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentSetupContext, SetupChange } from "@clawdbuilder/jig-protocol";
import { adapterNamed, adapterNames, detectAll } from "../adapters.ts";
import type { NextSteps, RegisteredAdapter } from "../adapters.ts";
import { booleanFlag, listFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { UsageError } from "../errors.ts";
import { count, say, warn, writeJson } from "../output.ts";

interface Request {
    action: "install" | "remove";
    agent: string;
    dryRun: boolean;
    yes: boolean;
    json: boolean;
    /** What the agent's install leaves to the person, said at the end. */
    nextSteps?: NextSteps;
}

function one(found: RegisteredAdapter[], none: string): RegisteredAdapter {
    const [first, ...more] = found;
    if (first === undefined) throw new UsageError(none);
    if (more.length > 0) {
        throw new UsageError(`more than one agent: name one of ${adapterNames(found)}, as in \`jig setup <agent>\``);
    }
    return first;
}

async function detectedOne(ctx: CliContext): Promise<RegisteredAdapter> {
    const found = (await detectAll(ctx.adapters, ctx.env)).filter((each) => each.installation !== undefined);
    const none = `no supported agent was detected; name one of ${adapterNames(ctx.adapters)}`;
    return one(
        found.map((each) => each.registered),
        none,
    );
}

/** The result as JSON, or the closing line for a person, then what is left to do by hand after an install. */
function finish(
    ctx: CliContext,
    request: Request,
    changes: readonly SetupChange[],
    applied: boolean,
    line: string,
): void {
    const next = request.action === "install" ? request.nextSteps : undefined;
    if (!request.json) {
        say(ctx.io, line);
        if (next !== undefined) {
            say(ctx.io, "");
            say(ctx.io, next.about);
            for (const command of next.commands) say(ctx.io, `  ${command}`);
            for (const alternative of next.alternatives ?? [])
                say(ctx.io, alternative.startsWith("/") ? `  ${alternative}` : alternative);
        }
        return;
    }
    const { action, agent, dryRun } = request;
    const listed = changes.map(({ kind, target, summary }) => ({ kind, target, summary }));
    writeJson(ctx.io, {
        schema: 1,
        agent,
        action,
        dryRun,
        applied,
        changes: listed,
        ...(next === undefined ? {} : { nextSteps: next }),
    });
}

/** Shows the changes, gets the yes and applies. In JSON mode the list goes to standard error, for the one who is asked. */
async function carryOut(
    ctx: CliContext,
    request: Request,
    changes: readonly SetupChange[],
    apply: () => Promise<void>,
): Promise<number> {
    const removing = request.action === "remove";
    const show = (line: string) => (request.json ? warn(ctx.io, line) : say(ctx.io, line));
    const asking = !request.dryRun && !request.yes;
    if (!request.json || (asking && ctx.io.isTty)) {
        show(removing ? `Setup of ${request.agent} to take out:` : `Planned changes for ${request.agent}:`);
        for (const change of changes) {
            show(`  ${removing ? "undo " : ""}${change.kind}  ${change.target}`);
            show(`      ${change.summary}`);
        }
    }
    if (request.dryRun) {
        finish(ctx, request, changes, false, "Dry run: nothing was changed.");
        return 0;
    }
    if (asking) {
        if (!ctx.io.isTty) {
            warn(ctx.io, "jig: there is no terminal to ask at, so nothing was changed.");
            warn(ctx.io, "Pass --yes to apply without prompting, or --dry-run to inspect.");
            return 2;
        }
        const question = removing ? "Take these out?" : `Apply ${count(changes.length, "change")}?`;
        if (!(await ctx.io.confirm(question))) {
            finish(ctx, request, changes, false, "Nothing was changed.");
            return 1;
        }
    }
    await apply();
    const done = removing
        ? "Removed. What you changed yourself since setup was left as it is."
        : "Done. Check it with `jig doctor`.";
    finish(ctx, request, changes, true, done);
    return 0;
}

async function remove(ctx: CliContext, name: string | undefined, flags: Omit<Request, "agent">): Promise<number> {
    // Without a name, what was set up decides, not what is detected: an agent may be gone and its setup still there.
    const candidates = name === undefined ? ctx.adapters : [adapterNamed(ctx.adapters, name)];
    if (name !== undefined && candidates[0]?.readManifest === undefined) {
        throw new UsageError(`setup of ${name} cannot be removed by this command`);
    }
    const applied = candidates.flatMap((registered) => {
        const manifest = registered.readManifest?.(ctx.stateDir);
        return manifest === undefined ? [] : [{ registered, manifest }];
    });
    const [found, ...more] = applied;
    if (found === undefined) {
        const agent = name ?? adapterNames(candidates);
        finish(ctx, { ...flags, agent }, [], false, `Nothing to remove: no setup is recorded for ${agent}.`);
        return 0;
    }
    if (more.length > 0) {
        const names = adapterNames(applied.map((each) => each.registered));
        throw new UsageError(`more than one agent is set up: name one of ${names}`);
    }
    const { registered, manifest } = found;
    const request = { ...flags, agent: registered.adapter.name };
    return carryOut(ctx, request, manifest.changes, () => registered.adapter.removeSetup(manifest));
}

const DOMAIN = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function parseDomains(raw: readonly string[]): string[] {
    const parsed: string[] = [];
    for (const entry of raw) {
        const host = entry.trim().toLowerCase();
        if (!DOMAIN.test(host)) {
            throw new UsageError(
                `invalid --allow-domain "${entry}": pass a host name such as github.com or *.github.com`,
            );
        }
        if (!parsed.includes(host)) parsed.push(host);
    }
    return parsed;
}

async function install(
    ctx: CliContext,
    name: string | undefined,
    flags: Omit<Request, "agent">,
    options: { allowGatewayTools: boolean; allowedDomains: readonly string[] },
): Promise<number> {
    const registered = name === undefined ? await detectedOne(ctx) : adapterNamed(ctx.adapters, name);
    const agent = registered.adapter.name;
    let adapter = registered.adapter;
    const { allowGatewayTools, allowedDomains } = options;
    if (allowGatewayTools || allowedDomains.length > 0) {
        if (registered.createWithOptions === undefined) {
            const flag = allowGatewayTools ? "--allow-gateway-tools" : "--allow-domain";
            throw new UsageError(`${agent} has no ${flag} option`);
        }
        adapter = registered.createWithOptions({
            ...(allowGatewayTools ? { allowGatewayTools } : {}),
            ...(allowedDomains.length > 0 ? { allowedDomains } : {}),
        });
    }
    const { env, cwd, configDir, stateDir, configFile } = ctx;
    const setup: AgentSetupContext = { env, cwd, configDir, stateDir, dryRun: flags.dryRun };
    const changes = await adapter.planSetup(setup);
    if (loadPolicyConfig({ file: configFile.file }).problems.length > 0) {
        warn(ctx.io, "warning: jig.json has problems; only its valid entries are in this plan. Run `jig doctor`.");
    }
    const nextSteps = registered.nextSteps?.();
    const request = { ...flags, agent, ...(nextSteps === undefined ? {} : { nextSteps }) };
    if (changes.length === 0) {
        finish(ctx, request, changes, false, `Jig is already set up for ${agent}. Nothing to change.`);
        return 0;
    }
    return carryOut(ctx, request, changes, () => adapter.applySetup(changes));
}

export async function setupCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const removing = booleanFlag(args, "remove");
    const allowGatewayTools = booleanFlag(args, "allow-gateway-tools");
    const allowedDomains = parseDomains(listFlag(args, "allow-domain"));
    if (removing && allowGatewayTools) throw new UsageError("--allow-gateway-tools does not go with --remove");
    if (removing && allowedDomains.length > 0) throw new UsageError("--allow-domain does not go with --remove");
    const flags = {
        action: removing ? ("remove" as const) : ("install" as const),
        dryRun: booleanFlag(args, "dry-run"),
        yes: booleanFlag(args, "yes"),
        json: booleanFlag(args, "json"),
    };
    const [name] = args.positionals;
    return removing ? remove(ctx, name, flags) : install(ctx, name, flags, { allowGatewayTools, allowedDomains });
}
