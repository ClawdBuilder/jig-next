// `jig daemon install | uninstall` and `start | restart` delegation, with a fake service-manager runner and a few real
// daemon processes: preflight refusals, the rendered file preview, confirmations, rollback at every step, both managers,
// and the four delegation refusals.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";
import { daemonPaths } from "@clawdbuilder/jig-daemon/files";
import {
    LAUNCHD_LABEL,
    LAUNCHD_PLIST,
    renderLaunchdPlist,
    renderSystemdUnit,
    serviceLayout,
    SYSTEMD_UNIT,
} from "@clawdbuilder/jig-daemon/service-files";
import { isInstalledServiceEntry, serviceNodePath } from "../src/daemon-service-plan.ts";
import { CLI_VERSION } from "../src/version.ts";
import type { CliOptions } from "../src/index.ts";
import { machine } from "./support.ts";
import type { Machine } from "./support.ts";

const MAIN = path.resolve(import.meta.dirname, "../src/main.ts");
const children: ChildProcess[] = [];
after(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
});

interface Call {
    program: string;
    args: string[];
    timeoutMs: number;
}
interface Reply {
    status?: number | null;
    stdout?: string;
    stderr?: string;
    error?: string;
}
type Handler = (call: Call, index: number) => Reply | undefined;

function runner(handler: Handler) {
    const calls: Call[] = [];
    const run = (program: string, args: readonly string[], timeoutMs: number) => {
        const call: Call = { program, args: [...args], timeoutMs };
        calls.push(call);
        const reply = handler(call, calls.length) ?? { status: 0 };
        return {
            status: reply.status ?? 0,
            stdout: reply.stdout ?? "",
            stderr: reply.stderr ?? "",
            ...(reply.error === undefined ? {} : { error: reply.error }),
        };
    };
    return { calls, run };
}

function installedEntry(m: Machine): string {
    const entry = path.join(m.root, "global", "lib", "node_modules", "@clawdbuilder", "jig-cli", "dist", "jig.mjs");
    m.put(entry, "// the installed CLI\n");
    return entry;
}

function serviceFile(
    m: Machine,
    platform: "linux" | "darwin",
    over: { configDir?: string; stateDir?: string; entry?: string; node?: string } = {},
) {
    const layout = serviceLayout({ platform, home: m.home, env: m.env });
    const entry =
        over.entry ?? path.join(m.root, "global", "lib", "node_modules", "@clawdbuilder", "jig-cli", "dist", "jig.mjs");
    const spec = {
        node: over.node ?? "/usr/bin/node",
        entry,
        configDir: over.configDir ?? m.configDir,
        stateDir: over.stateDir ?? m.stateDir,
        port: null,
        env: { PATH: "/usr/bin:/bin" },
    };
    const text = platform === "darwin" ? renderLaunchdPlist(spec) : renderSystemdUnit(spec);
    mkdirSync(path.dirname(layout.file), { recursive: true });
    writeFileSync(layout.file, text, { mode: 0o600 });
    return { layout, text, spec };
}

function writeReadyState(m: Machine, pid: number, over: Record<string, unknown> = {}): void {
    const dir = daemonPaths(m.stateDir).dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const state = {
        version: 1,
        pid,
        nonce: "n".repeat(24),
        origin: "http://localhost:4321",
        port: 4321,
        stateDir: m.stateDir,
        configDir: m.configDir,
        cliVersion: CLI_VERSION,
        protocol: 3,
        startedAt: "2026-01-02T03:04:05.000Z",
        ...over,
    };
    const file = daemonPaths(m.stateDir).state;
    writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
    chmodSync(file, 0o600);
}

function linuxManagerLayout(m: Machine) {
    return serviceLayout({ platform: "linux", home: m.home, env: m.env });
}

function linuxOk(m: Machine, fragmentOver?: string): Handler {
    const layout = linuxManagerLayout(m);
    return (call) => {
        const args = call.args.slice(1);
        if (args[0] === "show" && args[1] === "-p" && args[2] === "UnitPath") {
            return { status: 0, stdout: "UnitPath=/usr/lib/systemd/user\n" };
        }
        if (args[0] === "show" && args[1] === SYSTEMD_UNIT) {
            return { status: 0, stdout: `FragmentPath=${fragmentOver ?? layout.file}\nDropInPaths=\n` };
        }
        if (args[0] === "daemon-reload" || args[0] === "enable" || args[0] === "restart" || args[0] === "start") {
            return { status: 0 };
        }
        if (args[0] === "reset-failed") return { status: 1, stderr: "Unit not failed" };
        return { status: 0 };
    };
}

function sleeper(): ChildProcess & { pid: number } {
    const child = spawn("sleep", ["60"], { stdio: "ignore" });
    children.push(child);
    return child as ChildProcess & { pid: number };
}

/** Wait for `serve` to print its JSON ready line. */
async function spawnServe(m: Machine, args: string[] = []): Promise<{ child: ChildProcess; said: any }> {
    const child = spawn(process.execPath, [MAIN, "serve", "--json", ...args], {
        cwd: m.cwd,
        env: m.env,
        stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk) => {
        out += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
        err += String(chunk);
    });
    const said = await new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`serve did not start: ${out}${err}`)), 15_000);
        const check = () => {
            try {
                const parsed = JSON.parse(out);
                clearTimeout(timer);
                resolve(parsed);
            } catch {
                // Wait for the rest of the object.
            }
        };
        child.stdout?.on("data", check);
        child.once("exit", (code) => {
            clearTimeout(timer);
            reject(new Error(`serve exited ${code}: ${out}${err}`));
        });
        check();
    });
    return { child, said };
}

describe("preflight and the preview plan", () => {
    test("--dry-run renders the whole unit, lists dropped PATH entries and spawns nothing or writes nothing", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const before = m.tree();
        const dry = await m.run(["daemon", "install", "--dry-run", "--json"], {
            cliEntry: entry,
            env: { ...m.env, PATH: "/usr/bin:/nonexistent:/tmp/here" },
            service: {
                platform: "linux",
                uid: 1000,
                run: () => assert.fail("a dry run must spawn no service manager"),
            },
        });
        assert.equal(dry.code, 0, dry.stderr);
        const json = dry.json();
        const layout = linuxManagerLayout(m);
        assert.equal(json.action, "install");
        assert.equal(json.dryRun, true);
        assert.equal(json.applied, false);
        assert.equal(json.manager, "systemd");
        assert.equal(json.file, layout.file);
        assert.match(json.rendered, /KillMode=process/);
        assert.match(json.rendered, /OOMPolicy=continue/);
        assert.match(json.rendered, /StartLimitIntervalSec=300/);
        assert.match(json.rendered, /RestartPreventExitStatus=78/);
        assert.ok(json.rendered.includes(entry));
        assert.ok(json.rendered.includes(`"serve" "--service" "--config-dir" "${m.configDir}"`));
        assert.deepEqual(
            json.droppedPath.map((one: { entry: string }) => one.entry),
            ["/nonexistent", "/tmp/here"],
        );
        assert.ok(json.warnings.some((line: string) => /enable-linger/.test(line)));
        assert.ok(json.changes.some((change: { target: string }) => change.target.includes("systemctl --user enable")));
        assert.deepEqual(m.tree(), before);
        assert.equal(existsSync(layout.file), false);

        const human = await m.run(["daemon", "install", "--dry-run"], {
            cliEntry: entry,
            env: { ...m.env, PATH: "/usr/bin:/nonexistent" },
            service: { platform: "linux", uid: 1000, run: () => assert.fail("dry run spawned") },
        });
        assert.equal(human.code, 0, human.stderr);
        assert.match(human.stdout, /The service file .*jig-daemon\.service:/);
        assert.match(human.stdout, /ExecStart=".*" ".*" "serve" "--service"/);
        assert.match(human.stdout, /PATH entries left out \(1\):\n {2}\/nonexistent \(does not exist\)/);
        assert.match(human.stdout, /Dry run: nothing was changed\./);
    });

    test("a custom XDG_CONFIG_HOME warns that policy does not cover its unit yet", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const xdg = path.join(m.root, "custom-xdg");
        const result = await m.run(["daemon", "install", "--dry-run", "--json"], {
            cliEntry: entry,
            env: { ...m.env, XDG_CONFIG_HOME: xdg },
            service: { platform: "linux", uid: 1000 },
        });
        assert.equal(result.code, 0, result.stderr);
        assert.ok(result.json().warnings.some((line: string) => /custom XDG_CONFIG_HOME/.test(line)));
        assert.equal(result.json().file, path.join(xdg, "systemd", "user", SYSTEMD_UNIT));
    });

    test("refuses Windows, unsupported platforms, root, source checkouts, npm links, npx, dlx and bunx caches", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const notSpawn = { run: () => assert.fail("preflight refusal must not spawn") };
        const cases: Array<[string[], Partial<CliOptions>, RegExp]> = [
            [
                ["daemon", "install", "--dry-run", "--json"],
                { service: { platform: "win32", uid: 1000, ...notSpawn } },
                /Windows/,
            ],
            [
                ["daemon", "install", "--dry-run", "--json"],
                { service: { platform: "freebsd", uid: 1000, ...notSpawn } },
                /no login service manager/,
            ],
            [
                ["daemon", "install", "--dry-run", "--json"],
                { cliEntry: entry, service: { platform: "linux", uid: 0, ...notSpawn } },
                /not root/,
            ],
            [
                ["daemon", "uninstall", "--dry-run", "--json"],
                { service: { platform: "linux", uid: 0, ...notSpawn } },
                /not root/,
            ],
        ];
        for (const [argv, options, message] of cases) {
            const result = await m.run(argv, options);
            assert.equal(result.code, 1, argv.join(" "));
            assert.match(result.json().error, message);
        }
        const source = m.put(path.join(m.root, "src", "main.ts"), "// source\n");
        const sourceRun = await m.run(["daemon", "install", "--dry-run", "--json"], {
            cliEntry: source,
            service: { platform: "linux", uid: 1000, ...notSpawn },
        });
        assert.equal(sourceRun.code, 1);
        assert.match(sourceRun.json().error, /not an installed @clawdbuilder\/jig-cli package/);
        const npx = m.put(path.join(m.root, "_npx", "abc", "node_modules", ".bin", "jig-v2"), "");
        const npxRun = await m.run(["daemon", "install", "--dry-run", "--json"], {
            cliEntry: npx,
            service: { platform: "linux", uid: 1000, ...notSpawn },
        });
        assert.equal(npxRun.code, 1);
        assert.match(npxRun.json().error, /npx's cache/);
        for (const cache of ["dlx", ".bun", "bunx"]) {
            const file = m.put(
                path.join(m.root, cache, "node_modules", "@clawdbuilder", "jig-cli", "dist", "jig.mjs"),
                "",
            );
            assert.equal(isInstalledServiceEntry(file), false, cache);
            const result = await m.run(["daemon", "install", "--dry-run", "--json"], {
                cliEntry: file,
                service: { platform: "linux", uid: 1000, ...notSpawn },
            });
            assert.equal(result.code, 1, cache);
            assert.match(result.json().error, /not an installed @clawdbuilder\/jig-cli package/);
        }
        assert.equal(isInstalledServiceEntry(entry), true);
    });

    test("refuses a foreign file, a symlink or a masked unit, and a too-long socket path", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const layout = linuxManagerLayout(m);
        mkdirSync(path.dirname(layout.file), { recursive: true });
        writeFileSync(layout.file, "[Unit]\nDescription=hand-written\n", { mode: 0o600 });
        const foreign = await m.run(["daemon", "install", "--dry-run", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000 },
        });
        assert.equal(foreign.code, 1);
        assert.match(foreign.json().error, /not written by Jig/);
        const uninstallForeign = await m.run(["daemon", "uninstall", "--dry-run", "--json"], {
            service: { platform: "linux", uid: 1000 },
        });
        assert.equal(uninstallForeign.code, 1);
        assert.match(uninstallForeign.json().error, /not written by Jig/);
        assert.equal(existsSync(layout.file), true, "a foreign file is left alone");

        unlinkSync(layout.file);
        symlinkSync("/dev/null", layout.file);
        const masked = await m.run(["daemon", "install", "--dry-run", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000 },
        });
        assert.equal(masked.code, 1);
        assert.match(masked.json().error, /masked/);
        const uninstallMasked = await m.run(["daemon", "uninstall", "--dry-run", "--json"], {
            service: { platform: "linux", uid: 1000 },
        });
        assert.equal(uninstallMasked.code, 1);
        assert.match(uninstallMasked.json().error, /masked/);

        unlinkSync(layout.file);
        const longState = path.join(m.root, "x".repeat(120));
        const long = await m.run(["daemon", "install", "--dry-run", "--json"], {
            cliEntry: entry,
            env: { ...m.env, JIG_STATE_DIR: longState },
            service: { platform: "linux", uid: 1000 },
        });
        assert.equal(long.code, 1);
        assert.match(long.json().error, /socket.*shorter than 108/);
    });

    test("refuses a bad daemon section, an open jig ui, a starting daemon and a daemon that does not answer", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const service = { platform: "linux" as const, uid: 1000, run: () => assert.fail("refusal must not spawn") };
        m.settings({ daemon: { port: "high" } });
        const bad = await m.run(["daemon", "install", "--dry-run", "--json"], { cliEntry: entry, service });
        assert.equal(bad.code, 1);
        assert.match(bad.json().error, /daemon\.port must be a whole number/);
        m.settings({});

        mkdirSync(path.join(m.stateDir, "approvals"), { recursive: true, mode: 0o700 });
        const presence = path.join(m.stateDir, "approvals", "workbench.json");
        writeFileSync(presence, JSON.stringify({ version: 1, pid: process.ppid, origin: "http://localhost:5555" }), {
            mode: 0o600,
        });
        chmodSync(presence, 0o600);
        const open = await m.run(["daemon", "install", "--dry-run", "--json"], { cliEntry: entry, service });
        assert.equal(open.code, 1);
        assert.match(open.json().error, /jig-v2 ui.*open.*close it first/);
        unlinkSync(presence);

        const live = sleeper();
        const lock = daemonPaths(m.stateDir).lock;
        mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
        chmodSync(path.dirname(lock), 0o700);
        writeFileSync(lock, JSON.stringify({ version: 1, pid: live.pid, nonce: "l".repeat(24), startedAt: "" }), {
            mode: 0o600,
        });
        const starting = await m.run(["daemon", "install", "--dry-run", "--json"], { cliEntry: entry, service });
        assert.equal(starting.code, 1);
        assert.match(starting.json().error, /is starting.*stop --force/);
        unlinkSync(lock);

        writeReadyState(m, live.pid);
        const mute = await m.run(["daemon", "install", "--dry-run", "--json"], { cliEntry: entry, service });
        assert.equal(mute.code, 1);
        assert.match(mute.json().error, /does not answer.*stop --force/);
    });

    test("shows an edited or other-config service as replaced, naming both folders", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const other = serviceFile(m, "linux", { configDir: "/other/config", stateDir: "/other/state", entry });
        const result = await m.run(["daemon", "install", "--dry-run", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000 },
        });
        assert.equal(result.code, 0, result.stderr);
        const write = result.json().changes.find((change: { kind: string }) => change.kind === "write");
        assert.match(write.summary, /replace the Jig service for config \/other\/config, state \/other\/state/);
        assert.equal(readFileSync(other.layout.file, "utf8"), other.text);
    });

    test("a non-TTY without --yes exits 2 after the plan, spawns only the probe and writes nothing", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const layout = linuxManagerLayout(m);
        const fake = runner(linuxOk(m));
        const result = await m.run(["daemon", "install", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000, run: fake.run },
        });
        assert.equal(result.code, 2);
        assert.match(result.stderr, /no terminal to ask at[\s\S]*--yes/);
        assert.equal(existsSync(layout.file), false);
        assert.deepEqual(
            fake.calls.map((call) => call.args),
            [["--user", "show", "-p", "UnitPath"]],
        );
    });

    test("a declined prompt exits 1 and changes nothing", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const layout = linuxManagerLayout(m);
        const declinedFake = runner(linuxOk(m));
        const declined = await m.run(["daemon", "install"], {
            cliEntry: entry,
            answer: false,
            service: { platform: "linux", uid: 1000, run: declinedFake.run },
        });
        assert.equal(declined.code, 1);
        assert.match(declined.stdout, /Nothing was changed\./);
        assert.equal(existsSync(layout.file), false);
        assert.equal(
            declinedFake.calls.some((call) => call.args.includes("enable")),
            false,
        );
    });
});

describe("linux install and uninstall", () => {
    test("install writes the unit, verifies FragmentPath, enables, resets failed, restarts and waits ready", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const layout = linuxManagerLayout(m);
        const fake = runner((call, index) => {
            const base = linuxOk(m)(call, index);
            if (call.args.includes("restart")) writeReadyState(m, process.pid);
            return base;
        });
        const result = await m.run(["daemon", "install", "--yes", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000, run: fake.run, readyWaitMs: 1000, readyPollMs: 5 },
        });
        assert.equal(result.code, 0, result.stderr);
        const json = result.json();
        assert.equal(json.applied, true);
        assert.equal(json.dryRun, false);
        assert.equal(json.file, layout.file);
        assert.equal(readFileSync(layout.file, "utf8"), json.rendered);
        assert.ok(fake.calls.every((call) => path.isAbsolute(call.program) && call.program.endsWith("systemctl")));
        assert.deepEqual(
            fake.calls.map((call) => call.args),
            [
                ["--user", "show", "-p", "UnitPath"],
                ["--user", "daemon-reload"],
                ["--user", "show", SYSTEMD_UNIT, "-p", "FragmentPath", "-p", "DropInPaths"],
                ["--user", "enable", SYSTEMD_UNIT],
                ["--user", "reset-failed", SYSTEMD_UNIT],
                ["--user", "restart", SYSTEMD_UNIT],
            ],
        );
        assert.equal(lstatSync(layout.file).isFile(), true);
        assert.equal(lstatSync(layout.file).mode & 0o777, 0o600);
    });

    test("--no-start enables only and leaves restart and readiness out", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const fake = runner(linuxOk(m));
        const result = await m.run(["daemon", "install", "--yes", "--no-start", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000, run: fake.run },
        });
        assert.equal(result.code, 0, result.stderr);
        assert.ok(result.json().changes.some((change: { kind: string }) => change.kind === "note"));
        assert.equal(
            fake.calls.some((call) => call.args.includes("restart") || call.args.includes("reset-failed")),
            false,
        );
        assert.equal(
            fake.calls.some((call) => call.args.includes("enable")),
            true,
        );
    });

    test("rolls back the file and reloads on failure at every install step", async () => {
        const steps = ["daemon-reload", "show", "fragment", "dropins", "enable", "restart", "ready"];
        for (const step of steps) {
            for (const hadPrevious of [false, true]) {
                const m = machine();
                const entry = installedEntry(m);
                const layout = linuxManagerLayout(m);
                let previousText: string | null = null;
                if (hadPrevious) {
                    const old = serviceFile(m, "linux", { entry, configDir: "/old/config", stateDir: "/old/state" });
                    previousText = old.text;
                }
                let showCount = 0;
                const calls: Call[] = [];
                const run = (program: string, args: readonly string[], timeoutMs: number) => {
                    const call = { program, args: [...args], timeoutMs };
                    calls.push(call);
                    const a = args.slice(1);
                    let reply: Reply = { status: 0 };
                    if (a[0] === "show" && a[1] === "-p" && a[2] === "UnitPath") {
                        reply = { status: 0, stdout: "UnitPath=/usr/lib/systemd/user\n" };
                    } else if (a[0] === "show" && a[1] === SYSTEMD_UNIT) {
                        showCount += 1;
                        if (step === "show") reply = { status: 1, stderr: "show failed" };
                        else if (step === "fragment" && showCount === 1) {
                            reply = {
                                status: 0,
                                stdout: "FragmentPath=/usr/lib/systemd/user/jig-daemon.service\nDropInPaths=\n",
                            };
                        } else if (step === "dropins") {
                            reply = { status: 0, stdout: `FragmentPath=${layout.file}\nDropInPaths=/tmp/drop.conf\n` };
                        } else reply = { status: 0, stdout: `FragmentPath=${layout.file}\nDropInPaths=\n` };
                    } else if (a[0] === step) {
                        reply = { status: 1, stderr: `${step} failed` };
                    }
                    return { status: reply.status ?? 0, stdout: reply.stdout ?? "", stderr: reply.stderr ?? "" };
                };
                showCount = 0;
                const result = await m.run(["daemon", "install", "--yes", "--json"], {
                    cliEntry: entry,
                    service: {
                        platform: "linux",
                        uid: 1000,
                        run: (program, args, timeoutMs) => run(program, args, timeoutMs) as never,
                        readyWaitMs: 20,
                        readyPollMs: 5,
                        sleep: async () => {},
                    },
                });
                assert.equal(result.code, 1, `${step} hadPrevious=${hadPrevious}`);
                if (previousText === null) assert.equal(existsSync(layout.file), false, `${step} removed`);
                else assert.equal(readFileSync(layout.file, "utf8"), previousText, `${step} restored`);
                assert.ok(calls.filter((call) => call.args.includes("daemon-reload")).length >= 2, `${step} reload`);
                if (step === "ready") assert.match(result.json().error, /journalctl --user -u jig-daemon/);
            }
        }
    });

    test("reinstall replaces an edited file and restarts the unit", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const old = serviceFile(m, "linux", { entry });
        writeFileSync(old.layout.file, `${old.text}# edited by hand\n`, { mode: 0o600 });
        const fake = runner((call, index) => {
            const base = linuxOk(m)(call, index);
            if (call.args.includes("restart")) writeReadyState(m, process.pid);
            return base;
        });
        const result = await m.run(["daemon", "install", "--yes", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000, run: fake.run, readyWaitMs: 1000, readyPollMs: 5 },
        });
        assert.equal(result.code, 0, result.stderr);
        assert.ok(result.json().changes.some((change: { summary: string }) => /edited/.test(change.summary)));
        assert.equal(readFileSync(old.layout.file, "utf8"), result.json().rendered);
        assert.ok(fake.calls.some((call) => call.args.includes("restart")));
    });

    test("uninstall disables --now, removes the unit and wants link, reloads and resets failed; not-loaded is tolerated", async () => {
        const m = machine();
        const { layout } = serviceFile(m, "linux", { entry: installedEntry(m) });
        mkdirSync(path.dirname(layout.wantsFile as string), { recursive: true });
        symlinkSync(layout.file, layout.wantsFile as string);
        const calls: Call[] = [];
        const run = (program: string, args: readonly string[], timeoutMs: number) => {
            calls.push({ program, args: [...args], timeoutMs });
            if (args.includes("disable"))
                return { status: 5, stdout: "", stderr: "Unit jig-daemon.service not loaded.", error: undefined };
            if (args.includes("reset-failed")) return { status: 1, stdout: "", stderr: "not failed", error: undefined };
            return { status: 0, stdout: "", stderr: "", error: undefined };
        };
        const result = await m.run(["daemon", "uninstall", "--yes", "--json"], {
            service: { platform: "linux", uid: 1000, run: run as never },
        });
        assert.equal(result.code, 0, result.stderr);
        assert.equal(result.json().applied, true);
        assert.equal(existsSync(layout.file), false);
        assert.equal(existsSync(layout.wantsFile as string), false);
        assert.deepEqual(
            calls.map((call) => call.args),
            [
                ["--user", "show", "-p", "UnitPath"],
                ["--user", "disable", "--now", SYSTEMD_UNIT],
                ["--user", "daemon-reload"],
                ["--user", "reset-failed", SYSTEMD_UNIT],
            ],
        );
    });

    test("uninstall still removes the marked file when the manager is unreachable, and dry-run spawns nothing", async () => {
        const m = machine();
        const { layout } = serviceFile(m, "linux", { entry: installedEntry(m) });
        const dryCalls: Call[] = [];
        const dry = await m.run(["daemon", "uninstall", "--dry-run", "--json"], {
            service: {
                platform: "linux",
                uid: 1000,
                run: (program, args, timeoutMs) => {
                    dryCalls.push({ program, args: [...args], timeoutMs });
                    return { status: 0 };
                },
            },
        });
        assert.equal(dry.code, 0, dry.stderr);
        assert.equal(dry.json().applied, false);
        assert.match(dry.json().changes[0].target, /disable --now/);
        assert.equal(dryCalls.length, 0);
        assert.equal(existsSync(layout.file), true);

        const calls: Call[] = [];
        const unreachable = await m.run(["daemon", "uninstall", "--yes", "--json"], {
            service: {
                platform: "linux",
                uid: 1000,
                run: (program, args, timeoutMs) => {
                    calls.push({ program, args: [...args], timeoutMs });
                    return { status: 1, stderr: "Failed to connect to bus: No medium found" };
                },
            },
        });
        assert.equal(unreachable.code, 0, unreachable.stderr);
        assert.equal(unreachable.json().applied, true);
        assert.equal(existsSync(layout.file), false);
        assert.equal(calls.length, 1, "only the probe ran");
        assert.ok(
            unreachable.json().warnings.some((line: string) => /could not be reached|Failed to connect/.test(line)),
        );
    });
});

describe("macOS launchd install and uninstall", () => {
    const uid = 501;
    const layoutFor = (m: Machine) => serviceLayout({ platform: "darwin", home: m.home, env: m.env });

    test("install boots out, enables, bootstraps and waits ready, and pre-creates a 0600 truncated service.log", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const layout = layoutFor(m);
        assert.equal(path.basename(layout.file), LAUNCHD_PLIST);
        mkdirSync(daemonPaths(m.stateDir).dir, { recursive: true, mode: 0o700 });
        const log = path.join(daemonPaths(m.stateDir).dir, "service.log");
        writeFileSync(log, "old crash text\n", { mode: 0o600 });
        const calls: Call[] = [];
        const run = (program: string, args: readonly string[], timeoutMs: number) => {
            calls.push({ program, args: [...args], timeoutMs });
            if (args[0] === "print" && args[1] === `gui/${uid}`) return { status: 0 };
            if (args[0] === "print") return { status: 0 };
            if (args[0] === "bootout") return { status: 3, stderr: "not loaded" };
            if (args[0] === "bootstrap") {
                writeReadyState(m, process.pid);
                return { status: 0 };
            }
            return { status: 0 };
        };
        const result = await m.run(["daemon", "install", "--yes", "--json"], {
            cliEntry: entry,
            service: { platform: "darwin", uid, run: run as never, readyWaitMs: 1000, readyPollMs: 5 },
        });
        assert.equal(result.code, 0, result.stderr);
        assert.equal(result.json().manager, "launchd");
        const text = readFileSync(layout.file, "utf8");
        assert.equal(text, result.json().rendered);
        assert.match(text, /<key>Label<\/key>\s*<string>io\.github\.clawdbuilder\.jig-daemon<\/string>/);
        assert.match(text, /<key>RunAtLoad<\/key>\s*<true\/>/);
        assert.match(text, /<key>AbandonProcessGroup<\/key>\s*<true\/>/);
        assert.match(text, /<key>SuccessfulExit<\/key>\s*<false\/>/);
        assert.equal(readFileSync(log, "utf8"), "");
        assert.equal(lstatSync(log).mode & 0o777, 0o600);
        assert.deepEqual(
            calls.map((call) => call.args),
            [
                ["print", `gui/${uid}`],
                ["bootout", `gui/${uid}/${LAUNCHD_LABEL}`],
                ["enable", `gui/${uid}/${LAUNCHD_LABEL}`],
                ["bootstrap", `gui/${uid}`, layout.file],
            ],
        );
        assert.ok(calls.every((call) => call.program === "/bin/launchctl"));
    });

    test("--no-start writes only and does not load the job", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const layout = layoutFor(m);
        const calls: Call[] = [];
        const result = await m.run(["daemon", "install", "--yes", "--no-start", "--json"], {
            cliEntry: entry,
            service: {
                platform: "darwin",
                uid,
                run: (program, args, timeoutMs) => {
                    calls.push({ program, args: [...args], timeoutMs });
                    return { status: 0 };
                },
            },
        });
        assert.equal(result.code, 0, result.stderr);
        assert.equal(existsSync(layout.file), true);
        assert.deepEqual(
            calls.map((call) => call.args),
            [["print", `gui/${uid}`]],
        );
    });

    test("bootstrap retries three times, and a failure rolls back the plist", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const layout = layoutFor(m);
        const calls: Call[] = [];
        const result = await m.run(["daemon", "install", "--yes", "--json"], {
            cliEntry: entry,
            service: {
                platform: "darwin",
                uid,
                sleep: async () => {},
                run: (program, args, timeoutMs) => {
                    calls.push({ program, args: [...args], timeoutMs });
                    if (args[0] === "print") return { status: 0 };
                    if (args[0] === "bootstrap")
                        return { status: 5, stderr: "Bootstrap failed: 5: Input/output error" };
                    return { status: 0 };
                },
            },
        });
        assert.equal(result.code, 1);
        assert.equal(calls.filter((call) => call.args[0] === "bootstrap").length, 3);
        assert.equal(existsSync(layout.file), false);
        assert.match(result.json().error, /launchctl bootstrap/);
    });

    test("uninstall boots out and removes the plist; unreachable manager removes only the plist", async () => {
        const m = machine();
        const { layout } = serviceFile(m, "darwin", { entry: installedEntry(m) });
        const calls: Call[] = [];
        const removed = await m.run(["daemon", "uninstall", "--yes", "--json"], {
            service: {
                platform: "darwin",
                uid,
                run: (program, args, timeoutMs) => {
                    calls.push({ program, args: [...args], timeoutMs });
                    return { status: 0 };
                },
            },
        });
        assert.equal(removed.code, 0, removed.stderr);
        assert.equal(existsSync(layout.file), false);
        assert.deepEqual(
            calls.map((call) => call.args),
            [
                ["print", `gui/${uid}`],
                ["bootout", `gui/${uid}/${LAUNCHD_LABEL}`],
            ],
        );

        serviceFile(m, "darwin", { entry: installedEntry(m) });
        const unreachable = await m.run(["daemon", "uninstall", "--yes", "--json"], {
            service: {
                platform: "darwin",
                uid,
                run: () => ({ status: 1, stderr: "launchd unavailable" }),
            },
        });
        assert.equal(unreachable.code, 0, unreachable.stderr);
        assert.equal(existsSync(layout.file), false);
        assert.ok(unreachable.json().warnings.some((line: string) => /could not be reached/.test(line)));
    });
});

describe("a manual daemon and a running service", () => {
    test("install stops a live manual daemon over its socket before writing the unit", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const { child, said } = await spawnServe(m);
        const sleeperChild = sleeper();
        const fake = runner((call, index) => {
            const base = linuxOk(m)(call, index);
            if (call.args.includes("restart")) writeReadyState(m, sleeperChild.pid);
            return base;
        });
        const result = await m.run(["daemon", "install", "--yes", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000, run: fake.run, readyWaitMs: 1000, readyPollMs: 5 },
        });
        assert.equal(result.code, 0, `${result.stdout}${result.stderr}`);
        assert.ok(result.json().manualDaemon?.pid === said.pid);
        assert.ok(result.json().changes.some((change: { kind: string }) => change.kind === "stop"));
        assert.match(
            result.json().changes.find((change: { kind: string }) => change.kind === "stop").summary,
            /open workbench pages and port/,
        );
        await new Promise<void>((resolve) => {
            if (child.exitCode !== null) resolve();
            else child.once("exit", () => resolve());
        });
        assert.equal(child.exitCode, 0);
    });

    test("install refuses a daemon that is starting or does not answer, and --no-start leaves one alone", async () => {
        const m = machine();
        const entry = installedEntry(m);
        const live = sleeper();
        writeReadyState(m, live.pid);
        const notAnswering = await m.run(["daemon", "install", "--dry-run", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000 },
        });
        assert.equal(notAnswering.code, 1);
        assert.match(notAnswering.json().error, /does not answer.*stop --force/);
        const leaveAlone = await m.run(["daemon", "install", "--dry-run", "--no-start", "--json"], {
            cliEntry: entry,
            service: { platform: "linux", uid: 1000 },
        });
        assert.equal(leaveAlone.code, 0, leaveAlone.stderr);
        assert.equal(leaveAlone.json().manualDaemon, undefined);
    });
});

describe("start and restart delegate to the installed service", () => {
    function scheduled(
        m: Machine,
        platform: "linux" | "darwin",
        entry: string,
        over: { configDir?: string; stateDir?: string; entry?: string } = {},
    ) {
        serviceFile(m, platform, { entry, ...over });
    }

    test("linux start and restart call systemctl --user reset-failed then start/restart, never forking", async () => {
        for (const action of ["start", "restart"] as const) {
            const m = machine();
            const entry = installedEntry(m);
            scheduled(m, "linux", entry);
            const calls: Call[] = [];
            const run = (program: string, args: readonly string[], timeoutMs: number) => {
                calls.push({ program, args: [...args], timeoutMs });
                if (args.includes("UnitPath")) return { status: 0, stdout: "UnitPath=/usr/lib/systemd/user\n" };
                if (args.includes(action)) {
                    writeReadyState(m, process.pid);
                    return { status: 0 };
                }
                return { status: 0 };
            };
            const result = await m.run(["daemon", action, "--json"], {
                cliEntry: entry,
                service: { platform: "linux", uid: 1000, run: run as never, readyWaitMs: 1000, readyPollMs: 5 },
            });
            assert.equal(result.code, 0, result.stderr);
            assert.equal(result.json().started, true);
            assert.equal(result.json().pid, process.pid);
            assert.deepEqual(
                calls.map((call) => call.args),
                [
                    ["--user", "show", "-p", "UnitPath"],
                    ["--user", "reset-failed", SYSTEMD_UNIT],
                    ["--user", action, SYSTEMD_UNIT],
                ],
            );
        }
    });

    test("launchctl kickstarts a loaded job (-k for restart) and bootstraps an unloaded one", async () => {
        for (const outcome of [
            { action: "start" as const, loaded: true, expected: ["kickstart", `gui/501/${LAUNCHD_LABEL}`] },
            { action: "restart" as const, loaded: true, expected: ["kickstart", "-k", `gui/501/${LAUNCHD_LABEL}`] },
            {
                action: "start" as const,
                loaded: false,
                expected: ["bootstrap", "gui/501", ""],
            },
        ]) {
            const m = machine();
            const entry = installedEntry(m);
            const layout = serviceFile(m, "darwin", { entry }).layout;
            const calls: Call[] = [];
            const run = (program: string, args: readonly string[], timeoutMs: number) => {
                calls.push({ program, args: [...args], timeoutMs });
                if (args[0] === "print" && args[1] === "gui/501") return { status: 0 };
                if (args[0] === "print" && args[1] === `gui/501/${LAUNCHD_LABEL}`) {
                    return outcome.loaded ? { status: 0 } : { status: 113, stderr: "Could not find service" };
                }
                if (args[0] === "kickstart" || args[0] === "bootstrap") {
                    writeReadyState(m, process.pid);
                    return { status: 0 };
                }
                return { status: 0 };
            };
            const result = await m.run(["daemon", outcome.action, "--json"], {
                cliEntry: entry,
                service: { platform: "darwin", uid: 501, run: run as never, readyWaitMs: 1000, readyPollMs: 5 },
            });
            assert.equal(result.code, 0, result.stderr);
            const expected = outcome.expected.map((part) => (part === "" ? layout.file : part));
            assert.deepEqual(calls.at(-1)?.args, expected, `${outcome.action} loaded=${outcome.loaded}`);
        }
    });

    test("a port, another unit entry, another config/state or an unreachable manager never silently forks", async () => {
        const notSpawn = { run: () => assert.fail("a refusal must not spawn") };
        {
            const m = machine();
            const entry = installedEntry(m);
            scheduled(m, "linux", entry);
            const result = await m.run(["daemon", "start", "--port", "4800", "--json"], {
                cliEntry: entry,
                service: { platform: "linux", uid: 1000, ...notSpawn },
            });
            assert.equal(result.code, 1);
            assert.match(result.json().error, /jig-v2 daemon install --port 4800/);
        }
        {
            const m = machine();
            const entry = installedEntry(m);
            const old = m.put(
                path.join(m.root, "old", "node_modules", "@clawdbuilder", "jig-cli", "dist", "jig.mjs"),
                "",
            );
            scheduled(m, "linux", entry, { entry: old });
            const result = await m.run(["daemon", "start", "--json"], {
                cliEntry: entry,
                service: { platform: "linux", uid: 1000, ...notSpawn },
            });
            assert.equal(result.code, 1);
            assert.match(result.json().error, /runs .*old.*not .*global.*run `jig-v2 daemon install`/);
        }
        {
            const m = machine();
            const entry = installedEntry(m);
            scheduled(m, "linux", entry, { configDir: "/other/config", stateDir: "/other/state" });
            const fake = runner(() => ({ status: 1, stderr: "Failed to connect to bus" }));
            const result = await m.run(["daemon", "start", "--json"], {
                cliEntry: entry,
                service: { platform: "linux", uid: 1000, run: fake.run },
            });
            // The other-config service is not delegated to; the manual fork then fails because the fake entry is no CLI.
            assert.notEqual(result.code, 0);
            assert.match(result.stderr, /not using|other\/config|manual daemon/);
        }
        for (const action of ["start", "restart"] as const) {
            const m = machine();
            const entry = installedEntry(m);
            scheduled(m, "linux", entry);
            const calls: Call[] = [];
            const result = await m.run(["daemon", action, "--json"], {
                cliEntry: entry,
                service: {
                    platform: "linux",
                    uid: 1000,
                    run: (program, args, timeoutMs) => {
                        calls.push({ program, args: [...args], timeoutMs });
                        return { status: 1, stderr: "Failed to connect to bus: No medium found" };
                    },
                },
            });
            assert.equal(result.code, 1);
            assert.match(result.json().error, /systemd --user is not reachable.*Failed to connect/);
            assert.equal(calls.length, 1);
            assert.equal(
                daemonPaths(m.stateDir).state === undefined || existsSync(daemonPaths(m.stateDir).state),
                false,
            );
        }
    });
});

describe("helpers", () => {
    test("a Homebrew Cellar node maps to <prefix>/opt/node/bin/node when it resolves to the same file", () => {
        const m = machine();
        const prefix = path.join(m.root, "homebrew");
        const cellar = path.join(prefix, "Cellar", "node", "22.0.0", "bin", "node");
        const stable = path.join(prefix, "opt", "node", "bin", "node");
        mkdirSync(path.dirname(cellar), { recursive: true });
        mkdirSync(path.dirname(stable), { recursive: true });
        writeFileSync(cellar, "");
        symlinkSync(cellar, stable);
        assert.equal(serviceNodePath(cellar, "darwin"), stable);
        assert.equal(serviceNodePath(cellar, "linux"), cellar);
    });
});
