// `jig-gateway --watch`: the program the daemon starts to poll its watches. It reads one JSON request a line from standard
// input and answers one JSON line each (see `watch-child.ts` of the protocol). The daemon loads no connector and this
// program keeps no watch: it checks and polls what it is handed, and forgets it.
//
// Its runtime is the gateway's: the same settings, records and connectors, those of the `connectors` section included, since
// their rules, gates and mask fields must hold for a poll as they do for a call. No MCP server, no upstream, no sandbox.
//
// It outlives many edits of `jig.json`, and a runtime reads that once. So it looks at the files before every request, and when
// one changed it answers `restart` and ends: the daemon starts a new one. A rule that was tightened holds from then on.
import { privateDirIn, stateDir as defaultStateDir } from "@clawdbuilder/jig-policy";
import { isWatchId, MAX_WATCH_LINE_BYTES, WATCH_PROTOCOL } from "@clawdbuilder/jig-protocol";
import type {
    ConnectorModule,
    WatchChildErrorCode,
    WatchChildReply,
    WatchCheckReply,
    WatchCheckRequest,
    WatchPollReply,
    WatchPollRequest,
} from "@clawdbuilder/jig-protocol";
import { createRuntime, isObject, oneLine } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import type { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { configVersion } from "./config-version.ts";
import type { ConfigVersion } from "./config-version.ts";
import { startConnectors } from "./connectors.ts";
import { folderOption } from "./folder-option.ts";
import { GATEWAY_VERSION } from "./gateway.ts";
import { ownStdout } from "./own-stdout.ts";
import type { OwnStdout } from "./own-stdout.ts";

/** The name the records and the rules know the poller by. */
export const WATCH_AGENT = "jig-watch";
/** The most requests that may be open at once. The daemon keeps to fewer. */
export const MAX_OPEN_REQUESTS = 32;
const MAX_NOTES = 50;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface WatchMainExtra {
    /** The connectors built into the program. */
    connectors?: readonly ConnectorModule[];
    /** Default: this process's. */
    stdin?: AsyncIterable<unknown>;
    stdout?: Writable;
    env?: NodeJS.ProcessEnv;
    stateDir?: string;
    /** How long one poll may take. Default: the runtime's. */
    pollTimeoutMs?: number;
}

// ---- the lines ---------------------------------------------------------------------------------------------------------

/** The lines of a stream, and `undefined` for one that is longer than `max` bytes, which is passed over. */
async function* linesOf(stream: AsyncIterable<unknown>, max: number): AsyncGenerator<string | undefined> {
    let held: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
        let rest = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        for (let at = rest.indexOf(10); at >= 0; at = rest.indexOf(10)) {
            const last = rest.subarray(0, at);
            rest = rest.subarray(at + 1);
            yield size + last.length > max ? undefined : Buffer.concat([...held, last]).toString("utf8");
            held = [];
            size = 0;
        }
        size += rest.length;
        if (size > max) held = [];
        else if (rest.length > 0) held.push(rest);
    }
}

type Asked =
    | { op: "validate"; id: string; request: WatchCheckRequest }
    | { op: "poll"; id: string; watchId: string; request: WatchPollRequest }
    | { op: "cancel"; id: string }
    | { op: "shutdown" };

/** The request on a line, or the id of one that cannot be used. What is in `request` is checked by the runtime. */
function parseLine(line: string): Asked | { op: "bad"; id?: string } {
    let value: unknown;
    try {
        value = JSON.parse(line);
    } catch {
        return { op: "bad" };
    }
    if (!isObject(value)) return { op: "bad" };
    const { op, id, watchId, request } = value;
    if (op === "shutdown") return { op };
    if (typeof id !== "string" || !REQUEST_ID.test(id)) return { op: "bad" };
    if (op === "cancel") return { op, id };
    if (!isObject(request) || typeof request.kind !== "string") return { op: "bad", id };
    const { kind, spec, labels, state } = request as unknown as WatchPollRequest;
    const check = { kind, spec, ...(labels === undefined ? {} : { labels }) };
    if (op === "validate") return { op, id, request: check };
    if (op !== "poll" || !isWatchId(watchId)) return { op: "bad", id };
    return { op, id, watchId, request: { ...check, ...(state === undefined ? {} : { state }) } };
}

// ---- the program -------------------------------------------------------------------------------------------------------

interface Open {
    watchId?: string;
    controller: AbortController;
}

const MESSAGES: Readonly<Record<WatchChildErrorCode, string>> = {
    busy: "the watch is being polled, or too many requests are open",
    "not-understood": "the request was not understood",
    "too-large": "the request is too large",
};

/** Answers requests until the stream ends, `shutdown` comes or the settings change. */
async function serve(
    runtime: Runtime,
    settings: ConfigVersion,
    input: AsyncIterable<unknown>,
    out: OwnStdout,
): Promise<void> {
    const open = new Map<string, Open>();
    let closing = false;
    let written: Promise<void> = Promise.resolve();
    const say = (reply: WatchChildReply): void => {
        written = written.then(() => out.line(reply));
    };
    const refuse = (code: WatchChildErrorCode, id?: string): void =>
        say({ op: "error", ...(id === undefined ? {} : { id }), code, message: MESSAGES[code] });

    const answer = (asked: Asked & { op: "validate" | "poll" }): void => {
        const controller = new AbortController();
        const watchId = asked.op === "poll" ? asked.watchId : undefined;
        open.set(asked.id, { controller, ...(watchId === undefined ? {} : { watchId }) });
        const work: Promise<WatchCheckReply | WatchPollReply> =
            asked.op === "poll"
                ? runtime.watchPoll(asked.request, controller.signal)
                : runtime.watchValidate(asked.request);
        void work.then((reply) => {
            open.delete(asked.id);
            if (!closing) say({ op: "result", id: asked.id, reply });
        });
    };

    const isBusy = (asked: Asked & { op: "validate" | "poll" }): boolean =>
        open.size >= MAX_OPEN_REQUESTS ||
        open.has(asked.id) ||
        (asked.op === "poll" && [...open.values()].some((other) => other.watchId === asked.watchId));

    for await (const line of linesOf(input, MAX_WATCH_LINE_BYTES)) {
        if (line === undefined) {
            refuse("too-large");
            continue;
        }
        if (line.trim() === "") continue;
        const asked = parseLine(line);
        if (asked.op === "shutdown") break;
        if (asked.op === "bad") refuse("not-understood", asked.id);
        else if (asked.op === "cancel") open.get(asked.id)?.controller.abort();
        else if (settings.changed()) {
            // What is being polled was judged by the old settings: it is given up, and the next program does it again.
            for (const id of new Set([...open.keys(), asked.id])) say({ op: "restart", id, reason: "config" });
            break;
        } else if (isBusy(asked)) refuse("busy", asked.id);
        else answer(asked);
    }
    closing = true;
    for (const { controller } of open.values()) controller.abort();
    await written;
}

/**
 * Runs until the daemon ends it, and resolves with the status the caller ends the process with. `argv` holds `--watch` and,
 * as the gateway takes it, `--config-dir`. A program that cannot start says nothing, and its status is 1.
 */
export async function runWatchMain(
    argv: readonly string[] = process.argv.slice(2),
    extra: WatchMainExtra = {},
): Promise<number> {
    const out = ownStdout(extra.stdout);
    let runtime: Runtime | undefined;
    try {
        const { values } = parseArgs({
            args: [...argv],
            options: { watch: { type: "boolean" }, "config-dir": { type: "string" } },
        });
        const configDir = folderOption(values["config-dir"]);
        const env = extra.env ?? process.env;
        const stateDir = extra.stateDir ?? defaultStateDir(env);
        runtime = createRuntime({
            // A folder of Jig's own: nothing is looked up in it, and no agent writes there.
            cwd: privateDirIn(stateDir, "daemon"),
            stateDir,
            env,
            agentName: WATCH_AGENT,
            ...(configDir === undefined ? {} : { configDir }),
            ...(extra.pollTimeoutMs === undefined ? {} : { watchPollTimeoutMs: extra.pollTimeoutMs }),
        });
        const started = runtime;
        const settings = configVersion(started);
        const notes: string[] = [];
        await startConnectors(started, extra.connectors ?? [], (text) =>
            notes.push(oneLine(started.redactor.text(text), 500)),
        );
        await out.line({
            op: "hello",
            watchProtocol: WATCH_PROTOCOL,
            version: GATEWAY_VERSION,
            configDir: started.configFile.dir,
            kinds: started.watchKinds(),
            notes: notes.slice(0, MAX_NOTES),
        } satisfies WatchChildReply);
        await serve(started, settings, extra.stdin ?? process.stdin, out);
        return 0;
    } catch {
        // Nothing here says why: a message from below may name a path or a value that was never cleaned.
        return 1;
    } finally {
        await runtime?.stop().catch(() => undefined);
        out.release();
    }
}
