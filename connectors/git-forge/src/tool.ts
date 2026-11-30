// What `pr` and `release` have in common. A tool is its schema, its table of actions, how an action is classified, and
// `plan`: the one function that checks a call and works out what it would do. From those this file builds an
// `EngineTool`: `preview` is the plan's preview, and `execute` plans again, compares with what was approved, and runs.
import type { CallClass, EngineTool, JigApi, JsonSchema, Preview } from "@clawdbuilder/jig-protocol";
import { callOf, checkUnchanged } from "./call.ts";
import type { Call, Planned } from "./call.ts";
import { checkParams } from "./kit.ts";
import type { ActionTable } from "./kit.ts";

type Input = Readonly<Record<string, unknown>>;

export interface ToolSpec {
    name: string;
    label: string;
    description: string;
    input: JsonSchema;
    table: ActionTable;
    /** Where an action acts and whether it reads or writes. */
    classify(input: Input): CallClass | undefined;
    /** Checks a call and works out what it would do. Reads state, changes nothing. */
    plan(params: Input, call: Call): Promise<Planned>;
}

/** `registered` gives the Jig API the connector was registered with: a preview gets no API of its own. */
export function buildTool(spec: ToolSpec, registered: () => JigApi): EngineTool {
    return {
        tool: spec.name,
        plugin: "git-forge",
        label: spec.label,
        description: spec.description,
        input: spec.input,
        usesFolder: true,
        // One at a time and in order: a tag must be pushed before the release that names it is made.
        sequential: true,
        classify: spec.classify,
        async preview(input: Input, signal: AbortSignal, cwd?: string): Promise<Preview> {
            checkParams(spec.name, spec.table, input);
            // Never a folder of the process's own: a preview of another repository would be approved for this one.
            if (cwd === undefined) throw new Error(`${spec.name}: the working folder of the call is not known`);
            return (await spec.plan(input, callOf(cwd, registered(), signal))).preview;
        },
        async execute(input, context) {
            const action = checkParams(spec.name, spec.table, input);
            const planned = await spec.plan(input, callOf(context.cwd, context.jig, context.signal));
            checkUnchanged(context.seen, planned, `${spec.name} ${action}`);
            return planned.run();
        },
    };
}

/** A class for a read or a write at one place. */
export function at(
    action: string,
    environment: "local" | "external",
    effect: "read" | "write",
    more: Partial<CallClass> = {},
): CallClass {
    return { action, environment, effect, ...more };
}
