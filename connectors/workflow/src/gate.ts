// The gate this connector registers: every call the runtime judges is matched against the holds in force, with the same
// matching the policy engine uses (`checkWorkflowHolds`), so a gateway tool such as `pr` or `release` is held exactly as
// a Claude Code hook holds the shell's `git push`. It reads one small file and never waits on git or the network. The
// `workflow` tool is never held: it is how the holds are met.
import { checkWorkflowHolds } from "@clawdbuilder/jig-policy";
import type { Gate, GateCall, GateVerdict, JigApi, Operation } from "@clawdbuilder/jig-protocol";
import { placesOf } from "./config.ts";
import { TOOL_NAME } from "./schema.ts";

export const GATE_NAME = "workflow";

/** The tools an agent runs shell commands with, by the names gates see. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(["bash", "Bash", "Monitor"]);

/** The operations a gated call is: the files it writes, the command it runs, or the tool call itself. */
function operationsOf(call: GateCall): Operation[] {
    const cwd = call.cwd;
    if (call.paths.length > 0) {
        return call.paths.map((target) => ({ kind: "file.write", rawTool: call.tool, path: target, cwd }));
    }
    const command = call.input.command;
    if (SHELL_TOOLS.has(call.tool) && typeof command === "string") {
        return [{ kind: "shell.exec", rawTool: call.tool, command, cwd }];
    }
    return [{ kind: "tool.call", rawTool: call.tool, input: call.input, cwd }];
}

export function workflowGate(registered: () => JigApi): Gate {
    return {
        name: GATE_NAME,
        plugin: "workflow",
        check(call): GateVerdict | undefined {
            if (call.tool === TOOL_NAME) return undefined;
            const { stateDir, home } = placesOf(registered());
            const context = {
                stateDir,
                cwd: call.cwd,
                home,
                effect: call.effect,
                ...(call.action === undefined ? {} : { action: call.action }),
            };
            for (const operation of operationsOf(call)) {
                const verdict = checkWorkflowHolds(operation, context);
                if (verdict !== undefined) return verdict;
            }
            return undefined;
        },
    };
}
