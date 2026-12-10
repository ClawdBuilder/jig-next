// The actions that begin work: `start`, which is the only place a ticket's state file is made (and, with `replace`,
// where an existing one is set aside after the person's yes), and `bind`, which puts a repository in the work's scope.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Stage, Workflow } from "./definition.ts";
import { syncHolds } from "./holds.ts";
import { matching } from "./load.ts";
import type { Loaded } from "./load.ts";
import { runOnStart } from "./on-start-run.ts";
import type { Planned, Reply } from "./planned.ts";
import { plain } from "./planned.ts";
import { namedFolder, toplevel, worktreeFor } from "./repos.ts";
import { archiveState, newState, readState, writeState, whatIsKept } from "./store.ts";
import { ensureTicketFolder, notesHash, ticketFiles, ticketKey } from "./ticket.ts";
import { digest, quoted } from "./values.ts";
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
        last
            ? "This is the last stage: the work is done."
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
            const archived = read.kind === "none" ? undefined : archiveState(work.places.stateDir, ticket, at);
            const files = ticketFiles(work.settings.ticketsDir, ticket);
            const made = ensureTicketFolder(files, ticket);
            const first = workflow.stages[0] as Stage;
            const state = newState({
                ticket,
                workflow: workflow.name,
                stage: first.id,
                notes: notesHash(files),
                now: at,
            });
            writeState(work.places.stateDir, state);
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
    const { state, workflow } = startedWorkflow(work, ticket);
    if (input.repo !== undefined && typeof input.repo !== "string") throw new InputError("repo must be text");
    const top = await toplevel(work.jig, namedFolder(input.repo, work.cwd, work.places.home), work.signal);
    const branch = workflow.branch.replaceAll("{ticket}", ticket);
    const worktree = input.worktree === true;
    const summary = worktree ? `Bind a worktree of ${top} on ${branch} to ${ticket}` : `Bind ${top} to ${ticket}`;
    return plain(summary, async (): Promise<Reply> => {
        const root = worktree ? await worktreeFor(work.jig, top, branch, ticket, work.signal) : top;
        const current = readState(work.places.stateDir, ticket);
        const repos = current.kind === "state" ? current.state.repos : state.repos;
        const added = !repos.includes(root);
        if (added)
            writeState(work.places.stateDir, {
                ...(current.kind === "state" ? current.state : state),
                repos: [...repos, root],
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
