// `npm run check:cli`: the CLI as a user gets it. Packed the way npm ships it, installed globally from the tarball into an
// empty prefix outside this repository, and run through the `jig` that install linked, with an empty home, no npm
// variables and a PATH of only that Node and the system folders:
//   1. `npm pack --workspace=@clawdbuilder/jig` runs `prepack` (scripts/build-cli.mjs); the tarball holds the bundle,
//      all four adapters, the two pages, the eight skills, LICENSE and the notices, no TypeScript, no tests, and states
//      no dependencies, within a size budget;
//   2. `npm install -g` of it, offline and with no scripts: it needs nothing from the registry;
//   3. every command runs with a load hook that lists each module Node loads: all of them are files of the installed
//      package or Node built-ins, none is TypeScript, and only `ui` loads the UI or an HTTP module, and nothing loads MCP
//      before it is needed;
//   4. `--version`, `--help`, `status --json`, `doctor --json`, and `skills sync` of all eight built-in skills;
//   5. `setup opencode`, dry and then applied, points OpenCode at the installed bundles, and the gateway it wrote answers
//      MCP's `initialize` and `tools/list`;
//   6. Pi, Claude Code and Codex can preview, apply and remove setup using only the installed files;
//   7. `ui --no-open --json` serves the page and its assets, trades the address's token for a session, answers the API,
//      starts the gateway bundle beside it with `--probe` when a connection is tested (this install has none to reach, so the
//      answer is a plain no), changes a connection through the page's own routes (form, a preview that writes nothing, a test of
//      the draft, a save that copies the old jig.json to the state folder first and leaves one record line, a token that works
//      once), and on SIGINT exits 0 within 5 s with its presence note gone;
//   8. the daemon: `daemon status --json` with none running loads no socket module; `daemon start` runs it in the
//      background, `ui --json` attaches to it (with no HTTP module and none of the UI's code) and gives an address whose
//      token opens a session on the daemon's workbench; `jig work` starts the tests' fake `claude` (named in jig.json's
//      agents.claude-code.command, never in any tarball) governed, `runs list` and `runs show` read it with no socket
//      module, and `runs stop` ends it; a watch of a pull request, started over the socket, is polled by the installed gateway
//      program with a fake `gh` and ends `passed`, `watches list` and `watches show` read it with no socket module, and
//      `watches stop` ends a second one; `daemon stop` ends its process and that program, and leaves none of its files and no
//      presence note.
// With JIG_REQUIRE_SANDBOX=1 a machine with no working OS sandbox fails, since the gateway then offers no review.
//   node scripts/check-cli.mjs [--tarball <file>] [--keep]
import { spawn, spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkArguments, tarballOf, tarballProblems } from "./published.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const NAME = "@clawdbuilder/jig";
const BUILT_INS = ["git-forge", "logs", "jira", "workflow", "review", "mongo", "api", "ops"];
const REQUIRED_FILES = [
    "package.json",
    "README.md",
    "LICENSE",
    "dist/jig.mjs",
    "dist/THIRD-PARTY-NOTICES.txt",
    "dist/jig-plugin.js",
    "dist/jig-gateway.mjs",
    "dist/jig-sandbox-shim.mjs",
    "dist/jig-sandbox-proxy.mjs",
    "dist/jig-session.mjs",
    "dist/jig-mcp-bridge.mjs",
    "dist/jig-llm-proxy.mjs",
    "dist/jig-hook-outer.mjs",
    "dist/claude-code/skills/jig/SKILL.md",
    "dist/claude-code/.claude-plugin/plugin.json",
    "dist/claude-code/.claude-plugin/marketplace.json",
    "dist/claude-code/hooks/hooks.json",
    "dist/claude-code/dist/jig-hook.mjs",
    "dist/claude-code/dist/jig-gateway.mjs",
    "dist/pi/package.json",
    "dist/pi/dist/jig-pi.mjs",
    "dist/review-web/index.html",
    "dist/ui-web/index.html",
    "dist/ui-web/THIRD-PARTY-NOTICES.txt",
    ...BUILT_INS.map((name) => `dist/skills/${name}/SKILL.md`),
];
// Keep the original CLI budget and bound the two previously separate bundles as well.
const BUDGET = { packed: 5 * 1024 * 1024, unpacked: 16 * 1024 * 1024 };
const TOTAL_BUDGET = { packed: 7 * 1024 * 1024, unpacked: 28 * 1024 * 1024 };
const TOOLS = ["api", "ci", "deploy", "git", "jig", "jira", "logs", "mongo", "pr", "release", "runtime", "workflow"];
/** Modules only `ui` may load. */
const NETWORK = /^node:(?:http|https|http2|net|tls)$/;
/** What a command that talks to the daemon over its Unix socket may load of them. */
const SOCKET = /^node:net$/;
/** The bundles mark each module's code with a comment naming its source: these are the ones a command loads lazily. */
const UI_CODE = "\n// packages/ui/src/";
const LAZY_CODE = [
    UI_CODE,
    "\n// packages/gateway/src/",
    "\n// packages/runtime/src/",
    "\n// node_modules/@modelcontextprotocol/",
];
const requireSandbox = process.env.JIG_REQUIRE_SANDBOX === "1";

const HOOK = `import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
const file = process.env.JIG_CHECK_LOADS;
registerHooks({
    load(url, context, next) {
        if (file) appendFileSync(file, url + "\\n");
        return next(url, context);
    },
});
`;

class CheckError extends Error {}
const fail = (message) => {
    throw new CheckError(message);
};

function run(file, args, options = {}) {
    const result = spawnSync(file, args, { encoding: "utf8", timeout: 300_000, ...options });
    if (result.status !== 0) {
        const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
        fail(
            `${[path.basename(file), ...args].join(" ")} failed (${result.status ?? result.error?.message}):\n${output}`,
        );
    }
    return result.stdout;
}

/** The environment of a command, with nothing of this one in it but where Node is. */
function npmFree(env) {
    const clean = { ...env };
    for (const key of Object.keys(clean)) {
        if (/^npm_/i.test(key) || key === "NODE_OPTIONS" || key === "NODE_PATH" || key === "INIT_CWD")
            delete clean[key];
    }
    return clean;
}

function checkTarball(tarball, root, version) {
    const entries = run("tar", ["-tzf", tarball])
        .split("\n")
        .filter(Boolean)
        .map((entry) => entry.replace(/^package\//, ""));
    const unpacked = path.join(root, "unpacked");
    mkdirSync(unpacked);
    run("tar", ["-xzf", tarball, "-C", unpacked]);
    const pkg = path.join(unpacked, "package");
    const problems = [];
    for (const file of REQUIRED_FILES) if (!entries.includes(file)) problems.push(`missing: ${file}`);
    // The rules of every published package: the root LICENSE, the notices, no TypeScript, no dependencies, the manifest.
    problems.push(...tarballProblems(pkg, entries, "packages/cli"));
    for (const entry of entries) if (entry.endsWith(".map")) problems.push(`a source map is packed: ${entry}`);
    const manifest = JSON.parse(readFileSync(path.join(pkg, "package.json"), "utf8"));
    if (manifest.version !== version) problems.push(`version ${manifest.version}, not ${version}`);
    if (
        JSON.stringify(manifest.exports) !== JSON.stringify({ "./package.json": "./package.json" }) ||
        manifest.main !== undefined
    ) {
        problems.push("package.json names a module to import: the CLI is a command");
    }
    const bin = String(manifest.bin?.jig ?? "").replace(/^\.\//, "");
    if (bin !== "dist/jig.mjs" || Object.keys(manifest.bin ?? {}).length !== 1) {
        problems.push(`bin is ${JSON.stringify(manifest.bin)}, not { "jig": "./dist/jig.mjs" }`);
    }
    const notices = readFileSync(path.join(pkg, "dist/THIRD-PARTY-NOTICES.txt"), "utf8");
    for (const part of ["the review page (review-web)", "the workbench page (ui-web)", "SIL OPEN FONT LICENSE"]) {
        if (!notices.includes(part)) problems.push(`THIRD-PARTY-NOTICES.txt does not hold ${part}`);
    }
    const packed = statSync(tarball).size;
    const size = (dir) =>
        readdirSync(dir, { withFileTypes: true }).reduce(
            (sum, one) =>
                sum + (one.isDirectory() ? size(path.join(dir, one.name)) : statSync(path.join(dir, one.name)).size),
            0,
        );
    const unpackedBytes = size(pkg);
    const core = path.join(root, "core.tgz");
    run("tar", [
        "--exclude=package/dist/pi",
        "--exclude=package/dist/claude-code",
        "-czf",
        core,
        "-C",
        unpacked,
        "package",
    ]);
    const coreBytes = unpackedBytes - size(path.join(pkg, "dist/pi")) - size(path.join(pkg, "dist/claude-code"));
    if (statSync(core).size > BUDGET.packed || coreBytes > BUDGET.unpacked)
        problems.push("CLI exceeds its size budget");
    if (packed > TOTAL_BUDGET.packed || unpackedBytes > TOTAL_BUDGET.unpacked) {
        problems.push(`combined archive exceeds its budget (${packed} packed, ${unpackedBytes} unpacked)`);
    }
    if (problems.length > 0) fail(`the ${NAME} tarball failed its checks:\n  ${problems.join("\n  ")}`);
    return { files: entries.length, packed, unpacked: unpackedBytes };
}

/** Installs the tarball as `npm install -g` would, into a prefix of its own, from a folder with no package.json. */
function install(tarball, root) {
    const prefix = path.join(root, "global");
    run(
        "npm",
        [
            "install",
            "--global",
            "--prefix",
            prefix,
            "--offline",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--cache",
            path.join(root, "npm-cache"),
            tarball,
        ],
        { cwd: root, env: npmFree(process.env) },
    );
    const bin = path.join(prefix, "bin", "jig");
    const installed = realpathSync(path.join(prefix, "lib", "node_modules", NAME));
    if (!lstatSync(bin).isSymbolicLink() || realpathSync(bin) !== path.join(installed, "dist", "jig.mjs")) {
        fail(`${bin} is not a link to the installed dist/jig.mjs`);
    }
    return { bin, installed };
}

/** A machine with nothing on it: an empty home, Jig's folders in it, and a PATH of this Node and the system's folders. */
function machine(root) {
    const bin = path.join(root, "bin");
    const home = path.join(root, "home");
    const work = path.join(home, "work");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    for (const folder of [bin, work, configDir, stateDir]) mkdirSync(folder, { recursive: true });
    // A 0700 wrapper rather than a symlink so preflight does not reject world-writable CI toolcache binaries.
    const node = path.join(bin, "node");
    writeFileSync(node, `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o700 });
    chmodSync(node, 0o700);
    writeFileSync(path.join(work, "README.md"), "hello\n");
    // Every built-in skill on, so that `skills sync` has all eight to copy.
    const builtIns = Object.fromEntries(BUILT_INS.map((name) => [name, true]));
    writeFileSync(path.join(configDir, "jig.json"), `${JSON.stringify({ skills: { builtIns } }, null, 4)}\n`);
    const hook = path.join(root, "load-hook.mjs");
    writeFileSync(hook, HOOK);
    const env = {
        PATH: [bin, "/usr/bin", "/bin"].join(path.delimiter),
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        XDG_DATA_HOME: path.join(home, ".local", "share"),
        XDG_STATE_HOME: path.join(home, ".local", "state"),
        XDG_CACHE_HOME: path.join(home, ".cache"),
        JIG_STATE_DIR: stateDir,
        CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
        LANG: "C.UTF-8",
        NODE_OPTIONS: `--import=${pathToFileURL(hook).href}`,
        ...(process.env.JIG_REQUIRE_SANDBOX === undefined
            ? {}
            : { JIG_REQUIRE_SANDBOX: process.env.JIG_REQUIRE_SANDBOX }),
    };
    return { root, home, work, stateDir, env, loads: path.join(root, "loads") };
}

let runs = 0;

/** The environment of one run, with its own list of loaded modules. */
function runEnv(m) {
    runs += 1;
    const loads = path.join(m.loads, `${runs}.txt`);
    mkdirSync(m.loads, { recursive: true });
    return { env: { ...m.env, JIG_CHECK_LOADS: loads }, loads };
}

/**
 * What a run loaded: each a file of the installed package or a Node built-in, none TypeScript, and the hook saw the entry
 * load (a hook that saw nothing would pass every other check). Unless `lazy` is allowed, no network module and no code that
 * a command loads with import() (the UI, the gateway, the runtime, MCP).
 */
function checkLoads(loads, installed, what, { ui = false, socket = false, network = false } = {}) {
    const urls = existsSync(loads) ? readFileSync(loads, "utf8").split("\n").filter(Boolean) : [];
    const entry = pathToFileURL(path.join(installed, "dist", "jig.mjs")).href;
    const problems = [];
    if (!urls.includes(entry)) problems.push(`the load hook did not see ${entry}`);
    const files = [];
    for (const url of urls) {
        if (url.startsWith("node:")) {
            if (!ui && !network && NETWORK.test(url) && !(socket && SOCKET.test(url))) problems.push(`loads ${url}`);
            continue;
        }
        if (!url.startsWith("file:")) {
            problems.push(`loads ${url}`);
            continue;
        }
        const file = fileURLToPath(url);
        if (/\.(?:[cm]?ts|tsx)$/.test(file)) problems.push(`loads TypeScript: ${file}`);
        if (path.relative(installed, file).startsWith(".."))
            problems.push(`loads a file outside the installed package: ${file}`);
        if (file.startsWith(REPO + path.sep)) problems.push(`loads a file of the repository: ${file}`);
        files.push(file);
    }
    const code = files.filter((file) => existsSync(file)).map((file) => readFileSync(file, "utf8"));
    if (ui) {
        if (!urls.some((url) => NETWORK.test(url))) problems.push("ui did not load node:http");
        if (!code.some((text) => text.includes(UI_CODE))) problems.push("ui did not load the UI's code");
    } else {
        for (const marker of LAZY_CODE) {
            if (code.some((text) => text.includes(marker))) problems.push(`loads ${marker.trim().slice(3)}`);
        }
    }
    if (problems.length > 0) fail(`${what} loaded what it should not:\n  ${problems.join("\n  ")}`);
    return urls.length;
}

/** Runs `jig` the way a person would, and checks its exit code and what it loaded. */
function jig(m, installed, bin, args, { codes = [0], socket = false, network = false } = {}) {
    const { env, loads } = runEnv(m);
    const result = spawnSync(bin, args, { cwd: m.work, env, encoding: "utf8", timeout: 120_000 });
    const what = `jig ${args.join(" ")}`;
    if (!codes.includes(result.status)) {
        fail(`${what} exited ${result.status ?? result.error?.message}:\n${result.stdout}${result.stderr}`);
    }
    checkLoads(loads, installed, what, { socket, network });
    return result;
}

const json = (result, what) => {
    try {
        return JSON.parse(result.stdout);
    } catch {
        return fail(`${what} did not print JSON:\n${result.stdout}${result.stderr}`);
    }
};

function checkCommands(m, { bin, installed }, version) {
    const said = jig(m, installed, bin, ["--version"]).stdout.trim();
    if (said !== `jig ${version}`) fail(`--version said ${JSON.stringify(said)}, not "jig ${version}"`);
    const help = jig(m, installed, bin, ["--help"]).stdout;
    if (!help.includes("Usage: jig <command>") || help.includes("jig-v2")) fail("--help must name only jig");
    const status = json(jig(m, installed, bin, ["status", "--json"]), "status --json");
    if (status.schema !== 1 || status.stateDir !== m.stateDir || status.problemCount !== 0) {
        fail(`status --json is not this machine's: ${JSON.stringify(status)}`);
    }
    const doctor = json(jig(m, installed, bin, ["doctor", "--json"]), "doctor --json");
    if (doctor.ok !== true) fail(`doctor --json is not ok: ${JSON.stringify(doctor)}`);
    const synced = jig(m, installed, bin, ["skills", "sync", "--agent", "opencode"]).stdout;
    const skills = path.join(m.home, ".config", "opencode", "skills");
    for (const name of BUILT_INS) {
        const from = path.join(installed, "dist", "skills", name);
        if (!synced.includes(`from ${from}`)) fail(`skills sync did not take ${name} from ${from}:\n${synced}`);
        const copied = path.join(skills, name, "SKILL.md");
        if (!existsSync(copied) || !readFileSync(copied).equals(readFileSync(path.join(from, "SKILL.md")))) {
            fail(`skills sync did not copy ${name} to ${copied}`);
        }
    }
    return BUILT_INS.length;
}

/** Talks newline-delimited JSON-RPC to the gateway as OpenCode starts it, from the command setup wrote. */
async function checkGateway(m, installed, command) {
    const { env, loads } = runEnv(m);
    const [file, ...args] = command;
    const child = spawn(file, args, { cwd: m.work, env, stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    let buffer = "";
    const waiting = new Map();
    child.stderr.on("data", (chunk) => {
        stderr += chunk;
    });
    child.stdout.on("data", (chunk) => {
        buffer += chunk;
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            let message;
            try {
                message = JSON.parse(line);
            } catch {
                continue;
            }
            waiting.get(message.id)?.(message);
        }
    });
    const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
    const request = (id, method, params) => {
        const reply = Promise.race([
            new Promise((resolve) => waiting.set(id, resolve)),
            exited.then((code) => fail(`the gateway exited (${code}) before answering ${method}:\n${stderr.trim()}`)),
            new Promise((_, reject) =>
                setTimeout(() => reject(new CheckError(`the gateway did not answer ${method}`)), 30_000).unref(),
            ),
        ]);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        return reply;
    };
    let names;
    try {
        const init = await request(1, "initialize", {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "check-cli", version: "1.0.0" },
        });
        if (init.error !== undefined) fail(`initialize failed: ${JSON.stringify(init.error)}`);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);
        const listed = await request(2, "tools/list", {});
        if (listed.error !== undefined) fail(`tools/list failed: ${JSON.stringify(listed.error)}`);
        names = (listed.result?.tools ?? []).map((tool) => tool.name).sort();
    } finally {
        child.stdin.end();
        const kill = setTimeout(() => child.kill("SIGKILL"), 10_000);
        await exited;
        clearTimeout(kill);
    }
    const withReview = [...TOOLS, "review"].sort();
    if (JSON.stringify(names) === JSON.stringify(TOOLS)) {
        if (!stderr.includes("review is not offered"))
            fail(`the gateway left review out without saying why:\n${stderr}`);
        if (requireSandbox) fail(`JIG_REQUIRE_SANDBOX=1, but the gateway offers no review:\n${stderr.trim()}`);
    } else if (JSON.stringify(names) !== JSON.stringify(withReview)) {
        fail(`the gateway listed ${names.join(", ")}, not ${withReview.join(", ")}`);
    }
    // The gateway is a bundle of its own: what it loads is the installed package's and Node's, and no TypeScript.
    const urls = readFileSync(loads, "utf8").split("\n").filter(Boolean);
    const stray = urls.filter(
        (url) =>
            !url.startsWith("node:") &&
            (!url.startsWith("file:") ||
                path.relative(installed, fileURLToPath(url)).startsWith("..") ||
                /\.[cm]?ts$/.test(url)),
    );
    if (stray.length > 0) fail(`the gateway loaded what is not in the package:\n  ${stray.join("\n  ")}`);
    return names;
}

/** The standalone outer-sandbox bundles run from the installed package and fail cleanly without stdout. */
function checkSandboxBundles({ installed }) {
    const dist = path.join(installed, "dist");
    const bridge = spawnSync(process.execPath, [path.join(dist, "jig-mcp-bridge.mjs")], {
        encoding: "utf8",
        timeout: 30_000,
    });
    if (bridge.status !== 2 || bridge.stdout !== "" || !bridge.stderr.includes("jig-mcp-bridge:")) {
        fail(`dist/jig-mcp-bridge.mjs did not refuse without arguments: ${bridge.status}\n${bridge.stderr}`);
    }
    const session = spawnSync(process.execPath, [path.join(dist, "jig-session.mjs")], {
        input: "not-json",
        encoding: "utf8",
        timeout: 30_000,
    });
    if (session.status !== 2 || session.stdout !== "" || !session.stderr.includes("jig-session:")) {
        fail(`dist/jig-session.mjs did not refuse a bad plan: ${session.status}\n${session.stderr}`);
    }
    const llmProxy = spawnSync(process.execPath, [path.join(dist, "jig-llm-proxy.mjs")], {
        input: "not-json",
        encoding: "utf8",
        timeout: 30_000,
    });
    if (llmProxy.status === 0 || llmProxy.stdout !== "" || !llmProxy.stderr.includes("jig-llm-proxy:")) {
        fail(`dist/jig-llm-proxy.mjs did not refuse bad input: ${llmProxy.status}\n${llmProxy.stderr}`);
    }
    const hookOuter = spawnSync(
        process.execPath,
        [path.join(dist, "jig-hook-outer.mjs"), "--socket", "/tmp/nonexistent-jig-check-hook.sock"],
        {
            input: JSON.stringify({
                hook_event_name: "PreToolUse",
                session_id: "check-cli",
                cwd: "/tmp",
                tool_name: "Read",
                tool_input: { file_path: "/tmp/a" },
            }),
            encoding: "utf8",
            timeout: 30_000,
        },
    );
    if (hookOuter.status !== 0 || !hookOuter.stdout.includes('"permissionDecision":"deny"')) {
        fail(
            `dist/jig-hook-outer.mjs did not fail closed on PreToolUse: ${hookOuter.status}\n${hookOuter.stdout}\n${hookOuter.stderr}`,
        );
    }
}

/** Runs `jig run generic` inside real Linux bwrap from the installed tarball, proving MCP bridge + isolation + fail-closed probe. */
function checkOuterRun(m, { bin, installed }) {
    if (!requireSandbox || process.platform !== "linux") return;
    const nodeShim = path.join(m.root, "bin", "node");
    const awsFile = path.join(m.home, ".aws", "credentials");
    mkdirSync(path.dirname(awsFile), { recursive: true });
    writeFileSync(awsFile, "PACKED_AWS_SECRET\n");
    const daemonDir = path.join(m.stateDir, "daemon");
    mkdirSync(daemonDir, { recursive: true });
    const daemonToken = path.join(daemonDir, "token");
    writeFileSync(daemonToken, "PACKED_DAEMON_SECRET\n");
    const agent = path.join(m.home, "outer-check-agent.mjs");
    const marker = path.join(m.work, "outer-ran.txt");
    writeFileSync(
        agent,
        `
import { readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import net from "node:net";

const [markerFile, awsPath, daemonPath] = process.argv.slice(2);
const check = (p) => { try { readFileSync(p); return "READ_OK"; } catch (e) { return "ERR_" + e.code; } };
const bridge = spawn(process.execPath, [process.env.JIG_MCP_BRIDGE, "--socket", process.env.JIG_MCP_SOCKET], {
    stdio: ["pipe", "pipe", "pipe"],
});
let out = "";
bridge.stdout.on("data", (c) => { out += c.toString("utf8"); });
bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "check-cli", version: "1.0.0" } } }) + "\\n");
bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\\n");
const start = Date.now();
while (!out.includes('"id":2') && Date.now() - start < 15_000) await new Promise((r) => setTimeout(r, 50));
const second = await new Promise((resolve) => {
    const s = net.connect(process.env.JIG_MCP_SOCKET);
    s.on("connect", () => { s.destroy(); resolve("CONNECTED"); });
    s.on("error", (e) => resolve("ERR_" + e.code));
});
bridge.stdin.end();
await new Promise((r) => bridge.once("close", r));
writeFileSync(markerFile, [
    "AWS=" + check(awsPath),
    "DAEMON=" + check(daemonPath),
    "MCP_TOOLS=" + (out.includes('"name":"jig"') ? "OK" : "FAIL"),
    "MCP_SECOND=" + second,
].join("\\n") + "\\n");
`,
    );
    jig(m, installed, bin, ["run", "generic", "--headless", "--", nodeShim, agent, marker, awsFile, daemonToken], {
        network: true,
    });
    const report = existsSync(marker) ? readFileSync(marker, "utf8") : "";
    for (const expected of ["AWS=ERR_", "DAEMON=ERR_", "MCP_TOOLS=OK", "MCP_SECOND=ERR_ECONNREFUSED"]) {
        if (!report.includes(expected)) fail(`packed jig run generic missed ${expected}:\n${report}`);
    }
    rmSync(marker, { force: true });

    // Fail-closed probe check: broken bwrap refuses without running the agent.
    const cfgPath = path.join(m.home, ".config", "jig", "jig.json");
    const savedCfg = readFileSync(cfgPath, "utf8");
    try {
        const parsed = JSON.parse(savedCfg);
        parsed.sandbox = { programs: { bwrap: "/nonexistent/jig-bwrap-missing" } };
        writeFileSync(cfgPath, `${JSON.stringify(parsed, null, 2)}\n`);
        const refused = jig(
            m,
            installed,
            bin,
            ["run", "generic", "--headless", "--", nodeShim, agent, marker, awsFile, daemonToken],
            { codes: [1], network: true },
        );
        if (!refused.stderr.includes("OS sandbox refused") || existsSync(marker)) {
            fail(`packed jig run did not fail closed with broken bwrap:\n${refused.stderr}`);
        }
    } finally {
        writeFileSync(cfgPath, savedCfg);
        rmSync(daemonDir, { recursive: true, force: true });
    }
}

async function checkSetup(m, { bin, installed }, version) {
    const dist = path.join(installed, "dist");
    const dry = json(jig(m, installed, bin, ["setup", "opencode", "--dry-run", "--json"]), "setup opencode --dry-run");
    const plugin = path.join(dist, "jig-plugin.js");
    if (dry.applied !== false || !dry.changes?.some((change) => String(change.summary).includes(plugin))) {
        fail(`setup opencode --dry-run does not install ${plugin}: ${JSON.stringify(dry)}`);
    }
    if (existsSync(path.join(m.home, ".config", "opencode", "opencode.json")))
        fail("a dry run wrote OpenCode's settings");
    const applied = json(jig(m, installed, bin, ["setup", "opencode", "--yes", "--json"]), "setup opencode --yes");
    if (applied.applied !== true) fail(`setup opencode --yes did not apply: ${JSON.stringify(applied)}`);
    const settings = JSON.parse(readFileSync(path.join(m.home, ".config", "opencode", "opencode.json"), "utf8"));
    const command = settings.mcp?.servers?.jig?.command ?? [];
    if (command[1] !== path.join(dist, "jig-gateway.mjs")) {
        fail(`OpenCode's jig server is not the installed gateway: ${JSON.stringify(command)}`);
    }
    const loader = readFileSync(path.join(m.home, ".config", "opencode", "plugins", "jig.js"), "utf8");
    if (!loader.includes(pathToFileURL(plugin).href) && !loader.includes(plugin)) {
        fail(`OpenCode's plugin does not load ${plugin}:\n${loader}`);
    }
    const tools = await checkGateway(m, installed, command);

    const pi = path.join(m.home, ".pi", "agent", "settings.json");
    const claude = path.join(m.env.CLAUDE_CONFIG_DIR, "settings.json");
    const codex = path.join(m.home, ".codex", "config.toml");
    for (const [agent, file] of [
        ["pi", pi],
        ["claude-code", claude],
        ["codex", codex],
    ]) {
        const setup = (...args) => json(jig(m, installed, bin, ["setup", agent, "--json", ...args]), `setup ${agent}`);
        const plan = setup("--dry-run");
        if (plan.applied || existsSync(file) || JSON.stringify(plan).includes("npm install"))
            fail(`invalid ${agent} preview`);
        if (!setup("--yes").applied || !existsSync(file)) fail(`did not apply ${agent} setup`);
        const text = readFileSync(file, "utf8");
        if (agent === "pi") {
            const spec = path.join(dist, "pi");
            const extension = JSON.parse(readFileSync(path.join(spec, "package.json"), "utf8"));
            if (
                extension.version !== version ||
                JSON.parse(text).packages?.at(-1) !== spec ||
                !plan.changes.some((change) => change.summary.includes(`Add ${spec} `))
            )
                fail("Pi did not use the bundled extension");
        } else if (agent === "claude-code") {
            const settings = JSON.parse(text);
            const source = settings.extraKnownMarketplaces?.clawdbuilder?.source;
            if (
                !settings.enabledPlugins?.["jig@clawdbuilder"] ||
                source?.source !== "directory" ||
                source.path !== path.join(dist, "claude-code")
            )
                fail("Claude Code did not use the bundled plugin");
        } else if (!text.includes(path.join(dist, "jig-gateway.mjs"))) fail("Codex did not use the bundled gateway");
        if (setup("--yes").changes.length > 0 || readFileSync(file, "utf8") !== text)
            fail(`${agent} setup did not repeat cleanly`);
        if (!setup("--remove", "--yes").applied || existsSync(file)) fail(`${agent} removal left settings behind`);
    }
    return tools;
}

const until = (promise, ms, what) =>
    Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new CheckError(`${what} took over ${ms} ms`)), ms).unref()),
    ]);

/**
 * Changes a connection the way the page does, through the running server: the form, a preview that writes nothing, a test of
 * the draft (the gateway bundle with the draft's section on its standard input), and a save that writes the person's own
 * jig.json after copying the old one, with one record line that holds no value. A token is used once.
 */
async function checkConnectionEdit({ m, origin, auth, meta, get }) {
    if (meta.connections?.edit !== true || meta.connections?.testDraft !== true) {
        fail(
            `/api/meta says ${JSON.stringify(meta.connections)}, not that connections can be changed and a draft tested`,
        );
    }
    const post = (pathname, body) =>
        fetch(new URL(pathname, origin), {
            method: "POST",
            headers: { origin, "content-type": "application/json", ...auth },
            body: JSON.stringify(body),
        });
    const jigFile = path.join(m.home, ".config", "jig", "jig.json");
    const before = readFileSync(jigFile, "utf8");
    const form = await (await get("/api/connections/form?connector=jira", auth)).json();
    if (form.connector !== "jira" || form.exists !== false || form.own !== false) {
        fail(`the form of a new Jira site said ${JSON.stringify(form)}`);
    }
    const draft = {
        connector: "jira",
        action: "add",
        values: {
            site: "https://jira.example.com",
            auth: { email: "dev@example.com", token: "env:JIG_CHECK_UNSET_TOKEN" },
        },
    };
    const refused = await (
        await post("/api/connections/preview", {
            draft: { ...draft, values: { ...draft.values, auth: { token: ["pasted", "secret"].join("-") } } },
        })
    ).json();
    if (
        refused.token !== undefined ||
        refused.problems.length === 0 ||
        JSON.stringify(refused).includes("pasted-secret")
    ) {
        fail(`a pasted credential was not refused, or was repeated: ${JSON.stringify(refused)}`);
    }
    const preview = await (await post("/api/connections/preview", { draft })).json();
    if (
        preview.problems.length > 0 ||
        typeof preview.token !== "string" ||
        !/^\+.*jira\.example\.com/m.test(preview.diff)
    ) {
        fail(`the preview of a new Jira site said ${JSON.stringify(preview)}`);
    }
    if (readFileSync(jigFile, "utf8") !== before) fail("a preview wrote to jig.json");
    const tested = await (await post("/api/connections/test-draft", { draft })).json();
    if (typeof tested.summary !== "string" || /could not run|no gateway program/.test(tested.summary)) {
        fail(`the gateway bundle did not answer a test of a draft: ${JSON.stringify(tested)}`);
    }
    if (readFileSync(jigFile, "utf8") !== before) fail("a test of a draft wrote to jig.json");
    const saved = await post("/api/connections/save", { token: preview.token });
    if (saved.status !== 200) fail(`POST /api/connections/save answered ${saved.status}: ${await saved.text()}`);
    const after = JSON.parse(readFileSync(jigFile, "utf8"));
    if (after.jira?.site !== "https://jira.example.com" || after.skills === undefined) {
        fail(
            `the saved jig.json is ${JSON.stringify(after)}: the Jira site is missing, or a key that was there is gone`,
        );
    }
    if ((lstatSync(jigFile).mode & 0o777) !== 0o600) fail("the saved jig.json is not private (0600)");
    const folder = path.join(m.stateDir, "settings-history");
    const copies = existsSync(folder) ? readdirSync(folder) : [];
    if (copies.length !== 1 || readFileSync(path.join(folder, copies[0]), "utf8") !== before) {
        fail(`the file as it was is not kept once in ${folder}: ${copies.join(", ")}`);
    }
    const records = path.join(m.stateDir, "records");
    const lines = (existsSync(records) ? readdirSync(records) : []).flatMap((name) =>
        readFileSync(path.join(records, name), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line)),
    );
    const line = lines.find((one) => one.kind === "settings");
    if (
        line === undefined ||
        line.proof !== "session" ||
        line.action !== "add" ||
        JSON.stringify(line).includes("example.com")
    ) {
        fail(`the record of the save is ${JSON.stringify(line)}`);
    }
    const again = await post("/api/connections/save", { token: preview.token });
    if (again.status !== 410) fail(`a token used twice answered ${again.status}, not 410`);
}

async function checkUi(m, { bin, installed }, version) {
    const { env, loads } = runEnv(m);
    const child = spawn(bin, ["ui", "--no-open", "--json"], { cwd: m.work, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stderr.on("data", (chunk) => {
        err += chunk;
    });
    const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    const presence = path.join(m.stateDir, "approvals", "workbench.json");
    try {
        const started = await until(
            Promise.race([
                new Promise((resolve) =>
                    child.stdout.on("data", (chunk) => {
                        out += chunk;
                        try {
                            resolve(JSON.parse(out));
                        } catch {}
                    }),
                ),
                exited.then(({ code }) => fail(`ui exited (${code}) before it said its address:\n${out}${err}`)),
            ]),
            30_000,
            "ui starting",
        );
        const address = new URL(started.url);
        const token = new URLSearchParams(address.hash.slice(1)).get("t");
        const origin = `http://localhost:${started.port}`;
        if (address.origin !== origin || !token) fail(`ui said ${started.url}, not ${origin}/#t=<token>`);
        const get = async (pathname, headers = {}) => {
            const response = await fetch(new URL(pathname, origin), { headers });
            if (response.status !== 200) fail(`GET ${pathname} answered ${response.status}`);
            return response;
        };
        const index = await (await get("/")).text();
        const assets = [...index.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1]);
        if (!assets.some((asset) => asset.endsWith(".js")) || !assets.some((asset) => asset.endsWith(".css"))) {
            fail(`the page names no script or stylesheet:\n${index}`);
        }
        for (const asset of assets) await get(asset);
        const session = await fetch(new URL("/api/session", origin), {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: JSON.stringify({ token }),
        });
        if (session.status !== 200) fail(`POST /api/session answered ${session.status}`);
        const bearer = (await session.json()).token;
        if (typeof bearer !== "string" || bearer.length < 32) fail("POST /api/session gave no session token");
        const auth = { authorization: `Bearer ${bearer}` };
        const meta = await (await get("/api/meta", auth)).json();
        if (meta.version !== version) fail(`/api/meta says version ${meta.version}, not ${version}`);
        const status = await (await get("/api/status", auth)).json();
        if (typeof status !== "object" || status === null) fail("/api/status is not JSON");
        const refused = await fetch(new URL("/api/status", origin));
        if (refused.status !== 401) fail(`/api/status without a session answered ${refused.status}, not 401`);
        // "Test connection" starts the gateway bundle in this install with --probe. No log store is configured here, so the
        // answer is a no: a plain one, read from the program's line. "The test could not run" would mean it never answered.
        const tested = await fetch(new URL("/api/connections/test", origin), {
            method: "POST",
            headers: { origin, "content-type": "application/json", ...auth },
            body: JSON.stringify({ id: "logs" }),
        });
        if (tested.status !== 200) fail(`POST /api/connections/test answered ${tested.status}`);
        const test = await tested.json();
        if (test.ok !== false || typeof test.summary !== "string" || typeof test.at !== "string") {
            fail(`POST /api/connections/test gave ${JSON.stringify(test)}, not a no with a summary`);
        }
        if (/could not run|no gateway program/.test(test.summary)) {
            fail(`the gateway bundle did not answer a test: ${test.summary}`);
        }
        await checkConnectionEdit({ m, origin, auth, meta, get });
        if (!existsSync(presence)) fail(`no presence note at ${presence} while the workbench runs`);
    } finally {
        child.kill("SIGINT");
    }
    const { code, signal } = await until(exited, 5_000, "ui stopping on SIGINT").catch((error) => {
        child.kill("SIGKILL");
        throw error;
    });
    if (code !== 0) fail(`ui exited ${code ?? signal} on SIGINT, not 0:\n${err}`);
    if (existsSync(presence)) fail(`ui left its presence note at ${presence}`);
    return checkLoads(loads, installed, "jig ui", { ui: true });
}

/** The fake `claude` of the tests. Never packed (`tarballProblems`); copied here as a user would install a program. */
const FAKE_CLAUDE = path.join(REPO, "adapters", "claude-code", "test", "fixtures", "fake-claude.mjs");

/** Reads a run's record from the state folder until `done` says yes, for up to 15 s. */
async function runRecord(m, runId, done) {
    const file = path.join(m.stateDir, "runs", `${runId}.json`);
    const end = Date.now() + 15_000;
    for (;;) {
        const record = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
        if (record !== undefined && done(record)) return record;
        if (Date.now() > end) fail(`run ${runId} is ${record?.status ?? "missing"}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

/** `jig work` against the fake `claude` named in jig.json, then `runs list`, `runs show` (with no socket module) and
 *  `runs stop`, with the daemon `daemon start` started from the installed package. */
async function checkRuns(m, { bin, installed }) {
    const tarballs = [path.join(installed, "dist")];
    for (const dir of tarballs) {
        for (const name of readdirSync(dir, { recursive: true })) {
            const file = path.join(dir, String(name));
            if (/fake-(?:claude|watch)/.test(String(name))) fail(`the installed package holds ${file}`);
            if (statSync(file).isFile() && /\.m?js$/.test(file) && readFileSync(file, "utf8").includes("fake-claude")) {
                fail(`${file} names the tests' fake claude`);
            }
        }
    }
    const programs = path.join(m.root, "programs");
    mkdirSync(programs);
    const claude = path.join(programs, "claude");
    writeFileSync(claude, readFileSync(FAKE_CLAUDE), { mode: 0o700 });
    chmodSync(claude, 0o700);
    const configFile = path.join(m.home, ".config", "jig", "jig.json");
    const config = JSON.parse(readFileSync(configFile, "utf8"));
    writeFileSync(
        configFile,
        `${JSON.stringify({ ...config, agents: { "claude-code": { command: claude } } }, null, 4)}\n`,
    );
    jig(m, installed, bin, ["setup", "claude-code", "--yes", "--json"]);
    const profile = m.env.CLAUDE_CONFIG_DIR;
    const settingsFile = path.join(profile, "settings.json");
    const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
    if (settings.enabledPlugins?.["jig@clawdbuilder"] !== true)
        fail("setup did not enable the bundled Claude Code plugin");
    writeFileSync(path.join(profile, "fake-claude.json"), JSON.stringify({ mode: "hang" }));
    const checkout = path.join(m.root, "checkout");
    mkdirSync(checkout);
    run("git", ["init", "-q", "-b", "main"], { cwd: checkout });
    run(
        "git",
        ["-c", "user.name=Check", "-c", "user.email=check@example.com", "commit", "-q", "--allow-empty", "-m", "start"],
        {
            cwd: checkout,
        },
    );

    const work = json(
        jig(m, installed, bin, ["work", "CHK-1", "--repo", checkout, "--json"], { socket: true }),
        "work --json",
    );
    const runId = work.run?.runId;
    if (work.run?.status !== "running" || work.profile?.dir !== realpathSync(profile)) {
        fail(`work --json did not start a governed run: ${JSON.stringify(work)}`);
    }
    const listed = json(jig(m, installed, bin, ["runs", "list", "--json"]), "runs list --json");
    if (!listed.runs?.some((one) => one.runId === runId && one.status === "running")) {
        fail(`runs list --json does not show run ${runId} running: ${JSON.stringify(listed)}`);
    }
    const shown = json(jig(m, installed, bin, ["runs", "show", runId, "--json"]), "runs show --json");
    if (shown.run?.runId !== runId || shown.run?.ticket?.key !== "CHK-1")
        fail(`runs show --json: ${JSON.stringify(shown)}`);
    const pid = shown.run?.process?.pid;
    json(jig(m, installed, bin, ["runs", "stop", runId, "--json"], { socket: true }), "runs stop --json");
    const stopped = await runRecord(m, runId, (record) => record.endedAt !== undefined);
    if (stopped.status !== "stopped" || stopped.exitReason !== "stopped") {
        fail(`runs stop left run ${runId} ${stopped.status} (${stopped.exitReason})`);
    }
    try {
        process.kill(pid, 0);
        fail(`the fake claude (pid ${pid}) still runs after runs stop`);
    } catch (error) {
        if (error instanceof CheckError) throw error;
    }
    return runId;
}

/** A stand-in for `gh`, which knows two pull requests of one repository: 12 is merged, 13 is open. Never packed. */
const FAKE_GH = `const path = process.argv.at(-1);
const pull = /^repos\\/acme\\/orders-api\\/pulls\\/(12|13)$/.exec(path)?.[1];
const body = { head: { sha: "a".repeat(40) }, base: { ref: "main" }, state: pull === "12" ? "closed" : "open", merged: pull === "12" };
process.stdout.write(pull === undefined
    ? 'HTTP/2.0 404 Not Found\\r\\n\\r\\n{"message":"Not Found"}'
    : "HTTP/2.0 200 OK\\r\\netag: \\"1\\"\\r\\n\\r\\n" + JSON.stringify(body));
`;

/** One request to the daemon of the installed package, over its socket, as an agent's gateway makes it. */
function askDaemon(m, method, params) {
    const dir = path.join(m.stateDir, "daemon");
    const token = readFileSync(path.join(dir, "token"), "utf8").trim();
    return until(
        new Promise((resolve, reject) => {
            const connection = connect(path.join(dir, "control.sock"), () =>
                connection.write(`${JSON.stringify({ id: 1, token, method, params })}\n`),
            );
            let text = "";
            connection.on("data", (chunk) => {
                text += chunk;
            });
            connection.on("end", () => resolve(JSON.parse(text)));
            connection.on("error", reject);
        }),
        60_000,
        `the daemon's ${method}`,
    );
}

/** The processes of the installed gateway program that poll watches. */
function watchPrograms(installed) {
    const entry = path.join(installed, "dist", "jig-gateway.mjs");
    return run("ps", ["-A", "-o", "pid=,args="])
        .split("\n")
        .filter((line) => line.includes(entry) && line.includes("--watch"));
}

/** Watches two pull requests through the daemon, the installed gateway program and the fake `gh`. */
async function checkWatches(m, { bin, installed }) {
    const gh = path.join(m.root, "bin", "gh");
    writeFileSync(path.join(m.root, "fake-gh.cjs"), FAKE_GH);
    writeFileSync(
        gh,
        `#!/bin/sh\nexec '${path.join(m.root, "bin", "node")}' '${path.join(m.root, "fake-gh.cjs")}' "$@"\n`,
        {
            mode: 0o700,
        },
    );
    const configFile = path.join(m.home, ".config", "jig", "jig.json");
    const config = JSON.parse(readFileSync(configFile, "utf8"));
    const ops = {
        services: {
            "orders-api": {
                repo: "acme/orders-api",
                ci: { system: "github-actions" },
                environments: { staging: { health: "https://api.example.com/health" } },
            },
        },
    };
    writeFileSync(configFile, `${JSON.stringify({ ...config, ops }, null, 4)}\n`);
    const start = async (pr) => {
        const reply = await askDaemon(m, "watches.start", {
            kind: "ops-ci",
            spec: { system: "github-actions", service: "orders-api", pr, finish: { kind: "pr", state: "merged" } },
            timeoutMinutes: 5,
            labels: { ticket: "CHK-1" },
        });
        if (reply.ok !== true) fail(`watches.start was refused: ${JSON.stringify(reply.error)}`);
        return reply.result.id;
    };
    const merged = await start(12);
    const open = await start(13);
    const shown = (id) => json(jig(m, installed, bin, ["watches", "show", id, "--json"]), "watches show --json");
    const end = Date.now() + 30_000;
    let first = shown(merged);
    while (first.watch.status === "open" && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        first = shown(merged);
    }
    if (first.watch.result?.outcome !== "passed" || !/12 was merged into main/.test(first.watch.result.summary)) {
        fail(`the watch of a merged pull request did not pass: ${JSON.stringify(first)}`);
    }
    const listed = json(
        jig(m, installed, bin, ["watches", "list", "--open", "--ticket", "CHK-1", "--json"]),
        "watches list --json",
    );
    if (listed.watches?.length !== 1 || listed.watches[0].id !== open) {
        fail(`watches list --open does not show the one that is open: ${JSON.stringify(listed)}`);
    }
    if (watchPrograms(installed).length !== 1) fail("not one gateway program polls the watches");
    const stopped = json(
        jig(m, installed, bin, ["watches", "stop", open.slice(0, 8), "--json"], { socket: true }),
        "watches stop --json",
    );
    if (stopped.watch?.result?.outcome !== "stopped") fail(`watches stop: ${JSON.stringify(stopped)}`);
    // One left open, so that the stop of the daemon has a program to end.
    await start(13);
}

/** Every file under a folder, with its bytes, to show that a dry run wrote nothing. */
function treeSnapshot(folder) {
    if (!existsSync(folder)) return [];
    const out = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            const rel = path.relative(folder, full);
            if (entry.isDirectory()) {
                out.push(`d:${rel}`);
                walk(full);
            } else out.push(`f:${rel}:${readFileSync(full).toString("base64")}`);
        }
    };
    walk(folder);
    return out.sort();
}

/** The daemon in the background: started, attached to by `ui`, its workbench used, and stopped with nothing left. */
async function checkDaemon(m, { bin, installed }) {
    const homeBefore = treeSnapshot(m.home);
    const stateBefore = treeSnapshot(m.stateDir);
    const expectedEntry = realpathSync(path.join(installed, "dist", "jig.mjs"));
    const dry = json(
        jig(m, installed, bin, ["daemon", "install", "--dry-run", "--json"]),
        "daemon install --dry-run --json",
    );
    const unit = path.join(m.home, ".config", "systemd", "user", "jig-daemon.service");
    if (dry.action !== "install" || dry.dryRun !== true || dry.applied !== false || dry.manager !== "systemd") {
        fail(`daemon install --dry-run --json: ${JSON.stringify({ ...dry, rendered: undefined })}`);
    }
    if (dry.file !== unit) fail(`daemon install --dry-run --json names ${dry.file}, not ${unit}`);
    if (!String(dry.rendered).includes(expectedEntry) || !String(dry.rendered).includes('"serve" "--service"')) {
        fail(`daemon install --dry-run did not render the installed dist/jig.mjs: ${dry.rendered}`);
    }
    if (existsSync(unit)) fail(`daemon install --dry-run wrote ${unit}`);
    if (JSON.stringify(treeSnapshot(m.home)) !== JSON.stringify(homeBefore)) {
        fail("daemon install --dry-run wrote under the fake home");
    }
    if (JSON.stringify(treeSnapshot(m.stateDir)) !== JSON.stringify(stateBefore)) {
        fail("daemon install --dry-run wrote under the state folder");
    }
    const dir = path.join(m.stateDir, "daemon");
    const files = ["lock", "control.sock", "token", "state.json"].map((name) => path.join(dir, name));
    const presence = path.join(m.stateDir, "approvals", "workbench.json");
    const none = json(jig(m, installed, bin, ["daemon", "status", "--json"]), "daemon status --json");
    if (none.status !== "none") fail(`daemon status --json with no daemon: ${JSON.stringify(none)}`);
    const started = json(
        jig(m, installed, bin, ["daemon", "start", "--json"], { socket: true }),
        "daemon start --json",
    );
    if (started.started !== true || !Number.isSafeInteger(started.pid)) {
        fail(`daemon start --json did not start it: ${JSON.stringify(started)}`);
    }
    let pid = started.pid;
    try {
        for (const file of files) if (!existsSync(file)) fail(`the running daemon has no ${file}`);
        if (!lstatSync(path.join(dir, "control.sock")).isSocket()) fail("control.sock is not a socket");
        if ((statSync(dir).mode & 0o777) !== 0o700) fail(`${dir} is not 0700`);
        for (const name of ["token", "state.json", "lock"]) {
            if ((statSync(path.join(dir, name)).mode & 0o777) !== 0o600) fail(`${name} is not 0600`);
        }
        const running = json(
            jig(m, installed, bin, ["daemon", "status", "--json"], { socket: true }),
            "daemon status --json",
        );
        if (running.status !== "running" || running.answering !== true || running.pid !== pid) {
            fail(`daemon status --json with the daemon running: ${JSON.stringify(running)}`);
        }
        const attached = json(jig(m, installed, bin, ["ui", "--no-open", "--json"], { socket: true }), "ui --json");
        if (attached.daemon?.pid !== pid || attached.opened !== false) {
            fail(`ui --json did not attach to the daemon: ${JSON.stringify(attached)}`);
        }
        const address = new URL(attached.url);
        const origin = `http://localhost:${attached.port}`;
        const token = new URLSearchParams(address.hash.slice(1)).get("t");
        if (address.origin !== origin || origin !== started.origin || !token) {
            fail(`ui attached with ${attached.url}, not ${started.origin}/#t=<token>`);
        }
        const session = await fetch(new URL("/api/session", origin), {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: JSON.stringify({ token }),
        });
        if (session.status !== 200) fail(`POST /api/session on the daemon's workbench answered ${session.status}`);
        const bearer = (await session.json()).token;
        const status = await fetch(new URL("/api/status", origin), { headers: { authorization: `Bearer ${bearer}` } });
        if (status.status !== 200) fail(`/api/status on the daemon's workbench answered ${status.status}`);
        if (!existsSync(presence)) fail(`no presence note at ${presence} while the daemon runs`);
        await checkRuns(m, { bin, installed });
        await checkWatches(m, { bin, installed });
        const stopped = json(
            jig(m, installed, bin, ["daemon", "stop", "--json"], { socket: true }),
            "daemon stop --json",
        );
        if (stopped.stopped !== true || stopped.pid !== pid) fail(`daemon stop --json: ${JSON.stringify(stopped)}`);
        pid = undefined;
    } finally {
        if (pid !== undefined) {
            try {
                process.kill(pid, "SIGTERM");
            } catch {}
        }
    }
    try {
        process.kill(started.pid, 0);
        fail(`the daemon (pid ${started.pid}) still runs after daemon stop`);
    } catch (error) {
        if (error instanceof CheckError) throw error;
    }
    const left = [...files, presence].filter((file) => existsSync(file));
    if (left.length > 0) fail(`daemon stop left ${left.join(", ")}`);
    const programs = watchPrograms(installed);
    if (programs.length > 0) fail(`daemon stop left the program that polls watches:\n${programs.join("\n")}`);
    return started.port;
}

async function main() {
    const values = checkArguments();
    const version = JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")).version;
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-cli-check-")));
    let failed = false;
    try {
        const packDir = path.join(root, "pack");
        mkdirSync(packDir);
        const tarball = tarballOf(NAME, { tarball: values.tarball, packDir });
        const packed = checkTarball(tarball, root, version);
        const installation = install(tarball, root);
        const m = machine(root);
        const skills = checkCommands(m, installation, version);
        checkSandboxBundles(installation);
        checkOuterRun(m, installation);
        const tools = await checkSetup(m, installation, version);
        const loaded = await checkUi(m, installation, version);
        await checkDaemon(m, installation);
        const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
        console.log(
            `ok: installed ${NAME} ${version} from its tarball (${packed.files} files, ${mib(packed.packed)} packed, ${mib(packed.unpacked)} unpacked); ${runs} runs loaded only its own files; ${skills} skills synced; gateway tools: ${tools.join(", ")}; ui served the page and its API (${loaded} modules), tested a connection through the gateway bundle, changed one through its form, preview and save, and stopped on SIGINT; the daemon started, ui attached to it, ran the fake claude through work, runs list, show and stop, watched a pull request to its end through the gateway program, and it stopped leaving no files and no process`,
        );
    } catch (error) {
        failed = true;
        console.error(error instanceof CheckError ? error.message : error);
        process.exitCode = 1;
    } finally {
        if (values.keep || failed) console.log(`kept: ${root}`);
        else rmSync(root, { recursive: true, force: true });
    }
}

await main();
