// The actions that begin work: `start`, which is the only place a ticket's state file is made (and, with `replace`,
// where an existing one is set aside after the person's yes), `bind`, which puts a repository in the work's scope, and
// `unbind`, which removes one after the person's yes so an agent cannot silently drop a held repository.
import { InputError } from "@clawdbuilder/jig-runtime";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { lastStageExitWarning } from "./definition.ts";
import type { Stage, Workflow } from "./definition.ts";
import { syncHolds } from "./holds.ts";
import { matching } from "./load.ts";
import type { Loaded } from "./load.ts";
import { runOnStart } from "./on-start-run.ts";
import type { Planned, Reply } from "./planned.ts";
import { plain } from "./planned.ts";
import { inspect, namedFolder, toplevel, worktreeFor } from "./repos.ts";
import type { RepoView } from "./repos.ts";
import { archiveState, newState, readState, updateState, whatIsKept, withStateLock, writeState } from "./store.ts";
import type { WorkflowState } from "./store.ts";
import { ensureTicketFolder, notesHash, ticketFiles, ticketKey } from "./ticket.ts";
import { digest, quoted, short } from "./values.ts";
import { startedWorkflow, suggestion } from "./work.ts";
import type { Work } from "./work.ts";

type Input = Readonly<Record<string, unknown>>;

/** Where a stage leads: its goal and what it needs. */
export function describeStage(workflow: Workflow, index: number): string[] {
    const stage = workflow.stages[index] as Stage;
    const last = index === workflow.stages.length - 1;
    return [
        `Stage ${index + 1} of ${workflow.stages.length}: ${stage.id}.`,
        ...(stage.goal === undefined ? [] : [`Goal: ${stage.goal}`]),
        ...(stage.models === undefined ? [] : [`Models for this stage: ${stage.models.join(", ")}`]),
        last
            ? (lastStageExitWarning(workflow.stages) ?? "This is the last stage: the work is done.")
            : stage.exit.length === 0
              ? "Nothing is needed to leave it."
              : `To leave it: ${stage.exit.join(", ")}.`,
    ];
}

/** Which workflow a start means: the one named, else the one whose pattern matches the ticket. */
function chooseWorkflow(loaded: Loaded, ticket: string, named: unknown): Workflow {
    if (named !== undefined) {
        const found = typeof named === "string" ? loaded.workflows.get(named) : undefined;
        if (found === undefined) {
            const known = [...loaded.workflows.keys()].sort().join(", ") || "none is defined";
            throw new InputError(`no workflow is called ${quoted(named)} (${known}); workflow list shows them`);
        }
        return found.workflow;
    }
    const names = matching(loaded, ticket);
    if (names.length === 1) return loaded.workflows.get(names[0] as string)?.workflow as Workflow;
    throw new InputError(
        names.length === 0
            ? `no workflow's match pattern fits ${ticket}: name one with workflow (${suggestion(loaded, ticket)})`
            : `${names.join(" and ")} all match ${ticket}: name one with workflow`,
    );
}

export async function planStart(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const workflow = chooseWorkflow(work.loaded, ticket, input.workflow);
    const read = readState(work.places.stateDir, ticket);
    const replace = input.replace === true;
    const now =
        read.kind === "state"
            ? `${read.state.workflow} at stage ${read.state.stage}`
            : "a state file that is not valid";
    if (read.kind !== "none" && !replace) {
        throw new InputError(
            `${ticket} already runs ${now}. workflow status with ticket ${ticket} shows it; ` +
                "workflow start with replace: true sets it aside, and the person is asked.",
        );
    }
    const kept = read.kind === "state" ? whatIsKept(read.state) : [read.kind === "invalid" ? read.problem : ""];
    const fingerprint = digest("start", ticket, workflow.name, read.kind, read.kind === "state" ? read.state : null);
    const body = [
        `**${ticket}** already runs ${now}. Starting **${workflow.name}** sets it aside:`,
        "",
        ...kept.map((item) => `- ${item}`),
        "",
        `It is kept in the ticket's \`workflow-history\` folder; the new workflow starts at ${workflow.stages[0]?.id}, with no repository bound.`,
    ].join("\n");
    return {
        preview:
            read.kind === "none"
                ? { summary: `Start ${workflow.name} on ${ticket}`, fingerprint }
                : {
                      summary: `Replace ${now} on ${ticket} with ${workflow.name}?`,
                      body,
                      format: "markdown",
                      fingerprint,
                      answers: { allow: "Replace it", decline: "Keep it" },
                  },
        needsApproval: read.kind !== "none",
        run: async () => {
            const at = work.now();
            const files = ticketFiles(work.settings.ticketsDir, ticket);
            const first = workflow.stages[0] as Stage;
            const { made, state, archived } = withStateLock(work.places.stateDir, ticket, () => {
                const current = readState(work.places.stateDir, ticket);
                const same =
                    read.kind === "none"
                        ? current.kind === "none"
                        : read.kind === "state"
                          ? current.kind === "state" &&
                            current.state.startedAt === read.state.startedAt &&
                            current.state.workflow === read.state.workflow
                          : current.kind === "invalid";
                if (!same) {
                    throw new Error(`the workflow state of ${ticket} changed while the call ran; call it again`);
                }
                const made = ensureTicketFolder(files, ticket);
                const state = newState({
                    ticket,
                    workflow: workflow.name,
                    stage: first.id,
                    notes: notesHash(files),
                    now: at,
                });
                const archived = read.kind === "none" ? undefined : archiveState(work.places.stateDir, ticket, at);
                writeState(work.places.stateDir, state);
                return { made, state, archived };
            });
            const holds = (await syncHolds(work)).filter((hold) => hold.ticket === ticket);
            // After the state is written: a call that does not run leaves the ticket where it started.
            const entered = await runOnStart(work, ticket, first, state.startedAt);
            const lines = [
                `Started ${workflow.name} on ${ticket}.`,
                ...describeStage(workflow, 0),
                ...(entered?.lines ?? []),
                `Ticket folder: ${files.dir}${made.length === 0 ? "" : ` (made ${made.join(" and ")})`}`,
                ...(archived === undefined ? [] : [`The earlier state is kept in ${archived}.`]),
                ...(workflow.holds.length === 0
                    ? []
                    : [
                          `Holds: ${workflow.holds.map((hold) => `${hold.calls.join(", ")} until ${hold.until}`).join("; ")}.`,
                      ]),
                "Bind the repositories the work changes with workflow bind; holds apply in bound repositories.",
            ];
            return {
                text: lines.join("\n"),
                data: {
                    ticket,
                    workflow: workflow.name,
                    stage: first.id,
                    ticketFolder: files.dir,
                    holds,
                    ...(entered === undefined ? {} : { onStart: entered.results }),
                },
                facts: { workflow: workflow.name, to: first.id, via: "start" },
                move: {
                    ticket,
                    workflow: workflow.name,
                    from: null,
                    to: first.id,
                    at: state.startedAt,
                    last: workflow.stages.length === 1,
                    via: "start",
                },
            };
        },
    };
}

export async function planBind(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const { workflow } = startedWorkflow(work, ticket);
    if (input.repo !== undefined && typeof input.repo !== "string") throw new InputError("repo must be text");
    const top = await toplevel(work.jig, namedFolder(input.repo, work.cwd, work.places.home), work.signal);
    const branch = workflow.branch.replaceAll("{ticket}", ticket);
    const worktree = input.worktree === true;
    const summary = worktree ? `Bind a worktree of ${top} on ${branch} to ${ticket}` : `Bind ${top} to ${ticket}`;
    return plain(summary, async (): Promise<Reply> => {
        const root = worktree ? await worktreeFor(work.jig, top, branch, ticket, work.signal) : top;
        let added = false;
        updateState(work.places.stateDir, ticket, (current) => {
            if (current.repos.includes(root)) return false;
            current.repos = [...current.repos, root];
            added = true;
        });
        await syncHolds(work);
        return {
            text:
                `${added ? "Bound" : "Already bound:"} ${root} to ${ticket}${worktree ? `, on the branch ${branch}` : ""}.\n` +
                "The workflow's holds, tests and reviews now apply there." +
                (worktree ? " Change the code in that folder." : ""),
            data: { ticket, root, added, ...(worktree ? { branch } : {}) },
            facts: { added, worktree },
        };
    });
}

function omitKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
    const out: Record<string, T> = {};
    for (const [entry, value] of Object.entries(record)) if (entry !== key) out[entry] = value;
    return out;
}

/** Resolves which bound repository `unbind` means. Matches exact paths (including deleted worktrees), realpaths /
 *  subfolders of existing repos, or an unambiguous folder basename. Never guesses when multiple basenames match. */
async function resolveBoundForUnbind(work: Work, state: WorkflowState, raw: unknown): Promise<string> {
    if (state.repos.length === 0) throw new InputError(`no repository is bound to ${state.ticket}`);
    if (raw === undefined) {
        try {
            const top = await toplevel(work.jig, work.cwd, work.signal);
            if (state.repos.includes(top)) return top;
        } catch {
            // Working folder is not inside a git repository.
        }
        throw new InputError(
            `the working folder is not in a repository bound to ${state.ticket}; pass repo (bound: ${state.repos.join(", ")})`,
        );
    }
    if (typeof raw !== "string" || raw.trim() === "") throw new InputError("repo must be text");
    const named = namedFolder(raw, work.cwd, work.places.home);
    for (const candidate of [raw, path.resolve(work.cwd, raw), named]) {
        if (state.repos.includes(candidate)) return candidate;
    }
    if (existsSync(named)) {
        try {
            const real = realpathSync(named);
            if (state.repos.includes(real)) return real;
        } catch {
            // Fall through to toplevel/basename lookup.
        }
        try {
            const top = await toplevel(work.jig, named, work.signal);
            if (state.repos.includes(top)) return top;
        } catch {
            // Not inside a git work tree; try basename match below.
        }
    }
    const byName = state.repos.filter((root) => path.basename(root) === raw);
    if (byName.length === 1) return byName[0] as string;
    if (byName.length > 1) {
        throw new InputError(
            `${quoted(raw)} matches more than one bound repository (${byName.join(", ")}); pass the full path`,
        );
    }
    throw new InputError(`${quoted(raw)} is not bound to ${state.ticket}; bound: ${state.repos.join(", ")}`);
}

function evidenceForRepo(state: WorkflowState, root: string): string[] {
    const items: string[] = [];
    const test = state.tests[root];
    if (test !== undefined) items.push(`test result at \`${short(test.head)}\` (${test.passed ? "passed" : "failed"})`);
    const review = state.reviews[root];
    if (review !== undefined) items.push(`review approval at \`${short(review.head)}\``);
    const pr = state.pullRequests[root];
    if (pr !== undefined) {
        items.push(`pull request reading (${pr.pr === undefined ? pr.branch : `#${pr.pr.number}`})`);
    }
    return items;
}

export async function planUnbind(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const { state } = startedWorkflow(work, ticket);
    const target = await resolveBoundForUnbind(work, state, input.repo);
    const view: RepoView = existsSync(target)
        ? await inspect(work.jig, target, work.signal)
        : { root: target, name: path.basename(target), problem: "folder no longer exists" };
    const evidence = evidenceForRepo(state, target);
    const remaining = state.repos.filter((root) => root !== target);
    const stateLine =
        view.problem !== undefined
            ? `Repository state: ${view.problem}.`
            : `Branch \`${view.branch ?? "(detached)"}\` at \`${short(view.head)}\` — ${
                  view.clean === false ? "**working tree has uncommitted changes**" : "working tree is clean"
              }.`;
    const body = [
        `Unbind **${view.name}** (\`${target}\`) from **${ticket}** (${state.workflow}, stage ${state.stage}).`,
        "",
        stateLine,
        ...(evidence.length === 0
            ? ["No tests, reviews or pull requests were recorded for this repository."]
            : ["Recorded evidence that will be removed:", ...evidence.map((item) => `- ${item}`)]),
        "",
        remaining.length === 0
            ? `No repositories will remain bound to ${ticket}.`
            : `Remaining bound repositories: ${remaining.join(", ")}.`,
        "Workflow holds will no longer apply in this repository.",
    ].join("\n");
    const fingerprint = digest(
        "unbind",
        ticket,
        target,
        view.branch ?? null,
        view.head ?? null,
        view.clean ?? null,
        view.problem ?? null,
        state.repos,
        state.tests[target] ?? null,
        state.reviews[target] ?? null,
        state.pullRequests[target] ?? null,
    );
    return {
        preview: {
            summary: `Unbind ${view.name} (${target}) from ${ticket}?`,
            body,
            format: "markdown",
            fingerprint,
            answers: { allow: "Unbind it", decline: "Keep bound" },
        },
        needsApproval: true,
        run: async (): Promise<Reply> => {
            let nextRepos: string[] = [];
            updateState(work.places.stateDir, ticket, (latest) => {
                nextRepos = latest.repos.filter((root) => root !== target);
                latest.repos = nextRepos;
                latest.tests = omitKey(latest.tests, target);
                latest.reviews = omitKey(latest.reviews, target);
                latest.pullRequests = omitKey(latest.pullRequests, target);
            });
            await syncHolds(work);
            const left =
                nextRepos.length === 0
                    ? `No repositories remain bound to ${ticket}.`
                    : `Remaining bound repositories: ${nextRepos.join(", ")}.`;
            return {
                text: `Unbound ${target} from ${ticket}. Workflow holds no longer apply there.\n${left}`,
                data: { ticket, root: target, remaining: nextRepos },
                facts: { remaining: nextRepos.length },
            };
        },
    };
}
