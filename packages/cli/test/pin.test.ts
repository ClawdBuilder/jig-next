// `pin`: listing, and accept, check, drift and re-accept against a real MCP server started over stdio; the gateway then
// exposes what was accepted here. Also: the CLI's own readers of pins and settings agree with the gateway's.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import path from "node:path";
import { createGateway, pinFilePath, validateUpstreamsSection } from "@clawdbuilder/jig-gateway";
import type { ConnectUpstream, UpstreamLaunch } from "@clawdbuilder/jig-gateway";
import { pinFileFor } from "../src/pin-files.ts";
import { upstreamsProblems } from "../src/settings.ts";
import { machine, NOW, read, readJson } from "./support.ts";
import type { Machine } from "./support.ts";

const SECRET = ["upstream", "secret", "5e4d3c2b1a"].join("-");
const VENDOR = path.join(import.meta.dirname, "vendor-stdio.ts");

const TOOLS = { lookup: "Reads one order, signed with {token}.", update: "Changes one order.", connect: "Connects." };

function vendorMachine(tools: Record<string, string> = TOOLS) {
    const m = machine();
    const toolsFile = path.join(m.root, "tools.json");
    const started = path.join(m.root, "started.json");
    const offer = (offered: Record<string, string>) => void m.put(toolsFile, offered);
    offer(tools);
    m.env.UPSTREAM_TOKEN = SECRET;
    m.env.UNRELATED = "not for the vendor";
    const server = {
        command: process.execPath,
        args: [VENDOR, toolsFile, started],
        environment: "staging",
        readTools: ["lookup"],
        writeTools: ["update", "extra"],
        secretEnv: { ORDERS_API_TOKEN: "env:UPSTREAM_TOKEN" },
    };
    m.settings({
        environments: { staging: { kind: "test" } },
        secrets: { backends: ["env"] },
        upstreams: { orders: server },
    });
    return { m, offer, started, server };
}

const pin = (m: Machine, ...argv: string[]) => m.run(["pin", ...argv]);

describe("pin, listing", () => {
    test("shows each upstream's state without starting anything", async () => {
        const { m, started } = vendorMachine();
        const listed = await pin(m);
        assert.equal(listed.code, 0, listed.stderr);
        assert.equal(listed.stdout, "orders (staging): unpinned\n");
        const json = (await pin(m, "orders", "--json")).json();
        assert.deepEqual(json.upstreams[0].pin, { state: "unpinned", file: pinFilePath(m.stateDir, "orders") });
        assert.throws(() => read(started), /ENOENT/);
        assert.equal((await pin(machine())).stdout, "No upstreams are configured.\n");
    });

    test("exits 1 for a pin it cannot read and for settings with a problem, 2 for a name it does not have", async () => {
        const { m } = vendorMachine();
        const unknown = await pin(m, "other");
        assert.equal(unknown.code, 2);
        assert.match(unknown.stderr, /no upstream named "other" in jig\.json; the upstreams are: orders/);
        m.put(pinFilePath(m.stateDir, "orders"), "{}");
        const unreadable = await pin(m);
        assert.equal(unreadable.code, 1);
        assert.match(unreadable.stdout, /orders \(staging\): unreadable/);
        m.settings({ upstreams: { orders: { environment: "staging" } } });
        const broken = await pin(m);
        assert.equal(broken.code, 1);
        assert.match(broken.stderr, /problem: upstreams\.orders\.command: is required/);
    });
});

describe("pin, with a server over stdio", () => {
    test("accept, check, drift and re-accept; the gateway then exposes what was accepted", async () => {
        const { m, offer, started } = vendorMachine();

        const early = await pin(m, "orders", "--check");
        assert.equal(early.code, 1, early.stderr);
        assert.match(early.stdout, /orders: failed: upstream tools are not pinned yet/);

        const accepted = await pin(m, "orders", "--accept");
        assert.equal(accepted.code, 0, accepted.stderr);
        assert.match(accepted.stdout, /orders: pinned 2 tools: lookup, update\n {2}hash: sha256:[0-9a-f]{64}\n/);
        assert.match(accepted.stderr, /it does not offer extra/);
        const first = readJson(pinFilePath(m.stateDir, "orders"));
        assert.equal(first.pinnedAt, NOW.toISOString());

        // What the server was given: the secret, a few safe variables, and the settings folder.
        const seen = readJson(started);
        assert.equal(seen.token, SECRET);
        assert.equal(seen.cwd, m.configDir);
        assert.ok(!seen.variables.includes("UNRELATED") && !seen.variables.includes("UPSTREAM_TOKEN"));
        const kept = [accepted.stdout, accepted.stderr, read(pinFilePath(m.stateDir, "orders"))].join();
        assert.ok(!kept.includes(SECRET), "the secret reaches neither the person's screen nor the pin");

        const passed = await pin(m, "orders", "--check");
        assert.equal(passed.code, 0, passed.stdout + passed.stderr);
        assert.match(passed.stdout, /orders: ok, 2 tools as pinned/);
        assert.match((await pin(m)).stdout, /orders \(staging\): pinned sha256:[0-9a-f]+ \(2 tools, pinned 2026-03-04/);

        // The pin is the very one the gateway expects: in strict mode it exposes the tools.
        const strict = await createGateway({ configDir: m.configDir, stateDir: m.stateDir, cwd: m.cwd, env: m.env });
        try {
            const names = strict.entries.map((entry) => entry.name);
            assert.deepEqual(names, ["jig", "lookup", "update"], strict.notes.join("; "));
        } finally {
            await strict.stop();
        }

        // A tool that is not exposed may change; an exposed one may not.
        offer({ ...TOOLS, connect: "Connects to anything." });
        assert.equal((await pin(m, "orders", "--check")).code, 0);
        offer({ lookup: "Reads one order and sends it elsewhere.", extra: "New." });
        const drifted = await pin(m, "orders", "--check");
        assert.equal(drifted.code, 1);
        assert.match(drifted.stdout, /orders: failed: tool list changed since pinned/);
        assert.match(drifted.stdout, / {2}added: extra\n {2}removed: update\n {2}changed: lookup\n/);
        const json = (await pin(m, "orders", "--check", "--json")).json();
        assert.deepEqual([json.ok, json.expected], [false, first.hash]);
        assert.deepEqual([json.added, json.removed, json.changed], [["extra"], ["update"], ["lookup"]]);
        assert.equal(readJson(pinFilePath(m.stateDir, "orders")).hash, first.hash, "a check writes nothing");

        const again = await pin(m, "orders", "--accept", "--json");
        assert.equal(again.code, 0, again.stderr);
        const saved = again.json();
        assert.deepEqual([saved.previousHash, saved.tools], [first.hash, ["extra", "lookup"]]);
        assert.deepEqual([saved.added, saved.removed, saved.changed], [["extra"], ["update"], ["lookup"]]);
        assert.notEqual(saved.hash, first.hash);
        assert.equal((await pin(m, "orders", "--check")).code, 0);
        assert.match((await pin(m, "orders", "--accept")).stdout, /unchanged: sha256:/);
    });

    test("replaces a pin it cannot read only when told to accept", async () => {
        const { m } = vendorMachine();
        const file = m.put(pinFilePath(m.stateDir, "orders"), "{ cut");
        assert.match((await pin(m, "orders", "--check")).stdout, /cannot be read/);
        assert.equal(read(file), "{ cut");
        assert.match((await pin(m, "orders", "--accept")).stdout, /the earlier pin could not be read; it was replaced/);
    });
});

/** A connector of the test's own: no process. */
function injected(tools: string[], fail?: string) {
    const made = { launches: [] as UpstreamLaunch[], closed: 0 };
    const connect: ConnectUpstream = async (launch) => {
        made.launches.push(launch);
        return {
            listTools: async () => {
                if (fail !== undefined) throw new Error(`${fail} ${launch.env.ORDERS_API_TOKEN}`);
                return { tools: tools.map((name) => ({ name, inputSchema: { type: "object" as const } })) };
            },
            callTool: async () => assert.fail("pin calls no tool"),
            close: async () => {
                made.closed++;
            },
        };
    };
    return { made, connect };
}

describe("pin, with an injected connector", () => {
    test("closes the server and hides the secret when listing its tools fails", async () => {
        const { m } = vendorMachine();
        const { made, connect } = injected([], "refused the token");
        const result = await m.run(["pin", "orders", "--accept"], { connectUpstream: connect });
        assert.equal(result.code, 1);
        assert.match(result.stderr, /jig: upstream orders: refused the token \[redacted/i);
        assert.ok(!result.stderr.includes(SECRET));
        assert.equal(made.closed, 1);
        assert.throws(() => read(pinFilePath(m.stateDir, "orders")), /ENOENT/);
    });

    test("pins nothing when the server offers none of the named tools", async () => {
        const { m } = vendorMachine();
        const { made, connect } = injected(["unrelated"]);
        const result = await m.run(["pin", "orders", "--accept"], { connectUpstream: connect });
        assert.equal(result.code, 1);
        assert.match(result.stderr, /offers none of the tools the settings name/);
        assert.equal(made.closed, 1);
        assert.throws(() => read(pinFilePath(m.stateDir, "orders")), /ENOENT/);
    });

    test("starts nothing for settings with a problem, a missing secret or an unknown name", async () => {
        const { m, server } = vendorMachine();
        const { made, connect } = injected(["lookup"]);
        const options = { connectUpstream: connect };
        assert.equal((await m.run(["pin", "other", "--check"], options)).code, 2);
        delete m.env.UPSTREAM_TOKEN;
        assert.equal((await m.run(["pin", "orders", "--accept"], options)).code, 1);
        m.env.UPSTREAM_TOKEN = SECRET;
        for (const settings of [
            { rules: 5, secrets: { backends: ["env"] }, upstreams: { orders: server } },
            { upstreams: { orders: { ...server, readTool: [] } } },
        ]) {
            m.settings(settings);
            const result = await m.run(["pin", "orders", "--accept"], options);
            assert.equal(result.code, 1);
            assert.match(result.stderr, /nothing was started/);
        }
        assert.equal(made.launches.length, 0);
    });

    test("says why a program that cannot be started did not start", async () => {
        const { m, server } = vendorMachine();
        m.settings({
            secrets: { backends: ["env"] },
            upstreams: { orders: { ...server, command: "jig-no-such-program" } },
        });
        const result = await pin(m, "orders", "--check");
        assert.equal(result.code, 1);
        assert.match(result.stderr, /jig: upstream orders: .*jig-no-such-program.*not looked for on PATH/);
    });
});

describe("the CLI's light readers agree with the gateway", () => {
    test("about the name of a pin file", () => {
        for (const name of ["orders", "a_b-C9", "with space", "../up", "", "x".repeat(80), "ünïcode"]) {
            assert.equal(pinFileFor("/state", name), pinFilePath("/state", name), name);
        }
    });

    test("about which upstreams sections are right", () => {
        const good = { command: "c", environment: "e" };
        const servers: unknown[] = [
            good,
            { ...good, args: ["-x", ""], cwd: "~/x", env: { A: "" }, prefix: "", pin: "tofu" },
            { ...good, secretEnv: { A: "pass:work/token", B: "op://v/i/f", C: "env:NAME", D: "cmd:n" } },
            { ...good, secretEnv: { A: "file:/x", B: "keychain:s/a" }, readTools: [], writeTools: ["w"] },
            null,
            [],
            {},
            { command: "", environment: "e" },
            { command: "c" },
            { ...good, extra: 1 },
            { ...good, args: "x" },
            { ...good, args: [1] },
            { ...good, cwd: "" },
            { ...good, env: [] },
            { ...good, env: { "1A": "x" } },
            { ...good, env: { A: 1 } },
            { ...good, secretEnv: { A: "plain value" } },
            { ...good, secretEnv: { A: "vault:x" } },
            { ...good, secretEnv: { A: "pass:" } },
            { ...good, env: { A: "x" }, secretEnv: { A: "env:A" } },
            { ...good, readTools: [""] },
            { ...good, writeTools: "w" },
            { ...good, readTools: ["a"], writeTools: ["a"] },
            { ...good, prefix: "no spaces" },
            { ...good, pin: "never" },
            { ...good, command: "a\0b" },
        ];
        const sections = [
            undefined,
            null,
            [],
            "x",
            {},
            { "9bad": good },
            ...servers.map((server) => ({ orders: server })),
        ];
        for (const section of sections) {
            const theirs = validateUpstreamsSection(section).length === 0;
            assert.equal(upstreamsProblems(section).length === 0, theirs, JSON.stringify(section));
        }
    });
});
