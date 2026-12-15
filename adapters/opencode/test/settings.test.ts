// Jig's MCP server in `opencode.json`: put in beside the person's servers in either shape, the gateway's tools allowed
// by exact id when asked, taken out again as it was, and a file Jig cannot read left alone.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    denyRulesForJig,
    gatewayToolRules,
    jigServerEntry,
    jigServerOf,
    mergeOpenCodeConfig,
    OpenCodeSettingsError,
    parseJsonc,
    unmergeOpenCodeConfig,
} from "../src/index.ts";

const entry = jigServerEntry({ nodePath: "/usr/bin/node", gatewayPath: "/opt/jig/jig-gateway.mjs" });
const OTHER = { type: "local", command: ["other-mcp"] };

describe("jigServerEntry", () => {
    test("runs the gateway for opencode, view-only look, with the config folder only when it was named", () => {
        assert.deepEqual(entry, {
            type: "local",
            command: ["/usr/bin/node", "/opt/jig/jig-gateway.mjs", "--agent", "opencode", "--no-look-approval"],
            codemode: false,
        });
        const named = jigServerEntry({ nodePath: "node", gatewayPath: "g.mjs", configDir: "/etc/jig" });
        assert.deepEqual(named.command.slice(-2), ["--config-dir", "/etc/jig"]);
    });
});

describe("mergeOpenCodeConfig", () => {
    test("makes a new file in the v2 shape, and then has nothing to do", () => {
        const merged = mergeOpenCodeConfig(undefined, { entry });
        assert.equal(merged.changed, true);
        assert.deepEqual(JSON.parse(merged.text), { mcp: { servers: { jig: entry } } });
        assert.deepEqual(
            [merged.createdFile, merged.createdMcp, merged.createdServers, merged.shape],
            [true, true, true, "servers"],
        );
        const again = mergeOpenCodeConfig(merged.text, { entry });
        assert.deepEqual([again.changed, again.text], [false, merged.text]);
        assert.equal(unmergeOpenCodeConfig(merged.text, merged).text, undefined);
    });

    test("keeps the person's servers, schema, layout and other keys, and puts it all back", () => {
        const original = `\u{feff}{\r\n\t"$schema": "https://opencode.ai/config.json",\r\n\t"mcp": {\r\n\t\t"servers": {\r\n\t\t\t"other": {"type": "local", "command": ["other-mcp"]}\r\n\t\t}\r\n\t},\r\n\t"theme": "dark"\r\n}\r\n`;
        const merged = mergeOpenCodeConfig(original, { entry });
        assert.ok(merged.text.startsWith('\u{feff}{\r\n\t"$schema"'));
        assert.ok(merged.text.endsWith("}\r\n"));
        const value = JSON.parse(merged.text.slice(1));
        assert.deepEqual(Object.keys(value), ["$schema", "mcp", "theme"]);
        assert.deepEqual(value.mcp.servers, { other: OTHER, jig: entry });
        const back = unmergeOpenCodeConfig(merged.text, merged).text ?? "";
        assert.deepEqual(JSON.parse(back.slice(1)), JSON.parse(original.slice(1)));
    });

    test("puts the entry beside servers listed flat, as the file lists them", () => {
        const original = JSON.stringify({ mcp: { other: OTHER } }, null, 2);
        const merged = mergeOpenCodeConfig(original, { entry });
        assert.equal(merged.shape, "flat");
        assert.deepEqual(JSON.parse(merged.text).mcp, { other: OTHER, jig: entry });
        assert.deepEqual(jigServerOf(JSON.parse(merged.text)), { shape: "flat", entry });
        assert.equal(unmergeOpenCodeConfig(merged.text, merged).text, original);
    });

    test("replaces another jig entry, and puts it back on removal", () => {
        const original = JSON.stringify({ mcp: { servers: { jig: OTHER } } });
        const merged = mergeOpenCodeConfig(original, { entry });
        assert.deepEqual(merged.previous, OTHER);
        assert.equal(merged.text.includes("\n"), false, "a file on one line stays on one line");
        assert.deepEqual(JSON.parse(unmergeOpenCodeConfig(merged.text, merged).text ?? ""), JSON.parse(original));
    });

    test("allows the gateway's tools by exact id, once, and takes only those rules out", () => {
        const mine = { action: "shell", resource: "*", effect: "allow" };
        const original = JSON.stringify({ permissions: [mine] });
        const merged = mergeOpenCodeConfig(original, { entry, allowGatewayTools: true });
        const rules = JSON.parse(merged.text).permissions;
        assert.deepEqual(rules, [mine, ...gatewayToolRules()]);
        assert.deepEqual(
            gatewayToolRules().map((rule) => rule.action),
            ["jig_jig", "jig_pr", "jig_release", "jig_git", "jig_logs", "jig_jira", "jig_workflow", "jig_review"],
        );
        assert.ok(!merged.text.includes("jig_*"));
        assert.equal(mergeOpenCodeConfig(merged.text, { entry, allowGatewayTools: true }).changed, false);
        assert.deepEqual(JSON.parse(unmergeOpenCodeConfig(merged.text, merged).text ?? ""), JSON.parse(original));
    });

    test("leaves an entry the person changed since setup, and a file it cannot read whole", () => {
        const merged = mergeOpenCodeConfig(undefined, { entry });
        const changed = merged.text.replace("--no-look-approval", "--their-flag");
        assert.equal(unmergeOpenCodeConfig(changed, merged).text, changed);
        for (const text of ["{ nope", "[]", '{"mcp": []}', '{"mcp": {"servers": 3}}', '{"permissions": {}}']) {
            assert.throws(() => mergeOpenCodeConfig(text, { entry }), OpenCodeSettingsError, text);
        }
        assert.throws(
            () => mergeOpenCodeConfig("{ secret-ish", { entry }),
            (error: Error) => !error.message.includes("secret"),
        );
    });
});

describe("reading what the doctor reads", () => {
    test("reads JSON with comments and trailing commas, keeping strings whole", () => {
        const text = `{
  // a comment
  "a": "http://x/*not a comment*/", /* block */
  "b": [1, 2, /* after comma */],
  "c": "a,}", // comment between trailing comma and closing brace
}`;
        assert.deepEqual(parseJsonc(text), { a: "http://x/*not a comment*/", b: [1, 2], c: "a,}" });
        assert.throws(() => parseJsonc("{"), SyntaxError);
    });

    test("finds rules that deny Jig's tools", () => {
        const config = {
            permissions: [
                { action: "jig_pr", resource: "*", effect: "deny" },
                { action: "jig_*", resource: "*", effect: "deny" },
                { action: "shell", resource: "*", effect: "deny" },
                { action: "jig_jira", resource: "*", effect: "allow" },
            ],
        };
        assert.deepEqual(
            denyRulesForJig(config).map((rule) => rule.action),
            ["jig_pr", "jig_*"],
        );
        assert.deepEqual(denyRulesForJig({}), []);
    });
});
