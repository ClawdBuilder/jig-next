// Why the daemon will not start, stop or resume a watch, in a short code a client can act on and a line a person reads.
import type { WatchFailureCode } from "@clawdbuilder/jig-protocol";

/** Beside these, the codes of a check that failed: `denied` and `locked` are Jig's rules and a locked secret store. */
export type WatchRefusalCode = WatchFailureCode | "bad-request" | "at-capacity" | "no-program" | "child" | "stopping";

export class WatchRefusal extends Error {
    readonly code: WatchRefusalCode;

    constructor(code: WatchRefusalCode, message: string) {
        super(message);
        this.name = "WatchRefusal";
        this.code = code;
    }
}
