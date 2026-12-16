// What the daemon and its polling child (`jig-gateway --watch`) say to each other: one JSON object a line, requests on the
// child's standard input and replies on its standard output. The two may be of different versions (an update replaces the
// bundle under a running daemon), so the child's first line says which protocol it speaks.
import type { WatchCheckReply, WatchCheckRequest, WatchPollReply, WatchPollRequest } from "./watch-poll.ts";

/** Goes up when a line changes in a way the other side would misread. */
export const WATCH_PROTOCOL = 1;
/** The longest line either side takes, in bytes: a state of `WATCH_LIMITS.stateBytes` and what goes with it. */
export const MAX_WATCH_LINE_BYTES = 2 * 1024 * 1024;

/** The child's first line, once its connectors have loaded. */
export interface WatchChildHello {
    readonly op: "hello";
    readonly watchProtocol: number;
    /** The version of the gateway. */
    readonly version: string;
    /** The folder of the `jig.json` whose rules it judges by. */
    readonly configDir: string;
    readonly kinds: readonly { kind: string; plugin: string; tool: string; intervalMs: number }[];
    /** What did not load, one line each, for the person. */
    readonly notes: readonly string[];
}

export type WatchChildRequest =
    | { readonly op: "validate"; readonly id: string; readonly request: WatchCheckRequest }
    /** One watch is polled by one request at a time; `watchId` says which watch. */
    | { readonly op: "poll"; readonly id: string; readonly watchId: string; readonly request: WatchPollRequest }
    /** Gives up the request with this id. It is still answered. */
    | { readonly op: "cancel"; readonly id: string }
    | { readonly op: "shutdown" };

/** Why a request was not taken. `busy`: its watch is being polled, its id is in use, or too many requests are open. */
export type WatchChildErrorCode = "busy" | "not-understood" | "too-large";

export type WatchChildReply =
    | WatchChildHello
    | { readonly op: "result"; readonly id: string; readonly reply: WatchCheckReply | WatchPollReply }
    | { readonly op: "error"; readonly id?: string; readonly code: WatchChildErrorCode; readonly message: string }
    /** The request was not answered because the settings changed, and the child ends now: ask a new one again. It counts as
     *  no error of the watch, and neither does a request sent after this line, which gets no answer at all. */
    | { readonly op: "restart"; readonly id: string; readonly reason: "config" };
