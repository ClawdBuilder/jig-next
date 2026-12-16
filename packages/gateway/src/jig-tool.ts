// The `jig` tool: what the gateway lately decided and what is wrong with it. `status` reads only what the gateway already
// holds, so it changes nothing, and it works while the configuration is broken. With a place that keeps watches, the tool
// also shows, stops and resumes the session's own (watch-actions.ts).
import type { Decision, EngineTool, ErrorKind, Outcome } from "@clawdbuilder/jig-protocol";
import { classifyWatchCall, isWatchAction, WATCH_ACTIONS, watchCountLine, watchText } from "./watch-actions.ts";
import type { WatchSource } from "./watch-actions.ts";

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
    /** The session's watches. Without it, the tool has `status` alone. */
    watches?: WatchSource | undefined;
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

/** `watches`: the line that counts the session's, when there is something to say. */
export function statusText(source: StatusSource, watches?: string): string {
    const config = source.configFile();
    const problems = source.configProblems();
    const settings = [
        config.exists ? `settings file: ${config.file}` : `no settings file at ${config.file}: the defaults apply`,
        ...source.settings(),
    ];
    return [
        `Jig gateway ${source.version}`,
        `Tools: ${source.tools().join(", ")}`,
        ...(watches === undefined ? [] : [watches]),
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

const STATUS_ONLY = {
    description:
        "Reads the state of the Jig gateway that governs these tools. action status: the latest decisions and " +
        "refusals, configuration problems, settings and startup notes. It changes nothing.",
    input: {
        type: "object",
        properties: { action: { type: "string", enum: ["status"], description: "status: read the state." } },
        required: ["action"],
        additionalProperties: false,
    },
};

/** What the actions on watches do, for the description of a tool that has them. */
export const WATCHES_DESCRIPTION =
    "action watches: the background watches of this session and its ticket (started with ci watch or runtime watch), and " +
    "how each goes or ended; nothing tells you when one ends, so look before you report. watch_show: one of them, with " +
    "its details. watch_stop and watch_resume: end one, or go on with a paused one.";

const WITH_WATCHES = {
    description:
        "The state of the Jig gateway that governs these tools. action status: the latest decisions and refusals, " +
        `configuration problems, settings and startup notes. ${WATCHES_DESCRIPTION}`,
    input: {
        type: "object",
        properties: {
            action: {
                type: "string",
                enum: ["status", ...WATCH_ACTIONS],
                description: "What to read or do.",
            },
            status: {
                type: "string",
                enum: ["open", "paused", "done"],
                description: "watches: only those. Default: all.",
            },
            watch_id: {
                type: "string",
                minLength: 8,
                maxLength: 36,
                description:
                    "watch_show, watch_stop, watch_resume: the id of the watch, or its first 8 characters or more.",
            },
        },
        required: ["action"],
        additionalProperties: false,
    },
};

export function jigTool(source: StatusSource): EngineTool {
    const { watches } = source;
    return {
        tool: "jig",
        plugin: "gateway",
        label: "Jig status",
        ...(watches === undefined ? STATUS_ONLY : WITH_WATCHES),
        classify(input) {
            const { action } = input;
            if (action === "status") return { action: "status", environment: "local", effect: "read" };
            if (watches === undefined) throw new TypeError('jig has one action: "status"');
            if (!isWatchAction(action)) {
                throw new TypeError(`jig: action must be one of status, ${WATCH_ACTIONS.join(", ")}`);
            }
            return classifyWatchCall(action, input);
        },
        async execute(input) {
            if (watches === undefined) return { text: statusText(source) };
            if (isWatchAction(input.action)) return { text: await watchText(watches, input.action, input) };
            return { text: statusText(source, await watchCountLine(watches)) };
        },
    };
}
