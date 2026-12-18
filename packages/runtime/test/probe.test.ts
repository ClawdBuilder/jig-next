// A person's test of a saved connection: judged as a read in the connection's environment with the origin "person" and no
// screen, run with a time limit, cleaned like any result, and recorded as one line that holds no output.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ConnectorModule, ConnectorProbe, ConnectorProbeResult } from "@clawdbuilder/jig-protocol";
import type { ConnectorProbeOutcome, Runtime } from "@clawdbuilder/jig-runtime";
import { answering, EMAIL, ordersConnector, TOKEN, world } from "./support.ts";

interface Seen {
    runs: Array<{ environment?: string; cluster?: string }>;
    aborted: number;
}

/** The orders connector, with a probe that reads in the environment the target names (default staging). */
function testable(
    run: (signal: AbortSignal, seen: Seen, api: Parameters<ConnectorProbe["run"]>[1]) => Promise<ConnectorProbeResult>,
    seen: Seen = { runs: [], aborted: 0 },
): ConnectorModule {
    const probe: ConnectorProbe = {
        tool: "orders",
        environment(target) {
            const name = target.environment ?? "staging";
            if (name === "nowhere") throw new Error("There is no environment called nowhere in orders.");
            return name;
        },
        async run(target, api, signal) {
            seen.runs.push({ ...target });
            signal.addEventListener("abort", () => seen.aborted++, { once: true });
            return run(signal, seen, api);
        },
    };
    return { ...ordersConnector(), probe };
}

const personal = (...rules: unknown[]) => ({ extends: "./company.json", orders: { limit: 10 }, rules });
const lines = (made: ReturnType<typeof world>) => made.records().filter((line) => line.kind === "call");
const fine = async (): Promise<ConnectorProbeResult> => ({ ok: true, summary: "Reached orders." });

describe("a connection test", () => {
    test("runs the probe as a read by a person, and tells what it found", async () => {
        const made = world();
        const seen: Seen = { runs: [], aborted: 0 };
        const runtime = made.runtime({ connectors: [testable(fine, seen)] });
        const outcome = await runtime.probe("orders", { environment: "staging", cluster: "a" });
        assert.equal(outcome.ok, true);
        assert.equal(outcome.summary, "Reached orders.");
        assert.equal(outcome.environment, "staging");
        assert.equal(typeof outcome.ms, "number");
        assert.deepEqual(seen.runs, [{ environment: "staging", cluster: "a" }]);
    });

    test("writes one record line: the tool, the action probe, the person, the decision, the outcome and the time", async () => {
        const made = world();
        const runtime = made.runtime({ connectors: [testable(fine)] });
        await runtime.probe("orders", { environment: "live-eu" });
        const written = made.records();
        assert.equal(written.length, 1, JSON.stringify(written));
        const [line] = written;
        assert.equal(line?.kind, "call");
        assert.equal(line?.tool, "orders");
        assert.equal(line?.action, "probe");
        assert.equal(line?.origin, "person");
        assert.equal(line?.effect, "read");
        assert.equal(line?.environment, "live-eu");
        assert.equal(line?.environmentKind, "production");
        assert.equal(line?.decision, "allow");
        assert.equal(line?.outcome, "ok");
        assert.equal(typeof line?.durationMs, "number");
        assert.equal(line?.error, undefined);
        assert.ok(!JSON.stringify(line).includes("Reached orders"), "the record keeps no output");
    });

    test("is a read of the environment it names: a rule for that environment decides", async () => {
        const rule = { tool: "orders", action: "probe", environment: "staging", decision: "deny" };
        const made = world(personal(rule));
        const seen: Seen = { runs: [], aborted: 0 };
        const runtime = made.runtime({ connectors: [testable(fine, seen)] });
        const refused = await runtime.probe("orders", { environment: "staging" });
        assert.equal(refused.ok, false);
        assert.match(refused.summary, /^Jig's rules do not allow this test: /);
        assert.equal(refused.environment, "staging");
        assert.deepEqual(seen.runs, [], "a refused test never runs");
        const [line] = lines(made);
        assert.deepEqual(
            [line?.decision, line?.outcome, line?.errorKind, line?.origin],
            ["deny", "blocked", "denied", "person"],
        );

        const other = await runtime.probe("orders", { environment: "live-eu" });
        assert.equal(other.ok, true, "the rule names staging only");
    });

    test("is refused, not asked, when the rules would ask: there is no screen", async () => {
        const rule = { tool: "orders", action: "probe", environment: "staging", decision: "ask" };
        const made = world(personal(rule));
        const person = answering("allow");
        const seen: Seen = { runs: [], aborted: 0 };
        const runtime = made.runtime({ connectors: [testable(fine, seen)], askApproval: person.askApproval });
        const outcome = await runtime.probe("orders", { environment: "staging" });
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /do not allow this test/);
        assert.match(outcome.summary, /no screen/);
        assert.equal(person.asked.length, 0, "nobody is asked");
        assert.deepEqual(seen.runs, []);
        assert.equal(lines(made)[0]?.errorKind, "no-screen");
    });

    test("is judged with the origin person: a rule for the agent does not apply, a rule for a person does", async () => {
        const forAgent = { tool: "orders", action: "probe", origin: "agent", decision: "deny" };
        const made = world(personal(forAgent));
        assert.deepEqual(made.runtime().config.problems, []);
        const runtime = made.runtime({ connectors: [testable(fine)] });
        assert.equal((await runtime.probe("orders", {})).ok, true);

        const forPerson = { tool: "orders", action: "probe", origin: "person", decision: "deny" };
        const stopped = world(personal(forPerson)).runtime({ connectors: [testable(fine)] });
        assert.equal(stopped.config.problems.length, 0);
        assert.equal((await stopped.probe("orders", {})).ok, false);
    });

    test("holds the floor: a gate that says no stops it", async () => {
        const gated: ConnectorModule = {
            name: "gated",
            version: "1.0.0",
            tools: [],
            register: (api) =>
                api.gates.register({
                    name: "freeze",
                    plugin: "gated",
                    check: () => ({ decision: "deny", reason: "frozen" }),
                }),
        };
        const made = world();
        const seen: Seen = { runs: [], aborted: 0 };
        const runtime = made.runtime({ connectors: [gated, testable(fine, seen)] });
        const outcome = await runtime.probe("orders", {});
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /frozen/);
        assert.deepEqual(seen.runs, []);
        assert.equal(lines(made)[0]?.decisionSource, "gate");
    });

    test("cannot be run for a connector that is unknown or has no probe", async () => {
        const runtime = world().runtime();
        for (const name of ["orders", "nothing", "", undefined, 7]) {
            const outcome = await runtime.probe(name as string, {});
            assert.equal(outcome.ok, false);
            assert.equal(outcome.summary, "This connection cannot be tested.");
        }
    });

    test("says what the connector says when the target names nothing configured, and runs nothing", async () => {
        const made = world();
        const seen: Seen = { runs: [], aborted: 0 };
        const runtime = made.runtime({ connectors: [testable(fine, seen)] });
        const outcome = await runtime.probe("orders", { environment: "nowhere" });
        assert.equal(outcome.ok, false);
        assert.equal(outcome.summary, "There is no environment called nowhere in orders.");
        assert.deepEqual(seen.runs, []);
    });

    test("turns a failure into words: a probe that throws, or answers with nonsense, still gives an outcome", async () => {
        const made = world();
        const throwing = made.runtime({
            connectors: [
                testable(async () => {
                    throw new Error("connect ECONNREFUSED 10.0.0.1:443");
                }),
            ],
        });
        const failed = await throwing.probe("orders", {});
        assert.deepEqual([failed.ok, failed.summary], [false, "connect ECONNREFUSED 10.0.0.1:443"]);
        const [line] = lines(made);
        assert.deepEqual([line?.decision, line?.outcome, line?.errorKind], ["allow", "error", "tool"]);

        const nonsense = world().runtime({ connectors: [testable((async () => ({ fine: true })) as never)] });
        const said = await nonsense.probe("orders", {});
        assert.equal(said.ok, false);
        assert.match(said.summary, /no answer that can be shown/);
    });

    test("gives up after its time limit, also on a probe that ignores its signal", async () => {
        const made = world();
        const seen: Seen = { runs: [], aborted: 0 };
        const runtime = made.runtime({
            probeTimeoutMs: 40,
            connectors: [testable(() => new Promise<ConnectorProbeResult>(() => undefined), seen)],
        });
        const started = Date.now();
        const outcome = await runtime.probe("orders", {});
        assert.ok(Date.now() - started < 2000);
        assert.deepEqual(
            [outcome.ok, outcome.summary],
            [false, "No answer within 1 second. Check that the connection is reachable, then retry."],
        );
        assert.equal(seen.aborted, 1, "the probe was told to stop");
        assert.equal(lines(made)[0]?.outcome, "error");
    });

    test("is cleaned like a result: secrets are redacted, a masked environment is masked, and both are cut", async () => {
        const reads = (summary: string, detail: string) =>
            testable(async (_signal, _seen, api) => {
                const token = await api.secrets.resolve("env:ORDERS_TOKEN", new AbortController().signal);
                return { ok: true, summary: summary.replace("TOKEN", token), detail: detail.replace("TOKEN", token) };
            });
        const made = world();
        const runtime = made.runtime({
            connectors: [reads(`Signed in as ${EMAIL} with TOKEN`, `Token TOKEN and ${EMAIL}`)],
        });

        const open = await runtime.probe("orders", { environment: "staging" });
        assert.ok(open.summary.includes(EMAIL), "staging does not mask");
        assert.ok(!JSON.stringify(open).includes(TOKEN), JSON.stringify(open));

        const masked = await runtime.probe("orders", { environment: "live-eu" });
        const everything = JSON.stringify(masked);
        assert.ok(!everything.includes(TOKEN) && !everything.includes(EMAIL), everything);
        assert.match(masked.summary, /email#/);

        const long = world().runtime({ connectors: [reads("x".repeat(2000), "y".repeat(2000))] });
        const cut = await long.probe("orders", {});
        assert.equal(cut.summary.length, 500);
        assert.equal(cut.detail?.length, 500);
        assert.ok(cut.summary.endsWith("…"));
        const raw = JSON.stringify(made.records());
        assert.ok(!raw.includes(TOKEN) && !raw.includes(EMAIL), raw);
    });

    test("leaves out a detail that is empty, and keeps one that is not", async () => {
        const runtime = world().runtime({
            connectors: [testable(async () => ({ ok: false, summary: "No.", detail: "Because of the weather." }))],
        });
        const outcome: ConnectorProbeOutcome = await runtime.probe("orders", {});
        assert.deepEqual([outcome.ok, outcome.detail], [false, "Because of the weather."]);
        const empty = await world()
            .runtime({ connectors: [testable(async () => ({ ok: true, summary: "Yes.", detail: "" }))] })
            .probe("orders", {});
        assert.ok(!("detail" in empty));
    });

    test("a failed connection test leaves another provider testable", async () => {
        const named = (name: string, run: () => Promise<ConnectorProbeResult>): ConnectorModule => ({
            name,
            version: "1.0.0",
            tools: [],
            probe: {
                tool: name,
                environment: () => "staging",
                run: async () => run(),
            },
        });
        const made = world();
        const runtime = made.runtime({
            connectors: [
                named("broken", async () => ({ ok: false, summary: "The provider did not answer." })),
                named("working", fine),
            ],
        });
        const broken = await runtime.probe("broken", {});
        assert.equal(broken.ok, false);
        const working = await runtime.probe("working", {});
        assert.equal(working.ok, true);
        assert.equal(working.summary, "Reached orders.");
        assert.equal(lines(made).length, 2);
    });

    test("only reads what a target holds that is a short string, and never rejects", async () => {
        const seen: Seen = { runs: [], aborted: 0 };
        const runtime: Runtime = world().runtime({ connectors: [testable(fine, seen)] });
        await runtime.probe("orders", { environment: 7, cluster: "x".repeat(300), extra: "no" } as never);
        await runtime.probe("orders", null as never);
        assert.deepEqual(seen.runs, [{}, {}]);
    });
});
