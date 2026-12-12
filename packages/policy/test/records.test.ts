// What a record line takes from the environment: a run id and a ticket from the daemon, a parent session, a role and a
// condition from a parent agent. Each is kept only when it has its shape, so a line never carries an odd value.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { callRecord, decisionRecord, runIdOf, ticketOf, turnRecord } from "@clawdbuilder/jig-policy";

const NOW = new Date("2026-05-06T07:08:09.000Z");
const RUN = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";

const decision = (env: NodeJS.ProcessEnv, ticket?: string) =>
    decisionRecord(
        { session: "s", tool: "Bash", decision: "deny", ...(ticket === undefined ? {} : { ticket }) },
        NOW,
        env,
    );

describe("the run and the ticket a line belongs to", () => {
    test("come from JIG_RUN_ID and JIG_TICKET, the ticket canonical", () => {
        const line = decision({ JIG_RUN_ID: RUN, JIG_TICKET: "abc-12" });
        assert.equal(line.runId, RUN);
        assert.equal(line.ticket, "ABC-12");
        const call = callRecord({ session: "s", tool: "t", outcome: "ok", toolCallId: "c" }, NOW, { JIG_RUN_ID: RUN });
        assert.equal(call.runId, RUN);
        const turn = turnRecord(
            { session: "s", model: "m", input: 1, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0 },
            NOW,
            { JIG_TICKET: "orders-api-7" },
        );
        assert.equal(turn.ticket, "orders-api-7");
        assert.equal(turn.runId, undefined);
    });

    test("are left out when absent, blank or malformed", () => {
        for (const env of [
            {},
            { JIG_RUN_ID: "", JIG_TICKET: "" },
            { JIG_RUN_ID: "not-a-uuid", JIG_TICKET: "../etc" },
            { JIG_RUN_ID: RUN.toUpperCase(), JIG_TICKET: "a b" },
            { JIG_RUN_ID: `${RUN}\n`, JIG_TICKET: "x".repeat(200) },
        ]) {
            const line = decision(env);
            assert.equal("runId" in line, false, JSON.stringify(env));
            assert.equal("ticket" in line, false, JSON.stringify(env));
        }
        assert.equal(runIdOf({ JIG_RUN_ID: "nope" }), undefined);
        assert.equal(ticketOf({ JIG_TICKET: "a..b" }), undefined);
    });

    test("a ticket the caller names wins over the environment's", () => {
        assert.equal(decision({ JIG_TICKET: "ABC-1" }, "XYZ-9").ticket, "XYZ-9");
    });
});

describe("the parent session and the role", () => {
    test("are kept when they have their shape", () => {
        const line = decision({ JIG_PARENT_SESSION: "pi-session_1.2:3", JIG_AGENT_ROLE: "scout" });
        assert.equal(line.parentSession, "pi-session_1.2:3");
        assert.equal(line.agentRole, "scout");
    });

    test("are dropped, and the role is main, when they do not", () => {
        for (const env of [
            { JIG_PARENT_SESSION: "", JIG_AGENT_ROLE: "" },
            { JIG_PARENT_SESSION: "a b", JIG_AGENT_ROLE: "role with spaces" },
            { JIG_PARENT_SESSION: "x".repeat(129), JIG_AGENT_ROLE: "r".repeat(41) },
            { JIG_PARENT_SESSION: "s\x1b[31m", JIG_AGENT_ROLE: "scout\n" },
        ]) {
            const line = decision(env);
            assert.equal("parentSession" in line, false, JSON.stringify(env));
            assert.equal(line.agentRole, "main", JSON.stringify(env));
        }
    });
});
