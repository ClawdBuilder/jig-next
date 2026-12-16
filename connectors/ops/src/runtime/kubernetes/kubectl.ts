// The only module that builds kubectl arguments and starts kubectl.
// Nothing else in the plugin touches a kubectl command line.
//
// The context and namespace come from the catalog's target, the verb from the lists below, and everything else from a
// value a parseCall or a kubectl answer has already vouched for. kubectl is started by jig-core from an argument list,
// never a shell, so a character in a value cannot mean anything but itself.
import path from "node:path";
import type { JigApi, RunResult } from "@clawdbuilder/jig-protocol";
import type { Ops } from "../../context.ts";
import { checkFile } from "../../files.ts";
import { InputError, NEUTRAL_CWD } from "../../values.ts";
import type { Target } from "./config.ts";
import { explain } from "./failure.ts";

/**
 * The kubectl commands that read: `get` and `logs`, and `exec`, which only the in-pod health check uses, to run curl in
 * a pod. A verb that is not here, or in WRITES, cannot be built: `delete`, `scale`, `apply`, `edit`, `rollout restart`,
 * `port-forward`, `cp` and the rest are not a matter of being refused later, they are not in the code.
 */
export const READS = ["get", "logs", "exec"] as const;

/** The two commands that change the cluster. Only the deploy methods build them, and only the deploy tool runs them. */
export const WRITES = [
    // biome-ignore lint/suspicious/noThenProperty: a table row, not a promise: the word after the verb
    { verb: "set", then: "image" },
    // biome-ignore lint/suspicious/noThenProperty: a table row, not a promise: the word after the verb
    { verb: "rollout", then: "undo" },
] as const;

export type Verb = (typeof READS)[number] | (typeof WRITES)[number]["verb"];

export interface Kube {
    /** The Jig API of the call: it starts kubectl and helm. */
    jig: JigApi;
    target: Target;
    signal: AbortSignal | undefined;
    /** The kubeconfig files, checked: the catalog's, else `KUBECONFIG`'s. Empty: kubectl's own default. */
    kubeconfig: readonly string[];
    /** What kubectl and helm get on top of Jig's short environment: `KUBECONFIG`, and the names `ops.passEnv` lists. */
    env: Readonly<Record<string, string>>;
    /** The tag of the markers around outside text in this call's result, so that every frame of one result shares it. */
    tag?: string;
}

/**
 * The kubeconfig files a target is read with. The catalog's `kubeconfig` wins; else `KUBECONFIG`, a list. Each must be
 * an absolute path outside every folder the agent can write, because a kubeconfig can run any command to sign in (its
 * `users[].user.exec`), with the person's credentials and outside the sandbox, on the next read. One that is not is
 * refused, as invalid input.
 */
export function kubeconfigOf(jig: JigApi, ops: Ops, target: Target, cwd: string | undefined): string[] {
    const fromCatalog = target.kubeconfig !== undefined;
    const listed = fromCatalog ? [target.kubeconfig as string] : (environ(ops).KUBECONFIG ?? "").split(path.delimiter);
    const files = listed.filter((entry) => entry !== "");
    const what = fromCatalog ? "the kubeconfig of the catalog" : "the KUBECONFIG entry";
    for (const file of files) checkFile(jig, file, cwd, what);
    return files;
}

const environ = (ops: Ops): Readonly<Record<string, string | undefined>> => ops.options.env ?? process.env;

/** The variables `ops.passEnv` names, as this process has them. */
export function passedEnv(jig: JigApi, ops: Ops): Record<string, string> {
    const env: Record<string, string> = {};
    const from = environ(ops);
    for (const name of ops.catalog(jig)?.passEnv ?? []) {
        const value = from[name];
        if (value !== undefined) env[name] = value;
    }
    return env;
}

/**
 * Throws an InputError for a watch that would not read the cluster this session reads. A watch is polled by a program with
 * an environment of its own, which has no `KUBECONFIG`: without a kubeconfig in the catalog it would use kubectl's default
 * file, where the same context name may be another cluster.
 */
export function checkSameKubeconfig(ops: Ops, target: Target): void {
    if (target.kubeconfig !== undefined || (environ(ops).KUBECONFIG ?? "") === "") return;
    throw new InputError(
        `runtime watch is refused for ${target.service} in ${target.environment}: KUBECONFIG is set in this session, the ` +
            "catalog names no kubeconfig for it, and the program that polls watches would read another file. Add " +
            '"kubeconfig" to its runtime.kubernetes in the ops catalog, or use rollout with waitFor',
    );
}

/**
 * What a kubectl or helm run is given besides its arguments: the checked kubeconfig and the passed-on variables. `tag`
 * is the call's, for the frames of its result (see framing.ts).
 */
export function kubeOf(
    jig: JigApi,
    ops: Ops,
    target: Target,
    signal: AbortSignal | undefined,
    cwd?: string,
    tag?: string,
): Kube {
    const kubeconfig = kubeconfigOf(jig, ops, target, cwd);
    const env = passedEnv(jig, ops);
    if (kubeconfig.length > 0) env.KUBECONFIG = kubeconfig.join(path.delimiter);
    return { jig, target, signal, kubeconfig, env, ...(tag === undefined ? {} : { tag }) };
}

/** `--kubeconfig=<file>` when there is exactly one file; several are passed in `KUBECONFIG` alone, as kubectl merges them. */
export function kubeconfigFlag(kube: Pick<Kube, "kubeconfig">): string[] {
    return kube.kubeconfig.length === 1 ? [`--kubeconfig=${kube.kubeconfig[0]}`] : [];
}

/** How long and how much one kubectl command may take. */
export interface Limits {
    /** The process is stopped after this long. */
    timeoutMs: number;
    /** kubectl's own bound on its requests to the cluster, in seconds. */
    requestSec: number;
    /** Output beyond this many bytes is cut. */
    maxBytes: number;
    /** What the cut keeps: the end, for a log. */
    keep?: "tail" | "both";
}

export const READ: Limits = { timeoutMs: 30_000, requestSec: 25, maxBytes: 8 * 1024 * 1024 };
export const LOGS: Limits = { timeoutMs: 60_000, requestSec: 50, maxBytes: 2 * 1024 * 1024, keep: "tail" };
/** For `set image` and `rollout undo`, which answer as soon as the cluster has accepted the change. */
export const CHANGE: Limits = { timeoutMs: 60_000, requestSec: 50, maxBytes: 1024 * 1024, keep: "both" };

/** The text jig-core adds to output it cut at `limit` bytes. It is the only sign of a cut, and a cut reply has lost its
 *  end: a JSON document no longer parses, and curl's status line is gone. */
export function cutMark(limit: number): string {
    return `\n[output cut at ${limit} bytes]\n`;
}

export function wasCut(stdout: string, limit: number): boolean {
    return stdout.endsWith(cutMark(limit));
}

/** What every command starts with: kubectl's own time limit, and the context and namespace of the target. The `=` form
 *  keeps a value from ever being read as a flag. */
export function argvOf(
    target: Target,
    verb: Verb,
    args: readonly string[],
    limits: Limits,
    kubeconfig: readonly string[] = [],
): string[] {
    return [
        ...kubeconfigFlag({ kubeconfig }),
        `--request-timeout=${limits.requestSec}s`,
        `--context=${target.context}`,
        `--namespace=${target.namespace}`,
        verb,
        ...args,
    ];
}

/** True for a read, and for the two writes, each with the word that must follow it. */
function allowed(verb: string, args: readonly string[]): boolean {
    if ((READS as readonly string[]).includes(verb)) return true;
    return WRITES.some((write) => write.verb === verb && args[0] === write.then);
}

/**
 * Starts kubectl and returns what it did, whether it succeeded or not. A command that ran out of time is a result with
 * `timedOut`, not an error, because for a write that means the outcome is unknown, and only the caller knows what to
 * say about that. Reads go through runKubectl.
 */
export async function startKubectl(
    kube: Kube,
    verb: Verb,
    args: readonly string[],
    limits: Limits,
): Promise<RunResult> {
    if (!allowed(verb, args)) {
        const what = [verb, args[0]].filter((word) => word !== undefined).join(" ");
        throw new Error(
            `kubectl ${what} is not allowed: the tools run only get, logs, exec, set image and rollout undo`,
        );
    }
    return kube.jig.exec.run("kubectl", argvOf(kube.target, verb, args, limits, kube.kubeconfig), {
        cwd: NEUTRAL_CWD,
        timeoutMs: limits.timeoutMs,
        signal: kube.signal,
        maxOutputBytes: limits.maxBytes,
        ...(limits.keep === undefined ? {} : { keep: limits.keep }),
        env: { ...kube.env },
    });
}

/** Runs a kubectl command that reads, and returns what it did, failed or not. A command that ran out of time is an
 *  error. */
export async function runKubectl(kube: Kube, verb: Verb, args: readonly string[], limits: Limits): Promise<RunResult> {
    const result = await startKubectl(kube, verb, args, limits);
    if (result.timedOut) {
        throw new Error(
            `kubectl ${verb} timed out after ${limits.timeoutMs / 1000} s: the cluster is slow or unreachable`,
        );
    }
    return result;
}

/** The standard output of a kubectl command that worked; a failure is one line that says what to do. */
export async function readKubectl(kube: Kube, verb: Verb, args: readonly string[], limits: Limits): Promise<string> {
    const result = await runKubectl(kube, verb, args, limits);
    if (result.code !== 0) throw explain(result.stderr, result.code, `kubectl ${verb}`, kube.target, "read", kube.tag);
    return result.stdout;
}

/** `kubectl get <resource> -o json`, parsed. `tooMuch` finishes the sentence about an answer that was cut. */
export async function getJson(
    kube: Kube,
    resource: string,
    flags: readonly string[] = [],
    tooMuch = "the selector matches too much",
): Promise<unknown> {
    const out = await readKubectl(kube, "get", [resource, ...flags, "-o", "json"], READ);
    try {
        return JSON.parse(out);
    } catch {
        const why = wasCut(out, READ.maxBytes)
            ? `kubectl's answer is larger than ${READ.maxBytes / (1024 * 1024)} MiB: ${tooMuch}`
            : "kubectl returned output that is not JSON: report it to the user";
        throw new Error(why);
    }
}
