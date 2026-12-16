// The daemon's service files without a manager: the exact unit and plist, every escaper (and what is refused), the
// durable environment and PATH, the marker and inspection, and the `--watch` child ending on stdin EOF.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { serviceRefusalExitCode } from "../../cli/src/commands/serve.ts";
import {
    existingDropInDirs,
    existingDropInFiles,
    filterServicePath,
    inspectServiceFile,
    LAUNCHD_LABEL,
    LAUNCHD_PLIST,
    parseServiceMetadata,
    renderLaunchdPlist,
    renderServiceFile,
    renderSystemdUnit,
    serviceEnvironment,
    serviceLayout,
    SERVICE_MARKER,
    SERVICE_LOG_NAME,
    systemdEnvironmentEntry,
    systemdExecArgument,
    systemdWorkingDirectory,
    SYSTEMD_UNIT,
    xmlEscape,
} from "../src/service-files.ts";

const roots: string[] = [];
const children: ChildProcess[] = [];
after(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), "jig-service-files-"));
    roots.push(root);
    return root;
}

const SPEC = {
    node: "/usr/local/bin/node",
    entry: "/usr/local/lib/node_modules/@clawdbuilder/jig-cli/dist/jig.mjs",
    configDir: "/home/dev/.config/jig",
    stateDir: "/home/dev/.local/state/jig",
    port: null,
    env: {
        JIG_CONFIG_DIR: "/home/dev/.config/jig",
        JIG_STATE_DIR: "/home/dev/.local/state/jig",
        PATH: "/usr/local/bin:/usr/bin",
    },
};

describe("the systemd unit", () => {
    test("is the exact golden unit: private, bounded restarts, process-only kill and OOM continue", () => {
        const expected = `# ${SERVICE_MARKER}
# jig-service: {"node":"/usr/local/bin/node","entry":"/usr/local/lib/node_modules/@clawdbuilder/jig-cli/dist/jig.mjs","configDir":"/home/dev/.config/jig","stateDir":"/home/dev/.local/state/jig","port":null}
[Unit]
Description=Jig daemon
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
Type=exec
ExecStart="/usr/local/bin/node" "/usr/local/lib/node_modules/@clawdbuilder/jig-cli/dist/jig.mjs" "serve" "--service" "--config-dir" "/home/dev/.config/jig"
WorkingDirectory=/home/dev/.local/state/jig/daemon
Environment="JIG_CONFIG_DIR=/home/dev/.config/jig"
Environment="JIG_STATE_DIR=/home/dev/.local/state/jig"
Environment="PATH=/usr/local/bin:/usr/bin"
UnsetEnvironment=NODE_OPTIONS NODE_PATH LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT BROWSER
UMask=0077
KillMode=process
OOMPolicy=continue
Restart=on-failure
RestartSec=5
RestartPreventExitStatus=78

[Install]
WantedBy=default.target
`;
        assert.equal(renderSystemdUnit(SPEC), expected);
    });

    test("passes `--port` when one is set, and reads the metadata back", () => {
        const text = renderSystemdUnit({ ...SPEC, port: 4800 });
        assert.match(text, /ExecStart=.*"--port" "4800"/);
        assert.deepEqual(parseServiceMetadata(text), {
            node: SPEC.node,
            entry: SPEC.entry,
            configDir: SPEC.configDir,
            stateDir: SPEC.stateDir,
            port: 4800,
        });
    });

    test("is verified by `systemd-analyze --user verify` when it is available", () => {
        const probe = spawnSync("systemd-analyze", ["--version"], { encoding: "utf8" });
        if (probe.error !== undefined || probe.status !== 0) return;
        const root = tempRoot();
        const configDir = path.join(root, "config dir");
        const stateDir = path.join(root, "state dir");
        mkdirSync(configDir);
        mkdirSync(path.join(stateDir, "daemon"), { recursive: true });
        const file = path.join(root, SYSTEMD_UNIT);
        writeFileSync(file, renderSystemdUnit({ ...SPEC, node: process.execPath, configDir, stateDir }));
        const checked = spawnSync("systemd-analyze", ["--user", "verify", file], { encoding: "utf8" });
        assert.equal(checked.status, 0, `${checked.stdout}${checked.stderr}`);
    });
});

describe("the launchd plist", () => {
    test("is the exact golden plist: XML-safe metadata, empty loader variables, own log, abandoned group", () => {
        const expected = `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${SERVICE_MARKER} -->
<!-- jig-service: {"node":"/usr/local/bin/node","entry":"/usr/local/lib/node_modules/@clawdbuilder/jig\\u002dcli/dist/jig.mjs","configDir":"/home/dev/.config/jig","stateDir":"/home/dev/.local/state/jig","port":null} -->
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>io.github.clawdbuilder.jig-daemon</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/local/bin/node</string>
        <string>/usr/local/lib/node_modules/@clawdbuilder/jig-cli/dist/jig.mjs</string>
        <string>serve</string>
        <string>--service</string>
        <string>--config-dir</string>
        <string>/home/dev/.config/jig</string>
    </array>
    <key>WorkingDirectory</key>
    <string>/home/dev/.local/state/jig/daemon</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>DYLD_INSERT_LIBRARIES</key>
        <string></string>
        <key>DYLD_LIBRARY_PATH</key>
        <string></string>
        <key>JIG_CONFIG_DIR</key>
        <string>/home/dev/.config/jig</string>
        <key>JIG_STATE_DIR</key>
        <string>/home/dev/.local/state/jig</string>
        <key>NODE_OPTIONS</key>
        <string></string>
        <key>NODE_PATH</key>
        <string></string>
        <key>PATH</key>
        <string>/usr/local/bin:/usr/bin</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>AbandonProcessGroup</key>
    <true/>
    <key>Umask</key>
    <integer>63</integer>
    <key>StandardOutPath</key>
    <string>/home/dev/.local/state/jig/daemon/${SERVICE_LOG_NAME}</string>
    <key>StandardErrorPath</key>
    <string>/home/dev/.local/state/jig/daemon/${SERVICE_LOG_NAME}</string>
</dict>
</plist>
`;
        assert.equal(renderLaunchdPlist(SPEC), expected);
        assert.equal(renderServiceFile("darwin", SPEC), expected);
    });

    test("a plist lints with plutil on macOS", { skip: process.platform !== "darwin" }, () => {
        const root = tempRoot();
        const file = path.join(root, LAUNCHD_PLIST);
        writeFileSync(
            file,
            renderLaunchdPlist({ ...SPEC, configDir: "/home/dev/a&b<c>d'e\"f", entry: "/x/a--b/jig.mjs" }),
        );
        const lint = spawnSync("plutil", ["-lint", file], { encoding: "utf8" });
        assert.equal(lint.status, 0, `${lint.stdout}${lint.stderr}`);
    });
});

describe("escaping and refusal", () => {
    test("systemd quotes ExecStart arguments, doubles % and $, and escapes backslash and quote", () => {
        const bs = String.fromCharCode(92);
        const ph = String.fromCharCode(36) + "{X}";
        const a = `a b%${'"'}${"$"}${bs}${ph}`;
        assert.equal(systemdExecArgument(a), `"a b%%${bs}"` + "$$" + bs.repeat(2) + "$$" + "{X}" + '"');
        const b = `/a b/c%$` + bs + '"' + ph;
        assert.equal(systemdExecArgument(b), '"/a b/c%%$$' + bs.repeat(3) + '"' + "$$" + "{X}" + '"');
        assert.equal(systemdEnvironmentEntry("X", `a b%${"$"}"${bs}`), '"X=a b%%$' + bs + '"' + bs.repeat(2) + '"');
        assert.equal(systemdWorkingDirectory(`/a b/%${"$"}${bs}c`), "/a b/%%$" + bs + "c");
        assert.equal(xmlEscape("a&<>\"'"), "a&amp;&lt;&gt;&quot;&apos;");
        assert.equal(xmlEscape(""), "");
    });

    test("paths with spaces, %, $, quotes, backslashes, XML entities and -- render and inspect back", () => {
        const spec = {
            node: '/opt/node v/"bin"/node',
            entry: "/opt/jig & <x>/a--b/$" + "{X}/jig.mjs",
            configDir: '/home/dev/cfg dir/%cost$/a"b\\c',
            stateDir: "/home/dev/state & <x>/a--b",
            port: 0,
            env: {
                PATH: '/opt/a b/%$/a"b\\c',
                JIG_CONFIG_DIR: '/home/dev/cfg dir/%cost$/a"b\\c',
                JIG_STATE_DIR: "/home/dev/state & <x>/a--b",
            },
        };
        const unit = renderSystemdUnit(spec);
        assert.match(unit, /ExecStart="\/opt\/node v\/\\"bin\\"\/node"/);
        assert.match(unit, /"\/home\/dev\/cfg dir\/%%cost\$\$\/a\\"b\\\\c"/);
        assert.doesNotMatch(unit, /\n.*\n.*\n.*[\x00-\x09]/);
        assert.match(unit, /WorkingDirectory=\/home\/dev\/state & <x>\/a--b\/daemon/);
        const parsed = parseServiceMetadata(unit);
        assert.equal(parsed?.entry, spec.entry);
        assert.equal(parsed?.port, 0);
        const plist = renderLaunchdPlist(spec);
        assert.match(plist, /&amp; &lt;x&gt;\/a--b/);
        assert.match(plist, /&quot;bin&quot;/);
        const comment = plist.split("\n").find((line) => line.includes("jig-service:")) ?? "";
        assert.doesNotMatch(comment.slice(comment.indexOf("{"), comment.lastIndexOf("}") + 1), /--/);
        assert.match(comment, /\\u002d/);
        assert.equal(parseServiceMetadata(plist)?.entry, spec.entry);
        assert.deepEqual(parseServiceMetadata(renderServiceFile("linux", spec)), parsed);
    });

    test("refuses control characters everywhere and an executable with a systemd prefix", () => {
        const bad = ["a\x00b", "a\nb", "a\rb", "a\tb", "a\x1fb", "a\x7fb", "a\x85b"];
        for (const value of bad) {
            assert.throws(() => systemdExecArgument(value), /control characters|one line/, JSON.stringify(value));
            assert.throws(() => systemdEnvironmentEntry("X", value), /one line/, JSON.stringify(value));
            assert.throws(() => systemdWorkingDirectory(`/a${value}b`), /one line/, JSON.stringify(value));
            assert.throws(() => xmlEscape(value), /control characters|one line/, JSON.stringify(value));
        }
        for (const prefix of ["@", "-", "+", "!", ":"]) {
            assert.throws(
                () => renderSystemdUnit({ ...SPEC, node: `${prefix}/usr/bin/node` }),
                /node path may not start|absolute/,
                prefix,
            );
        }
        assert.throws(() => systemdExecArgument(""), /1 to/);
    });
});

describe("paths and inspection", () => {
    test("uses the XDG config folder on Linux and Library/LaunchAgents on macOS", () => {
        const linux = serviceLayout({ platform: "linux", home: "/home/dev", env: {} });
        assert.equal(linux.file, `/home/dev/.config/systemd/user/${SYSTEMD_UNIT}`);
        assert.equal(linux.wantsFile, `/home/dev/.config/systemd/user/default.target.wants/${SYSTEMD_UNIT}`);
        const custom = serviceLayout({ platform: "linux", home: "/home/dev", env: { XDG_CONFIG_HOME: "/x/cfg" } });
        assert.equal(custom.file, `/x/cfg/systemd/user/${SYSTEMD_UNIT}`);
        const relative = serviceLayout({ platform: "linux", home: "/home/dev", env: { XDG_CONFIG_HOME: "rel" } });
        assert.equal(relative.file, `/home/dev/.config/systemd/user/${SYSTEMD_UNIT}`);
        const mac = serviceLayout({ platform: "darwin", home: "/Users/dev" });
        assert.equal(mac.file, `/Users/dev/Library/LaunchAgents/${LAUNCHD_PLIST}`);
        assert.equal(mac.label, LAUNCHD_LABEL);
        assert.equal(mac.manager, "launchd");
    });

    test("an absent, foreign, marked, edited, symlinked, masked and non-regular file are told apart without following links", () => {
        const root = tempRoot();
        const file = path.join(root, SYSTEMD_UNIT);
        assert.equal(inspectServiceFile(file).status, "absent");
        writeFileSync(file, "[Unit]\nDescription=not jig\n");
        assert.equal(inspectServiceFile(file).status, "foreign");
        const good = renderSystemdUnit(SPEC);
        writeFileSync(file, good);
        const marked = inspectServiceFile(file);
        assert.equal(marked.status, "marked");
        if (marked.status === "marked") {
            assert.equal(marked.text, good);
            assert.equal(marked.metadata?.entry, SPEC.entry);
        }
        writeFileSync(file, `${good}\n# edited\n`);
        const edited = inspectServiceFile(file);
        assert.equal(edited.status, "marked");
        if (edited.status === "marked") assert.notEqual(edited.text, good);
        writeFileSync(file, `# ${SERVICE_MARKER}\n# jig-service: { not json\n`);
        const corrupt = inspectServiceFile(file);
        assert.equal(corrupt.status, "marked");
        if (corrupt.status === "marked") assert.equal(corrupt.metadata, undefined);

        const maskedLink = path.join(root, "masked.service");
        symlinkSync("/dev/null", maskedLink);
        const masked = inspectServiceFile(maskedLink);
        assert.equal(masked.status, "not-regular");
        if (masked.status === "not-regular") assert.match(masked.reason, /masked unit.*\/dev\/null/);
        const link = path.join(root, "link.service");
        symlinkSync(file, link);
        const symlink = inspectServiceFile(link);
        assert.equal(symlink.status, "not-regular");
        if (symlink.status === "not-regular") assert.equal(symlink.reason, "it is a symbolic link");
        mkdirSync(link + ".dir");
        assert.equal(inspectServiceFile(link + ".dir").status, "not-regular");
    });

    test("drop-in folders and .conf files are found", () => {
        const root = tempRoot();
        mkdirSync(path.join(root, "systemd", "user", "jig-daemon.service.d"), { recursive: true });
        mkdirSync(path.join(root, "systemd", "user.control", "jig-daemon.service.d"), { recursive: true });
        const layout = serviceLayout({
            platform: "linux",
            home: root,
            env: { XDG_CONFIG_HOME: path.join(root, "cfg") },
        });
        const custom = {
            ...layout,
            dropInDirs: [
                path.join(root, "systemd", "user", "jig-daemon.service.d"),
                path.join(root, "systemd", "user.control", "jig-daemon.service.d"),
                path.join(root, "missing", "jig-daemon.service.d"),
            ],
        };
        assert.deepEqual(existingDropInDirs(custom), custom.dropInDirs.slice(0, 2));
        assert.deepEqual(existingDropInFiles(custom), []);
        writeFileSync(path.join(custom.dropInDirs[1] as string, "override.conf"), "[Service]\nExecStart=/bin/false\n");
        assert.deepEqual(existingDropInFiles(custom), [path.join(custom.dropInDirs[1] as string, "override.conf")]);
    });
});

describe("the durable environment and PATH", () => {
    const probeMap = (present: Record<string, "ok" | "world" | "file">) => (entry: string) => {
        const kind = present[entry];
        return {
            exists: kind !== undefined,
            directory: kind === "ok" || kind === "world",
            worldWritable: kind === "world",
        };
    };

    test("keeps only absolute, existing, non-world-writable folders outside temp roots and drops the rest by name", () => {
        const present = {
            "/usr/bin": "ok" as const,
            "/home/dev/.local/bin": "ok" as const,
            "/home/dev": "ok" as const,
            "/usr/local/bin": "world" as const,
            "/not-a-folder": "file" as const,
            "/work/bin": "ok" as const,
            "/home/dev/work/bin": "ok" as const,
        };
        const dropped = (value: string, cwd: string, home = "/home/dev") =>
            filterServicePath(value, { cwd, home, tmpDir: "/tmp/custom-tmp", probe: probeMap(present) });
        const fromWork = dropped(
            "/usr/bin:/tmp/x:/var/tmp/y:/run/z:/tmp/custom-tmp/q:/home/dev/.local/bin:/missing:/usr/local/bin:/not-a-folder:/work/bin:rel",
            "/work",
        );
        assert.equal(fromWork.path, "/usr/bin:/home/dev/.local/bin");
        assert.deepEqual(
            fromWork.dropped.map((one) => one.entry),
            [
                "/tmp/x",
                "/var/tmp/y",
                "/run/z",
                "/tmp/custom-tmp/q",
                "/missing",
                "/usr/local/bin",
                "/not-a-folder",
                "/work/bin",
                "rel",
            ],
        );
        assert.match(fromWork.dropped.find((one) => one.entry === "/not-a-folder")?.reason ?? "", /not a folder/);
        assert.match(fromWork.dropped.find((one) => one.entry === "/usr/local/bin")?.reason ?? "", /world-writable/);
        assert.match(fromWork.dropped.find((one) => one.entry === "/tmp/x")?.reason ?? "", /inside \/tmp/);
        // Home and an ancestor of home never make home's own PATH entries look like a project's.
        assert.equal(dropped("/home/dev/.local/bin", "/home/dev").path, "/home/dev/.local/bin");
        assert.equal(dropped("/home/dev/.local/bin", "/home").path, "/home/dev/.local/bin");
        assert.equal(dropped("/usr/bin", "/").path, "/usr/bin");
        // A project checkout or another folder does drop entries inside itself.
        assert.equal(dropped("/home/dev/work/bin:/home/dev/.local/bin", "/home/dev/work").path, "/home/dev/.local/bin");
        assert.equal(dropped("/work/bin:/usr/bin", "/work").path, "/usr/bin");
    });

    test("is an allow-list: no session screen, bus, agent identity, token or extra JIG_* variable", () => {
        const env: NodeJS.ProcessEnv = {
            HOME: "/home/dev",
            USER: "dev",
            LANG: "C.UTF-8",
            LC_ALL: "C.UTF-8",
            DISPLAY: ":0",
            WAYLAND_DISPLAY: "wayland-0",
            XAUTHORITY: "/home/dev/.Xauthority",
            DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
            SSH_AUTH_SOCK: "/run/user/1000/ssh",
            WSL_DISTRO_NAME: "Ubuntu",
            WSL_INTEROP: "/run/WSL/1_interop",
            XDG_RUNTIME_DIR: "/run/user/1000",
            XDG_SESSION_ID: "2",
            JIG_TICKET: "ABC-1",
            JIG_CONFIG_DIR: "/elsewhere/config",
            JIG_STATE_DIR: "/elsewhere/state",
            PASSWORD_STORE_DIR: "/home/dev/.password-store",
            GNUPGHOME: "/home/dev/.gnupg",
            XDG_CONFIG_HOME: "/home/dev/.config",
            XDG_DATA_HOME: "/home/dev/.local/share",
            XDG_STATE_HOME: "/home/dev/.local/state",
            XDG_CACHE_HOME: "relative/cache",
            GITHUB_TOKEN: "not-a-real-token",
            NODE_OPTIONS: "--require /work/evil.mjs",
            PATH: "/usr/bin",
        };
        const probe = probeMap({ "/usr/bin": "ok" });
        const linux = serviceEnvironment({
            platform: "linux",
            env,
            home: "/home/dev",
            cwd: "/home/dev/work",
            configDir: "/cfg",
            stateDir: "/state",
            probe,
        });
        assert.deepEqual(linux.env, {
            GNUPGHOME: "/home/dev/.gnupg",
            JIG_CONFIG_DIR: "/cfg",
            JIG_STATE_DIR: "/state",
            PATH: "/usr/bin",
            PASSWORD_STORE_DIR: "/home/dev/.password-store",
            XDG_CONFIG_HOME: "/home/dev/.config",
            XDG_DATA_HOME: "/home/dev/.local/share",
            XDG_STATE_HOME: "/home/dev/.local/state",
        });
        const mac = serviceEnvironment({
            platform: "darwin",
            env,
            home: "/home/dev",
            cwd: "/home/dev/work",
            configDir: "/cfg",
            stateDir: "/state",
            probe,
        });
        assert.equal(mac.env.LANG, "C.UTF-8");
        assert.equal(mac.env.LC_ALL, "C.UTF-8");
        for (const refused of [
            "DISPLAY",
            "WAYLAND_DISPLAY",
            "XAUTHORITY",
            "DBUS_SESSION_BUS_ADDRESS",
            "SSH_AUTH_SOCK",
            "WSL_DISTRO_NAME",
            "WSL_INTEROP",
            "XDG_RUNTIME_DIR",
            "XDG_SESSION_ID",
            "JIG_TICKET",
            "XDG_CACHE_HOME",
            "GITHUB_TOKEN",
            "NODE_OPTIONS",
            "HOME",
            "USER",
        ]) {
            assert.equal(refused in mac.env, false, refused);
        }
    });
});

describe("what a service refusal exits with", () => {
    test("permanent refusals exit 78 on Linux and 0 on macOS; transient failures exit 1", () => {
        for (const code of [
            "config",
            "socket-path",
            "port",
            "folder",
            "port-in-use",
            "workbench-open",
            "running",
            "not-answering",
            "unsupported",
        ]) {
            assert.equal(serviceRefusalExitCode(code, "linux"), 78, code);
            assert.equal(serviceRefusalExitCode(code, "darwin"), 0, code);
        }
        for (const code of ["starting", "lock-lost", "something-else"]) {
            assert.equal(serviceRefusalExitCode(code, "linux"), 1, code);
            assert.equal(serviceRefusalExitCode(code, "darwin"), 1, code);
        }
    });
});

test("the --watch child exits 0 on stdin EOF when its daemon crashes", async () => {
    const root = tempRoot();
    const configDir = path.join(root, "config");
    const stateDir = path.join(root, "state");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(path.join(configDir, "jig.json"), "{}\n");
    const watchMain = pathToFileURL(path.resolve(import.meta.dirname, "../../gateway/src/watch-main.ts")).href;
    const script = `const { runWatchMain } = await import(${JSON.stringify(watchMain)}); process.exit(await runWatchMain(process.argv.slice(1), { env: process.env, stateDir: process.env.JIG_STATE_DIR }));`;
    const child = spawn(
        process.execPath,
        ["--input-type=module", "-e", script, "--", "--watch", "--config-dir", configDir],
        {
            cwd: root,
            env: { ...process.env, HOME: root, JIG_STATE_DIR: stateDir, XDG_CONFIG_HOME: path.join(root, "xdg") },
            stdio: ["pipe", "pipe", "pipe"],
        },
    );
    children.push(child);
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk) => {
        out += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
        err += String(chunk);
    });
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
        child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    const firstLine = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no hello line: ${out}${err}`)), 15_000);
        const step = () => {
            const end = out.indexOf("\n");
            if (end >= 0) {
                clearTimeout(timer);
                resolve(out.slice(0, end));
            }
        };
        child.stdout?.on("data", step);
        child.once("exit", (code) => {
            clearTimeout(timer);
            reject(new Error(`the watch program exited ${code} before hello: ${out}${err}`));
        });
        step();
    });
    assert.equal(JSON.parse(firstLine).op, "hello", err);
    child.stdin?.end();
    const result = await Promise.race([
        exited,
        new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`watch program still runs: ${err}`)), 5000),
        ),
    ]);
    assert.deepEqual(result, { code: 0, signal: null }, err);
    assert.equal(existsSync(path.join(stateDir, "daemon")), true);
});
