// `run_folder`: the requests of a folder, in order, one at a time, stopping at the first that fails. A folder is a smoke test
// or a sequence that depends on its order, so nothing runs after a failure, and nothing is ever sent twice.
import type { Http, Sent } from "./engine/http.ts";
import type { Plan } from "./engine/plan.ts";
import { plainLine } from "@clawdbuilder/jig-runtime";
import { MAX_TEXT, renderResult, statusLine } from "./engine/render.ts";
import { describeFailure } from "./errors.ts";
import type { Prepared } from "./prepare.ts";

export interface FolderRun {
    text: string;
    ran: number;
    failed: boolean;
    /** The whole answer of the request that failed, when the text holds only part of it. */
    whole?: string;
}

/** Summary lines for a folder run: one per request, stopping at the first failure, whose answer is framed with `tag`. */
export async function runFolder(
    http: Http,
    prepared: Prepared,
    signal: AbortSignal | undefined,
    tag: string,
    progress?: (text: string) => void,
): Promise<FolderRun> {
    const lines: string[] = [];
    let failure: { plan: Plan; sent: Sent } | string | undefined;
    let ran = 0;
    for (const [index, plan] of prepared.plans.entries()) {
        const number = `${index + 1}. ${plainLine(plan.request)}`;
        if (failure !== undefined) {
            lines.push(`${number}: skipped`);
            continue;
        }
        progress?.(`${index + 1} of ${prepared.plans.length}: ${plainLine(plan.request)}`);
        try {
            const sent: Sent = await http.send(plan, signal);
            ran++;
            lines.push(`${number}: ${statusLine(plan, sent.answer)}`);
            if (sent.answer.status < 200 || sent.answer.status >= 300) failure = { plan, sent };
        } catch (error) {
            const described = describeFailure(plan, error);
            lines.push(
                `${number}: ${described instanceof Error ? described.message.replace(`${plan.label}: `, "") : "failed"}`,
            );
            failure = described instanceof Error ? described.message : "failed";
            ran++;
        }
    }
    const first = prepared.plans[0] as Plan;
    const outcome = failure === undefined ? ", all answered 2xx" : ", stopped at the first failure";
    const head =
        `Folder ${prepared.folder ?? ""} in ${first.environment} (${first.jigEnvironment}): ` +
        `${ran} of ${prepared.plans.length} ran${outcome}`;
    const summary = [head, ...lines];
    if (failure === undefined) return { text: summary.join("\n"), ran, failed: false };
    if (typeof failure === "string")
        return { text: [...summary, "", "Failed request:", failure].join("\n"), ran, failed: true };
    const before = [...summary, "", "Failed request:"].join("\n");
    const rendered = renderResult(failure.plan, failure.sent, tag, MAX_TEXT - before.length - 1);
    return {
        text: `${before}\n${rendered.text}`,
        ran,
        failed: true,
        ...(rendered.whole === undefined ? {} : { whole: rendered.whole }),
    };
}
