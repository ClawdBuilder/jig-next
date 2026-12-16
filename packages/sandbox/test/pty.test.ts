// Real Linux interactive PTY tests for the outer session supervisor: verifies `/dev/tty` opens cleanly without
// `--new-session`, Ctrl-C (`\x03`) reaches the inner agent's SIGINT handler, PTY resize delivers SIGWINCH, SIGTERM
// to the supervisor forwards to the inner agent and cleans up, and nonzero/unreadable `legacy_tiocsti` fails closed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import { probeSandbox } from "../src/index.ts";
import { runOuterSession } from "../src/session.ts";
import { readLegacyTiocsti } from "../src/session-env.ts";

const REQUIRE_SANDBOX = process.env.JIG_REQUIRE_SANDBOX === "1";
const probe = await probeSandbox();
const hasPython =
    process.platform === "linux" &&
    spawnSync("python3", ["-c", "import pty, fcntl, termios"], { encoding: "utf8" }).status === 0;
const tiocsti = process.platform === "linux" ? readLegacyTiocsti() : undefined;
const SKIP_REASON =
    process.platform !== "linux"
        ? "Linux interactive PTY test"
        : !probe.ok
          ? REQUIRE_SANDBOX
              ? false
              : `OS sandbox unavailable (${probe.reason ?? "unsupported"})`
          : !hasPython
            ? "python3 pty module unavailable"
            : tiocsti !== "0"
              ? `legacy_tiocsti is ${JSON.stringify(tiocsti)}, not "0"`
              : false;

const SESSION_MOD = path.resolve(import.meta.dirname, "../src/session.ts");
const POLICY_MOD = path.resolve(import.meta.dirname, "../../policy/src/index.ts");
const temps: string[] = [];
after(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setupPtyFixture() {
    const tempBase = existsSync("/tmp") ? "/tmp" : tmpdir();
    const root = realpathSync(mkdtempSync(path.join(tempBase, "jig-pty-test-")));
    temps.push(root);
    const home = path.join(root, "home");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    const workspace = path.join(home, "dev", "acme");
    const tools = path.join(home, "tools");
    const attestDir = path.join(home, "attest");
    for (const dir of [home, configDir, stateDir, workspace, tools, attestDir]) mkdirSync(dir, { recursive: true });
    const cfgPath = path.join(configDir, "jig.json");
    writeFileSync(cfgPath, "{}\n");
    const nodeShim = path.join(tools, "node");
    writeFileSync(nodeShim, `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o700 });
    chmodSync(nodeShim, 0o700);
    return { root, home, configDir, stateDir, workspace, tools, attestDir, cfgPath, nodeShim };
}

const PTY_DRIVER = `
import fcntl, os, pty, select, signal, struct, subprocess, sys, termios, time

mode, marker_file, result_file, cmd_node, runner_script, *rest = sys.argv[1:]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))

def preexec():
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)

proc = subprocess.Popen(
    [cmd_node, runner_script, *rest],
    stdin=slave,
    stdout=slave,
    stderr=slave,
    preexec_fn=preexec,
    close_fds=True,
)
os.close(slave)

buf = b""
def drain(seconds):
    global buf
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([master], [], [], 0.05)
        if not r:
            if proc.poll() is not None:
                break
            continue
        try:
            chunk = os.read(master, 4096)
            if not chunk:
                break
            buf += chunk
        except OSError:
            break

deadline = time.time() + 10.0
while time.time() < deadline:
    drain(0.05)
    if os.path.exists(result_file) and b"READY" in open(result_file, "rb").read():
        break

if mode == "ctrlc-winch":
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    os.kill(proc.pid, signal.SIGWINCH)
    time.sleep(0.3)
    os.write(master, b"\\x03")
    proc.wait(timeout=10)
elif mode == "sigterm":
    os.kill(proc.pid, signal.SIGTERM)
    proc.wait(timeout=10)

drain(0.2)
os.close(master)
sys.stdout.write(f"EXIT={proc.returncode}\\n")
`;

const SUPERVISOR_SCRIPT = `
import { loadPolicyConfig } from ${JSON.stringify(POLICY_MOD)};
import { runOuterSession } from ${JSON.stringify(SESSION_MOD)};

const [cfgPath, workspace, home, configDir, stateDir, nodeShim, agentScript, markerFile, resultFile] = process.argv.slice(2);
const config = loadPolicyConfig({ file: cfgPath });
const result = await runOuterSession({
    sessionRoot: workspace,
    cwd: workspace,
    home,
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home + "/.config", JIG_STATE_DIR: stateDir },
    config,
    configDir,
    stateDir,
    agent: "generic",
    argv: [nodeShim, agentScript, resultFile],
    nodePath: nodeShim,
    markerFile,
    interactive: true,
});
process.exit(result.code ?? (result.signal ? 128 : 0));
`;

const INTERACTIVE_AGENT = `
import { appendFileSync, closeSync, openSync } from "node:fs";

const [resultFile] = process.argv.slice(2);
const log = (line) => appendFileSync(resultFile, line + "\\n");

try {
    const fd = openSync("/dev/tty", "r");
    closeSync(fd);
    log("TTY=OK");
} catch (error) {
    log("TTY=ERR_" + (error.code ?? error.name));
}

process.on("SIGWINCH", () => {
    log("WINCH=OK");
});
process.on("SIGINT", () => {
    log("SIGINT=OK");
    process.exit(0);
});
process.on("SIGTERM", () => {
    log("SIGTERM=OK");
    process.exit(0);
});

log("READY");
setTimeout(() => {
    log("TIMEOUT");
    process.exit(9);
}, 15_000);
`;

describe("Linux interactive outer session PTY", { skip: SKIP_REASON }, () => {
    test("opens /dev/tty, forwards SIGWINCH and delivers Ctrl-C SIGINT to the inner agent", () => {
        const f = setupPtyFixture();
        const runner = path.join(f.tools, "supervisor.mjs");
        const agent = path.join(f.tools, "tty-agent.mjs");
        const driver = path.join(f.tools, "pty-driver.py");
        const markerFile = path.join(f.attestDir, "session.json");
        const resultFile = path.join(f.workspace, "pty-result.txt");
        writeFileSync(runner, SUPERVISOR_SCRIPT);
        writeFileSync(agent, INTERACTIVE_AGENT);
        writeFileSync(driver, PTY_DRIVER);

        const ran = spawnSync(
            "python3",
            [
                driver,
                "ctrlc-winch",
                markerFile,
                resultFile,
                process.execPath,
                runner,
                f.cfgPath,
                f.workspace,
                f.home,
                f.configDir,
                f.stateDir,
                f.nodeShim,
                agent,
                markerFile,
                resultFile,
            ],
            { encoding: "utf8", timeout: 25_000 },
        );
        assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
        assert.match(ran.stdout, /EXIT=0/, ran.stdout);
        const lines = readFileSync(resultFile, "utf8").trim().split("\n");
        assert.ok(lines.includes("TTY=OK"), lines.join(", "));
        assert.ok(lines.includes("WINCH=OK"), lines.join(", "));
        assert.ok(lines.includes("SIGINT=OK"), lines.join(", "));
        assert.equal(existsSync(markerFile), false, "attestation marker cleaned up on exit");
    });

    test("forwards SIGTERM from the host supervisor to the inner agent and cleans up", () => {
        const f = setupPtyFixture();
        const runner = path.join(f.tools, "supervisor.mjs");
        const agent = path.join(f.tools, "tty-agent.mjs");
        const driver = path.join(f.tools, "pty-driver.py");
        const markerFile = path.join(f.attestDir, "session.json");
        const resultFile = path.join(f.workspace, "term-result.txt");
        writeFileSync(runner, SUPERVISOR_SCRIPT);
        writeFileSync(agent, INTERACTIVE_AGENT);
        writeFileSync(driver, PTY_DRIVER);

        const ran = spawnSync(
            "python3",
            [
                driver,
                "sigterm",
                markerFile,
                resultFile,
                process.execPath,
                runner,
                f.cfgPath,
                f.workspace,
                f.home,
                f.configDir,
                f.stateDir,
                f.nodeShim,
                agent,
                markerFile,
                resultFile,
            ],
            { encoding: "utf8", timeout: 25_000 },
        );
        assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
        assert.match(ran.stdout, /EXIT=0/, ran.stdout);
        const lines = readFileSync(resultFile, "utf8").trim().split("\n");
        assert.ok(lines.includes("TTY=OK"), lines.join(", "));
        assert.ok(lines.includes("SIGTERM=OK"), lines.join(", "));
        assert.equal(existsSync(markerFile), false, "attestation marker cleaned up on SIGTERM");
    });

    test("refuses interactive mode fail-closed when legacy_tiocsti is nonzero or unreadable", async () => {
        const f = setupPtyFixture();
        const config = loadPolicyConfig({ file: f.cfgPath });
        for (const value of ["1", undefined]) {
            await assert.rejects(
                () =>
                    runOuterSession({
                        sessionRoot: f.workspace,
                        home: f.home,
                        env: { ...process.env, HOME: f.home, JIG_STATE_DIR: f.stateDir },
                        config,
                        configDir: f.configDir,
                        stateDir: f.stateDir,
                        agent: "generic",
                        argv: [f.nodeShim, "-e", "process.exit(0)"],
                        nodePath: f.nodeShim,
                        platform: "linux",
                        interactive: true,
                        readTiocsti: () => value,
                        probeFn: async () => ({ ok: true, backend: "bwrap", program: "/bin/true" }),
                    }),
                /legacy_tiocsti/,
            );
        }
    });
});
