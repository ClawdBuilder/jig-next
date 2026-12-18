// The actions about the plan: `submit_plan`, which records the person's approval of exactly the text they read;
// `scenario`, which records a result against the approved plan; and `waive`, a person's decision that a scenario need
// not run. None records a claim of the agent's without checking the plan as it is now.
import { InputError } from "@clawdbuilder/jig-runtime";
import { inspect } from "./repos.ts";
import { syncHolds } from "./holds.ts";
import { fingerprintOf, parsePlan } from "./plan.ts";
import type { Plan, Scenario } from "./plan.ts";
import type { Planned, Reply } from "./planned.ts";
import { plain } from "./planned.ts";
import { updateState } from "./store.ts";
import type { ScenarioRecord, WorkflowState } from "./store.ts";
import { readText, ticketKey } from "./ticket.ts";
import type { TicketFiles } from "./ticket.ts";
import { count, digest, quoted } from "./values.ts";
import { startedWorkflow } from "./work.ts";
import type { Work } from "./work.ts";

type Input = Readonly<Record<string, unknown>>;

/** Changes the state as it is on disk now under its lock, writes it and the holds, and says what it became. */
export async function changeState(
    work: Work,
    ticket: string,
    change: (state: WorkflowState) => void,
): Promise<WorkflowState> {
    const updated = updateState(work.places.stateDir, ticket, (current) => {
        change(current);
    });
    await syncHolds(work);
    return updated;
}

/** The plan as it is now, checked; an `InputError` that lists what is wrong when it cannot be submitted. */
function checkedPlan(files: TicketFiles): Plan & { text: string } {
    const text = readText(files.plan);
    if (text === undefined || text.trim() === "") {
        throw new InputError(`plan.md is missing or empty (${files.plan}): write it, then submit it`);
    }
    const plan = parsePlan(text);
    if (plan.problems.length > 0) {
        throw new InputError(
            `plan.md cannot be submitted yet:\n${plan.problems.map((problem) => `  ${problem}`).join("\n")}`,
        );
    }
    return { ...plan, text };
}

/** Warnings that do not stop a plan: a bound repository it does not name, and a name no bound repository has. */
async function repositoryWarnings(work: Work, plan: Plan, repos: readonly string[]): Promise<string[]> {
    const views = await Promise.all(repos.map((root) => inspect(work.jig, root, work.signal)));
    const named = (name: string) => plan.repositories.some((listed) => listed.toLowerCase() === name.toLowerCase());
    const warnings = views
        .filter((view) => !named(view.name) && (view.remoteName === undefined || !named(view.remoteName)))
        .map((view) => `the plan does not name ${view.remoteName ?? view.name}, which is bound to the ticket`);
    for (const listed of plan.repositories) {
        const known = views.some((view) =>
            [view.name, view.remoteName].some((n) => n?.toLowerCase() === listed.toLowerCase()),
        );
        if (views.length > 0 && !known)
            warnings.push(`the plan names ${listed}, and no bound repository has that name`);
    }
    return warnings;
}

export async function planSubmit(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const { state, files } = startedWorkflow(work, ticket);
    const plan = checkedPlan(files);
    const warnings = await repositoryWarnings(work, plan, state.repos);
    const fingerprint = plan.fingerprint;
    const header = [`Fingerprint: ${fingerprint.slice(0, 12)}`, ...warnings.map((warning) => `Noticed: ${warning}`)];
    return {
        preview: {
            summary:
                `Approve the plan for ${ticket}: ${count(plan.scenarios.length, "scenario")}, repositories ` +
                `${plan.repositories.join(", ")} (fingerprint ${fingerprint.slice(0, 12)})`,
            body: `${header.map((line) => `> ${line}`).join("\n")}\n\n${plan.text}`,
            format: "markdown",
            fingerprint,
            answers: { allow: "Approve this plan", decline: "Not yet" },
        },
        needsApproval: true,
        run: async (): Promise<Reply> => {
            const at = work.now().toISOString();
            await changeState(work, ticket, (current) => {
                current.planApproved = { fingerprint, at, scenarios: plan.scenarios.length };
            });
            return {
                text:
                    `The person approved the plan for ${ticket}: ${count(plan.scenarios.length, "scenario")}, fingerprint ` +
                    `${fingerprint.slice(0, 12)}. Any edit to plan.md needs approving again.`,
                data: { ticket, fingerprint, scenarios: plan.scenarios.length, warnings },
                facts: { scenarios: plan.scenarios.length },
            };
        },
    };
}

/** The approved plan's scenario a call names; an `InputError` when the plan is not approved as it is, or has no such one. */
function approvedScenario(
    files: TicketFiles,
    state: WorkflowState,
    number: unknown,
): { scenario: Scenario; all: Scenario[] } {
    const text = readText(files.plan) ?? "";
    if (state.planApproved === undefined || state.planApproved.fingerprint !== fingerprintOf(text)) {
        throw new InputError(
            "the plan is not approved as it stands: run workflow submit_plan first, so the scenarios are the ones the person read",
        );
    }
    if (typeof number !== "number" || !Number.isInteger(number) || number < 1) {
        throw new InputError(`number ${quoted(number)} is not a scenario number: 1, 2, 3...`);
    }
    const all = parsePlan(text).scenarios;
    const scenario = all.find((candidate) => candidate.number === number);
    if (scenario === undefined) throw new InputError(`the plan has no scenario ${number}; it has 1 to ${all.length}`);
    return { scenario, all };
}

function line(value: unknown, name: string, max: number): string {
    const text = typeof value === "string" ? value.trim() : "";
    if (text === "" || text.length > max) throw new InputError(`${name} must be text of 1 to ${max} characters`);
    return text;
}

export async function planScenario(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const { state, files } = startedWorkflow(work, ticket);
    const { scenario, all } = approvedScenario(files, state, input.number);
    const status = input.status;
    if (status !== "pass" && status !== "fail") throw new InputError('status must be "pass" or "fail"');
    if (status === "pass" && (typeof input.evidence !== "string" || input.evidence.trim() === "")) {
        throw new InputError("a pass needs evidence: say what you observed that shows the scenario works");
    }
    const evidence = input.evidence === undefined ? undefined : line(input.evidence, "evidence", 2000);
    return plain(`Record scenario ${scenario.number} of ${ticket} as ${status}`, async (): Promise<Reply> => {
        const views = await Promise.all(state.repos.map((root) => inspect(work.jig, root, work.signal)));
        const heads: Record<string, string> = {};
        for (const view of views) if (view.head !== undefined) heads[view.root] = view.head;
        const record: ScenarioRecord = {
            status,
            hash: scenario.hash,
            at: work.now().toISOString(),
            source: "agent",
            heads,
            ...(evidence === undefined ? {} : { evidence }),
        };
        const after = await changeState(work, ticket, (current) => {
            current.scenarios[String(scenario.number)] = record;
        });
        const done = all.filter((candidate) => {
            const recorded = after.scenarios[String(candidate.number)];
            return recorded?.hash === candidate.hash && recorded.status !== "fail";
        }).length;
        return {
            text: `Recorded scenario ${scenario.number} of ${ticket} as ${status}. ${done} of ${all.length} scenarios passed or waived.`,
            data: { ticket, number: scenario.number, status, done, total: all.length },
            facts: { number: scenario.number, status, done, total: all.length },
        };
    });
}

export async function planWaive(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const { state, files } = startedWorkflow(work, ticket);
    const { scenario } = approvedScenario(files, state, input.number);
    const reason = line(input.reason, "reason", 500);
    return {
        preview: {
            summary: `Waive scenario ${scenario.number} of ${ticket}: it need not run before the work moves on?`,
            body: `**Scenario ${scenario.number}:** ${scenario.text}\n\n**Reason:** ${reason}`,
            format: "markdown",
            fingerprint: digest("waive", ticket, scenario.number, scenario.hash, reason),
            answers: { allow: "Waive it", decline: "It must run" },
        },
        needsApproval: true,
        run: async (): Promise<Reply> => {
            await changeState(work, ticket, (current) => {
                current.scenarios[String(scenario.number)] = {
                    status: "waived",
                    hash: scenario.hash,
                    reason,
                    at: work.now().toISOString(),
                };
            });
            return {
                text: `The person waived scenario ${scenario.number} of ${ticket}: ${reason}`,
                data: { ticket, number: scenario.number, status: "waived" },
                facts: { number: scenario.number, status: "waived" },
            };
        },
    };
}
