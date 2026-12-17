import assert from "node:assert/strict";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { buildMinimalGateway, NOTICES } from "../../../scripts/build-claude-plugin.mjs";
import { queryGateway } from "./gateway-stdio.ts";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-minimal-")));
const dist = path.join(root, "dist");
const fixture = path.join(import.meta.dirname, "fixtures/orders-mcp.mjs");
let built: Awaited<ReturnType<typeof buildMinimalGateway>>;
before(async () => {
    built = await buildMinimalGateway({ outDir: dist });
});
after(() => rmSync(root, { recursive: true, force: true }));

function project() {
    const home = mkdtempSync(path.join(root, "home-"));
    const config = path.join(home, "config");
    const state = path.join(home, "state");
    const cwd = path.join(home, "project");
    mkdirSync(config);
    mkdirSync(cwd);
    return {
        state,
        configure(command = process.execPath, args = [fixture]) {
            const orders = {
                command,
                args,
                environment: "staging",
                readTools: ["lookup"],
                writeTools: ["update_record"],
                pin: "tofu",
            };
            const settings = { environments: { staging: { kind: "test" } }, upstreams: { orders } };
            writeFileSync(path.join(config, "jig.json"), JSON.stringify(settings));
        },
        async query() {
            const env = { HOME: home, PATH: process.env.PATH, JIG_STATE_DIR: state };
            const result = await queryGateway(dist, cwd, env, ["--agent", "claude-code", "--config-dir", config]);
            return { names: result.tools.map((tool) => tool.name), status: result.status };
        },
    };
}

test("the standalone build contains only the gateway and its licenses", () => {
    assert.deepEqual(readdirSync(dist).sort(), ["LICENSE", NOTICES, "jig-gateway.mjs"]);
    const meta = built[0]?.metafile;
    assert.ok(meta);
    const inputs = Object.keys(meta.inputs);
    assert.ok(inputs.includes("packages/daemon/src/watch-client.ts"));
    assert.deepEqual(
        inputs.filter((file) => /(^|\/)(connectors|skills|review-web)\//.test(file)),
        [],
    );
    const notices = readFileSync(path.join(dist, NOTICES), "utf8");
    assert.match(notices, /@modelcontextprotocol\/server/);
    assert.doesNotMatch(notices, /review-web/);
});

test("the minimal build refuses to overwrite an existing plugin", async () => {
    const outDir = path.join(root, "plugin");
    mkdirSync(outDir);
    writeFileSync(path.join(outDir, "jig-hook.mjs"), "hook");
    await assert.rejects(buildMinimalGateway({ outDir }), /separate, empty directory/);
    assert.equal(readFileSync(path.join(outDir, "jig-hook.mjs"), "utf8"), "hook");
});

test("an unrelated license is preserved and the plugin dist tree stays separate", async () => {
    const outDir = path.join(root, "other");
    mkdirSync(outDir);
    const license = path.join(outDir, "LICENSE");
    writeFileSync(license, "existing");
    await assert.rejects(buildMinimalGateway({ outDir }), /separate, empty directory/);
    assert.equal(readFileSync(license, "utf8"), "existing");
    const nested = path.resolve(import.meta.dirname, "../dist/minimal");
    await assert.rejects(buildMinimalGateway({ outDir: nested }), /outside the plugin/);
});

test("rebuilding in the dedicated directory leaves the same complete distribution", async () => {
    const again = await buildMinimalGateway({ outDir: dist });
    assert.deepEqual(
        again.map((item) => item.file),
        built.map((item) => item.file),
    );
    assert.deepEqual(readdirSync(dist).sort(), ["LICENSE", NOTICES, "jig-gateway.mjs"]);
});

test("an empty config exposes just jig over stdio without node_modules", async () => {
    for (let dir = dist; dir !== path.dirname(dir); dir = path.dirname(dir)) {
        assert.ok(!existsSync(path.join(dir, "node_modules")), dir);
    }
    const { names, status } = await project().query();
    assert.deepEqual(names, ["jig"]);
    assert.match(status, /Tools: jig\n/);
    assert.match(status, /Startup and upstream notes:\n- none/);
});

test("only configured tools appear and schema drift hides the whole peer without replacing its pin", async () => {
    const site = project();
    site.configure();
    const first = await site.query();
    assert.deepEqual(first.names, ["jig", "lookup", "update_record"], first.status);
    const pin = path.join(site.state, "connector-pins/orders.json");
    const stored = readFileSync(pin, "utf8");
    site.configure(process.execPath, [fixture, "changed"]);
    const changed = await site.query();
    assert.deepEqual(changed.names, ["jig"]);
    assert.match(changed.status, /tool list changed since pinned \(changed lookup/);
    assert.equal(readFileSync(pin, "utf8"), stored);
});

test("jig status stays available when the configured command is missing", async () => {
    const site = project();
    site.configure(path.join(root, "absent-mcp"), []);
    const { names, status } = await site.query();
    assert.deepEqual(names, ["jig"]);
    assert.match(status, /Tools: jig\n/);
    assert.match(status, /upstream orders:/);
});
