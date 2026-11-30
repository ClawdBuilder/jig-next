// The `jig` tool: what the gateway lately decided and what is wrong with it. It reads only what the gateway already holds,
// so it changes nothing, and it works while the configuration is broken.
import type { Decision, EngineTool, ErrorKind, Outcome } from "@clawdbuilder/jig-protocol";

/** How many of the latest calls the status shows. */
export const STATUS_OUTCOMES = 20;

/** How one call through the gateway ended. It holds no arguments and no output. */
export interface GatewayOutcome {
    time: string;
    tool: string;
    action?: string;
    environment?: string;
    decision: Decision;
    outcome: Outcome;
    errorKind?: ErrorKind;
    /** Why a blocked call did not run: one line, already redacted and masked. */
    note?: string;
}

export interface StatusSource {
    version: string;
    configFile(): { file: string; exists: boolean };
    configProblems(): readonly string[];
    /** One line for each connector's section of `jig.json` that is set up or has a problem. */
    settings(): readonly string[];
    /** What went wrong while starting: a connector or an upstream that is not there. */
    notes(): readonly string[];
    tools(): readonly string[];
    /** The latest calls, oldest first. */
    outcomes(): readonly GatewayOutcome[];
}

function section(title: string, lines: readonly string[], none: string): string[] {
    return ["", `${title}:`, ...(lines.length === 0 ? [`- ${none}`] : lines.map((line) => `- ${line}`))];
}

function outcomeLine(entry: GatewayOutcome): string {
    const call = [entry.tool, entry.action, entry.environment].filter((part) => part !== undefined).join(" · ");
    const kind = entry.errorKind === undefined ? "" : ` (${entry.errorKind})`;
    const note = entry.note === undefined ? "" : `: ${entry.note}`;
    return `${entry.time} ${call}: ${entry.decision}, ${entry.outcome}${kind}${note}`;
}

export function statusText(source: StatusSource): string {
    const config = source.configFile();
    const problems = source.configProblems();
    const settings = [
        config.exists ? `settings file: ${config.file}` : `no settings file at ${config.file}: the defaults apply`,
        ...source.settings(),
    ];
    return [
        `Jig gateway ${source.version}`,
        `Tools: ${source.tools().join(", ")}`,
        ...section("Settings", settings, "none"),
        ...section("Configuration problems", problems, "none"),
        ...(problems.length === 0
            ? []
            : ["Only reads go on until these are fixed. Run `jig doctor`, or ask the person to."]),
        ...section("Startup and upstream notes", source.notes(), "none"),
        ...section(
            "Recent calls, newest first",
            source.outcomes().slice(-STATUS_OUTCOMES).reverse().map(outcomeLine),
            "none yet",
        ),
    ].join("\n");
}

export function jigTool(source: StatusSource): EngineTool {
    return {
        tool: "jig",
        plugin: "gateway",
        label: "Jig status",
        description:
            "Reads the state of the Jig gateway that governs these tools. action status: the latest decisions and " +
            "refusals, configuration problems, settings and startup notes. It changes nothing.",
        input: {
            type: "object",
            properties: { action: { type: "string", enum: ["status"], description: "status: read the state." } },
            required: ["action"],
            additionalProperties: false,
        },
        classify(input) {
            if (input.action !== "status") throw new TypeError('jig has one action: "status"');
            return { action: "status", environment: "local", effect: "read" };
        },
        execute: async () => ({ text: statusText(source) }),
    };
}
