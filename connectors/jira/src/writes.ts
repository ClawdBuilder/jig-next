// Sending a write: once, and only if it is still what the person approved.
//
// Two rules here matter more than the rest:
//   - The plan is built again right before sending. If the call asked and was approved, the fingerprint of the plan must
//     equal the approved preview's. A status, a comment or a field that changed in between voids the approval.
//   - A write is never sent twice. When the reply is lost (a timeout, a dropped connection, a 5xx), whether the write
//     happened is unknown, so it is not repeated: the issue is read once, and the tool says what that read shows.
import type { CallContext, Facts } from "@clawdbuilder/jig-protocol";
import { RefusedError } from "@clawdbuilder/jig-runtime";
import type { Env } from "./api.ts";
import { JiraError, LostReplyError, NotSentError, transportFacts } from "./http.ts";
import { previewChanged } from "./messages.ts";
import type { Call } from "./params.ts";
import { fingerprintOf } from "./plan.ts";
import type { Finding, Plan } from "./plan.ts";
import { buildPlan } from "./plans.ts";
import { errorMessage, oneLine } from "./values.ts";

export interface Written {
    text: string;
    /** The issue the write was about, for the call's record. */
    key: string | undefined;
}

/** What a write needs of its call: the preview the person saw, and where facts go when it ends in an error. */
export type WriteCall = Pick<CallContext, "callId" | "seen" | "jig">;

function where(call: Call, plan: Plan): string {
    return `jira ${call.action}${plan.key === undefined ? "" : ` on ${plan.key}`}`;
}

/** An error's message without its closing full stop, so a sentence can follow it. */
const sentence = (error: Error): string => error.message.replace(/[.\s]+$/, "");

/** What the read after a lost reply shows, as a `Finding`. A read that fails too settles nothing. */
async function recheck(plan: Plan, signal: AbortSignal | undefined): Promise<Finding> {
    if (signal?.aborted === true)
        return { happened: undefined, text: "the call was cancelled, so nothing was read again" };
    try {
        return await plan.check();
    } catch (error) {
        return { happened: undefined, text: `the read after it failed too (${oneLine(errorMessage(error), 120)})` };
    }
}

/** The text a successful write adds when its text pointed at things its readers cannot open. */
function flagNote(plan: Plan): string {
    if (plan.shown.flags.length === 0) return "";
    const first = plan.shown.flags.slice(0, 3).join("; ");
    return `\nNote: the text pointed at things its readers may not be able to open (${first}).`;
}

/** Sends one plan, once, and says how it went. */
async function sendPlan(env: Env, call: Call, plan: Plan, context: WriteCall): Promise<Written> {
    // A thrown error gives no result to carry facts, so they go to the call's record here.
    const add = (facts: Facts): void => {
        if (Object.keys(facts).length > 0) context.jig.addFacts(context.callId, facts);
    };
    const record = (key: string | undefined): void => add(key === undefined ? {} : { issue: key });
    try {
        // Nothing to send: the issue is already where the call wants it.
        const reply =
            plan.send === undefined
                ? undefined
                : await env.http.request({ method: plan.send.method, path: plan.send.path, body: plan.send.body });
        const done = plan.done(reply);
        record(done.key);
        return { text: done.text + flagNote(plan), key: done.key };
    } catch (error) {
        add(transportFacts(error));
        if (error instanceof NotSentError) {
            throw new Error(
                `${where(call, plan)}: ${sentence(error)}.${error.transportCode === undefined ? " Nothing was sent." : ""}`,
            );
        }
        if (error instanceof JiraError && error.refused) {
            const next = error.status === 400 ? " Fix the fields Jira named, then run it again." : "";
            throw new Error(`${where(call, plan)}: ${sentence(error)}. Jira changed nothing.${next}`);
        }
        if (!(error instanceof JiraError) && !(error instanceof LostReplyError)) throw error;

        const finding = await recheck(plan, env.signal);
        const lead = `${where(call, plan)}: ${sentence(error)}. The write was not sent again.`;
        if (finding.happened === true) {
            record(finding.key ?? plan.key);
            const text = `${lead} A read afterwards shows that it happened: ${finding.text}.${flagNote(plan)}`;
            return { text, key: finding.key ?? plan.key };
        }
        if (finding.happened === undefined) record(plan.key);
        throw new Error(
            finding.happened === false
                ? `${lead} A read afterwards shows that it did not happen: ${finding.text}. Run it again if it is still wanted.`
                : `${lead} A read afterwards could not settle it: ${finding.text}. Check the issue before trying again.`,
        );
    }
}

/** What a call that stopped part of the way did, and why it stopped. */
function stoppedAfter(done: readonly string[], error: unknown): Error {
    const why = errorMessage(error).replace(/[.\s]+$/, "");
    return new Error(`${done.join(" ")} It then stopped: ${why}.`);
}

export async function runWrite(env: Env, call: Call, context: WriteCall): Promise<Written> {
    const first = await buildPlan(env, call, false);

    // The plan was built again just now, so this compares what would be sent with what the person read. Only the first
    // step is compared: a later one can only lead to a status the call named, which is what the person read.
    const approved = context.seen?.fingerprint;
    if (approved !== undefined && approved !== fingerprintOf(first)) {
        throw new RefusedError(previewChanged(where(call, first)));
    }

    // Most writes are one step. A transition by status may be several, each planned from where the issue is by then.
    const done: string[] = [];
    let key = first.key;
    let plan: Plan | undefined = first;
    while (plan !== undefined) {
        let written: Written;
        try {
            written = await sendPlan(env, call, plan, context);
        } catch (error) {
            throw done.length === 0 ? error : stoppedAfter(done, error);
        }
        done.push(written.text);
        key = written.key ?? key;
        try {
            plan = await plan.after?.();
        } catch (error) {
            throw stoppedAfter(done, error);
        }
    }
    return { text: done.join("\n"), key };
}
