// The `sandbox` policy key: defaults, validation, domain normalization, and tighten-only merging across `extends`.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
    collectSecretReferences,
    defaultSandboxConfig,
    domainMatches,
    loadPolicyConfig,
    normalizeDomain,
    programProblem,
    SANDBOX_LLM_AUTH_ORDER,
} from "../src/index.ts";

const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function writeConfig(files: Record<string, unknown>): string {
    const dir = mkdtempSync(path.join(tmpdir(), "jig-sandbox-policy-"));
    folders.push(dir);
    for (const [name, value] of Object.entries(files)) {
        writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2));
    }
    return path.join(dir, "jig.json");
}

describe("normalizeDomain and domainMatches", () => {
    test("normalizes valid domains and rejects IP literals and single-label names", () => {
        assert.equal(normalizeDomain("  Example.COM. "), "example.com");
        assert.equal(normalizeDomain("*.GitHub.com"), "*.github.com");
        assert.equal(normalizeDomain("registry.npmjs.org"), "registry.npmjs.org");
        for (const bad of [
            "",
            "localhost",
            "127.0.0.1",
            "169.254.169.254",
            "2130706433",
            "0x7f000001",
            "127.1",
            "[::1]",
            "bad_host.com",
            "*.com",
            "a..b.com",
        ]) {
            assert.equal(normalizeDomain(bad), undefined, bad);
        }
    });

    test("matches exact names and strict wildcard subdomains only", () => {
        assert.equal(domainMatches("github.com", "github.com"), true);
        assert.equal(domainMatches("api.github.com", "github.com"), false);
        assert.equal(domainMatches("api.github.com", "*.github.com"), true);
        assert.equal(domainMatches("github.com", "*.github.com"), false);
        assert.equal(domainMatches("evil-github.com", "*.github.com"), false);
    });
});

describe("programProblem", () => {
    test("refuses relative paths, home paths and world-writable paths", () => {
        assert.equal(programProblem("/usr/bin/bwrap", "/home/alice"), undefined);
        assert.notEqual(programProblem("bwrap", "/home/alice"), undefined);
        assert.notEqual(programProblem("/home/alice/.local/bin/bwrap", "/home/alice"), undefined);
        assert.notEqual(programProblem("/tmp/bwrap", "/home/alice"), undefined);
        assert.notEqual(programProblem("/var/tmp/bwrap", "/home/alice"), undefined);
        assert.notEqual(programProblem("/dev/shm/bwrap", "/home/alice"), undefined);
    });
});

describe("sandbox policy merging across extends", () => {
    test("uses strict defaults when absent", () => {
        const file = writeConfig({ "jig.json": {} });
        const loaded = loadPolicyConfig({ file });
        assert.deepEqual(loaded.problems, []);
        assert.deepEqual(loaded.sandbox, defaultSandboxConfig());
    });

    test("unions denyRead, denyWrite and network.deniedDomains across two company files and personal", () => {
        const file = writeConfig({
            "corp.json": {
                sandbox: {
                    denyRead: ["~/.corp-secrets"],
                    denyWrite: ["/opt/corp-lock"],
                    network: {
                        mode: "filtered",
                        allowedDomains: ["github.com", "*.npmjs.org"],
                        deniedDomains: ["bad.corp"],
                    },
                },
            },
            "team.json": {
                sandbox: {
                    denyRead: ["~/.team-secrets"],
                    denyWrite: ["/opt/team-lock"],
                    network: { allowedDomains: ["github.com", "registry.npmjs.org"], deniedDomains: ["bad.team"] },
                },
            },
            "jig.json": {
                extends: ["./corp.json", "./team.json"],
                sandbox: {
                    denyRead: ["~/.mine"],
                    denyWrite: ["/opt/my-lock"],
                    network: { allowedDomains: ["registry.npmjs.org"], deniedDomains: ["bad.mine"] },
                },
            },
        });
        const loaded = loadPolicyConfig({ file });
        assert.deepEqual(loaded.problems, []);
        assert.deepEqual(loaded.sandbox.denyRead, ["~/.corp-secrets", "~/.team-secrets", "~/.mine"]);
        assert.deepEqual(loaded.sandbox.denyWrite, ["/opt/corp-lock", "/opt/team-lock", "/opt/my-lock"]);
        assert.deepEqual(loaded.sandbox.network.deniedDomains, ["bad.corp", "bad.team", "bad.mine"]);
        assert.deepEqual(loaded.sandbox.network.allowedDomains, ["registry.npmjs.org"]);
        assert.equal(loaded.sandbox.network.mode, "filtered");
    });

    test("personal null or [] cannot remove extended deny lists, and wrong types record problems", () => {
        const file = writeConfig({
            "corp.json": {
                sandbox: {
                    denyRead: ["~/.corp-secrets"],
                    denyWrite: ["/opt/corp-lock"],
                    network: { deniedDomains: ["evil.example"] },
                },
            },
            "jig.json": {
                extends: "./corp.json",
                sandbox: {
                    denyRead: null,
                    denyWrite: [],
                    network: { deniedDomains: null },
                },
            },
        });
        const loaded = loadPolicyConfig({ file });
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.denyRead"));
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.network.deniedDomains"));
        assert.deepEqual(loaded.sandbox.denyRead, ["~/.corp-secrets"]);
        assert.deepEqual(loaded.sandbox.denyWrite, ["/opt/corp-lock"]);
        assert.deepEqual(loaded.sandbox.network.deniedDomains, ["evil.example"]);
    });

    test("required locks enabled, extended cannot disable, and stricter mode wins with problem on loosening", () => {
        const file = writeConfig({
            "corp.json": {
                sandbox: {
                    required: true,
                    network: { mode: "filtered", allowedDomains: ["github.com"] },
                },
            },
            "jig.json": {
                extends: "./corp.json",
                sandbox: {
                    enabled: false,
                    network: { mode: "open", allowedDomains: ["github.com", "evil.org"] },
                },
            },
        });
        const loaded = loadPolicyConfig({ file });
        assert.equal(loaded.sandbox.enabled, true);
        assert.equal(loaded.sandbox.required, true);
        assert.equal(loaded.sandbox.network.mode, "filtered");
        assert.deepEqual(loaded.sandbox.network.allowedDomains, ["github.com"]);
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.enabled"));
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.network.mode"));
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.network.allowedDomains"));
    });

    test("extended file cannot set enabled:false, env.keep or programs; allowWrite rejects / and ~", () => {
        const file = writeConfig({
            "corp.json": {
                sandbox: {
                    enabled: false,
                    env: { keep: ["BUILD_TOKEN"] },
                    programs: { bwrap: "/usr/bin/bwrap" },
                },
            },
            "jig.json": {
                extends: "./corp.json",
                sandbox: {
                    allowWrite: ["/", "~", "~/.cache/ok"],
                    env: { keep: ["MY_BUILD_VAR"] },
                    programs: { bwrap: "/usr/bin/bwrap" },
                },
            },
        });
        const loaded = loadPolicyConfig({ file });
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.enabled"));
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.env.keep"));
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.programs"));
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.allowWrite[0]"));
        assert.ok(loaded.problems.some((p) => p.key === "sandbox.allowWrite[1]"));
        assert.deepEqual(loaded.sandbox.allowWrite, ["~/.cache/ok"]);
        assert.deepEqual(loaded.sandbox.env.keep, ["MY_BUILD_VAR"]);
        assert.deepEqual(loaded.sandbox.programs, { bwrap: "/usr/bin/bwrap" });
    });

    test("personal file alone can disable sandbox when not required", () => {
        const file = writeConfig({ "jig.json": { sandbox: { enabled: false } } });
        const loaded = loadPolicyConfig({ file });
        assert.deepEqual(loaded.problems, []);
        assert.equal(loaded.sandbox.enabled, false);
        assert.equal(loaded.sandbox.required, false);
    });

    test("llmAuth defaults to proxy, parses strictly and tightens only across extends", () => {
        assert.deepEqual(SANDBOX_LLM_AUTH_ORDER, ["proxy", "scoped-credential", "direct"]);
        const defaultFile = writeConfig({ "jig.json": {} });
        assert.equal(loadPolicyConfig({ file: defaultFile }).sandbox.llmAuth, "proxy");

        const invalid = loadPolicyConfig({
            file: writeConfig({ "jig.json": { sandbox: { llmAuth: "oauth" } } }),
        });
        assert.ok(invalid.problems.some((p) => p.key === "sandbox.llmAuth"));
        assert.equal(invalid.sandbox.llmAuth, "proxy");

        const locked = loadPolicyConfig({
            file: writeConfig({
                "corp.json": { sandbox: { llmAuth: "proxy" } },
                "jig.json": { extends: "./corp.json", sandbox: { llmAuth: "direct" } },
            }),
        });
        assert.equal(locked.sandbox.llmAuth, "proxy");
        assert.ok(locked.problems.some((p) => p.key === "sandbox.llmAuth"));

        const scoped = loadPolicyConfig({
            file: writeConfig({
                "corp.json": { sandbox: { llmAuth: "scoped-credential" } },
                "jig.json": { extends: "./corp.json", sandbox: { llmAuth: "direct" } },
            }),
        });
        assert.equal(scoped.sandbox.llmAuth, "scoped-credential");
        assert.ok(scoped.problems.some((p) => p.key === "sandbox.llmAuth"));

        const tightened = loadPolicyConfig({
            file: writeConfig({
                "corp.json": { sandbox: { llmAuth: "direct" } },
                "jig.json": { extends: "./corp.json", sandbox: { llmAuth: "proxy" } },
            }),
        });
        assert.deepEqual(tightened.problems, []);
        assert.equal(tightened.sandbox.llmAuth, "proxy");

        const strictest = loadPolicyConfig({
            file: writeConfig({
                "corp.json": { sandbox: { llmAuth: "scoped-credential" } },
                "team.json": { sandbox: { llmAuth: "proxy" } },
                "jig.json": { extends: ["./corp.json", "./team.json"], sandbox: { llmAuth: "direct" } },
            }),
        });
        assert.equal(strictest.sandbox.llmAuth, "proxy");
        assert.ok(strictest.problems.some((p) => p.key === "sandbox.llmAuth"));
    });

    test("collectSecretReferences finds pass:, file: and env: references while ignoring file:// URLs", () => {
        const refs = collectSecretReferences([
            { jira: { token: "pass:jira/api", cert: "file:~/.certs/client.pem", url: "file:///tmp/not-secret" } },
            { logs: { key: "env:LOGS_KEY" } },
        ]);
        assert.equal(refs.pass, true);
        assert.deepEqual(refs.files, ["~/.certs/client.pem"]);
        assert.deepEqual(refs.variables, ["LOGS_KEY"]);
    });
});
