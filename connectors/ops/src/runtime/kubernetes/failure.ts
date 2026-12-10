// The complaint of kubectl or helm (its stderr) as the sentence a person or the model can act on. The sentence is this
// plugin's own words. What the program printed is outside text (a chart's `fail`, an admission webhook's message, a
// container's own error), so it comes after the sentence, between markers that carry a tag only this call knows, cut to a
// budget and with any credential in an address removed (see framing.ts).
import { frame, REASON_BUDGET } from "../../framing.ts";
import { clean } from "../../values.ts";
import type { Target } from "./config.ts";

// Checked in this order: "Unable to connect ... getting credentials ... token expired" is a sign-in problem, not a
// network one, although it starts like one.
const NOT_SIGNED_IN = new RegExp(
    [
        "Token has expired",
        "SSO session",
        "ExpiredToken",
        "token (?:is )?expired",
        "\\(Unauthorized\\)",
        "getting credentials",
        "exec plugin",
        "Unable to locate credentials",
    ].join("|"),
    "i",
);
const UNREACHABLE = new RegExp(
    [
        "Unable to connect",
        "no such host",
        "dial tcp",
        "i/o timeout",
        "TLS handshake timeout",
        "Client\\.Timeout",
        "context deadline exceeded",
        "connection refused",
        "was refused",
        "network is unreachable",
        "no route to host",
        "cluster unreachable",
    ].join("|"),
    "i",
);
const NO_CONTEXT = /context "[^"]*" does not exist|no context exists/i;
const FORBIDDEN = /Error from server \(Forbidden\)/i;
const NO_NAMESPACE = /Error from server \(NotFound\): namespaces? "[^"]*" not found/i;
const NO_POD = /Error from server \(NotFound\): pods? "[^"]*" not found/i;
const NOT_STARTED = /is waiting to start|ContainerCreating|PodInitializing/i;
const NO_PREVIOUS = /previous terminated container .* not found/i;
// helm's own words. An interrupted upgrade leaves the release locked, which is not a failure to try again.
const LOCKED = /another operation \(install\/upgrade\/rollback\) is in progress/i;
const NO_RELEASE = /release: not found|has no deployed releases/i;
const NO_CHART = /(?:path|chart) "[^"]*"[^\n]{0,80}?not found|failed to download/i;

/** Removes the user name and password from any address in `text`. */
function scrub(text: string): string {
    return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1");
}

/** Only this much of a complaint is looked at: kubectl's can be megabytes long, and nothing here may take longer for it. */
const LOOKED_AT_CHARS = 16 * 1024;

/**
 * What a program printed, as a frame to put under a sentence: `what` names the command ("helm upgrade"). Empty when it
 * printed nothing. `tag` is the one of the call's result, so that all its frames share it.
 */
export function excerpt(stderr: string, what: string, tag?: string): string {
    const text = scrub(stderr.slice(0, LOOKED_AT_CHARS)).trim();
    if (text === "") return "";
    return frame(
        clean(text),
        "error output",
        `the error output of ${what}`,
        REASON_BUDGET,
        tag === undefined ? {} : { tag },
    );
}

/** `orders-api in staging`. */
function where(target: Target): string {
    return `${target.service} in ${target.environment}`;
}

/** What a complaint is about: the command that failed, where, and what it was allowed to do. */
interface Ask {
    target: Target;
    what: string;
    code: number;
    access: "read" | "change";
}

/** A sentence for one kind of complaint, and whether what the program printed goes under it. */
interface Said {
    text: string;
    printed: boolean;
}

const say = (text: string, printed = false): Said => ({ text, printed });

// Checked in this order: "Unable to connect ... getting credentials ... token expired" is a sign-in problem, not a
// network one, although it starts like one.
const KNOWN: ReadonlyArray<readonly [RegExp, (ask: Ask) => Said]> = [
    [
        NOT_SIGNED_IN,
        ({ target }) =>
            say(
                `kubectl is not signed in to context ${target.context}: ` +
                    "the user signs in again for that context outside Pi, then retry",
                true,
            ),
    ],
    [
        UNREACHABLE,
        ({ target }) =>
            say(
                `Cannot reach the cluster of context ${target.context} for ${where(target)}: ` +
                    "check the network or VPN, and retry once it is back",
            ),
    ],
    [
        NO_CONTEXT,
        ({ target }) =>
            say(
                `kubectl has no context ${target.context} (${where(target)}): ` +
                    'fix "context" in the ops catalog of jig.json (runtime.kubernetes), ' +
                    "or add the context to the kubeconfig",
            ),
    ],
    [
        FORBIDDEN,
        ({ target, access }) =>
            say(`The kubeconfig user is not allowed to ${access} ${where(target)}: tell the user`, true),
    ],
    [
        NO_NAMESPACE,
        ({ target }) =>
            say(
                `Namespace ${target.namespace} does not exist in context ${target.context}: ` +
                    'fix "namespace" in the ops catalog of jig.json (runtime.kubernetes)',
            ),
    ],
    [NO_POD, () => say("The pod is gone: it was replaced after it was listed. Run pods again")],
    [NO_PREVIOUS, () => say("The pod has no previous container log: its container has not restarted")],
    [
        LOCKED,
        ({ target }) =>
            say(
                `helm says another operation on the release of ${where(target)} is in progress: ` +
                    "an interrupted deploy leaves it locked. Nothing was retried; " +
                    "tell the user, who looks at the release with helm",
            ),
    ],
    [
        NO_RELEASE,
        ({ target }) =>
            say(
                `helm has no such release for ${where(target)}: it was never deployed with helm there, ` +
                    'or "release" in the ops catalog of jig.json is wrong',
                true,
            ),
    ],
    [NO_CHART, () => say('helm cannot find the chart: fix "chart" in the ops catalog of jig.json', true)],
    [
        NOT_STARTED,
        () =>
            say(
                "The container is not running yet: " +
                    "try again shortly, or read the log of its last run with previous: true",
                true,
            ),
    ],
];

/**
 * The complaint of a program that failed, as an Error the model reads. `what` names the command that failed, such as
 * "kubectl get". `access` says what it was allowed to do, for a refusal. `tag` is the call's, for the frame under the
 * sentence.
 */
export function explain(
    stderr: string,
    code: number,
    what: string,
    target: Target,
    access: "read" | "change" = "read",
    tag?: string,
): Error {
    const seen = stderr.slice(0, LOOKED_AT_CHARS);
    const ask: Ask = { target, what, code, access };
    const known = KNOWN.find(([pattern]) => pattern.test(seen));
    const said = known === undefined ? say(`${what} failed (exit ${code})`, true) : known[1](ask);
    if (!said.printed) return new Error(said.text);
    const printed = excerpt(seen, what, tag);
    return new Error(printed === "" ? `${said.text}: no error text` : `${said.text}\n${printed}`);
}
