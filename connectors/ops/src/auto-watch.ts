// Watches started by ops after its own successful writes (`ops.watch.auto`, off unless configured). A deploy run or
// rollback starts an `ops-rollout` watch for the version when one is known; a successful `ci rerun` or `trigger` starts
// an `ops-ci` watch only when the CI reply named the run, pipeline or build. Everything here is fail-soft: a watch that
// cannot start, a session-only kubeconfig, a passEnv value that cannot be kept or a policy refusal leaves the write's
// successful result and appends one short note. A `git push` does not start a watch.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import type { Environment } from "./catalog.ts";
import type { WatchSettings } from "./ci/settings.ts";
import type { Ops } from "./context.ts";
import { checkSameKubeconfig } from "./runtime/kubernetes/kubectl.ts";
import { oneLine } from "./values.ts";
import type { Outcome } from "./values.ts";
import { watchTimes } from "./watch-start.ts";
import { KIND, rolloutWatchOf } from "./watch.ts";

export interface AutoWatchRequest {
    readonly kind: string;
    readonly spec: unknown;
    readonly title: string;
}

export type AutoWatchAsk = AutoWatchRequest | { readonly skip: string };

function reasonOf(error: unknown): string {
    const text = oneLine(error instanceof Error ? error.message : String(error), 300);
    return text === "" ? "the watch could not start" : text;
}

function withNote(base: Outcome, note: string): Outcome {
    return { ...base, text: base.text === "" ? note : `${base.text}\n${note}` };
}

async function startAuto(jig: JigApi, base: Outcome, ask: AutoWatchRequest, settings: WatchSettings): Promise<Outcome> {
    try {
        const times = watchTimes("auto watch", {}, settings);
        const id = await jig.watches.start({
            kind: ask.kind,
            spec: ask.spec,
            timeoutMinutes: times.timeoutMinutes,
            stallMinutes: times.stallMinutes,
        });
        return withNote(
            base,
            `Started watch ${id}: ${ask.title}. It gives up after ${times.timeoutMinutes} min; check it with the \`jig\` tool, action \`watch_show\`.`,
        );
    } catch (error) {
        return withNote(base, `No watch was started: ${reasonOf(error)}`);
    }
}

/** Starts a watch after an ops write when `ops.watch.auto` is true, or appends why none started. */
export async function autoWatch(jig: JigApi, ops: Ops, base: Outcome, ask: AutoWatchAsk): Promise<Outcome> {
    const catalog = ops.catalog(jig);
    if (catalog?.watch.auto !== true) return base;
    if ("skip" in ask) return withNote(base, `No watch was started: ${ask.skip}`);
    return startAuto(jig, base, ask, catalog.watch);
}

/** Starts an `ops-rollout` watch after a successful deploy or rollback, fail-soft. */
export async function autoRolloutWatch(
    jig: JigApi,
    ops: Ops,
    base: Outcome,
    env: Environment,
    version: string | undefined,
): Promise<Outcome> {
    const catalog = ops.catalog(jig);
    if (catalog?.watch.auto !== true) return base;
    if (version === undefined) return withNote(base, "No watch was started: the previous version could not be read");
    try {
        if (env.kubernetes !== undefined) checkSameKubeconfig(ops, env.kubernetes);
        const times = watchTimes("auto watch", {}, catalog.watch);
        const { spec, title } = rolloutWatchOf(jig, ops, env, version, times.timeoutMinutes, "auto watch");
        return await startAuto(jig, base, { kind: KIND, spec, title }, catalog.watch);
    } catch (error) {
        return withNote(base, `No watch was started: ${reasonOf(error)}`);
    }
}
