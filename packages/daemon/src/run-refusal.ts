// Why the daemon will not start, resume or stop a run, in a short code a client can act on and a line a person reads.

export type RunRefusalCode =
    | "bad-request"
    | "no-launcher"
    | "not-found"
    | "ended"
    | "not-ended"
    | "repo"
    | "git-config"
    | "dirty"
    | "ticket-busy"
    | "repo-busy"
    | "at-capacity"
    | "preflight"
    | "stopping";

export class RunRefusal extends Error {
    readonly code: RunRefusalCode;

    constructor(code: RunRefusalCode, message: string) {
        super(message);
        this.name = "RunRefusal";
        this.code = code;
    }
}
