// An independently installed native connector gets the host's runtime, probes, masking and audit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { queryGateway } from "../../adapters/claude-code/test/gateway-stdio.ts";
import { createLogsConnector } from "../../connectors/logs/src/index.ts";
import { ELASTIC, hits, PASSWORD, WINDOW } from "../../connectors/logs/test/support.ts";
import { loadConnectorModule } from "../../packages/gateway/src/connectors.ts";
import { connect, world } from "../../packages/gateway/test/support.ts";
import { buildMinimalGateway } from "../build-claude-plugin.mjs";
import { buildLogsConnector } from "../build-logs-connector.mjs";
import { REPOSITORY, temporary } from "./support.ts";

const spec = "@clawdbuilder/jig-connector-logs";
const settings = { extends: "./company.json", connectors: { external: spec }, logs: ELASTIC };

async function installed() {
    const made = world(settings);
    const folder = path.join(made.root, "package");
    await buildLogsConnector(folder);
    const env = { HOME: made.root, PATH: process.env.PATH, npm_config_cache: path.join(made.root, "cache") };
    const npm = (cwd: string, ...args: string[]) =>
        execFileSync("npm", [...args, "--ignore-scripts", "--offline", "--no-audit", "--no-fund"], {
            cwd,
            env,
            encoding: "utf8",
        });
    const file = npm(folder, "pack", "--silent").trim();
    assert.ok(file.endsWith(".tgz"));
    npm(made.configDir, "install", "--prefix", made.configDir, "--no-save", path.join(folder, file));
    const location = path.join(made.configDir, "node_modules", spec);
    const manifest = JSON.parse(readFileSync(path.join(location, "package.json"), "utf8"));
    assert.equal(manifest.private, true);
    assert.equal(manifest.dependencies, undefined);
    for (const item of manifest.files) assert.ok(existsSync(path.join(location, item)), item);
    return { made, location };
}

test("the logs build refuses an existing folder", async () => {
    await assert.rejects(buildLogsConnector(temporary()), { code: "EEXIST" });
});

test("a minimal gateway finds the installed logs package, tolerates loss and recovers after restore", async () => {
    const { made, location } = await installed();
    const dist = path.join(made.root, "gateway");
    await buildMinimalGateway({ outDir: dist });
    const query = () =>
        queryGateway(dist, made.cwd, made.env, ["--agent", "claude-code", "--config-dir", made.configDir]);
    const first = await query();
    assert.deepEqual(
        first.tools.map((tool) => tool.name),
        ["jig", "logs"],
        first.status,
    );
    assert.match(first.status, /Startup and upstream notes:\n- none/);
    const removed = path.join(made.root, "removed");
    renameSync(location, removed);
    const missing = await query();
    assert.deepEqual(
        missing.tools.map((tool) => tool.name),
        ["jig"],
    );
    assert.match(missing.status, /did not load/);
    renameSync(removed, location);
    assert.deepEqual((await query()).tools, first.tools);
    made.settings({ extends: "./company.json" });
    assert.deepEqual(
        (await query()).tools.map((tool) => tool.name),
        ["jig"],
    );
});

test("the installed connector keeps the skill, probe, masking and audit without an agent or external network", async (t) => {
    const { made, location } = await installed();
    const loaded = await loadConnectorModule(spec, made.configDir);
    assert.ok("connector" in loaded);
    const { connector } = loaded;
    assert.equal(connector.skillsDir, path.join(location, "skills"));
    const skill = "skills/logs/SKILL.md";
    assert.deepEqual(
        readFileSync(path.join(location, skill)),
        readFileSync(path.join(REPOSITORY, "connectors/logs", skill)),
    );
    const sent: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
        sent.push(url);
        return new Response(hits(["order 42 for sample@example.com"]).body, {
            headers: { "content-type": "application/json" },
        });
    });
    made.env.LOG_PASSWORD = PASSWORD;
    const gateway = await made.gateway();
    assert.deepEqual(gateway.notes, []);
    const { call, asked } = await connect(gateway);
    const sources = await call("logs", { action: "sources" });
    assert.match(sources.text, /2 log sources/);
    const denied = await call("logs", { action: "search", environment: "other", phrase: "order", ...WINDOW });
    assert.equal(denied.isError, true);
    assert.deepEqual(sent, []);
    const found = await call("logs", { action: "search", environment: "production", phrase: "order", ...WINDOW });
    assert.equal(found.isError, false, found.text);
    assert.match(found.text, /email#[0-9a-f]+/);
    assert.ok(!found.text.includes("sample@example.com"));
    const probe = await gateway.runtime.probe("logs", { environment: "staging" });
    assert.ok(probe.ok, probe.summary);
    assert.equal(probe.environment, "staging");
    assert.equal(sent.length, 2);
    assert.deepEqual(asked, []);
    const records = made.records();
    assert.ok(records.length >= 2);
    assert.ok(!JSON.stringify(records).includes(PASSWORD));
    assert.ok(!JSON.stringify(records).includes("sample@example.com"));
    const full = await made.gateway({ connectors: [createLogsConnector()] });
    assert.equal(full.runtime.tools.get("logs")?.tool, "logs");
    assert.match(full.notes.join("\n"), /logs.*did not start/);
});
