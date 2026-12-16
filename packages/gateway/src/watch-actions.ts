// The `jig` tool's actions on watches: what the daemon waits for, since nothing tells an agent when one ends. An agent sees
// and changes the watches of its own session and those of the ticket it works on, however they were started; any other one is
// the person's to look at (`jig watches`). The gateway's process is the session: one that was started again finds its earlier
// watches by the ticket only.
//
// What is shown was redacted and masked before it was kept, and text from outside keeps the markers it was framed with.
import { canonicalTicketKey } from "@clawdbuilder/jig-protocol";
import type {
    CallClass,
    WatchBackend,
    WatchInfo,
    WatchLabels,
    WatchStatus,
    WatchWake,
} from "@clawdbuilder/jig-protocol";
import { InputError, oneLine, RefusedError, shortList } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";

export const WATCH_ACTIONS = ["watches", "watch_show", "watch_stop", "watch_resume"] as const;
export type WatchAction = (typeof WATCH_ACTIONS)[number];

const STATUSES: readonly WatchStatus[] = ["open", "paused", "done"];
/** A whole id, or the first 8 characters of it or more. */
const ID_PREFIX = /^[0-9a-f][0-9a-f-]{7,35}$/;
const MAX_LISTED = 30;
const NOT_YOURS =
    "this watch belongs to another ticket or another session. The person can see it with `jig watches`, and stop or resume it there";

/** The watches of one session. */
export interface WatchSource {
    backend: WatchBackend;
    /** Whose session this is now: its ticket may be set while it goes on. */
    owner(): WatchLabels;
    /** When the session began, in milliseconds. */
    since: number;
}

/** The watches a runtime's session may see, or undefined when its host keeps none. */
export function watchSource(runtime: Runtime, since: Date): WatchSource | undefined {
    const { watches: backend } = runtime;
    return backend === undefined ? undefined : { backend, owner: () => runtime.watchOwner(), since: since.getTime() };
}

type WatchCall = { action: "watches"; status?: WatchStatus } | { action: Exclude<WatchAction, "watches">; id: string };

const present = (value: unknown): boolean => value !== undefined && value !== null;
export const isWatchAction = (value: unknown): value is WatchAction =>
    (WATCH_ACTIONS as readonly unknown[]).includes(value);

/** A call, checked. Throws an `InputError` that says what to change. */
function parse(action: WatchAction, input: Readonly<Record<string, unknown>>): WatchCall {
    const { status, watch_id: given } = input;
    if (action === "watches") {
        if (present(given)) throw new InputError("jig watches takes no watch_id: watch_show shows one watch");
        if (!present(status)) return { action };
        if (!(STATUSES as readonly unknown[]).includes(status)) {
            throw new InputError(`jig watches: status must be one of ${STATUSES.join(", ")}`);
        }
        return { action, status: status as WatchStatus };
    }
    if (present(status)) throw new InputError(`jig ${action} takes no status, only watch_id`);
    const id = typeof given === "string" ? given.toLowerCase() : "";
    if (!ID_PREFIX.test(id)) {
        throw new InputError(
            `jig ${action} needs watch_id: the id of a watch, or at least its first 8 characters. The action watches lists them`,
        );
    }
    return { action, id };
}

export function classifyWatchCall(action: WatchAction, input: Readonly<Record<string, unknown>>): CallClass {
    const call = parse(action, input);
    // A stopped watch does not start again, and a resumed one reads for hours: a rule may treat them apart from a look.
    const writes = call.action === "watch_stop" || call.action === "watch_resume";
    return { action, environment: "local", effect: writes ? "write" : "read" };
}

function isOwn(watch: WatchInfo, owner: WatchLabels): boolean {
    if (watch.sessionId !== undefined && watch.sessionId === owner.sessionId) return true;
    const ticket = canonicalTicketKey(owner.ticket);
    return ticket !== undefined && canonicalTicketKey(watch.ticket) === ticket;
}

async function ownWatches(source: WatchSource): Promise<WatchInfo[]> {
    const owner = source.owner();
    return (await source.backend.list()).filter((watch) => isOwn(watch, owner));
}

async function findOwn(source: WatchSource, id: string): Promise<WatchInfo> {
    const named = (await source.backend.list()).filter((watch) => watch.id.startsWith(id));
    const owner = source.owner();
    const own = named.filter((watch) => isOwn(watch, owner));
    if (own.length === 1) return own[0] as WatchInfo;
    if (own.length > 1) {
        throw new InputError(`${id} names ${own.length} watches: ${shortList(own.map((watch) => watch.id))}`);
    }
    if (named.length > 0) throw new RefusedError(NOT_YOURS);
    throw new InputError(`there is no watch ${id}. The action watches lists them`);
}

// ---- what is said ------------------------------------------------------------------------------------------------------

const line = (text: string): string => oneLine(text, 500);
const polls = (watch: WatchInfo): string =>
    watch.lastPollAt === undefined
        ? "not polled yet"
        : `polled ${watch.polls === 1 ? "once" : `${watch.polls} times, the last`} at ${watch.lastPollAt}`;

/** How the wake of a watch's run went, in one line. */
function wakeText(wake: WatchWake): string {
    const run = wake.runId === undefined ? "" : ` run ${wake.runId.slice(0, 8)}`;
    const why = wake.reason === undefined ? "" : ` (${wake.reason})`;
    switch (wake.status) {
        case "pending":
            return "pending";
        case "waking":
            return "waking";
        case "woken":
            return `woken${run}`;
        case "skipped":
            return `skipped${why}`;
        case "refused":
            return `refused${why}${run}`;
        case "failed":
            return `failed${why}${run}`;
    }
}

/** How a watch goes, in one line: how it ended, why it is paused, or what it said last. */
function progress(watch: WatchInfo): string {
    if (watch.result !== undefined) return `${watch.result.outcome}: ${line(watch.result.summary)}`;
    if (watch.paused !== undefined) return `paused (${watch.paused.code}): ${line(watch.paused.reason)}`;
    const error =
        watch.errors > 0 && watch.lastError !== undefined ? `; the last poll failed: ${line(watch.lastError)}` : "";
    return `open, ${polls(watch)}, gives up at ${watch.timeoutAt}${error}`;
}

/** Said beside watches that look as if they went on. */
function idleNote(source: WatchSource, watches: readonly WatchInfo[]): string[] {
    const problem = watches.some((watch) => watch.status === "open") ? source.backend.problem?.() : undefined;
    return problem === undefined ? [] : [`Note: ${problem}`];
}

function listText(source: WatchSource, watches: readonly WatchInfo[], status: WatchStatus | undefined): string {
    const { ticket } = source.owner();
    const whose = ticket === undefined ? "this session" : `this session and of ${ticket}`;
    if (watches.length === 0) return `No ${status === undefined ? "" : `${status} `}watches of ${whose}.`;
    return [
        `Watches of ${whose}: ${watches.length}`,
        ...idleNote(source, watches),
        ...watches
            .slice(0, MAX_LISTED)
            .map(
                (watch) => `- ${watch.id.slice(0, 8)} ${line(watch.title)} (${watch.environment}): ${progress(watch)}`,
            ),
        ...(watches.length > MAX_LISTED ? [`(the first ${MAX_LISTED}; give status to see fewer)`] : []),
    ].join("\n");
}

function showText(source: WatchSource, watch: WatchInfo): string {
    const { result, lastUpdate } = watch;
    return [
        `Watch ${watch.id}: ${line(watch.title)}`,
        progress(watch),
        ...idleNote(source, [watch]),
        `Read as ${watch.tool} in ${watch.environment}; started at ${watch.startedAt}`,
        ...(watch.ticket === undefined ? [] : [`Ticket: ${watch.ticket}`]),
        ...(watch.wake === undefined ? [] : [`Wake: ${wakeText(watch.wake)}`]),
        ...(lastUpdate === undefined ? [] : [`Last news, at ${lastUpdate.at}: ${line(lastUpdate.summary)}`]),
        ...(watch.status === "paused"
            ? ["Put right what paused it, or ask the person to, then use watch_resume. Nothing polls it until then."]
            : []),
        ...(result?.links ?? []),
        ...(result?.details === undefined ? [] : ["", result.details]),
    ].join("\n");
}

async function change(source: WatchSource, action: "watch_stop" | "watch_resume", watch: WatchInfo): Promise<string> {
    const { backend } = source;
    if (watch.status === "done") return `Nothing was changed: watch ${watch.id} has ended, ${progress(watch)}`;
    if (action === "watch_resume" && watch.status !== "paused") {
        return `Nothing was changed: watch ${watch.id} is not paused. It is ${progress(watch)}`;
    }
    const changed = action === "watch_stop" ? await backend.stop(watch.id) : await backend.resume(watch.id);
    const now = (await backend.get(watch.id)) ?? watch;
    // It ended, or someone else was faster, between the look and the change.
    if (!changed) return `Nothing was changed: watch ${watch.id} is ${progress(now)}`;
    return action === "watch_stop"
        ? `Stopped watch ${watch.id}: ${line(watch.title)}`
        : `Resumed watch ${watch.id}: ${line(watch.title)}. It is ${progress(now)}`;
}

export async function watchText(
    source: WatchSource,
    action: WatchAction,
    input: Readonly<Record<string, unknown>>,
): Promise<string> {
    const call = parse(action, input);
    if (call.action === "watches") {
        const { status } = call;
        const own = await ownWatches(source);
        return listText(source, status === undefined ? own : own.filter((watch) => watch.status === status), status);
    }
    const watch = await findOwn(source, call.id);
    return call.action === "watch_show" ? showText(source, watch) : change(source, call.action, watch);
}

/** One line for `jig status`, or undefined when there is nothing to look at. It never rejects: the status must be readable. */
export async function watchCountLine(source: WatchSource): Promise<string | undefined> {
    let own: WatchInfo[];
    try {
        own = await ownWatches(source);
    } catch {
        return "Watches: they cannot be read now";
    }
    const having = (status: WatchStatus): number => own.filter((watch) => watch.status === status).length;
    const ended = own.filter(
        (watch) => watch.endedAt !== undefined && Date.parse(watch.endedAt) >= source.since,
    ).length;
    const [open, paused] = [having("open"), having("paused")];
    if (open + paused + ended === 0) return undefined;
    const counts = [
        `${open} open`,
        ...(paused === 0 ? [] : [`${paused} paused`]),
        `${ended} ended since the start of this session`,
    ];
    return [`Watches: ${counts.join(", ")} — run \`jig\` action \`watches\``, ...idleNote(source, own)].join("\n");
}
