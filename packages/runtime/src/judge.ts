// Whether a call may run: the policy engine's judgement, then the gates, which can only make it stricter.
import { evaluateOperation } from "@clawdbuilder/jig-policy";
import type { PolicyEvaluation } from "@clawdbuilder/jig-policy";
import type {
    CallOriginName,
    Decision,
    DecisionSource,
    ErrorKind,
    Operation,
    ToolDeclaration,
} from "@clawdbuilder/jig-protocol";
import { frozenCall } from "./gates.ts";
import type { GateOutcome } from "./gates.ts";
import { sandboxActive } from "./state.ts";
import type { RuntimeState } from "./state.ts";

export interface Judgement {
    evaluation: PolicyEvaluation;
    decision: Decision;
    source: DecisionSource;
    /** Why, when the call is refused. */
    reason: string | undefined;
    /** The kind of refusal, when the decision is deny. */
    refusal: ErrorKind | undefined;
    /** What a gate said, when one did. */
    gate: GateOutcome | undefined;
}

const NO_SCREEN = "this call needs approval and there is no screen to ask on";

export async function judge(
    state: RuntimeState,
    operation: Operation & { kind: "tool.call" },
    cwd: string,
    callId: string,
    hasUI: boolean,
    origin: CallOriginName,
    /** What classifies the call. A host's own call (a connection test) brings a declaration that names its effect. */
    declarations: ReadonlyMap<string, ToolDeclaration> = state.declarations,
): Promise<Judgement> {
    const config = state.config();
    const evaluation = evaluateOperation(operation, {
        config,
        cwd: state.cwd,
        home: state.home,
        env: state.env,
        configDir: state.configDir,
        stateDir: state.stateDir,
        declarations,
        sessionAllows: state.sessionAllows,
        hasUI,
        origin,
        sandboxActive: sandboxActive(state.sandbox),
        ...(state.agentName === undefined ? {} : { agentName: state.agentName }),
    });
    const { classification, finalDecision, finalSource, finalReason } = evaluation;
    if (finalDecision === "deny") {
        const noScreen = !hasUI && finalReason?.includes(NO_SCREEN) === true;
        return {
            evaluation,
            decision: "deny",
            source: finalSource,
            reason: finalReason ?? "denied",
            refusal: noScreen ? "no-screen" : "denied",
            gate: undefined,
        };
    }
    const gate = await state.gates.check(
        frozenCall({
            toolCallId: callId,
            tool: operation.rawTool,
            ...(classification.action === undefined ? {} : { action: classification.action }),
            environment: classification.environment,
            environmentKind: config.environments.kindOf(classification.environment),
            effect: classification.effect,
            decision: finalDecision,
            input: operation.input,
            cwd,
            paths: [],
        }),
    );
    const base = { evaluation, gate };
    if (gate === undefined) {
        return { ...base, decision: finalDecision, source: finalSource, reason: finalReason, refusal: undefined };
    }
    if (gate.decision === "deny") {
        const refusal = gate.failed ? "internal" : "denied";
        return { ...base, decision: "deny", source: "gate", reason: gate.reason, refusal };
    }
    if (!hasUI) {
        return { ...base, decision: "deny", source: "floor", reason: NO_SCREEN, refusal: "no-screen" };
    }
    const source = finalDecision === "ask" ? finalSource : "gate";
    return { ...base, decision: "ask", source, reason: finalReason, refusal: undefined };
}
