// The watch kind `ops-rollout`: waits in the background until a service's rollout is complete. jig-core's watch engine
// calls `poll` on a timer, saves the state it returns, and sends the result to the agent once.
//
// The watch finishes with:
//   passed     every pod is ready and runs the version, and there are as many as the workloads want;
//   failed     a pod waits for a reason that does not pass by itself (CrashLoopBackOff, ImagePullBackOff, ...);
//   timed-out  the deadline in the spec came and the rollout was still going. The poll says how far it got, where
//              the engine would only say that Pi stopped watching.
//
// The spec holds names, never a context or a namespace: each poll finds them in the catalog as it is now, so a watch
// always reads where the catalog says, and a saved watch file cannot point it elsewhere.
import type { JigApi, PollOutcome, WatchKind, WatchResult } from "@clawdbuilder/jig-protocol";
import { findEnvironment, notSetUp } from "./catalog.ts";
import type { Ops } from "./context.ts";
import { podLines, verdictLine, workloadLines } from "./runtime/kubernetes/rollout.ts";
import { kubeOf } from "./runtime/kubernetes/kubectl.ts";
import { look } from "./runtime/kubernetes/wait.ts";
import { isCount, isPast, saved } from "./saved.ts";
import { duration, isObject } from "./values.ts";
import { isEnvironmentName, isLine, MAX_SERVICE_CHARS } from "./ci/check.ts";
import { isImageTag } from "./runtime/params.ts";

export const KIND = "ops-rollout";

/** What a rollout watch watches. Plain JSON, because it is saved with the watch. */
export interface RolloutSpec {
    service: string;
    environment: string;
    /** The image tag the pods must run. */
    version: string;
    /** When the watch started, in milliseconds. */
    startedAt: number;
    /** When it gives up, in milliseconds. A little before the engine's own deadline, so the last poll is ours. */
    deadline: number;
}

/** What the watch remembers between polls. Plain JSON. */
export interface RolloutState {
    polls: number;
}

/** The longest a rollout may be waited for. */
const MAX_WATCH_MS = 24 * 60 * 60_000;

/** The spec of a rollout watch as it was saved, with every value checked. Throws for one with anything wrong, or more. */
export function parseRolloutSpec(raw: unknown, now: number): RolloutSpec {
    const spec = saved("ops-rollout watch", raw);
    const isService = (value: unknown): value is string => isLine(value, MAX_SERVICE_CHARS);
    const isTime = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
    const found: RolloutSpec = {
        service: spec.need("service", isService, "a service name"),
        environment: spec.need("environment", isEnvironmentName, "an environment name"),
        version: spec.need("version", isImageTag, "an image tag or version, such as 1.4.2"),
        startedAt: spec.need("startedAt", isPast(now), "a time in milliseconds that is not in the future"),
        deadline: spec.need("deadline", isTime, "a time in milliseconds"),
    };
    spec.rest();
    const waits = found.deadline - found.startedAt;
    if (waits <= 0 || waits > MAX_WATCH_MS) spec.fail("deadline must be after startedAt, by a day at most");
    return found;
}

/** The state of a rollout watch, or undefined when it is not one this kind saved. */
export function parseRolloutState(raw: unknown): RolloutState | undefined {
    return isObject(raw) && isCount(raw.polls) ? { polls: raw.polls } : undefined;
}

/** One line naming what is watched. */
export function titleOf(service: string, environment: string, version: string): string {
    return `rollout of ${service} to ${version} in ${environment}`;
}

export async function pollRollout(
    jig: JigApi,
    ops: Ops,
    spec: RolloutSpec,
    previous: RolloutState | undefined,
    signal: AbortSignal,
): Promise<PollOutcome<RolloutState>> {
    const now = () => ops.now();
    const catalog = ops.catalog(jig);
    if (catalog === undefined) throw notSetUp();
    const env = findEnvironment(catalog, KIND, spec.service, spec.environment);
    if (env.kubernetes === undefined) {
        throw new Error(`${spec.service} in ${spec.environment} has no Kubernetes runtime in the catalog`);
    }

    const kube = kubeOf(jig, ops, env.kubernetes, ops.joined(signal));
    const { pods, workloads, rollout } = await look(kube, spec.version);
    const state: RolloutState = { polls: (previous?.polls ?? 0) + 1 };
    const facts = { verdict: rollout.verdict, pods: rollout.live.length, ready: rollout.settled, polls: state.polls };
    const where = `${spec.service} in ${spec.environment}`;
    const details = [workloadLines(workloads), podLines(pods, spec.version, now())].filter(Boolean).join("\n");

    let done: WatchResult | undefined;
    if (rollout.verdict === "running") {
        const summary = `${where}: ${verdictLine(rollout, kube.target, spec.version)}`;
        done = { outcome: "passed", summary, details, facts };
    } else if (rollout.verdict === "failing") {
        const summary = `${where}: ${verdictLine(rollout, kube.target, spec.version)}`;
        done = { outcome: "failed", summary, details, facts };
    } else if (now() >= spec.deadline) {
        const waited = duration(now() - spec.startedAt);
        const summary = `${where}: ${verdictLine(rollout, kube.target, spec.version, waited)}`;
        done = { outcome: "timed-out", summary, details, facts };
    }
    return done === undefined ? { state } : { state, done };
}

/** Registers the watch kind with Jig, so a runtime that runs watches can poll it. No tool action starts one yet. */
export function registerRolloutWatch(api: JigApi, ops: Ops): void {
    const kind: WatchKind<RolloutSpec, RolloutState> = {
        kind: KIND,
        plugin: "ops",
        // A rollout takes minutes, and each poll is two reads of the cluster.
        intervalMs: 10_000,
        tool: "runtime",
        parseSpec: (raw) => parseRolloutSpec(raw, ops.now()),
        parseState: parseRolloutState,
        environment: (spec) => {
            const catalog = ops.catalog(api);
            if (catalog === undefined) throw notSetUp();
            return findEnvironment(catalog, KIND, spec.service, spec.environment).name;
        },
        describe: (spec) => titleOf(spec.service, spec.environment, spec.version),
        poll: (spec, state, signal) => pollRollout(api, ops, spec, state, signal),
    };
    api.watches.registerKind(kind);
}
