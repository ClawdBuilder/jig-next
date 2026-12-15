// The `workflow` tool: how the agent takes a ticket through its workflow. `list` and `status` read; every other action
// is a local write. Some always ask the person, inside the waiting call: a plan to approve, a change to review, a scenario
// to waive, a stage that lists `you-approve`, replacing a workflow, and tests that would run outside a sandbox. `classify`
// says so, and `execute` refuses what was not approved as it is now.
import { JIG_EVENTS } from "@clawdbuilder/jig-protocol";
import type { CallClass, EngineTool, JigApi, Preview, ToolResult } from "@clawdbuilder/jig-protocol";
import { planReview, planTestRun, testsMayRunOutside } from "./actions-checks.ts";
import { planScenario, planSubmit, planWaive } from "./actions-plan.ts";
import { list, status } from "./actions-read.ts";
import { planBind, planStart, planUnbind } from "./actions-start.ts";
import { advanceAsks, planAdvance, planBack } from "./actions-stages.ts";
import { settingsOf } from "./config.ts";
import type { Planned } from "./planned.ts";
import { checkApproved, plain } from "./planned.ts";
import { checkParams, DESCRIPTION, TOOL_NAME, workflowInput } from "./schema.ts";
import type { Action } from "./schema.ts";
import { ticketKey } from "./ticket.ts";
import { workOf } from "./work.ts";
import type { Work } from "./work.ts";

type Input = Readonly<Record<string, unknown>>;

/** Where each action acts and whether it writes, and which ones ask. Invalid input throws an `InputError`. */
function classify(input: Input, jig: JigApi, cwd: string | undefined): CallClass {
    const action = checkParams(input);
    const ticket = input.ticket === undefined ? undefined : ticketKey(input.ticket);
    const write: CallClass = { action, environment: "local", effect: "write" };
    switch (action) {
        case "list":
        case "status":
            return { action, environment: "local", effect: "read" };
        case "submit_plan":
        case "review":
            return { ...write, always: "ask", approval: "review" };
        case "unbind":
        case "waive":
            return { ...write, always: "ask" };
        case "start":
            return input.replace === true ? { ...write, always: "ask" } : write;
        case "test":
            return testsMayRunOutside({ jig, settings: settingsOf(jig) }) ? { ...write, atLeast: "ask" } : write;
        case "advance":
            return advanceAsks(workOf(jig, cwd ?? ""), ticket as string)
                ? { ...write, always: "ask", approval: "review" }
                : write;
        default:
            return write;
    }
}

/** What an action would do, worked out from the files and repositories as they are now. */
function plan(action: Action, input: Input, work: Work): Promise<Planned> {
    switch (action) {
        case "list":
            return Promise.resolve(plain("workflow list", () => list(work)));
        case "status":
            return Promise.resolve(plain("workflow status", () => status(work, input)));
        case "start":
            return planStart(work, input);
        case "bind":
            return planBind(work, input);
        case "unbind":
            return planUnbind(work, input);
        case "submit_plan":
            return planSubmit(work, input);
        case "test":
            return planTestRun(work, input);
        case "review":
            return planReview(work, input);
        case "scenario":
            return planScenario(work, input);
        case "waive":
            return planWaive(work, input);
        case "advance":
            return planAdvance(work, input);
        case "back":
            return planBack(work, input);
    }
}

/** `registered` gives the Jig API the connector was registered with: `classify` and `preview` get no API of their own. */
export function createWorkflowTool(registered: () => JigApi): EngineTool {
    return {
        tool: TOOL_NAME,
        plugin: "workflow",
        label: "Workflow",
        description: DESCRIPTION,
        promptSnippet:
            "Take a ticket through its workflow: status, start, bind, unbind, submit_plan, test, review, advance",
        input: workflowInput(),
        usesFolder: true,
        // Each action reads the state and writes it back, and a move depends on the evidence it just read.
        sequential: true,
        classify: (input, cwd) => classify(input, registered(), cwd),
        async preview(input, signal, cwd): Promise<Preview> {
            const action = checkParams(input);
            // Never a folder of the process's own: a preview of another repository would be approved for this one.
            if (cwd === undefined) throw new Error("workflow: the working folder of the call is not known");
            return (await plan(action, input, workOf(registered(), cwd, signal))).preview;
        },
        async execute(input, call): Promise<ToolResult> {
            const action = checkParams(input);
            if (input.ticket !== undefined) call.jig.setTicket(ticketKey(input.ticket));
            const planned = await plan(action, input, workOf(call.jig, call.cwd, call.signal, call.progress));
            checkApproved(call.seen, planned, `workflow ${action}`);
            const reply = await planned.run();
            if (reply.move !== undefined) call.jig.events?.emit(JIG_EVENTS.stageDone, reply.move);
            return {
                text: reply.text,
                ...(reply.data === undefined ? {} : { data: reply.data }),
                ...(reply.facts === undefined ? {} : { facts: reply.facts }),
            };
        },
    };
}
