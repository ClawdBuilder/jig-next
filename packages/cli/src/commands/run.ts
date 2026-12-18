// `jig run <agent> [flags] [-- <agent-args...>]`: runs an agent interactively (or headless) inside Jig's universal
// outer OS sandbox with every privileged service (gateway, filtered proxy, LLM auth proxy, hook broker) on the host.
// Keeps `jig.mjs` startup light: all sandbox, proxy and outer-adapter modules are loaded lazily through `import()`.
import { booleanFlag, listFlag, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { UsageError } from "../errors.ts";

export type OuterRunAgent = "claude-code" | "codex" | "generic";

const OUTER_AGENTS: readonly OuterRunAgent[] = ["claude-code", "codex", "generic"];
const LLM_AUTH_MODES = new Set(["proxy", "scoped-credential", "direct"]);

export interface OuterRunRequest {
    readonly agent: OuterRunAgent;
    readonly cwdFlag?: string;
    readonly claudeConfigDirFlag?: string;
    readonly codexHomeFlag?: string;
    readonly llmAuthFlag?: "proxy" | "scoped-credential" | "direct";
    readonly providerFlag?: string;
    readonly llmUpstreamFlag?: string;
    readonly allowWriteFlags: readonly string[];
    readonly allowGatewayTools: boolean;
    readonly headless: boolean;
    readonly yes: boolean;
    readonly passthrough: readonly string[];
}

function parseRequest(args: ParsedArgs): OuterRunRequest {
    const [rawAgent] = args.positionals;
    if (rawAgent === undefined) {
        throw new UsageError(`name the agent to run: jig-v2 run <${OUTER_AGENTS.join("|")}> [-- <args...>]`);
    }
    if (!(OUTER_AGENTS as readonly string[]).includes(rawAgent)) {
        throw new UsageError(`unknown outer-sandbox agent "${rawAgent}"; expected one of: ${OUTER_AGENTS.join(", ")}`);
    }
    const agent = rawAgent as OuterRunAgent;
    const claudeConfigDirFlag = stringFlag(args, "claude-config-dir");
    if (claudeConfigDirFlag !== undefined && agent !== "claude-code") {
        throw new UsageError("--claude-config-dir is for claude-code only");
    }
    const codexHomeFlag = stringFlag(args, "codex-home");
    if (codexHomeFlag !== undefined && agent !== "codex") {
        throw new UsageError("--codex-home is for codex only");
    }
    const llmAuthRaw = stringFlag(args, "llm-auth");
    if (llmAuthRaw !== undefined && !LLM_AUTH_MODES.has(llmAuthRaw)) {
        throw new UsageError(`--llm-auth must be one of: proxy, scoped-credential, direct (got "${llmAuthRaw}")`);
    }
    if (agent === "generic" && args.passthrough.length === 0) {
        throw new UsageError("generic requires a program after --: jig-v2 run generic -- <program> [args...]");
    }
    const cwdFlag = stringFlag(args, "cwd");
    const providerFlag = stringFlag(args, "provider");
    const llmUpstreamFlag = stringFlag(args, "llm-upstream");
    return {
        agent,
        ...(cwdFlag === undefined ? {} : { cwdFlag }),
        ...(claudeConfigDirFlag === undefined ? {} : { claudeConfigDirFlag }),
        ...(codexHomeFlag === undefined ? {} : { codexHomeFlag }),
        ...(llmAuthRaw === undefined ? {} : { llmAuthFlag: llmAuthRaw as "proxy" | "scoped-credential" | "direct" }),
        ...(providerFlag === undefined ? {} : { providerFlag }),
        ...(llmUpstreamFlag === undefined ? {} : { llmUpstreamFlag }),
        allowWriteFlags: listFlag(args, "allow-write"),
        allowGatewayTools: booleanFlag(args, "allow-gateway-tools") || true,
        headless: booleanFlag(args, "headless"),
        yes: booleanFlag(args, "yes"),
        passthrough: args.passthrough,
    };
}

export async function runOuterCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const request = parseRequest(args);
    const { executeOuterRun } = await import("../run-outer.ts");
    return executeOuterRun(ctx, request);
}
