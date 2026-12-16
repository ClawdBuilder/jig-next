// Autostart as `jig status`, `jig daemon status` and `jig doctor` see it: files only, no socket module and no manager
// spawn. The nine doctor findings plus the version-mismatch advice when the unit runs another entry.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { daemonPaths } from "@clawdbuilder/jig-daemon/files";
import {
    renderSystemdUnit,
    serviceEnvironment,
    serviceLayout,
    SYSTEMD_UNIT,
} from "@clawdbuilder/jig-daemon/service-files";
import { serviceNodePath } from "../src/daemon-service-plan.ts";
import { CLI_VERSION } from "../src/version.ts";
import { machine } from "./support.ts";
import type { Machine } from "./support.ts";

const INSTALLED = ["node_modules", "@clawdbuilder", "jig-cli", "dist", "jig.mjs"];

function installedEntry(m: Machine, root = "global"): string {
    return m.put(path.join(m.root, root, "lib", ...INSTALLED), "// installed cli\n");
}

function layoutOf(m: Machine) {
    return serviceLayout({ platform: "linux", home: m.home, env: m.env });
}

function writeUnit(
    m: Machine,
    options: {
        node?: string;
        entry?: string;
        configDir?: string;
        stateDir?: string;
        enabled?: boolean;
        daemonDir?: boolean;
        text?: string;
        port?: number | null;
    } = {},
) {
    const layout = layoutOf(m);
    const entry = options.entry ?? installedEntry(m);
    const node = options.node ?? serviceNodePath(process.execPath, "linux");
    const configDir = options.configDir ?? m.configDir;
    const stateDir = options.stateDir ?? m.stateDir;
    const env =
        options.text === undefined
            ? serviceEnvironment({
                  platform: "linux",
                  env: m.env,
                  home: m.home,
                  cwd: m.cwd,
                  configDir,
                  stateDir,
              }).env
            : {};
    const text =
        options.text ?? renderSystemdUnit({ node, entry, configDir, stateDir, port: options.port ?? null, env });
    mkdirSync(path.dirname(layout.file), { recursive: true });
    writeFileSync(layout.file, text, { mode: 0o600 });
    chmodSync(layout.file, 0o600);
    if (layout.wantsFile !== undefined) {
        try {
            unlinkSync(layout.wantsFile);
        } catch {
            // No link yet.
        }
        if (options.enabled !== false) {
            mkdirSync(path.dirname(layout.wantsFile), { recursive: true });
            symlinkSync(layout.file, layout.wantsFile);
        }
    }
    if (options.daemonDir !== false) {
        mkdirSync(daemonPaths(stateDir).dir, { recursive: true, mode: 0o700 });
        chmodSync(daemonPaths(stateDir).dir, 0o700);
    }
    return { layout, entry, node, text };
}

async function serviceLines(m: Machine, options: Parameters<Machine["run"]>[1] = {}) {
    const result = await m.run(["doctor", "--json"], options);
    const lines = (result.json().lines as Array<Record<string, unknown>>).filter(
        (line) => line.label === "Daemon service",
    );
    return { result, lines };
}

describe("status and daemon status report autostart from the files", () => {
    test("autostart is null in JSON with no service, and statuses carry no service line", async () => {
        const m = machine();
        const status = (await m.run(["status", "--json"])).json();
        assert.equal("autostart" in status, true);
        assert.equal(status.autostart, null);
        const daemon = (await m.run(["daemon", "status", "--json"])).json();
        assert.equal("autostart" in daemon, true);
        assert.equal(daemon.autostart, null);
        assert.doesNotMatch((await m.run(["status"])).stdout, /autostart/);
        assert.doesNotMatch((await m.run(["daemon", "status"])).stdout, /autostart/);
    });

    test("an installed unit appears in status JSON and one text line, with enabled and matchesThisConfig", async () => {
        const m = machine();
        const { layout } = writeUnit(m);
        const expected = {
            manager: "systemd",
            file: layout.file,
            enabled: true,
            matchesThisConfig: true,
        };
        assert.deepEqual((await m.run(["status", "--json"])).json().autostart, expected);
        assert.deepEqual((await m.run(["daemon", "status", "--json"])).json().autostart, expected);
        assert.match((await m.run(["daemon", "status"])).stdout, /autostart  systemd at /);
        const status = await m.run(["status"]);
        assert.match(
            status.stdout,
            new RegExp(`autostart systemd at ${layout.file.replaceAll(".", "\\.")} \\(enabled; this config\\)`),
        );

        rmSync(layout.wantsFile as string);
        const disabled = (await m.run(["status", "--json"])).json().autostart;
        assert.equal(disabled.enabled, false);
        assert.match((await m.run(["status"])).stdout, /\(disabled; this config\)/);
    });

    test("a unit for another config names it in text and matchesThisConfig is false", async () => {
        const m = machine();
        writeUnit(m, {
            configDir: path.join(m.root, "other", "config"),
            stateDir: path.join(m.root, "other", "state"),
        });
        const autostart = (await m.run(["status", "--json"])).json().autostart;
        assert.equal(autostart.matchesThisConfig, false);
        assert.match((await m.run(["daemon", "status"])).stdout, /another config or state folder/);
    });
});

describe("doctor service findings", () => {
    test("marker missing is info; not-regular is info", async () => {
        const m = machine();
        const layout = layoutOf(m);
        mkdirSync(path.dirname(layout.file), { recursive: true });
        writeFileSync(layout.file, "[Unit]\nDescription=not jig\n", { mode: 0o600 });
        const foreign = await serviceLines(m);
        assert.equal(foreign.lines.length, 1);
        assert.equal(foreign.lines[0]?.status, "info");
        assert.match(String(foreign.lines[0]?.detail), /not written by Jig/);
        rmSync(layout.file);
        symlinkSync("/dev/null", layout.file);
        const masked = await serviceLines(m);
        assert.equal(masked.lines.length, 1);
        assert.equal(masked.lines[0]?.status, "info");
        assert.match(String(masked.lines[0]?.detail), /masked unit/);
    });

    test("a missing node or entry is a warning with the install fix", async () => {
        const m = machine();
        writeUnit(m, { node: "/nonexistent/node", entry: "/nonexistent/jig.mjs" });
        const { lines } = await serviceLines(m);
        const missing = lines.find((line) => /no longer exists/.test(String(line.detail)));
        assert.equal(missing?.status, "warn");
        assert.equal(missing?.fix, "Run `jig daemon install`");
        assert.match(String(missing?.detail), /node \/nonexistent\/node.*jig \/nonexistent\/jig\.mjs/);
    });

    test("a node or entry that differs from the running ones is a warning with the install fix", async () => {
        const m = machine();
        const old = m.put(path.join(m.root, "old", "node_modules", "@clawdbuilder", "jig-cli", "dist", "jig.mjs"), "");
        writeUnit(m, { entry: old });
        const current = installedEntry(m, "current");
        const { lines } = await serviceLines(m, { cliEntry: current });
        const differs = lines.find((line) => /runs jig /.test(String(line.detail)));
        assert.equal(differs?.status, "warn");
        assert.equal(differs?.fix, "Run `jig daemon install`");
        assert.match(String(differs?.detail), new RegExp(old.replaceAll(".", "\\.")));
    });

    test("edited bytes are a warning; metadata that cannot be read is a warning", async () => {
        const m = machine();
        const { layout } = writeUnit(m);
        writeFileSync(layout.file, `${readText(layout.file)}\n# edited\n`, { mode: 0o600 });
        const edited = (await serviceLines(m)).lines.find((line) =>
            /differs from what Jig would write/.test(String(line.detail)),
        );
        assert.equal(edited?.status, "warn");
        assert.equal(edited?.fix, "Run `jig daemon install`");

        writeUnit(m, { text: "# Managed by Jig (jig daemon install), format 1\n# jig-service: { not json\n" });
        const corrupt = (await serviceLines(m)).lines.find((line) =>
            /edited or is in an old format/.test(String(line.detail)),
        );
        assert.equal(corrupt?.status, "warn");
        assert.equal(corrupt?.fix, "Run `jig daemon install`");
    });

    test("drop-in folders are a warning, and a missing <state>/daemon is a warning", async () => {
        const m = machine();
        const { layout } = writeUnit(m, { daemonDir: false });
        mkdirSync(path.join(path.dirname(layout.file), `${SYSTEMD_UNIT}.d`), { recursive: true });
        const { lines } = await serviceLines(m);
        const dropin = lines.find((line) => /drop-in folders/.test(String(line.detail)));
        assert.equal(dropin?.status, "warn");
        assert.match(String(dropin?.fix), /Review the drop-ins/);
        const missing = lines.find((line) => /is missing; the service cannot start/.test(String(line.detail)));
        assert.equal(missing?.status, "warn");
        assert.equal(missing?.fix, "Run `jig daemon install`");
    });

    test("a unit for another config or state folder is info naming both, and not enabled is info", async () => {
        const m = machine();
        writeUnit(m, {
            configDir: path.join(m.root, "other", "config"),
            stateDir: path.join(m.root, "other", "state"),
        });
        const other = (await serviceLines(m)).lines.find((line) => /installed for config/.test(String(line.detail)));
        assert.equal(other?.status, "info");
        assert.equal(other?.fix, undefined);
        assert.match(String(other?.detail), /other.*config.*other.*state.*config .*jig.*state /);

        rmSync(path.join(m.home, ".config", "systemd", "user", "jig-daemon.service"));
        writeUnit(m, { enabled: false });
        const disabled = (await serviceLines(m)).lines.find((line) => /not enabled at login/.test(String(line.detail)));
        assert.equal(disabled?.status, "info");
        assert.equal(disabled?.fix, "Run `jig daemon install`");
    });

    test("installed but not running is info with the manager status command and the start fix", async () => {
        const m = machine();
        writeUnit(m);
        const { lines } = await serviceLines(m);
        const notRunning = lines.find((line) => /no Jig daemon is running/.test(String(line.detail)));
        assert.equal(notRunning?.status, "info");
        assert.equal(notRunning?.fix, "Run `jig daemon start`");
        assert.match(String(notRunning?.detail), /systemctl --user status jig-daemon/);
        assert.equal(
            lines.some((line) => line.status === "warn"),
            false,
            JSON.stringify(lines),
        );
    });

    test("a healthy unit adds no Service warning lines when the daemon runs", async () => {
        const m = machine();
        writeUnit(m);
        const state = {
            version: 1,
            pid: process.pid,
            nonce: "n".repeat(24),
            origin: "http://localhost:4321",
            port: 4321,
            stateDir: m.stateDir,
            configDir: m.configDir,
            cliVersion: CLI_VERSION,
            protocol: 3,
            startedAt: "2026-01-02T03:04:05.000Z",
        };
        const file = daemonPaths(m.stateDir).state;
        writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
        chmodSync(file, 0o600);
        const { lines } = await serviceLines(m);
        assert.deepEqual(lines, []);
    });

    test("the version-mismatch fix points to install when the unit entry differs, else restart", async () => {
        const m = machine();
        const old = m.put(path.join(m.root, "old", "node_modules", "@clawdbuilder", "jig-cli", "dist", "jig.mjs"), "");
        writeUnit(m, { entry: old });
        const state = {
            version: 1,
            pid: process.pid,
            nonce: "n".repeat(24),
            origin: "http://localhost:4321",
            port: 4321,
            stateDir: m.stateDir,
            configDir: m.configDir,
            cliVersion: "0.0.1",
            protocol: 3,
            startedAt: "2026-01-02T03:04:05.000Z",
        };
        const file = daemonPaths(m.stateDir).state;
        writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
        chmodSync(file, 0o600);
        const current = installedEntry(m, "current");
        const withService = await m.run(["doctor", "--json"], { cliEntry: current });
        const line = (withService.json().lines as Array<Record<string, unknown>>).find((one) => one.label === "Daemon");
        assert.equal(line?.status, "warn");
        assert.equal(line?.fix, "Run `jig daemon install`");

        writeUnit(m, { entry: current });
        const matches = await m.run(["doctor", "--json"], { cliEntry: current });
        const same = (matches.json().lines as Array<Record<string, unknown>>).find((one) => one.label === "Daemon");
        assert.equal(same?.fix, "Run `jig daemon restart`");
    });
});

function readText(file: string): string {
    return readFileSync(file, "utf8");
}
