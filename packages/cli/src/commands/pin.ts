// `jig pin`: the pins of upstream tool lists. Listing them reads two kinds of file. `--check` and `--accept` start the
// upstream server, with its secrets, as the gateway would; only then are the gateway and the runtime loaded, so that no
// other command pays for them or can reach the network through them. What a pin covers, how the server is started and
// how a pin is compared and written all come from the gateway, so a pin accepted here is the pin the gateway expects.
import type { UpstreamServerConfig, UpstreamToolPin } from "@clawdbuilder/jig-gateway";
import { describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import { booleanFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { messageOf, UsageError } from "../errors.ts";
import { count, heading, say, warn, writeJson } from "../output.ts";
import { describePin, pinReport, readPinState } from "../pin-files.ts";
import type { PinState } from "../pin-files.ts";
import { upstreamReport } from "../settings.ts";
import { CLI_VERSION } from "../version.ts";

type Gateway = typeof import("@clawdbuilder/jig-gateway");

const unknownUpstream = (name: string, known: readonly string[]): UsageError =>
    new UsageError(
        `no upstream named "${name}" in jig.json${known.length === 0 ? "" : `; the upstreams are: ${known.join(", ")}`}`,
    );

function listPins(ctx: CliContext, name: string | undefined, json: boolean): number {
    const jig = loadPolicyConfig({ file: ctx.configFile.file });
    const report = upstreamReport(jig, ctx.stateDir);
    const entries = report.entries.filter((entry) => name === undefined || entry.name === name);
    const problems = [...jig.problems.map(describeProblem), ...report.problems];
    if (name !== undefined && entries.length === 0 && problems.length === 0) {
        throw unknownUpstream(
            name,
            report.entries.map((entry) => entry.name),
        );
    }
    for (const problem of problems) warn(ctx.io, `problem: ${problem}`);
    if (json) {
        const upstreams = entries.map(({ pin, ...entry }) => ({ ...entry, pin: pinReport(pin) }));
        writeJson(ctx.io, { schema: 1, upstreams, problems });
    } else if (entries.length === 0) {
        // With a problem, what is configured is not known.
        if (problems.length === 0) say(ctx.io, "No upstreams are configured.", "info");
    } else {
        if (ctx.io.outDisplay || entries.length > 1) heading(ctx.io, "Upstream pins", true);
        for (const { name: upstream, environment, pin } of entries) {
            say(ctx.io, `${upstream} (${environment ?? "no environment"}): ${describePin(pin)}`);
        }
    }
    return problems.length > 0 || entries.some((entry) => entry.pin.state === "unreadable") ? 1 : 0;
}

/** The settings as the gateway reads them. While they have a problem, nothing is started and nothing is trusted. */
function serverSettings(gateway: Gateway, runtime: Runtime, name: string): UpstreamServerConfig {
    const { config } = runtime.api;
    config.registerSection(gateway.UPSTREAMS_SECTION, gateway.validateUpstreamsSection);
    const problems = [...runtime.config.problems.map(describeProblem), ...config.problems(gateway.UPSTREAMS_SECTION)];
    if (problems.length > 0) {
        throw new Error(
            `the settings have a problem, so nothing was started (run \`jig-v2 doctor\`): ${problems.join("; ")}`,
        );
    }
    const servers = gateway.parseUpstreamsSection(config.section(gateway.UPSTREAMS_SECTION));
    const server = Object.hasOwn(servers, name) ? servers[name] : undefined;
    if (server === undefined) throw unknownUpstream(name, Object.keys(servers));
    return server;
}

interface Offered {
    tools: UpstreamToolPin[];
    notes: string[];
}

/** Starts the server, takes the tools a pin covers and closes it again. */
async function offeredTools(ctx: CliContext, gateway: Gateway, runtime: Runtime, name: string): Promise<Offered> {
    const config = serverSettings(gateway, runtime, name);
    const notes: string[] = [];
    try {
        const { env, configDir, cwd } = ctx;
        const launch = await gateway.upstreamLaunch({ name, config, runtime, env, configDir, agentFolder: cwd });
        const client = await (ctx.connectUpstream ?? gateway.stdioConnector(CLI_VERSION))(launch);
        try {
            const listed = (await client.listTools()).tools;
            return { tools: gateway.pinnableTools({ name, config, runtime }, listed, notes), notes };
        } finally {
            await client.close().catch(() => undefined);
        }
    } catch (error) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        const hint = missing ? ". A program inside the folder this is run from is not looked for on PATH" : "";
        throw new Error(runtime.redactor.text(`upstream ${name}: ${messageOf(error)}${hint}`));
    }
}

interface Differences {
    added: string[];
    removed: string[];
    changed: string[];
}

function differences(gateway: Gateway, before: PinState, after: readonly UpstreamToolPin[]): Differences {
    // With no pin to compare with, nothing counts as a difference.
    if (before.state !== "pinned") return { added: [], removed: [], changed: [] };
    const hashes = (tools: readonly UpstreamToolPin[]) =>
        new Map(tools.map((tool) => [tool.name, gateway.hashUpstreamTools([tool])]));
    const was = hashes(before.tools);
    const is = hashes(after);
    return {
        added: [...is.keys()].filter((tool) => !was.has(tool)).sort(),
        removed: [...was.keys()].filter((tool) => !is.has(tool)).sort(),
        changed: [...is.keys()].filter((tool) => was.has(tool) && was.get(tool) !== is.get(tool)).sort(),
    };
}

function sayDifferences(ctx: CliContext, found: Differences): void {
    for (const kind of ["added", "removed", "changed"] as const) {
        if (found[kind].length > 0) say(ctx.io, `  ${kind}: ${found[kind].join(", ")}`);
    }
}

interface Compared {
    name: string;
    before: PinState;
    offered: Offered;
    json: boolean;
}

function check(ctx: CliContext, gateway: Gateway, { name, before, offered, json }: Compared): number {
    const { tools, notes } = offered;
    const result = gateway.checkPin({ stateDir: ctx.stateDir, name, tools });
    const found = differences(gateway, before, tools);
    if (json) {
        const verdict = result.ok
            ? { ok: true, hash: result.hash }
            : { ok: false, hash: result.actual, expected: result.expected, reason: result.reason };
        writeJson(ctx.io, { schema: 1, upstream: name, action: "check", ...verdict, ...found, notes });
    } else if (result.ok) {
        say(ctx.io, `${name}: ok, ${count(tools.length, "tool")} as pinned (${result.hash})`, "ok");
    } else {
        say(ctx.io, `${name}: failed: ${result.reason}`, "error");
        sayDifferences(ctx, found);
        say(ctx.io, `Review the change, then run \`jig-v2 pin ${name} --accept\` to trust the tools as they are now.`);
    }
    return result.ok ? 0 : 1;
}

function accept(ctx: CliContext, gateway: Gateway, { name, before, offered, json }: Compared): number {
    const { tools, notes } = offered;
    const found = differences(gateway, before, tools);
    const hash = gateway.savePin({ stateDir: ctx.stateDir, name, tools }, ctx.now());
    const previousHash = before.state === "pinned" ? before.hash : undefined;
    const names = tools.map((tool) => tool.name).sort();
    if (json) {
        const saved = { schema: 1, upstream: name, action: "accept", ok: true, previousHash, hash, tools: names };
        writeJson(ctx.io, { ...saved, ...found, notes });
        return 0;
    }
    say(ctx.io, `${name}: pinned ${count(tools.length, "tool")}: ${names.join(", ")}`);
    if (before.state === "unreadable") say(ctx.io, "  the earlier pin could not be read; it was replaced");
    if (previousHash === undefined) say(ctx.io, `  hash: ${hash}`);
    else if (previousHash === hash) say(ctx.io, `  unchanged: ${hash}`);
    else say(ctx.io, `  hash: ${previousHash} -> ${hash}`);
    sayDifferences(ctx, found);
    return 0;
}

async function live(ctx: CliContext, name: string, accepting: boolean, json: boolean): Promise<number> {
    const gateway = await import("@clawdbuilder/jig-gateway");
    const { createRuntime } = await import("@clawdbuilder/jig-runtime");
    const { configDir, stateDir, env, cwd, home, now } = ctx;
    const runtime = createRuntime({ configDir, stateDir, env, cwd, home, now });
    try {
        const offered = await offeredTools(ctx, gateway, runtime, name);
        for (const note of offered.notes) warn(ctx.io, `warning: ${note}`);
        if (offered.tools.length === 0) {
            throw new Error(
                `upstream ${name}: it offers none of the tools the settings name; list them in readTools or writeTools`,
            );
        }
        const compared = { name, before: readPinState(stateDir, name), offered, json };
        return accepting ? accept(ctx, gateway, compared) : check(ctx, gateway, compared);
    } finally {
        await runtime.stop();
    }
}

export async function pinCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const [name] = args.positionals;
    const checking = booleanFlag(args, "check");
    const accepting = booleanFlag(args, "accept");
    const json = booleanFlag(args, "json");
    if (checking && accepting) throw new UsageError("--check and --accept do not go together");
    if (!checking && !accepting) return listPins(ctx, name, json);
    if (name === undefined) throw new UsageError("--check and --accept need the name of an upstream");
    return live(ctx, name, accepting, json);
}
