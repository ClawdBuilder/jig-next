// `jig-gateway --probe` is how the workbench tests a saved connection: one JSON request on standard input, one JSON line on
// standard output, status 0 whatever the answer. It runs as a program of its own here, with a made-up connector that has a
// probe, so what is checked is what the CLI will meet: the line, the exit and the record.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { MAX_PROBE_REQUEST_BYTES, PROBE_AGENT, runProbeMain } from "@clawdbuilder/jig-gateway";

const INDEX = path.resolve(import.meta.dirname, "../src/index.ts");
const folder = mkdtempSync(path.join(tmpdir(), "jig-gateway-probe-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const configDir = path.join(folder, "config");
mkdirSync(configDir);
writeFileSync(
    path.join(configDir, "jig.json"),
    JSON.stringify({ environments: { staging: { kind: "test" } }, secrets: { backends: ["env"] } }),
);
/** A made-up token, built from parts so that no secret-shaped text is in the source. */
const TOKEN = ["orders", "token", "9f8e7d6c"].join("-");

/** A connector whose probe says what it was asked, and whose `broken` target reads a secret and throws it in a message. */
const PROGRAM = `
import { runProbeMain } from ${JSON.stringify(INDEX)};
const orders = {
    name: "orders",
    version: "1.0.0",
    tools: [],
    probe: {
        tool: "orders",
        environment: (target) => target.environment ?? "staging",
        run: async (target, api, signal) => {
            if (target.cluster === "broken") {
                throw new Error("could not sign in with " + (await api.secrets.resolve("env:ORDERS_TOKEN", signal)));
            }
            if (target.cluster === "transport") {
                const reply = await api.http.request({ system: "orders", method: "GET", url: "https://orders.example.com/", transport: "corp" }, signal);
                return { ok: true, summary: "HTTP " + reply.status };
            }
            if (target.cluster === "section") {
                const section = api.config.section("orders");
                return { ok: section !== undefined, summary: "limit " + (section && section.limit), detail: api.config.problems("orders").join("; ") };
            }
            return { ok: true, summary: "Reached orders in " + (target.environment ?? "staging") + ".", detail: target.cluster };
        },
    },
};
orders.sections = [{ name: "orders", validate: (raw) => typeof raw?.limit === "number" ? [] : ["orders.limit: must be a number"] }];
const failing = { name: "failing", version: "1.0.0", tools: [], register() { throw new Error("no"); } };
await runProbeMain(process.argv.slice(1), { connectors: [failing, orders] });
`;

function run(input: string, args: string[] = ["--probe", "--config-dir", configDir]) {
    const state = path.join(folder, "state");
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", PROGRAM, "--", ...args], {
        cwd: folder,
        env: { HOME: folder, PATH: process.env.PATH, JIG_STATE_DIR: state, ORDERS_TOKEN: TOKEN },
        input,
        encoding: "utf8",
        timeout: 30_000,
    });
    return { result, state };
}

/** The one line the program printed, as an object. */
function lineOf(result: ReturnType<typeof run>["result"]): Record<string, unknown> {
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.split("\n").filter((line) => line !== "");
    assert.equal(lines.length, 1, result.stdout);
    return JSON.parse(lines[0] as string) as Record<string, unknown>;
}

const records = (state: string): Array<Record<string, unknown>> => {
    try {
        const records = path.join(state, "records");
        return readdirSync(records).flatMap((name) =>
            readFileSync(path.join(records, name), "utf8")
                .split("\n")
                .filter(Boolean)
                .map((line) => JSON.parse(line) as Record<string, unknown>),
        );
    } catch {
        return [];
    }
};

describe("jig-gateway --probe", () => {
    test("tests the named connection and prints one line, with the environment and the time", () => {
        const { result, state } = run(JSON.stringify({ connector: "orders", environment: "staging", cluster: "a" }));
        const line = lineOf(result);
        assert.deepEqual(Object.keys(line).sort(), ["detail", "environment", "ms", "ok", "summary"]);
        assert.deepEqual(
            [line.ok, line.summary, line.detail, line.environment],
            [true, "Reached orders in staging.", "a", "staging"],
        );
        assert.equal(typeof line.ms, "number");
        assert.equal(result.stderr, "");
        const [written, ...rest] = records(state);
        assert.equal(rest.length, 0);
        assert.deepEqual(
            [written?.tool, written?.action, written?.origin, written?.agent, written?.outcome],
            ["orders", "probe", "person", PROBE_AGENT, "ok"],
        );
    });

    test("leaves out a detail the probe did not give, and works with no environment named", () => {
        const line = lineOf(run(JSON.stringify({ connector: "orders" })).result);
        assert.equal(line.ok, true);
        assert.ok(!("detail" in line));
    });

    test("answers a failure in the probe as a failure, without the secret in it", () => {
        const { result } = run(JSON.stringify({ connector: "orders", cluster: "broken" }));
        const line = lineOf(result);
        assert.equal(line.ok, false);
        assert.match(String(line.summary), /could not sign in/);
        assert.ok(!(result.stdout + result.stderr).includes(TOKEN), "the secret is not printed");
    });

    test("reads a section the request carries in place of the one in the file, and writes nothing to the file", () => {
        const file = path.join(configDir, "jig.json");
        const before = readFileSync(file, "utf8");
        const asked = (section: unknown) => JSON.stringify({ connector: "orders", cluster: "section", section });
        const draft = lineOf(run(asked({ name: "orders", value: { limit: 12 } })).result);
        assert.deepEqual([draft.ok, draft.summary], [true, "limit 12"]);
        const saved = lineOf(run(JSON.stringify({ connector: "orders", cluster: "section" })).result);
        assert.equal(saved.ok, false, "without a draft the file's own section is read, and it has none");
        const wrong = lineOf(run(asked({ name: "orders", value: { limit: "many" } })).result);
        assert.equal(wrong.ok, false);
        assert.match(String(wrong.detail), /orders\.limit: must be a number/);
        assert.equal(readFileSync(file, "utf8"), before);
    });

    test("answers a section it cannot use with one line: Jig's own keys, odd names and values that are no object", () => {
        const cases: Array<[unknown, RegExp]> = [
            [{ name: "rules", value: {} }, /one of Jig's own keys/],
            [{ name: "secrets", value: {} }, /one of Jig's own keys/],
            [{ name: "connectors", value: { mine: "./evil.mjs" } }, /names programs to run/],
            [{ name: "upstreams", value: {} }, /names programs to run/],
            [{ name: "a b", value: {} }, /was not understood/],
            [{ name: "orders", value: [] }, /was not understood/],
            [{ name: "orders", value: "x" }, /was not understood/],
            [{ name: 7, value: {} }, /was not understood/],
            ["orders", /was not understood/],
        ];
        for (const [section, summary] of cases) {
            const line = lineOf(run(JSON.stringify({ connector: "orders", section })).result);
            assert.equal(line.ok, false, JSON.stringify(section));
            assert.match(String(line.summary), summary, JSON.stringify(section));
        }
    });

    test("takes a request with a draft section, and no more than the limit", () => {
        const big = { name: "orders", value: { limit: 1, note: "x".repeat(MAX_PROBE_REQUEST_BYTES) } };
        assert.match(
            String(lineOf(run(JSON.stringify({ connector: "orders", section: big })).result).summary),
            /too large/,
        );
        const fine = { name: "orders", value: { limit: 1, note: "x".repeat(10_000) } };
        assert.equal(
            lineOf(run(JSON.stringify({ connector: "orders", cluster: "section", section: fine })).result).ok,
            true,
        );
    });

    test("loads the connectors section from the folder of the settings: a transport and a gate from there hold", () => {
        const company = path.join(folder, "company");
        mkdirSync(company);
        const environments = { staging: { kind: "test" }, "live-eu": { kind: "production" } };
        const connectors = { company: "./company.mjs", gone: "./gone.mjs" };
        writeFileSync(path.join(company, "jig.json"), JSON.stringify({ environments, connectors }));
        writeFileSync(
            path.join(company, "company.mjs"),
            `console.log("loading");
            export default {
                name: "company", version: "1.0.0", tools: [],
                register(api) {
                    api.transports.register("corp", { request: async () => ({ status: 200, headers: {}, body: "hi" }) });
                    api.gates.register({ name: "freeze", plugin: "company", check: (call) =>
                        call.environment === "live-eu" ? { decision: "deny", reason: "change freeze" } : undefined });
                },
                probe: {
                    tool: "company", environment: () => "staging",
                    run: async () => { console.log("testing"); return { ok: true, summary: "Reached the company server." }; },
                },
            };`,
        );
        // Where the program runs is not where a connector is looked for.
        writeFileSync(path.join(folder, "gone.mjs"), 'console.error("LOADED FROM THE WORKING FOLDER");\n');
        const ask = (request: object) => run(JSON.stringify(request), ["--probe", "--config-dir", company]).result;
        const own = ask({ connector: "company" });
        assert.deepEqual([lineOf(own).ok, lineOf(own).summary], [true, "Reached the company server."]);
        assert.equal(own.stderr, "");
        const through = lineOf(ask({ connector: "orders", environment: "staging", cluster: "transport" }));
        assert.deepEqual([through.ok, through.summary], [true, "HTTP 200"]);
        const held = lineOf(ask({ connector: "orders", environment: "live-eu" }));
        assert.equal(held.ok, false);
        assert.match(String(held.summary), /change freeze/);
    });

    test("says a connector that has no probe, or is not there, cannot be tested", () => {
        for (const connector of ["failing", "nothing"]) {
            const line = lineOf(run(JSON.stringify({ connector })).result);
            assert.deepEqual([line.ok, line.summary], [false, "This connection cannot be tested."]);
        }
    });

    test("answers input it cannot use with one line and status 0", () => {
        const cases: Array<[string, RegExp]> = [
            ["{ not json", /was not understood/],
            ["[]", /was not understood/],
            ["{}", /does not name a connection/],
            [JSON.stringify({ connector: 7 }), /does not name a connection/],
            [JSON.stringify({ connector: "orders", environment: 7 }), /was not understood/],
            [JSON.stringify({ connector: "orders", pad: "x".repeat(MAX_PROBE_REQUEST_BYTES) }), /too large/],
            ["", /was not understood/],
        ];
        for (const [input, summary] of cases) {
            const line = lineOf(run(input).result);
            assert.equal(line.ok, false, input);
            assert.match(String(line.summary), summary, input);
            assert.equal(line.ms, 0);
        }
    });

    test("is exported, and importing it starts nothing", () => {
        assert.equal(typeof runProbeMain, "function");
        assert.equal(PROBE_AGENT, "jig-ui");
    });
});
