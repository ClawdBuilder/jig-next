// Calls a running tool makes through `calls.run`, such as a workflow's `onStart` calls. Each one goes through the path an
// agent's call takes (`executeCall`), as a call of its own: a new id, the running call as its parent, and an origin that
// is set here from the running tool. Nothing the caller passes can name an origin, and the agent has no way to reach this:
// `calls.run` is on the API a tool is handed for its own call, and a tool's input is data.
import { randomUUID } from "node:crypto";
import type { CallOriginName, JigApi, NestedCallResult } from "@clawdbuilder/jig-protocol";
import type { ExecuteRequest, ExecuteResult } from "./runtime-types.ts";
import type { RuntimeState } from "./state.ts";
import { isObject, printable } from "./text.ts";

/**
 * The tools whose calls carry an origin of their own, by tool name (a name is one tool's in a runtime). A tool that is
 * not listed has no calls to make: `calls.run` rejects. A new origin is a line here and in the policy's list.
 */
const ORIGIN_OF_TOOL: Readonly<Record<string, CallOriginName>> = { workflow: "workflow" };

/** How many calls may be open above a nested one. Nothing needs more, and a chain that long is a loop. */
const MAX_ANCESTORS = 3;

/** The call that made another, and the origin the other one carries. */
export interface Link {
    parent: string;
    origin: CallOriginName;
}

/** What `executeCall` is: one call, for the runtime that made the API. */
export type RunLinked = (request: ExecuteRequest, link: Link) => Promise<ExecuteResult>;

/**
 * Why a call may not be made from a running one, or undefined when it may. A tool that is already open above it, or the
 * running tool itself, is never called again: a workflow cannot start a workflow, and two tools cannot hand a call back
 * and forth.
 */
export function nestingProblem(state: RuntimeState, link: Link, tool: string): string | undefined {
    let ancestors = 0;
    for (let id: string | undefined = link.parent; id !== undefined; id = state.calls.get(id)?.parent) {
        const open = state.calls.get(id);
        if (open === undefined) break;
        if (open.tool === tool) {
            return `${printable(tool)} is already running this call, and a call cannot start itself again`;
        }
        if (++ancestors > MAX_ANCESTORS) return "calls are nested too deeply";
    }
    return undefined;
}

function resultOf(result: ExecuteResult): NestedCallResult {
    return {
        text: result.text,
        ...(result.data === undefined ? {} : { data: result.data }),
        isError: result.isError,
        decision: result.decision,
        outcome: result.outcome,
        ...(result.errorKind === undefined ? {} : { errorKind: result.errorKind }),
    };
}

/** The API for one running call: the runtime's own, and `calls.run` acting for that call. */
export function withCalls(api: JigApi, state: RuntimeState, parent: string, run: RunLinked): JigApi {
    return {
        ...api,
        calls: {
            async run(request, signal) {
                const open = state.calls.get(parent);
                if (open === undefined) throw new Error("calls.run: the call it acts for has ended");
                const origin = Object.hasOwn(ORIGIN_OF_TOOL, open.tool) ? ORIGIN_OF_TOOL[open.tool] : undefined;
                if (origin === undefined) throw new Error(`calls.run: ${printable(open.tool)} has no calls to make`);
                if (!isObject(request)) throw new TypeError("calls.run: give { tool, input }");
                const result = await run(
                    {
                        callId: randomUUID(),
                        tool: request.tool,
                        input: request.input,
                        cwd: open.cwd,
                        ...(signal === undefined ? {} : { signal }),
                    },
                    { parent, origin },
                );
                return resultOf(result);
            },
        },
    };
}
