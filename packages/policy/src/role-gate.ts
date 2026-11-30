// "A role only narrows", enforced where the child's calls are decided. A gate can only make a decision stricter, so the
// rules and the floor still apply on top.
//
//   writes: false   every call classified as a write is refused. The one exception is a shell command, which counts as a
//                   write because a shell string can do anything: with a sandbox that locks the working folder and the
//                   home folder it may run. A command run outside the sandbox is a different action and is refused.
//   actions         a tool named there runs only the actions listed; any other action of it is refused
//   ask             a tool action named there asks, even if the rules allow it
//
// A policy that is there and cannot be read refuses every call.
import type { Gate, GateCall, GateVerdict, OperationKind } from "@clawdbuilder/jig-protocol";
import type { PolicyReading, RolePolicy } from "./role-policy.ts";

/** The gate's name. It is in the decision's event, and in the record as "held by gate role-policy". */
export const GATE_NAME = "role-policy";

type JudgedCall = Pick<GateCall, "tool" | "action" | "effect"> & { opKind?: OperationKind };

const label = (call: Pick<GateCall, "tool" | "action">): string =>
    call.action === undefined ? call.tool : `${call.tool} ${call.action}`;

const deny = (reason: string): GateVerdict => ({ decision: "deny", reason });

/** The actions a list names for a tool, once for each name the call goes by: a shell command is also `bash`. */
function listed(map: Readonly<Record<string, string[]>>, call: JudgedCall): string[][] {
    const names = new Set(call.opKind === "shell.exec" ? [call.tool, "bash"] : [call.tool]);
    return [...names].flatMap((name) => (Object.hasOwn(map, name) ? [map[name] as string[]] : []));
}

/**
 * What the role says about one call: a refusal, a question, or nothing. `sandboxActive` is whether a sandbox is on and
 * able to run commands in this child, which is what makes a shell command read-only.
 */
export function roleVerdict(policy: RolePolicy, call: JudgedCall, sandboxActive: boolean): GateVerdict | undefined {
    const who = `the role "${policy.role}"`;
    if (!policy.writes && call.effect === "write") {
        const shell = call.tool === "bash" || call.opKind === "shell.exec";
        if (!shell || call.action !== undefined) {
            return deny(`${who} may not write, and ${label(call)} writes; report what should change instead`);
        }
        if (!sandboxActive) {
            return deny(
                `${who} may not write, and its bash is read-only only inside jig-sandbox, which is not active in this agent`,
            );
        }
    }
    for (const allowed of listed(policy.actions, call)) {
        if (call.action !== undefined && allowed.includes(call.action)) continue;
        const only = allowed.length === 0 ? "no action of it" : `only ${call.tool} ${allowed.join(", ")}`;
        return deny(
            `${who} may run ${only}; ${call.action === undefined ? `${call.tool} with no action` : label(call)} is not one of them`,
        );
    }
    if (call.action !== undefined && listed(policy.ask, call).some((asks) => asks.includes(call.action as string))) {
        return { decision: "ask", reason: `${who} asks before ${label(call)}` };
    }
    return undefined;
}

/** The gate for a policy, or for a policy that cannot be read: that one refuses every call. */
export function roleGate(reading: PolicyReading, sandboxActive: () => boolean): Gate | undefined {
    if (reading.kind === "absent") return undefined;
    if (reading.kind === "unreadable") {
        return {
            name: GATE_NAME,
            plugin: "jig-agents",
            check: () =>
                deny(
                    `this agent's role policy cannot be read (${reading.problem}), so it may not do anything. The agent that started it must be started again`,
                ),
        };
    }
    return {
        name: GATE_NAME,
        plugin: "jig-agents",
        check: (call) => roleVerdict(reading.policy, call, sandboxActive()),
    };
}
