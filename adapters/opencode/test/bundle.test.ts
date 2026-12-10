// The two bundles, built into a temporary folder: a plugin that holds the policy engine and nothing heavier, and a
// gateway that names no OpenCode. `npm run check:opencode` packs the package and drives both.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { buildOpenCode } from "../../../scripts/build-opencode.mjs";
import { EXACT } from "../../../scripts/check-pinned-deps.mjs";
import { temporary } from "./support.ts";

const PACKAGE = path.resolve(import.meta.dirname, "..");
/** What the plugin must not hold: the runtime, the gateway, MCP, HTTP, sockets, DNS, the sandbox's proxy, Markdown, the
 *  connectors, or OpenCode. */
const NOT_IN_PLUGIN = [
    "packages/runtime/",
    "packages/gateway/",
    "connectors/",
    "@modelcontextprotocol/",
    'from "node:http"',
    'from "node:https"',
    'from "node:net"',
    'from "node:dns"',
    'from "node:dgram"',
    'from "node:http2"',
    'from "node:tls"',
    "startSandboxProxy",
    "marked",
    "@opencode",
    "@earendil-works",
    "effect/",
];

describe("the bundles", () => {
    test("are a .js plugin with only the policy engine in it, a gateway with no OpenCode in it, the shim, the proxy and the review page", async () => {
        const built = await buildOpenCode({ outDir: temporary() });
        assert.deepEqual(
            built.map((one) => one.name),
            [
                "jig-plugin.js",
                "jig-gateway.mjs",
                "jig-sandbox-shim.mjs",
                "jig-sandbox-proxy.mjs",
                "review-web/",
                "THIRD-PARTY-NOTICES.txt",
            ],
        );
        assert.ok(existsSync(path.join(built[4]?.file ?? "", "index.html")));
        const [plugin, gateway] = built.slice(0, 2).map((one) => readFileSync(one.file, "utf8"));
        const imported = new Set([...(plugin ?? "").matchAll(/\bfrom\s*"([^"]+)"/g)].map((match) => match[1]));
        assert.deepEqual([...imported].sort(), [
            "node:child_process",
            "node:crypto",
            "node:fs",
            "node:os",
            "node:path",
            "node:url",
        ]);
        for (const token of NOT_IN_PLUGIN) assert.ok(!plugin?.includes(token), `the plugin holds ${token}`);
        for (const token of ["@opencode", "@earendil-works", "typebox"]) {
            assert.ok(!gateway?.includes(token), `the gateway holds ${token}`);
        }
        assert.ok(!/from\s+["']@clawdbuilder\//.test(`${plugin}${gateway}`), "the workspace packages are inside");
        const loaded = spawnSync(
            process.execPath,
            [
                "--input-type=module",
                "-e",
                "const m = await import(process.argv[1]); console.log(JSON.stringify([m.default.id, typeof m.default.setup, typeof m.createOpenCodePlugin]));",
                built[0]?.file ?? "",
            ],
            { encoding: "utf8", env: { PATH: process.env.PATH, HOME: temporary() } },
        );
        assert.equal(loaded.stdout.trim(), '["jig","function","function"]', loaded.stderr);
    });

    test("are what the package ships, with no tests, and the review connector and sandbox pinned", () => {
        const manifest = JSON.parse(readFileSync(path.join(PACKAGE, "package.json"), "utf8"));
        assert.equal(manifest.name, "@clawdbuilder/jig-opencode");
        // Never published on its own: the CLI ships these bundles beside its own.
        assert.equal(manifest.private, true);
        assert.deepEqual(manifest.files, ["dist/**", "src/**", "README.md"]);
        assert.equal(manifest.dependencies["@clawdbuilder/jig-review"], manifest.version);
        assert.equal(manifest.dependencies["@clawdbuilder/jig-sandbox"], manifest.version);
        assert.equal(manifest.dependencies["@clawdbuilder/jig-runtime"], undefined);
        for (const version of Object.values(manifest.dependencies)) assert.match(String(version), EXACT);
    });

    test("src/index.ts reaches none of the plugin or the gateway", () => {
        const index = readFileSync(path.join(PACKAGE, "src/index.ts"), "utf8");
        assert.ok(!/plugin\/|plugin-main|gateway-main/.test(index));
    });
});
