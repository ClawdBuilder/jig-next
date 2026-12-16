// What the program that polls says, checked before the daemon uses it. It is Jig's own program, but it may be of another
// version, and what it says is kept on disk and shown: each text is of its shape and length, or the reply is refused.
import type {
    WatchChecked,
    WatchCheckReply,
    WatchChildHello,
    WatchFailure,
    WatchFailureCode,
    WatchPolled,
    WatchPollReply,
} from "@clawdbuilder/jig-protocol";
import { isLine } from "./runs-files.ts";
import { isKindName, isName, parseWatchResult, parseWatchUpdate } from "./watches-files.ts";

const FAILURES: readonly WatchFailureCode[] = [
    "unknown-kind",
    "invalid",
    "denied",
    "locked",
    "timeout",
    "failed",
    "cancelled",
];
const MAX_MESSAGE = 2100;
const MAX_KINDS = 256;
const MAX_NOTES = 50;

type Fields = Record<string, unknown>;
export const isFields = (value: unknown): value is Fields =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isDelay = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

function failureOf(value: Fields): WatchFailure | undefined {
    const { code, message, pause, environment } = value;
    if (!FAILURES.includes(code as WatchFailureCode) || typeof pause !== "boolean") return undefined;
    if (typeof message !== "string" || message.includes("\0")) return undefined;
    return {
        ok: false,
        code: code as WatchFailureCode,
        message: message.slice(0, MAX_MESSAGE) || "no reason was given",
        pause,
        ...(isName(environment) ? { environment } : {}),
    };
}

export function parseCheckReply(value: unknown): WatchCheckReply | undefined {
    if (!isFields(value)) return undefined;
    if (value.ok === false) return failureOf(value);
    const { kind, plugin, tool, environment, title, spec, intervalMs } = value;
    if (value.ok !== true || !isKindName(kind) || !isName(plugin) || !isName(tool) || !isName(environment)) {
        return undefined;
    }
    if (!isLine(title, MAX_MESSAGE) || spec === undefined || !isDelay(intervalMs)) return undefined;
    return { ok: true, kind, plugin, tool, environment, title, spec, intervalMs } satisfies WatchChecked;
}

export function parsePollReply(value: unknown): WatchPollReply | undefined {
    if (!isFields(value)) return undefined;
    if (value.ok === false) return failureOf(value);
    const { environment, title, state, nextPollMs } = value;
    if (value.ok !== true || !isName(environment) || !isLine(title, MAX_MESSAGE)) return undefined;
    const update = value.update === undefined ? undefined : parseWatchUpdate(value.update);
    const done = value.done === undefined ? undefined : parseWatchResult(value.done);
    if (value.update !== undefined && update === undefined) return undefined;
    if (value.done !== undefined && done === undefined) return undefined;
    return {
        ok: true,
        environment,
        title,
        state,
        ...(update === undefined ? {} : { update }),
        ...(done === undefined ? {} : { done }),
        ...(isDelay(nextPollMs) ? { nextPollMs } : {}),
    } satisfies WatchPolled;
}

/** The first line of the program. Its protocol is judged by whoever asked for it. */
export function parseHello(value: unknown): WatchChildHello | undefined {
    if (!isFields(value) || value.op !== "hello" || !Number.isSafeInteger(value.watchProtocol)) return undefined;
    const { version, configDir, kinds, notes } = value;
    if (!isLine(version, 64) || !isLine(configDir)) return undefined;
    const known = Array.isArray(kinds) ? kinds.filter((kind) => isFields(kind) && isKindName(kind.kind)) : [];
    return {
        op: "hello",
        watchProtocol: value.watchProtocol as number,
        version,
        configDir,
        kinds: known.slice(0, MAX_KINDS) as WatchChildHello["kinds"],
        notes: Array.isArray(notes) ? notes.filter((note) => isLine(note, 1000)).slice(0, MAX_NOTES) : [],
    };
}
