// One list of git settings that run a program or redirect a remote, shared by the runtime's git calls and the daemon.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "node:test";
import { isDangerousGitSetting, refusalFromList } from "@clawdbuilder/jig-policy";

/** An entry as `git config --list --null --show-origin --show-scope` writes it. */
const entry = (scope: string, origin: string, key: string, value?: string) =>
    `${scope}\0${origin}\0${key}${value === undefined ? "" : `\n${value}`}\0`;

describe("isDangerousGitSetting", () => {
    test("names settings that run a program or redirect a remote, in any case", () => {
        const settings: Array<[string, string]> = [
            ["core.sshCommand", "ssh -i x"],
            ["core.fsmonitor", "touch marker"],
            ["filter.x.clean", "sh -c evil"],
            ["url.https://evil.example.com/.insteadOf", "https://github.com/"],
            ["alias.st", "!sh -c evil"],
            ["credential.https://example.com.helper", "store"],
        ];
        for (const [key, value] of settings) assert.equal(isDangerousGitSetting(key, value), true, key);
    });

    test("leaves normal settings alone", () => {
        const settings: Array<[string, string]> = [
            ["core.fsmonitor", "false"],
            ["remote.origin.url", "https://example.com/r.git"],
            ["user.name", "Example"],
            ["alias.st", "status"],
            ["branch.main.remote", "origin"],
        ];
        for (const [key, value] of settings) assert.equal(isDangerousGitSetting(key, value), false, key);
    });
});

describe("refusalFromList", () => {
    test("refuses the first dangerous key of the repository's own configuration, with the file and a fix", () => {
        const cwd = "/work/orders-api";
        const listing =
            entry("global", "file:/home/u/.gitconfig", "core.pager", "less") +
            entry("local", "file:.git/config", "remote.origin.url", "https://example.com/r.git") +
            entry("local", "file:.git/config", "filter.x.clean", "touch marker");
        const refusal = refusalFromList(listing, cwd);
        assert.ok(refusal?.startsWith(`${path.resolve(cwd, ".git/config")} sets filter.x.clean`), String(refusal));
        assert.match(refusal ?? "", /git config --unset filter\.x\.clean/);
    });

    test("ignores the global, system and command-line scopes", () => {
        const listing =
            entry("global", "file:/home/u/.gitconfig", "core.sshcommand", "ssh") +
            entry("system", "file:/etc/gitconfig", "core.pager", "less") +
            entry("command", "command line:", "core.fsmonitor", "x");
        assert.equal(refusalFromList(listing, "/w"), undefined);
    });
});
