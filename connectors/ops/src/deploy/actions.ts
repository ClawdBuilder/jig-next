// The four actions of the deploy tool. `plan` and `status` read; `run` and `rollback` change a cluster, once, after the
// user approved a preview of exactly that.
import { newTag } from "../framing.ts";
import { autoRolloutWatch } from "../auto-watch.ts";
import type { Ops } from "../context.ts";
import { explain } from "../runtime/kubernetes/failure.ts";
import { age } from "../runtime/kubernetes/pods.ts";
import { verdictLine } from "../runtime/kubernetes/rollout.ts";
import type { Kube } from "../runtime/kubernetes/kubectl.ts";
import { look, render } from "../runtime/kubernetes/wait.ts";
import type { Preview } from "@clawdbuilder/jig-protocol";
import type { Outcome } from "../values.ts";
import { deployData, deployFacts } from "./evidence.ts";
import { checkUnchanged, lookOnce, printedBy, startCommand } from "./execute.ts";
import { writeRefusal } from "./guard.ts";
import type { Where } from "./guard.ts";
import type { Call } from "./params.ts";
import { environmentText, planRollback, planRun, runningText } from "./plan.ts";
import type { Plan } from "./plan.ts";
import type { DeployRecord, RecordedOutcome, Records } from "./records.ts";

/** What the actions need from outside: the clock, how long a command may run, and what was run from here. */
export interface Context {
    now(): number;
    /** For tests: how long a command that changes the cluster may run. Default: helm six minutes, kubectl one. */
    writeTimeoutMs: number | undefined;
    records: Records;
    ops: Ops;
}

/** The call a run or a rollback belongs to: its id, and the preview the user approved, when it asked. */
export interface CallRef {
    id: string;
    seen: Preview | undefined;
}

/** What a plan says when the version asked for is the only one running. */
const SAME = " (already running: a deploy would change the release and not the version)";

// ---- plan -----------------------------------------------------------------------------------------------------------

/** `plan`: the versions running now and the one requested, and the command that would deploy it. */
export async function planAction(call: Extract<Call, { action: "plan" }>, kube: Kube, where: Where): Promise<Outcome> {
    const { env, version } = call;
    const kind = kube.jig.environments.kindOf(env.name);
    const head = `Deploy plan for ${env.service} in ${environmentText(env.name, kind)}:`;
    const why = writeRefusal("run", env, where);
    if (why !== undefined) {
        // There is no command to show, but what runs now is still worth knowing.
        const { rollout } = await look(kube, undefined);
        return {
            text: [head, `A deploy run would be refused: ${why}.`, `Running now: ${runningText(rollout)}`].join("\n"),
            facts: { refused: true },
            details: { refused: true, running: rollout.tags },
        };
    }
    const plan = await planRun(env, version, kube, kind, where.home);
    return {
        text: [
            `${head} method ${plan.method}.`,
            `Running now: ${plan.from}`,
            `Requested:   ${version}${plan.same ? SAME : ""}`,
            `Rollout now: ${verdictLine(plan.rollout, kube.target, undefined)}`,
            `Server:      ${plan.server}`,
            `Command:     ${plan.line}`,
            "deploy run asks the user first and does not wait for the rollout; runtime rollout with waitFor does.",
        ].join("\n"),
        facts: { method: plan.method, same: plan.same },
        details: { method: plan.method, running: plan.rollout.tags, requested: version },
    };
}

// ---- run and rollback -----------------------------------------------------------------------------------------------

/** The name of the program and its first word, for a message: `helm upgrade`, `kubectl set`. */
function nameOf(plan: Plan): string {
    return plan.command.program === "helm" ? `helm ${plan.command.args[0]}` : `kubectl ${plan.command.verb}`;
}

/** The error of a command whose outcome is unknown: what the cluster shows now, and that nothing was run again. */
async function unknownOutcome(plan: Plan, kube: Kube, why: string, ctx: Context): Promise<Error> {
    const seen = await lookOnce(kube, plan.version, ctx.now());
    const what = plan.action === "run" ? `the deploy of ${plan.to}` : "the rollback";
    return new Error(
        `deploy ${plan.action}: ${why}, so it is unknown whether ${what} took effect in ${plan.env.service} in ${plan.env.name}. ` +
            `It was not run again. One look at the rollout now:\n${seen}\n` +
            "Check with deploy status before doing anything else, and tell the user. " +
            "Do not run it again unless the user says so",
    );
}

/** What the model is told of a command that started: what was started, what is next, and what the program printed. */
function startedText(plan: Plan, stdout: string, tag: string): string {
    const where = `${plan.env.service} in ${plan.env.name}`;
    const what =
        plan.action === "run"
            ? `the deploy of ${plan.to} to ${where} with ${plan.method}`
            : `the rollback of ${where} with ${plan.method} to ${plan.to}`;
    const next =
        plan.version === undefined
            ? "Nothing waits for the rollout: runtime rollout shows how it goes."
            : `Nothing waits for the rollout: runtime rollout with waitFor ${plan.version} reports when it ends.`;
    const told = `Started ${what} (it was running ${plan.from}). ${next}`;
    const printed = printedBy(plan.command.program, stdout, tag);
    return printed === "" ? told : `${told}\n${printed}`;
}

/**
 * Runs the command of a plan, once, after checking that it is still what the user
 * approved. A command that fails is an error that says why. One whose outcome is
 * unknown is an error too, with one read of the rollout, and it is never run again.
 */
async function change(plan: Plan, kube: Kube, call: CallRef, ctx: Context): Promise<Outcome> {
    checkUnchanged(call.seen, plan);
    const { env } = plan;
    // One tag for everything the model reads from this call: the frame of what the program printed, or of its complaint.
    const tag = newTag();
    const remember = (outcome: RecordedOutcome): void => {
        const record: DeployRecord = {
            action: plan.action,
            method: plan.method,
            from: plan.from,
            to: plan.to,
            version: plan.version,
            at: ctx.now(),
            outcome,
        };
        ctx.records.remember(env.service, env.name, record);
        // A call that ends in an error cannot hand its facts back, so they are added here. A call that started the
        // command hands them back in its outcome.
        if (outcome !== "started") kube.jig.addFacts(call.id, deployFacts(plan, outcome));
    };

    const ended = await startCommand(kube, plan.command, ctx.writeTimeoutMs);
    if (ended.kind === "unknown") {
        remember("unknown");
        throw await unknownOutcome(plan, kube, ended.why, ctx);
    }
    if (ended.result.code !== 0) {
        remember("failed");
        throw explain(ended.result.stderr, ended.result.code, nameOf(plan), kube.target, "change", tag);
    }

    remember("started");
    const { stdout } = ended.result;
    return autoRolloutWatch(
        kube.jig,
        ctx.ops,
        {
            text: startedText(plan, stdout, tag),
            facts: deployFacts(plan, "started", stdout),
            details: deployData(plan, "started", ctx.now(), stdout),
        },
        env,
        plan.version,
    );
}

/** `run`: deploys a version. */
export async function runAction(
    call: Extract<Call, { action: "run" }>,
    kube: Kube,
    ref: CallRef,
    ctx: Context,
    home: string | undefined,
): Promise<Outcome> {
    const kind = kube.jig.environments.kindOf(call.env.name);
    return change(await planRun(call.env, call.version, kube, kind, home), kube, ref, ctx);
}

/** `rollback`: goes back to the revision before, which the plan names and the command holds. */
export async function rollbackAction(
    call: Extract<Call, { action: "rollback" }>,
    kube: Kube,
    ref: CallRef,
    ctx: Context,
    home: string | undefined,
): Promise<Outcome> {
    const kind = kube.jig.environments.kindOf(call.env.name);
    return change(await planRollback(call.env, kube, kind, home), kube, ref, ctx);
}

// ---- status ---------------------------------------------------------------------------------------------------------

/** The last deploy or rollback run from here, as a sentence. */
function recordLine(last: DeployRecord | undefined, now: number): string {
    if (last === undefined) {
        return "No deploy or rollback was run from here in this session. The rollout is as the cluster shows it now.";
    }
    const what =
        last.action === "run"
            ? `the deploy of ${last.to} with ${last.method}`
            : `the rollback with ${last.method} to ${last.to}`;
    const how = {
        started: "started",
        failed: "failed",
        unknown: "cut short, so whether it took effect is unknown, and it was not run again",
    }[last.outcome];
    return `Last run from here: ${what}, ${age(last.at, now)} ago, while ${last.from} was running: ${how}.`;
}

/** `status`: the last deploy run from here, and the rollout. */
export async function statusAction(
    call: Extract<Call, { action: "status" }>,
    kube: Kube,
    ctx: Context,
): Promise<Outcome> {
    const { env } = call;
    const last = ctx.records.last(env.service, env.name);
    // The rollout is judged against the version the last deploy put on, unless that one failed.
    const version = last !== undefined && last.outcome !== "failed" ? last.version : undefined;
    const snapshot = await look(kube, version);
    return {
        text: [recordLine(last, ctx.now()), render(kube, snapshot, version, ctx.now())].join("\n"),
        facts: { verdict: snapshot.rollout.verdict, last: last?.outcome ?? "none" },
        details: { verdict: snapshot.rollout.verdict, last: last ?? null },
    };
}
