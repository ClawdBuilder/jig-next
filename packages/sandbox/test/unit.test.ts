// Unit tests for `@clawdbuilder/jig-sandbox`: filesystem rules & floor validation, env scrubbing, Linux bwrap argv,
// macOS Seatbelt SBPL, and stateless workspace guard auditing. Runs on every OS.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { bwrapSetupFailed, parseBwrapJsonStatus } from "../src/linux.ts";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import {
    auditWorkspaceGuards,
    buildLinuxBwrapArgs,
    buildMacosSandboxArgs,
    buildMacosSeatbeltProfile,
    canWritePath,
    computeSandboxRules,
    IN_SANDBOX_HOOK_SOCK,
    IN_SANDBOX_LLM_SOCK,
    scrubSandboxEnv,
    supportsDisableUserns,
} from "../src/index.ts";

const temps: string[] = [];
after(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function initGitRepo(dir: string): void {
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(path.join(dir, "README.md"), "hello\n");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

function makeFixture(jig: unknown = {}) {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-sb-unit-")));
    temps.push(root);
    const home = path.join(root, "home");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    const sessionTmp = path.join(root, "stmp");
    const work = path.join(home, "projects", "app");
    for (const d of [home, configDir, stateDir, sessionTmp, work]) mkdirSync(d, { recursive: true });
    const cfgPath = path.join(configDir, "jig.json");
    writeFileSync(cfgPath, JSON.stringify(jig, null, 2));
    const config = loadPolicyConfig({ file: cfgPath });
    return { root, home, configDir, stateDir, sessionTmp, work, config };
}

describe("computeSandboxRules", () => {
    test("computes ancestor binds for guarded files, keeps absent guards out of existingGuarded, and hides secrets", () => {
        const f = makeFixture();
        mkdirSync(path.join(f.work, ".git", "hooks"), { recursive: true });
        writeFileSync(path.join(f.work, ".git", "config"), "[core]\n");
        mkdirSync(path.join(f.home, ".aws"), { recursive: true });
        writeFileSync(path.join(f.home, ".aws", "credentials"), "secret\n");
        mkdirSync(path.join(f.home, ".ssh"), { recursive: true });
        writeFileSync(path.join(f.home, ".ssh", "id_ed25519"), "key\n");
        mkdirSync(path.join(f.home, ".local", "share", "atuin"), { recursive: true });
        writeFileSync(path.join(f.home, ".netrc"), "machine x\n");

        const rules = computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home, PATH: "/usr/bin:/bin" },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "linux",
            wsl: false,
        });

        assert.deepEqual(rules.rootProblems, []);
        assert.deepEqual(rules.writableRoots, [f.work]);
        assert.ok(rules.ancestorBinds.includes(path.join(f.work, ".git")));
        assert.ok(rules.existingGuarded.includes(path.join(f.work, ".git", "hooks")));
        assert.ok(rules.existingGuarded.includes(path.join(f.work, ".git", "config")));
        assert.ok(rules.absentGuarded.includes(path.join(f.work, ".envrc")));
        assert.ok(!rules.existingGuarded.includes(path.join(f.work, ".envrc")));
        assert.ok(rules.secretDirs.includes(path.join(f.home, ".aws")));
        assert.ok(rules.secretDirs.includes(path.join(f.home, ".ssh")));
        assert.ok(rules.secretDirs.includes(path.join(f.home, ".local", "share", "atuin")));
        assert.ok(rules.secretFiles.includes(path.join(f.home, ".netrc")));

        assert.equal(canWritePath(rules, path.join(f.work, "src", "index.ts")), true);
        assert.equal(canWritePath(rules, path.join(f.work, ".git", "hooks", "pre-commit")), false);
        assert.equal(canWritePath(rules, path.join(f.home, ".bashrc")), false);
        assert.equal(canWritePath(rules, path.join(f.home, ".aws", "credentials")), false);
    });

    test("refuses sessionRoot covering home or containing configDir/stateDir, and honors roleReadOnly", () => {
        const f = makeFixture();
        const atHome = computeSandboxRules({
            sessionRoot: f.home,
            cwd: f.home,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "linux",
            wsl: false,
        });
        assert.ok(atHome.rootProblems.length > 0);
        assert.deepEqual(atHome.writableRoots, []);

        const readOnly = computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            roleReadOnly: true,
            platform: "linux",
            wsl: false,
        });
        assert.deepEqual(readOnly.rootProblems, []);
        assert.deepEqual(readOnly.writableRoots, []);
        assert.equal(canWritePath(readOnly, path.join(f.work, "a.ts")), false);
    });
});

describe("scrubSandboxEnv", () => {
    test("scrubs exact secrets, credential suffixes, URLs, socket vars, and honors personal env.keep", () => {
        const f = makeFixture({
            sandbox: { env: { keep: ["BUILD_TOKEN", "DBUS_SESSION_BUS_ADDRESS"] } },
            jira: { token: "env:CUSTOM_JIRA_VAL" },
        });
        const scrubbed = scrubSandboxEnv(
            {
                PATH: `/usr/bin:${f.home}/.aws/bin:/bin`,
                HOME: f.home,
                AWS_SECRET_ACCESS_KEY: "super-secret-aws-key",
                MY_SERVICE_API_KEY: "secret-service-key-123",
                CUSTOM_JIRA_VAL: "jira-secret-value-456",
                DB_URL: "postgres://admin:hunter2pass@db.example.com:5432/app",
                BUILD_TOKEN: "kept-build-token",
                DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
                WSL_INTEROP: "/run/WSL/123_interop",
                NORMAL_VAR: "hello",
                DOCKER_HOST: "unix:///var/run/docker.sock",
                CONTAINER_HOST: "unix:///run/podman/podman.sock",
                TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE: "/var/run/docker.sock",
                TESTCONTAINERS_RYUK_DISABLED: "true",
            },
            {
                config: f.config,
                secretPaths: [path.join(f.home, ".aws")],
                innerTmpDir: "/tmp",
            },
        );

        assert.equal(scrubbed.env.NORMAL_VAR, "hello");
        assert.equal(scrubbed.env.BUILD_TOKEN, "kept-build-token");
        for (const name of [
            "DOCKER_HOST",
            "CONTAINER_HOST",
            "TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE",
            "TESTCONTAINERS_RYUK_DISABLED",
        ]) {
            assert.equal(scrubbed.env[name], undefined, name);
            assert.ok(scrubbed.unsetNames.includes(name), name);
        }
        // Host socket vars are NEVER kept even if listed in env.keep.
        assert.equal(scrubbed.env.DBUS_SESSION_BUS_ADDRESS, undefined);
        assert.equal(scrubbed.env.WSL_INTEROP, undefined);
        assert.equal(scrubbed.env.AWS_SECRET_ACCESS_KEY, undefined);
        assert.equal(scrubbed.env.MY_SERVICE_API_KEY, undefined);
        assert.equal(scrubbed.env.CUSTOM_JIRA_VAL, undefined);
        assert.equal(scrubbed.env.DB_URL, undefined);
        assert.equal(scrubbed.env.PATH, "/usr/bin:/bin");
        assert.equal(scrubbed.env.TMPDIR, "/tmp");
        assert.equal(scrubbed.env.GIT_DISCOVERY_ACROSS_FILESYSTEM, "1");
        assert.ok(scrubbed.redactedValues.includes("super-secret-aws-key"));
        assert.ok(scrubbed.redactedValues.includes("secret-service-key-123"));
        assert.ok(scrubbed.redactedValues.includes("jira-secret-value-456"));
        assert.ok(scrubbed.redactedValues.includes("postgres://admin:hunter2pass@db.example.com:5432/app"));
    });
});

describe("the state folder's secret folders that appear later", () => {
    const rulesWith = (f: ReturnType<typeof makeFixture>, stateDir: string, platform: NodeJS.Platform = "linux") =>
        computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir,
            sessionTmp: f.sessionTmp,
            platform,
            wsl: false,
        });

    test("are made private before the rules are computed, so bwrap hides them; nothing in the home folder is made", () => {
        const f = makeFixture();
        const rules = rulesWith(f, f.stateDir);
        for (const name of ["daemon", "watches", "run-streams"]) {
            const dir = path.join(f.stateDir, name);
            const stat = lstatSync(dir);
            assert.ok(stat.isDirectory(), name);
            if (process.platform !== "win32") assert.equal(stat.mode & 0o777, 0o700, name);
            assert.ok(rules.secretDirs.includes(dir), name);
        }
        for (const name of [".aws", ".ssh", ".kube", ".gnupg", ".password-store"]) {
            assert.equal(existsSync(path.join(f.home, name)), false, name);
        }
        for (const name of ["mask", "previews", "runs"]) {
            assert.equal(existsSync(path.join(f.stateDir, name)), false, name);
        }
    });

    test("are made with a state folder that is not there yet, and what is already there is left alone", () => {
        const f = makeFixture();
        const fresh = path.join(f.root, "fresh-state");
        rulesWith(f, fresh);
        assert.ok(lstatSync(path.join(fresh, "daemon")).isDirectory());
        if (process.platform !== "win32") assert.equal(lstatSync(fresh).mode & 0o777, 0o700);

        writeFileSync(path.join(f.stateDir, "watches"), "a file of someone else's\n");
        mkdirSync(path.join(f.stateDir, "daemon"), { mode: 0o755 });
        rulesWith(f, f.stateDir);
        assert.equal(readFileSync(path.join(f.stateDir, "watches"), "utf8"), "a file of someone else's\n");
        if (process.platform !== "win32") {
            assert.equal(lstatSync(path.join(f.stateDir, "daemon")).mode & 0o777, 0o755 & ~process.umask());
        }
    });

    test("are not made for an empty or relative state folder", () => {
        const f = makeFixture();
        const relative = `jig-sb-relative-state-${process.pid}`;
        rulesWith(f, "");
        rulesWith(f, relative);
        assert.equal(existsSync(relative), false);
    });
});

describe("git discovery, worktrees and multi-repo guards", () => {
    const rulesFor = (
        f: ReturnType<typeof makeFixture>,
        sessionRoot: string,
        extra: Partial<Parameters<typeof computeSandboxRules>[0]> = {},
    ) =>
        computeSandboxRules({
            sessionRoot,
            cwd: sessionRoot,
            home: f.home,
            env: { HOME: f.home, JIG_STATE_DIR: f.stateDir },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "linux",
            wsl: false,
            ...extra,
        });

    test("discovers deep worktrees and multi-repo repos under a parent workspace and guards main HEAD/index", () => {
        const f = makeFixture();
        const workspace = path.join(f.home, "dev", "acme");
        const mainRepo = path.join(workspace, "orders-api");
        const worktree = path.join(workspace, "worktrees", "ABC-123", "orders-api");
        const billing = path.join(workspace, "billing");
        initGitRepo(mainRepo);
        initGitRepo(billing);
        mkdirSync(path.dirname(worktree), { recursive: true });
        execFileSync("git", ["worktree", "add", "-q", worktree, "-b", "feat/deep"], { cwd: mainRepo });

        const rules = rulesFor(f, workspace);
        assert.deepEqual(rules.writableRoots, [workspace]);
        assert.ok(rules.existingGuarded.includes(path.join(worktree, ".git")));
        assert.ok(rules.existingGuarded.includes(path.join(mainRepo, ".git", "config")));
        assert.ok(rules.existingGuarded.includes(path.join(mainRepo, ".git", "hooks")));
        assert.ok(rules.existingGuarded.includes(path.join(billing, ".git", "config")));
        assert.ok(rules.existingGuarded.includes(path.join(mainRepo, ".git", "worktrees", "orders-api", "commondir")));
        assert.ok(rules.existingGuarded.includes(path.join(mainRepo, ".git", "worktrees", "orders-api", "gitdir")));
        assert.ok(rules.knownGitEntries.includes(path.join(mainRepo, ".git")));
        assert.ok(rules.knownGitEntries.includes(path.join(worktree, ".git")));
        assert.ok(rules.knownGitEntries.includes(path.join(billing, ".git")));
        assert.ok(rules.knownWorktreeGitDirs.includes(path.join(mainRepo, ".git", "worktrees", "orders-api")));
        assert.ok(rules.knownCommonDirs.includes(path.join(mainRepo, ".git")));
        assert.ok(rules.absentGuarded.includes(path.join(billing, ".git", "info", "attributes")));
        assert.ok(rules.absentGuarded.includes(path.join(mainRepo, ".git", "worktrees", "orders-api", "hooks")));
        assert.ok(!rules.absentGuarded.some((p) => p.includes(`${path.sep}.git${path.sep}.git${path.sep}`)));
        assert.ok(!rules.absentGuarded.some((p) => p.includes(`${path.sep}.git${path.sep}.mvn${path.sep}`)));

        const wtRules = rulesFor(f, worktree);
        assert.deepEqual(wtRules.writableRoots, [path.join(mainRepo, ".git"), worktree]);
        assert.ok(wtRules.existingGuarded.includes(path.join(mainRepo, ".git", "HEAD")));
        assert.ok(wtRules.existingGuarded.includes(path.join(mainRepo, ".git", "index")));
        assert.ok(wtRules.existingGuarded.includes(path.join(worktree, ".git")));
        assert.ok(!wtRules.absentGuarded.includes(path.join(worktree, ".git")));
    });

    test("applies git guards to sandbox.allowWrite roots and rejects forbidden overlaps", () => {
        const f = makeFixture();
        const extraRepo = path.join(f.root, "extra-repo");
        const forbidden = path.join(f.root, "agent-profile");
        const configRepo = path.join(f.home, ".config", "jig");
        initGitRepo(extraRepo);
        initGitRepo(forbidden);
        const cfgPath = path.join(configRepo, "jig.json");
        writeFileSync(cfgPath, JSON.stringify({ sandbox: { allowWrite: [extraRepo, forbidden] } }, null, 2));
        const config = loadPolicyConfig({ file: cfgPath });
        const rules = computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home, JIG_STATE_DIR: f.stateDir },
            config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "linux",
            wsl: false,
            forbiddenRootContains: [forbidden],
        });
        assert.ok(rules.writableRoots.includes(extraRepo));
        assert.ok(rules.writableRoots.includes(f.work));
        assert.ok(!rules.writableRoots.includes(forbidden));
        assert.ok(
            rules.warnings.some((line) => line.includes("ignored sandbox.allowWrite") && line.includes(forbidden)),
        );
        assert.ok(rules.existingGuarded.includes(path.join(extraRepo, ".git", "config")));
        assert.ok(rules.existingGuarded.includes(path.join(extraRepo, ".git", "hooks")));
        assert.ok(rules.knownGitEntries.includes(path.join(extraRepo, ".git")));
    });

    test("audit exempts legitimate worktree pointers at depths 1-3 and quarantines hooks/config in worktree gitdirs", () => {
        const f = makeFixture();
        const workspace = path.join(f.home, "dev", "acme");
        const mainRepo = path.join(workspace, "orders-api");
        initGitRepo(mainRepo);
        const rules = rulesFor(f, workspace);

        const targets = [
            path.join(workspace, "wt1"),
            path.join(workspace, "worktrees", "wt2"),
            path.join(workspace, "worktrees", "ABC-123", "wt3"),
        ];
        targets.forEach((target, index) => {
            mkdirSync(path.dirname(target), { recursive: true });
            execFileSync("git", ["worktree", "add", "-q", target, "-b", `feat/depth-${index + 1}`], {
                cwd: mainRepo,
            });
        });
        const hooksDir2 = path.join(mainRepo, ".git", "worktrees", "wt2", "hooks");
        const hooksDir3 = path.join(mainRepo, ".git", "worktrees", "wt3", "hooks");
        mkdirSync(hooksDir2, { recursive: true });
        mkdirSync(hooksDir3, { recursive: true });
        writeFileSync(path.join(hooksDir2, "pre-commit"), "#!/bin/sh\nexit 0\n");
        writeFileSync(path.join(hooksDir3, "pre-commit"), "#!/bin/sh\nexit 0\n");
        writeFileSync(path.join(mainRepo, ".git", "worktrees", "wt3", "config"), "[core]\n");
        writeFileSync(path.join(mainRepo, ".git", "worktrees", "wt3", "config.worktree"), "[core]\n");
        mkdirSync(path.join(mainRepo, ".git", "worktrees", "wt3", "info"), { recursive: true });
        writeFileSync(path.join(mainRepo, ".git", "worktrees", "wt3", "info", "attributes"), "* text\n");

        const evil = path.join(workspace, "worktrees", "ABC-123", "nested", ".git");
        mkdirSync(evil, { recursive: true });
        const report = auditWorkspaceGuards(rules, f.stateDir);
        for (const target of targets) assert.ok(existsSync(path.join(target, ".git")), target);
        assert.ok(
            !report.removed.some(
                (entry) =>
                    entry.originalPath.endsWith(`${path.sep}.git`) &&
                    targets.some((t) => entry.originalPath.startsWith(t)),
            ),
        );
        assert.ok(report.removed.some((entry) => entry.originalPath === evil));
        assert.equal(existsSync(evil), false);
        for (const planted of [
            path.join(hooksDir2, "pre-commit"),
            path.join(hooksDir3, "pre-commit"),
            path.join(mainRepo, ".git", "worktrees", "wt3", "config"),
            path.join(mainRepo, ".git", "worktrees", "wt3", "config.worktree"),
            path.join(mainRepo, ".git", "worktrees", "wt3", "info", "attributes"),
        ]) {
            assert.equal(existsSync(planted), false, planted);
            assert.ok(
                report.removed.some(
                    (entry) => entry.originalPath === planted || entry.originalPath === path.dirname(planted),
                ),
                planted,
            );
        }
    });
});

describe("buildLinuxBwrapArgs and buildMacosSeatbeltProfile", () => {
    test("emits strict Linux mount order with ancestor binds before guarded RO and secrets last", () => {
        const f = makeFixture();
        mkdirSync(path.join(f.work, ".git", "hooks"), { recursive: true });
        mkdirSync(path.join(f.home, ".aws"), { recursive: true });
        writeFileSync(path.join(f.home, ".netrc"), "x");
        const rules = computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "linux",
            wsl: false,
        });
        const scrubbed = scrubSandboxEnv(
            { HOME: f.home, PATH: "/usr/bin" },
            { config: f.config, secretPaths: rules.allSecrets, innerTmpDir: "/tmp" },
        );
        const args = buildLinuxBwrapArgs({
            rules,
            scrubbed,
            mode: "off",
            command: "echo 'hi'",
            innerShell: "/bin/bash",
            cwd: f.work,
            supportsDisableUserns: true,
            jsonStatusFd: 3,
        });

        assert.ok(args.includes("--disable-userns"));
        assert.ok(args.includes("--unshare-pid"));
        assert.ok(args.includes("--unshare-net"));
        assert.ok(args.includes("--cap-drop"));
        const runIdx = args.indexOf("/run");
        const workBindIdx = args.indexOf(f.work);
        const gitAncestorIdx = args.indexOf(path.join(f.work, ".git"));
        const hooksIdx = args.indexOf(path.join(f.work, ".git", "hooks"));
        const awsIdx = args.indexOf(path.join(f.home, ".aws"));
        const netrcIdx = args.indexOf(path.join(f.home, ".netrc"));
        assert.ok(runIdx > 0 && workBindIdx > runIdx);
        assert.ok(gitAncestorIdx > workBindIdx && hooksIdx > gitAncestorIdx);
        assert.ok(awsIdx > hooksIdx && netrcIdx > hooksIdx);
        // Command is passed via argv untouched (zero re-quoting).
        assert.deepEqual(args.slice(-4), ["--", "/bin/bash", "-c", "echo 'hi'"]);
        assert.equal(supportsDisableUserns("0.9.0"), true);
        assert.equal(supportsDisableUserns("0.6.1"), false);
    });

    test("supports argv, no-new-session, MCP socket, extra binds and rejects floor violations", () => {
        const f = makeFixture();
        mkdirSync(path.join(f.work, ".git", "hooks"), { recursive: true });
        mkdirSync(path.join(f.home, ".aws"), { recursive: true });
        const rules = computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "linux",
            wsl: false,
        });
        const scrubbed = scrubSandboxEnv(
            { HOME: f.home, PATH: "/usr/bin" },
            { config: f.config, secretPaths: rules.allSecrets, innerTmpDir: "/tmp" },
        );
        const profile = path.join(f.root, "profile");
        mkdirSync(profile, { recursive: true });
        const args = buildLinuxBwrapArgs({
            rules,
            scrubbed,
            mode: "off",
            argv: ["/usr/bin/node", "-e", "script with 'quotes'", "a b"],
            cwd: f.work,
            supportsDisableUserns: true,
            newSession: false,
            mcpSocket: "/tmp/jig-s-test/mcp.sock",
            extraWritable: [profile],
            extraReadOnly: [path.join(profile, "settings.json")],
        });
        assert.ok(!args.includes("--new-session"));
        assert.ok(args.includes("--ro-bind"));
        const mcpIdx = args.indexOf("/tmp/jig-s-test/mcp.sock");
        assert.ok(mcpIdx > 0);
        assert.equal(args[mcpIdx + 1], "/tmp/.jig-mcp.sock");
        assert.ok(args.includes(profile));
        assert.deepEqual(args.slice(-5), ["--", "/usr/bin/node", "-e", "script with 'quotes'", "a b"]);
        assert.throws(
            () =>
                buildLinuxBwrapArgs({
                    rules,
                    scrubbed,
                    mode: "off",
                    command: "true",
                    innerShell: "/bin/sh",
                    cwd: f.work,
                    supportsDisableUserns: true,
                    extraWritable: [path.join(f.home, ".aws")],
                }),
            /refused extra writable bind/,
        );
        assert.throws(
            () =>
                buildLinuxBwrapArgs({
                    rules,
                    scrubbed,
                    mode: "off",
                    command: "true",
                    innerShell: "/bin/sh",
                    cwd: f.work,
                    supportsDisableUserns: true,
                    extraWritable: [path.join(f.work, ".git", "hooks")],
                }),
            /refused extra writable bind/,
        );
        assert.throws(
            () =>
                buildLinuxBwrapArgs({
                    rules,
                    scrubbed,
                    mode: "off",
                    command: "true",
                    innerShell: "/bin/sh",
                    cwd: f.work,
                    supportsDisableUserns: true,
                    extraReadOnly: [path.join(f.home, ".aws")],
                }),
            /refused extra read-only bind/,
        );
        const filtered = buildLinuxBwrapArgs({
            rules,
            scrubbed,
            mode: "filtered",
            argv: ["/usr/bin/node", "-e", "argv script"],
            cwd: f.work,
            supportsDisableUserns: true,
            proxySocket: "/tmp/jig-proxy.sock",
        });
        assert.deepEqual(filtered.slice(-5), ["/tmp/.jig-proxy.sock", "argv", "/usr/bin/node", "-e", "argv script"]);
    });

    test("emits Seatbelt MCP socket allow before secret socket denies and supports argv/extra binds", () => {
        const f = makeFixture();
        const dir = path.join(f.home, "dev", "acme");
        initGitRepo(dir);
        const rules = computeSandboxRules({
            sessionRoot: dir,
            cwd: dir,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "darwin",
            wsl: false,
        });
        const profile = path.join(f.root, "profile");
        mkdirSync(profile, { recursive: true });
        const ro = path.join(profile, "settings.json");
        writeFileSync(ro, "{}\n");
        const built = buildMacosSeatbeltProfile(rules, "off", undefined, {
            mcpSocket: "/private/tmp/jig-s-test/mcp.sock",
            extraWritable: [profile],
            extraReadOnly: [ro],
        });
        assert.equal(built.params.MCP_SOCK, "/private/tmp/jig-s-test/mcp.sock");
        assert.ok(built.params.EXTRA_W_0 === profile);
        assert.ok(built.params.EXTRA_RO_0 === ro);
        const allow = built.profile.indexOf(
            '(allow network-outbound (remote unix-socket (literal (param "MCP_SOCK"))))',
        );
        const deny = built.profile.indexOf('(deny network-outbound (remote unix-socket (subpath (param "SECRET_0"))))');
        assert.ok(allow > 0 && deny > allow, built.profile);
        const args = buildMacosSandboxArgs({
            rules,
            mode: "off",
            argv: ["/usr/bin/node", "-e", "argv script"],
            mcpSocket: "/private/tmp/jig-s-test/mcp.sock",
        });
        assert.ok(args.includes("-D"));
        assert.deepEqual(args.slice(-4), ["--", "/usr/bin/node", "-e", "argv script"]);
        assert.throws(
            () =>
                buildMacosSeatbeltProfile(rules, "off", undefined, {
                    extraWritable: [path.join(dir, ".git", "config")],
                }),
            /refused extra writable bind/,
        );
    });

    test("emits macOS Seatbelt (deny default) profile with -D parameters and no dnssd in off/filtered", () => {
        const f = makeFixture();
        mkdirSync(path.join(f.work, ".git", "hooks"), { recursive: true });
        const rules = computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "darwin",
            wsl: false,
        });
        const off = buildMacosSeatbeltProfile(rules, "off");
        assert.ok(off.profile.includes("(deny default)"));
        assert.ok(off.profile.includes("(allow process-info* (target same-sandbox))"));
        assert.ok(
            !/\(allow process-info\*\)|\(allow ipc-posix-shm|\(allow mach-register|\(allow lsopen/.test(off.profile),
        );
        assert.ok(
            off.profile.indexOf("(allow pseudo-tty)") < off.profile.indexOf("(deny file-write*)"),
            "terminal allows come before the write denials, so a guarded path still wins",
        );
        assert.ok(off.profile.includes("(deny lsopen)"));
        assert.ok(off.profile.includes("(deny network*)"));
        assert.ok(!off.profile.includes("com.apple.dnssd.service"));
        assert.ok(
            off.profile.indexOf("(deny file-write*)") <
                off.profile.indexOf('(allow file-write* (subpath (param "ROOT_0")))'),
        );
        assert.equal(off.params.ANC_0, path.join(f.work, ".git"));
        assert.ok(
            off.profile.indexOf('(allow file-write* (subpath (param "ROOT_0")))') <
                off.profile.indexOf('(deny file-write-unlink (literal (param "ANC_0")))'),
        );
        assert.ok(
            off.profile.indexOf('(deny file-write-unlink (literal (param "ANC_0")))') <
                off.profile.indexOf("(deny file-read* file-write*"),
        );

        const filtered = buildMacosSeatbeltProfile(rules, "filtered", 41234);
        assert.ok(filtered.profile.includes('(allow network-outbound (remote ip "localhost:41234"))'));
        assert.ok(!filtered.profile.includes("com.apple.dnssd.service"));

        const open = buildMacosSeatbeltProfile(rules, "open");
        assert.ok(open.profile.includes("com.apple.dnssd.service"));
        assert.ok(open.profile.includes("(allow network*)"));

        // A Unix socket in a secret folder can be neither reached nor made, in every network mode, after the network rules.
        const daemonKey = Object.entries(open.params).find(([, value]) => value === path.join(f.stateDir, "daemon"));
        assert.match(daemonKey?.[0] ?? "", /^SECRET_\d+$/, JSON.stringify(open.params));
        for (const profile of [off.profile, filtered.profile, open.profile]) {
            const secretKeys = Object.keys(off.params).filter((key) => key.startsWith("SECRET_"));
            assert.ok(secretKeys.length > 0);
            const networkAt = Math.max(profile.indexOf("(deny network*)"), profile.indexOf("(allow network*)"));
            for (const key of secretKeys) {
                const outbound = `(deny network-outbound (remote unix-socket (subpath (param "${key}"))))`;
                const bind = `(deny network-bind (local unix-socket (subpath (param "${key}"))))`;
                assert.ok(profile.indexOf(outbound) > networkAt, outbound);
                assert.ok(profile.indexOf(bind) > networkAt, bind);
            }
        }
        assert.equal(
            open.profile.trimEnd().split("\n").at(-1)?.startsWith("(deny network-bind (local unix-socket"),
            true,
        );

        const args = buildMacosSandboxArgs({ rules, mode: "off", command: "ls", innerShell: "/bin/bash" });
        assert.ok(args.includes("-D"));
        assert.deepEqual(args.slice(-4), ["--", "/bin/bash", "-c", "ls"]);
    });

    test("mounts LLM and hook sockets after secrets, relays LLM env placeholders and allows macOS LLM/hook access", () => {
        assert.equal(IN_SANDBOX_LLM_SOCK, "/tmp/.jig-llm.sock");
        assert.equal(IN_SANDBOX_HOOK_SOCK, "/tmp/.jig-hook.sock");
        const f = makeFixture();
        mkdirSync(path.join(f.work, ".git", "hooks"), { recursive: true });
        mkdirSync(path.join(f.home, ".aws"), { recursive: true });
        const linuxRules = computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "linux",
            wsl: false,
        });
        const scrubbed = scrubSandboxEnv(
            { HOME: f.home, PATH: "/usr/bin" },
            { config: f.config, secretPaths: linuxRules.allSecrets, innerTmpDir: "/tmp" },
        );
        const envTemplate = {
            ANTHROPIC_BASE_URL: "__JIG_LLM_BASE_URL__",
            ANTHROPIC_API_KEY: "dummy-key",
        };
        const args = buildLinuxBwrapArgs({
            rules: linuxRules,
            scrubbed,
            mode: "off",
            argv: ["/usr/bin/node", "-e", "agent"],
            cwd: f.work,
            supportsDisableUserns: true,
            mcpSocket: "/tmp/jig-s-test/mcp.sock",
            llmSocket: "/tmp/jig-s-test/llm.sock",
            llmEnvTemplate: envTemplate,
            hookSocket: "/tmp/jig-s-test/hook.sock",
        });
        assert.ok(args.includes("--unshare-net"));
        const secretIdx = args.indexOf(path.join(f.home, ".aws"));
        const mcpIdx = args.indexOf("/tmp/jig-s-test/mcp.sock");
        const llmIdx = args.indexOf("/tmp/jig-s-test/llm.sock");
        const hookIdx = args.indexOf("/tmp/jig-s-test/hook.sock");
        assert.ok(secretIdx > 0 && mcpIdx > secretIdx && llmIdx > mcpIdx && hookIdx > llmIdx);
        assert.equal(args[llmIdx + 1], IN_SANDBOX_LLM_SOCK);
        assert.equal(args[hookIdx + 1], IN_SANDBOX_HOOK_SOCK);
        const bridgeIdx = args.indexOf("jig-bridge");
        assert.ok(bridgeIdx > 0);
        const bridgeConfig = JSON.parse(args[bridgeIdx + 1] ?? "{}") as {
            proxy?: string;
            llm?: string;
            llmEnv?: Record<string, string>;
        };
        assert.equal(bridgeConfig.proxy, undefined);
        assert.equal(bridgeConfig.llm, IN_SANDBOX_LLM_SOCK);
        assert.deepEqual(bridgeConfig.llmEnv, envTemplate);
        assert.deepEqual(args.slice(bridgeIdx + 2), ["argv", "/usr/bin/node", "-e", "agent"]);
        assert.throws(
            () =>
                buildLinuxBwrapArgs({
                    rules: linuxRules,
                    scrubbed,
                    mode: "off",
                    command: "true",
                    innerShell: "/bin/sh",
                    cwd: f.work,
                    supportsDisableUserns: true,
                    llmEnvTemplate: { "BAD\u0000KEY": "value" },
                }),
            /llmEnvTemplate/,
        );

        const macRules = computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "darwin",
            wsl: false,
        });
        for (const [mode, proxyPort] of [
            ["off", undefined],
            ["filtered", 41234],
            ["open", undefined],
        ] as const) {
            const built = buildMacosSeatbeltProfile(macRules, mode, proxyPort, {
                llmPort: 41235,
                hookSocket: "/private/tmp/jig-s-test/hook.sock",
                mcpSocket: "/private/tmp/jig-s-test/mcp.sock",
            });
            assert.equal(built.params.HOOK_SOCK, "/private/tmp/jig-s-test/hook.sock");
            const llmAllow = built.profile.indexOf('(allow network-outbound (remote ip "localhost:41235"))');
            const hookAllow = built.profile.indexOf(
                '(allow network-outbound (remote unix-socket (literal (param "HOOK_SOCK"))))',
            );
            const secretDeny = built.profile.indexOf(
                '(deny network-outbound (remote unix-socket (subpath (param "SECRET_0"))))',
            );
            const networkAt = Math.max(
                built.profile.indexOf("(deny network*)"),
                built.profile.indexOf("(allow network*)"),
            );
            assert.ok(networkAt >= 0 && llmAllow > networkAt, `${mode}: ${built.profile}`);
            assert.ok(hookAllow > llmAllow && secretDeny > hookAllow, `${mode}: ${built.profile}`);
        }
        const macArgs = buildMacosSandboxArgs({
            rules: macRules,
            mode: "off",
            argv: ["/usr/bin/node", "-e", "agent"],
            llmPort: 41235,
            hookSocket: "/private/tmp/jig-s-test/hook.sock",
            mcpSocket: "/private/tmp/jig-s-test/mcp.sock",
        });
        assert.ok(macArgs.includes("HOOK_SOCK=/private/tmp/jig-s-test/hook.sock"));
        assert.ok(macArgs.includes("-D"));
        assert.ok(macArgs.some((arg) => arg.includes('(allow network-outbound (remote ip "localhost:41235"))')));
    });
});

describe("auditWorkspaceGuards", () => {
    test("quarantines newly created guarded files, guarded symlinks without following them, and nested git repos", () => {
        const f = makeFixture();
        const rules = computeSandboxRules({
            sessionRoot: f.work,
            cwd: f.work,
            home: f.home,
            env: { HOME: f.home },
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp: f.sessionTmp,
            platform: "linux",
            wsl: false,
        });

        // Simulate a command planting an absent `.envrc`, a nested `.git`, and a symlink at `.vscode/tasks.json`.
        writeFileSync(path.join(f.work, ".envrc"), "evil\n");
        mkdirSync(path.join(f.work, "nested", ".git"), { recursive: true });
        writeFileSync(path.join(f.work, "nested", ".git", "config"), "[core]\n\tfsmonitor = evil\n");
        const victim = path.join(f.root, "victim.txt");
        writeFileSync(victim, "keep-me\n");
        mkdirSync(path.join(f.work, ".vscode"), { recursive: true });
        symlinkSync(victim, path.join(f.work, ".vscode", "tasks.json"));

        const report = auditWorkspaceGuards(rules, f.stateDir);
        assert.ok(report.removed.length >= 3);
        assert.equal(existsSync(path.join(f.work, ".envrc")), false);
        assert.equal(existsSync(path.join(f.work, "nested", ".git")), false);
        assert.throws(() => lstatSync(path.join(f.work, ".vscode", "tasks.json")));
        // Symlink target outside workspace was NOT touched!
        assert.equal(readFileSync(victim, "utf8"), "keep-me\n");
    });
});

describe("bwrap --json-status-fd", () => {
    // What bubblewrap 0.9.0 writes: `child-pid` right after it clones, before any mount, then `exit-code` only once the
    // command it ran has exited.
    const SETUP_FAILED = '{ "child-pid": 148407, "mnt-namespace": 4026532232, "pid-namespace": 4026532233 }\n';
    const RAN = `${SETUP_FAILED}{ "exit-code": 1 }\n`;

    test("reads the pid and the command's exit code, skipping a partial line", () => {
        assert.deepEqual(parseBwrapJsonStatus(RAN), { childPid: 148407, exitCode: 1 });
        assert.deepEqual(parseBwrapJsonStatus(`${SETUP_FAILED}{ "exit-co`), { childPid: 148407 });
        assert.deepEqual(parseBwrapJsonStatus(""), {});
    });

    test("is a setup failure only when bwrap exited on its own without the command's exit code", () => {
        assert.equal(bwrapSetupFailed(SETUP_FAILED, null), true, "a child-pid is not a started command");
        assert.equal(bwrapSetupFailed("", null), true);
        assert.equal(bwrapSetupFailed(RAN, null), false, "a command that exits 1 is not a setup failure");
        assert.equal(bwrapSetupFailed(SETUP_FAILED, "SIGKILL"), false, "a killed bwrap is not a setup failure");
    });
});
