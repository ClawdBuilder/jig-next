// How a gateway asks the person in the workbench (`jig ui`) and gets the answer back: files in
// `<stateDir>/approvals/`, a folder of mode 0700 that the policy guards from the agent's file tools.
//
//   workbench.json        written by `jig ui` while it runs: that a workbench is open, and its page's origin.
//   questions/<id>.json   written by a gateway: one question that waits, with the passkey challenges for its yes.
//   answers/<id>.json     written by `jig ui`: the person's answer. A yes carries a passkey assertion.
//
// Every file is private (0600), written under a temporary name and renamed into place. Neither side trusts what the
// other wrote: the gateway runs a call only after it has verified a passkey assertion over a challenge it made, from the
// origin it published the question for, with a key the person registered. Nothing `jig ui` writes approves by itself.

/** Where the files are and how big a reader lets them be. `dir` is under the state folder; the rest are in `dir`. */
export const WORKBENCH_APPROVALS = Object.freeze({
    dir: "approvals",
    /** Where the open workbench is. */
    presenceFile: "workbench.json",
    /** One file per question, `<id>.json`. */
    questionsDir: "questions",
    /** One file per answer, `<id>.json`, named after its question. */
    answersDir: "answers",
    questionMaxBytes: 1024 * 1024,
    answerMaxBytes: 64 * 1024,
} as const);

/** What the person can answer. A yes (`allow`, `allow-session`) needs a passkey assertion; `decline` does not. */
export type WorkbenchChoice = "allow" | "allow-session" | "decline";

/** `workbench.json`: an open workbench. A gateway asks there only while `pid` is alive. */
export interface WorkbenchPresence {
    version: 1;
    pid: number;
    /** The page's origin, `http://localhost:<port>`. A passkey assertion made anywhere else approves nothing. */
    origin: string;
    startedAt: string;
}

/** `questions/<id>.json`: one question, as the person sees it. Already redacted and masked like the form. */
export interface WorkbenchQuestion {
    version: 1;
    /** A random UUID; also the file's name. */
    id: string;
    /** The gateway that waits for the answer. A question whose gateway is gone is stale. */
    gatewayPid: number;
    agent?: string;
    /** The folder of the call. */
    cwd: string;
    tool: string;
    action?: string;
    environment?: string;
    header: string;
    summary: string;
    body?: string;
    format?: "markdown" | "diff" | "text";
    askedAt: string;
    expiresAt: string;
    /** In the order the page shows them. Always `allow` and `decline`; `allow-session` when it can be remembered. */
    choices: WorkbenchChoice[];
    passkey: {
        rpId: string;
        /** The workbench origin the question was published for. */
        origin: string;
        /** The registered keys, base64url, for `allowCredentials`. */
        credentialIds: string[];
        /** One fresh challenge (32 bytes, base64url) per yes, so a signature for one answer cannot give another. */
        challenges: { allow: string; "allow-session"?: string };
    };
    /** Set by the gateway when an answer was refused (such as a passkey it could not verify), for the page to show. */
    problem?: string;
}

/** A passkey assertion as `navigator.credentials.get` returns it, each binary field in base64url. */
export interface WorkbenchAssertion {
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string;
}

/** `answers/<id>.json`: the person's answer to one question. */
export interface WorkbenchAnswer {
    version: 1;
    id: string;
    choice: WorkbenchChoice;
    /** Required for `allow` and `allow-session`; absent for `decline`. */
    assertion?: WorkbenchAssertion;
    answeredAt: string;
}
