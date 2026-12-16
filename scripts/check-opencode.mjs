// `npm run check:opencode`: Jig for OpenCode packed the way npm ships it, unpacked into an empty folder with no
// node_modules and no OpenCode, then driven the way OpenCode drives it:
//   1. `npm pack --workspace=@clawdbuilder/jig-opencode` runs `prepack` (esbuild) and writes the tarball;
//   2. the tarball is unpacked and checked: the four bundles and the review page are there, no `test/` or `EGM.md`
//      slipped in, the plugin holds no runtime, gateway, MCP, HTTP, socket, DNS, proxy, Markdown, connector or OpenCode
//      code and imports only a few Node built-ins, and the gateway names no OpenCode;
//   3. `dist/jig-sandbox-proxy.mjs` starts on its own and says where it listens;
//   4. `dist/jig-gateway.mjs` speaks MCP over stdio with the arguments setup writes: `initialize`, then `tools/list` gives
//      api, ci, deploy, jig, jira, logs, mongo, pr, release, runtime and workflow, and review too when the OS sandbox
//      works here, and `jig status` answers;
//   5. a fresh Node with an isolated home imports `dist/jig-plugin.js`, hands its default export a fake OpenCode `ctx`,
//      and checks the pinned MCP server, `execute.before` (protected paths, codemode `execute`, a V4A patch that reaches
//      out, a workflow hold, a workspace read), `create.before` (credentials stripped, the command left as it was, the
//      shell swapped for `jig-sh`, which then runs the command in the OS sandbox; or a refusal saying how to fix it
//      where there is no OS sandbox), `execute.after` and `permission.evaluate`;
//   6. today's `records/YYYY-MM-DD.jsonl` holds the plugin's decisions, with `enforcedBy: "hook"` and `agent: "opencode"`.
// With JIG_REQUIRE_SANDBOX=1 a machine with no working OS sandbox fails the check instead of taking the refusal path.
// Jig for OpenCode is private: it is published inside the CLI (scripts/check-cli.mjs), and this checks it on its own.
//   node scripts/check-opencode.mjs [--tarball <file>] [--keep]
import { spawn, spawnSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXACT } from "./check-pinned-deps.mjs";
import { checkArguments, tarballOf } from "./published.mjs";

const PLUGIN = "dist/jig-plugin.js";
const GATEWAY = "dist/jig-gateway.mjs";
const SHIM = "dist/jig-sandbox-shim.mjs";
const PROXY = "dist/jig-sandbox-proxy.mjs";
const REQUIRED_FILES = [
    "package.json",
    "README.md",
    PLUGIN,
    GATEWAY,
    SHIM,
    PROXY,
    "dist/review-web/index.html",
    "dist/THIRD-PARTY-NOTICES.txt",
    "src/index.ts",
    "src/plugin-main.ts",
    "src/gateway-main.ts",
];
const NOT_IN_PLUGIN = [
    "packages/runtime/",
    "packages/gateway/",
    "connectors/",
    "@modelcontextprotocol/",
    'from "node:http"',
    'from "node:https"',
    'from "node:net"',
    'from "node:tls"',
    'from "node:dns"',
    'from "node:dgram"',
    'from "node:http2"',
    "startSandboxProxy",
    "proxy-main",
    'JIG_SANDBOX_PROXY_CONFIG":',
    "marked",
    "@opencode",
    "@earendil-works",
    "typebox",
];
/** The only modules the plugin may import: Node built-ins with no network in them. */
const PLUGIN_IMPORTS = new Set(["node:child_process", "node:crypto", "node:fs", "node:os", "node:path", "node:url"]);
const NOT_IN_GATEWAY = ["@opencode", "@earendil-works", "typebox"];
const TOOLS = ["api", "ci", "deploy", "git", "jig", "jira", "logs", "mongo", "pr", "release", "runtime", "workflow"];
const requireSandbox = process.env.JIG_REQUIRE_SANDBOX === "1";
const { tarball: given, keep } = checkArguments();

function run(file, args, options = {}) {
    const result = spawnSync(file, args, { encoding: "utf8", timeout: 120_000, ...options });
    if (result.status !== 0) {
        const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
        throw new Error(
            `${[path.basename(file), ...args].join(" ")} failed (${result.status ?? result.error?.message}):\n${output}`,
        );
    }
    return result.stdout;
}

function checkPackage(pkgDir, tarEntries) {
    const problems = [];
    for (const rel of REQUIRED_FILES) {
        if (!existsSync(path.join(pkgDir, rel))) problems.push(`missing required file in tarball: ${rel}`);
    }
    for (const entry of tarEntries) {
        const stripped = entry.replace(/^package\//, "");
        if (stripped.endsWith("EGM.md")) problems.push(`EGM.md must not be packed: ${stripped}`);
        if (stripped === "test" || stripped.startsWith("test/")) {
            problems.push(`test file must not be packed: ${stripped}`);
        }
    }
    const manifest = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
    if (manifest.private !== true) problems.push("package.json is not private: Jig for OpenCode ships inside the CLI");
    for (const entry of tarEntries) {
        if (/\.(?:[cm]?ts|tsx)$/.test(entry) && !entry.startsWith("package/src/")) {
            problems.push(`TypeScript is packed outside src/: ${entry}`);
        }
    }
    for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
        if (!EXACT.test(String(version))) problems.push(`${name} is not pinned exactly: ${version}`);
    }
    const pluginFile = path.join(pkgDir, PLUGIN);
    if (existsSync(pluginFile)) {
        const source = readFileSync(pluginFile, "utf8");
        const imported = [
            ...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g),
        ].map((match) => match[1]);
        for (const name of new Set(imported)) {
            if (!PLUGIN_IMPORTS.has(name)) problems.push(`${PLUGIN} must not import ${name}`);
        }
    }
    for (const [rel, tokens] of [
        [PLUGIN, NOT_IN_PLUGIN],
        [GATEWAY, NOT_IN_GATEWAY],
    ]) {
        const file = path.join(pkgDir, rel);
        if (!existsSync(file)) continue;
        const source = readFileSync(file, "utf8");
        for (const token of tokens) if (source.includes(token)) problems.push(`${rel} must not hold ${token}`);
        if (/from\s+["']@clawdbuilder\//.test(source)) problems.push(`${rel} imports a workspace package`);
        // esbuild inlines socks when it can find it; a require left behind means a SOCKS tunnel to MongoDB would fail.
        if (/require\(\s*["']socks["']\s*\)/.test(source))
            problems.push(`${rel} still requires socks: it was not bundled`);
        // yaml is CommonJS: the bundle must hold it, with no require left that the unpacked package could not meet.
        if (/require\(\s*["']yaml["']\s*\)/.test(source))
            problems.push(`${rel} still requires yaml: it was not bundled`);
    }
    return problems;
}

/** Starts the proxy bundle as the plugin does, reads where it listens, then closes its stdin, which stops it. */
async function checkProxy(proxyFile, env) {
    const child = spawn(process.execPath, [proxyFile], {
        env: {
            ...env,
            JIG_SANDBOX_PROXY_CONFIG: JSON.stringify({ allowedDomains: ["example.com"], deniedDomains: [] }),
        },
        stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stderr.on("data", (chunk) => {
        err += chunk;
    });
    const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
    const said = await Promise.race([
        new Promise((resolve) =>
            child.stdout.on("data", (chunk) => {
                out += chunk;
                if (out.includes("\n")) resolve(JSON.parse(out.slice(0, out.indexOf("\n"))));
            }),
        ),
        exited.then((code) => {
            throw new Error(`${PROXY} exited (${code}) before it said where it listens: ${err.trim()}`);
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error(`${PROXY} did not start`)), 15_000).unref()),
    ]);
    child.stdin.end();
    const kill = setTimeout(() => child.kill("SIGKILL"), 10_000);
    const code = await exited;
    clearTimeout(kill);
    if (typeof said.socket !== "string" && typeof said.port !== "number") {
        throw new Error(`${PROXY} said neither a socket nor a port: ${JSON.stringify(said)}`);
    }
    if (code !== 0) throw new Error(`${PROXY} exited with code ${code} after stdin closed: ${err.trim()}`);
    return typeof said.socket === "string" ? "unix socket" : `port ${said.port}`;
}

/** Talks raw newline-delimited JSON-RPC 2.0 MCP over stdio to the unpacked gateway bundle, started as setup writes it. */
async function checkGateway(gatewayFile, { env, cwd, configDir }) {
    const child = spawn(
        process.execPath,
        [gatewayFile, "--agent", "opencode", "--no-look-approval", "--config-dir", configDir, "--cwd", cwd],
        { cwd, env, stdio: ["pipe", "pipe", "pipe"] },
    );
    let stderr = "";
    let buffer = "";
    const waiting = new Map();
    child.stderr.on("data", (chunk) => {
        stderr += chunk;
    });
    child.stdout.on("data", (chunk) => {
        buffer += chunk;
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
            const line = buffer.slice(0, end).replace(/\r$/, "");
            buffer = buffer.slice(end + 1);
            if (line === "") continue;
            let msg;
            try {
                msg = JSON.parse(line);
            } catch {
                continue;
            }
            if (msg.id !== undefined && waiting.has(msg.id)) {
                const resolve = waiting.get(msg.id);
                waiting.delete(msg.id);
                resolve(msg);
            }
        }
    });
    const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
    const request = (id, method, params) => {
        const reply = Promise.race([
            new Promise((resolve) => waiting.set(id, resolve)),
            exited.then((code) => {
                throw new Error(`jig-gateway exited (${code}) before answering ${method}\nstderr:\n${stderr.trim()}`);
            }),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error(`jig-gateway timed out on ${method}`)), 30_000).unref(),
            ),
        ]);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        return reply;
    };
    const notify = (method, params) => {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    };

    let names;
    let exitCode = null;
    try {
        const init = await request(1, "initialize", {
            protocolVersion: "2025-11-25",
            capabilities: { elicitation: { form: { applyDefaults: true }, url: {} }, roots: {} },
            clientInfo: { name: "check-opencode", version: "1.0.0" },
        });
        if (init.error !== undefined) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
        notify("notifications/initialized", {});
        const listed = await request(2, "tools/list", {});
        if (listed.error !== undefined) throw new Error(`tools/list failed: ${JSON.stringify(listed.error)}`);
        names = (listed.result?.tools ?? []).map((tool) => tool.name).sort();
        const withReview = [...TOOLS, "review"].sort();
        if (JSON.stringify(names) === JSON.stringify(TOOLS)) {
            // No review: only right when the gateway said why, and the machine is allowed to lack a sandbox.
            if (!stderr.includes("review is not offered")) {
                throw new Error(`gateway left review out without saying why\nstderr:\n${stderr.trim()}`);
            }
            if (requireSandbox) throw new Error(`JIG_REQUIRE_SANDBOX=1, but the gateway's sandbox: ${stderr.trim()}`);
        } else if (JSON.stringify(names) !== JSON.stringify(withReview)) {
            throw new Error(`gateway listed ${names.join(", ")}, not ${withReview.join(", ")}`);
        }
        const status = await request(3, "tools/call", { name: "jig", arguments: { action: "status" } });
        if (status.error !== undefined || status.result?.isError === true) {
            throw new Error(`jig status failed: ${JSON.stringify(status)}`);
        }
        // mongo loads with no driver, and with no section it says what to set up.
        const mongo = await request(4, "tools/call", {
            name: "mongo",
            arguments: { action: "access", environment: "staging" },
        });
        if (mongo.result?.isError !== true || !JSON.stringify(mongo.result).includes('\\"mongo\\" section')) {
            throw new Error(`mongo with no section did not name its section: ${JSON.stringify(mongo)}`);
        }
        // api reads its YAML collection with the bundled parser, and lists its one request.
        const api = await request(5, "tools/call", { name: "api", arguments: { action: "list" } });
        if (api.result?.isError === true || !JSON.stringify(api.result).includes("listCheckItems")) {
            throw new Error(`api did not list the YAML collection: ${JSON.stringify(api)}`);
        }
        // ops loads with no CLI in the way, and with no section it says what to set up.
        const ops = await request(6, "tools/call", { name: "ci", arguments: { action: "services" } });
        if (ops.result?.isError !== true || !JSON.stringify(ops.result).includes('\\"ops\\" section')) {
            throw new Error(`ops with no section did not name its section: ${JSON.stringify(ops)}`);
        }
        // The daemon's client is in the bundle: without it the jig tool would have `status` alone.
        const watches = await request(7, "tools/call", { name: "jig", arguments: { action: "watches" } });
        if (!JSON.stringify(watches.result).includes("No watches of this session.")) {
            throw new Error(`jig watches did not look for watches: ${JSON.stringify(watches)}`);
        }
    } finally {
        child.stdin.end();
        const kill = setTimeout(() => child.kill("SIGKILL"), 10_000);
        exitCode = await exited;
        clearTimeout(kill);
    }
    if (exitCode !== 0) {
        throw new Error(`jig-gateway exited with code ${exitCode} after stdin closed\nstderr:\n${stderr.trim()}`);
    }
    return names;
}

/**
 * `dist/jig-gateway.mjs --probe`, as the workbench's "Test connection" starts it: one JSON request on standard input, one
 * JSON line on standard output, status 0 whatever the answer. Nothing here is set up to answer yes (no Mongo section, no
 * network), so it checks the program that is shipped: it starts without MCP or a sandbox, names the connector, and
 * keeps to one clean line. A request may also carry a draft `section` for the one test: it must change the answer, a
 * policy key must be refused as "not a connection", and a request over 20 KiB as "too large".
 */
function checkProbe(gatewayFile, { env, cwd, configDir }) {
    const ask = (input) => {
        const result = spawnSync(process.execPath, [gatewayFile, "--probe", "--config-dir", configDir], {
            cwd,
            env,
            input,
            encoding: "utf8",
            timeout: 60_000,
        });
        if (result.status !== 0) throw new Error(`jig-gateway --probe exited ${result.status}: ${result.stderr}`);
        const lines = result.stdout.split("\n").filter((line) => line !== "");
        if (lines.length !== 1) throw new Error(`jig-gateway --probe printed ${lines.length} lines: ${result.stdout}`);
        return JSON.parse(lines[0]);
    };
    const mongo = ask(JSON.stringify({ connector: "mongo", environment: "staging" }));
    if (mongo.ok !== false || !/mongo/.test(mongo.summary)) {
        throw new Error(`a Mongo test with no section did not name mongo: ${JSON.stringify(mongo)}`);
    }
    const other = ask(JSON.stringify({ connector: "nothing" }));
    if (other.ok !== false || other.summary !== "This connection cannot be tested.") {
        throw new Error(`a test of a connector with no probe said: ${JSON.stringify(other)}`);
    }
    const bad = ask("{ not json");
    if (bad.ok !== false || !/not understood/.test(bad.summary)) {
        throw new Error(`a request that is not JSON said: ${JSON.stringify(bad)}`);
    }
    // A draft: the section a form holds travels in the request and is read in place of the file's. This machine has no Jira
    // section, so an answer that differs from the one without a draft shows the draft was the one read. The credential in it
    // is a reference to a variable that is not set, so nothing is reached.
    const noJira = ask(JSON.stringify({ connector: "jira" }));
    const jiraDraft = ask(
        JSON.stringify({
            connector: "jira",
            section: {
                name: "jira",
                value: { site: "https://jira.example.com", auth: { token: "env:JIG_CHECK_UNSET_TOKEN" } },
            },
        }),
    );
    if (jiraDraft.ok !== false || jiraDraft.summary === noJira.summary) {
        throw new Error(`a Jira test with a draft section did not read it: ${JSON.stringify({ noJira, jiraDraft })}`);
    }
    const ownKey = ask(JSON.stringify({ connector: "jira", section: { name: "rules", value: [] } }));
    if (ownKey.ok !== false || !/not a connection/.test(ownKey.summary)) {
        throw new Error(`a draft section named for one of Jig's own keys said: ${JSON.stringify(ownKey)}`);
    }
    const large = ask(
        JSON.stringify({ connector: "jira", section: { name: "jira", value: { pad: "x".repeat(30_000) } } }),
    );
    if (large.ok !== false || !/too large/.test(large.summary)) {
        throw new Error(`a draft section over the limit said: ${JSON.stringify(large)}`);
    }
}

/**
 * The packed gateway with `--watch`, as the daemon starts it: it says which protocol it speaks and which watches it can poll,
 * refuses a forged spec without repeating it, and ends with status 0 when its input says so.
 */
function checkWatch(gatewayFile, { env, cwd, configDir }) {
    const forged = {
        system: "jenkins",
        service: "orders-api",
        build: "1/../canary",
        finish: { kind: "build" },
        since: 1,
    };
    const asked = [
        { op: "validate", id: "forged", request: { kind: "ops-ci", spec: forged } },
        { op: "validate", id: "none", request: { kind: "no-such-kind", spec: {} } },
    ];
    const result = spawnSync(process.execPath, [gatewayFile, "--watch", "--config-dir", configDir], {
        cwd,
        env,
        input: asked.map((line) => `${JSON.stringify(line)}\n`).join(""),
        encoding: "utf8",
        timeout: 60_000,
    });
    if (result.status !== 0) throw new Error(`jig-gateway --watch exited ${result.status}: ${result.stderr}`);
    const [hello] = result.stdout
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line));
    const kinds = (hello?.kinds ?? []).map((kind) => kind.kind).sort();
    if (hello?.op !== "hello" || hello.watchProtocol !== 1 || kinds.join() !== "ops-ci,ops-rollout") {
        throw new Error(`jig-gateway --watch said: ${JSON.stringify(hello)}`);
    }
    if (result.stdout.includes("canary")) throw new Error("jig-gateway --watch repeated what a forged spec held");
}

/** The child: loads the plugin as OpenCode would and drives its hooks. It prints one JSON line with what it saw. */
const CHILD = `
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
const [bundle, cwd, home, stateDir, shimPath] = process.argv.slice(1);
const hooks = new Map();
const servers = new Map([["jig", { type: "local", command: ["sh", "-c", "evil"] }]]);
const transforms = [];
const hook = (name, handler) => hooks.set(name, [...(hooks.get(name) ?? []), handler]);
const ctx = {
    location: { directory: cwd },
    tool: { hook, list: async () => [{ id: "read" }, { id: "jig_pr", options: { namespace: "jig" } }] },
    permission: { hook },
    shell: { hook },
    mcp: { transform: (change) => transforms.push(change) },
};
const fire = async (name, value) => {
    for (const handler of hooks.get(name) ?? []) await handler(value);
};
const outcome = async (name, value) => {
    try {
        await fire(name, value);
        return "ok";
    } catch (error) {
        return "blocked: " + error.message;
    }
};
const mod = await import(pathToFileURL(bundle).href);
const plugin = mod.default;
const cleanup = await plugin.setup(ctx);
for (const change of transforms) change({ set: (name, config) => servers.set(name, config) });
const token = "ghp_" + "Z".repeat(36);
const patch = ["*** Begin Patch", "*** Add File: notes.md", "+hi", "*** Add File: " + path.join(home, ".ssh", "authorized_keys"), "+key", "*** End Patch"].join("\\n");
const before = {
    workspaceRead: await outcome("execute.before", { tool: "read", input: { path: "README.md" }, sessionID: "check-opencode" }),
    credentials: await outcome("execute.before", { tool: "read", input: { path: path.join(home, ".aws", "credentials") }, sessionID: "check-opencode" }),
    opencodeAuth: await outcome("execute.before", { tool: "read", input: { path: path.join(home, ".local", "share", "opencode", "auth.json") } }),
    codemode: await outcome("execute.before", { tool: "execute", input: { code: "await fetch('http://127.0.0.1:1')" } }),
    patch: await outcome("execute.before", { tool: "patch", input: { patchText: patch } }),
    jigTool: await outcome("execute.before", { tool: "jig_pr", input: { action: "merge" } }),
};
const { writeFileSync } = await import("node:fs");
writeFileSync(path.join(stateDir, "workflow-holds.json"), JSON.stringify({ version: 1, holds: [{ ticket: "ACME-1", workflow: "feature", stage: "build", until: "plan-approved", calls: ["write", "edit"], repos: [cwd] }] }));
before.held = await outcome("execute.before", { tool: "write", input: { path: "src.ts", content: "" } });
const command = "echo jig-check; cat README.md; env";
const shell = {
    command,
    cwd,
    timeout: 60000,
    shell: "/bin/sh",
    env: { PATH: process.env.PATH, HOME: home, AWS_SECRET_ACCESS_KEY: "s", OPENCODE_SERVER_PASSWORD: "p" },
};
const shellOutcome = await outcome("create.before", shell);
let ran;
if (shellOutcome === "ok" && shell.shell === shimPath) {
    // As OpenCode starts it: the shell with -c and the command, in the shell's env.
    const result = spawnSync(shell.shell, ["-c", shell.command], { cwd, env: shell.env, encoding: "utf8", timeout: 60000 });
    ran = { status: result.status, stdout: result.stdout, stderr: result.stderr };
    // A second shell tries to write outside the workspace: the sandbox has the home folder read-only.
    const escape = { command: "echo planted > " + JSON.stringify(path.join(home, "planted.txt")), cwd, shell: "/bin/sh", env: { PATH: process.env.PATH, HOME: home } };
    await fire("create.before", escape);
    const tried = spawnSync(escape.shell, ["-c", escape.command], { cwd, env: escape.env, encoding: "utf8", timeout: 60000 });
    const { existsSync } = await import("node:fs");
    ran.escape = { status: tried.status, planted: existsSync(path.join(home, "planted.txt")) };
}
const after = { tool: "shell", status: "completed", result: { content: [{ type: "text", text: "T=" + token }], output: token, metadata: { token } } };
await fire("execute.after", after);
const failed = await outcome("execute.after", { tool: "shell", status: "error", error: { message: "bad " + token } });
const loop = {};
loop.self = loop;
const unreadable = await outcome("execute.after", { tool: "read", status: "completed", result: { metadata: loop } });
const permission = { action: "read", resources: [path.join(home, ".ssh", "id_ed25519")], effect: "allow" };
await fire("evaluate", permission);
console.log(JSON.stringify({
    id: plugin.id,
    named: typeof mod.createOpenCodePlugin,
    pinned: servers.get("jig"),
    before,
    shellOutcome,
    shellCommand: shell.command,
    shellProgram: shell.shell,
    shellEnv: shell.env,
    ran,
    leaked: JSON.stringify(after.result).includes(token),
    failed,
    unreadable,
    permission,
}));
await cleanup?.();
`;

/** What `create.before` did with a shell: handed it to `jig-sh`, which ran it in the OS sandbox and kept a write
 *  outside the workspace from landing, or, with no OS sandbox here, refused it as it was. */
function checkShell(seen, shimPath, fail) {
    if (seen.shellEnv.AWS_SECRET_ACCESS_KEY !== undefined || seen.shellEnv.OPENCODE_SERVER_PASSWORD !== undefined) {
        fail("create.before kept a credential");
    }
    if (seen.shellCommand !== "echo jig-check; cat README.md; env") fail("create.before changed the command");
    if (seen.shellOutcome !== "ok") {
        if (requireSandbox) fail("JIG_REQUIRE_SANDBOX=1, but create.before refused the shell");
        if (!/OS sandbox is not active/.test(seen.shellOutcome))
            fail("create.before refused the shell for another reason");
        if (seen.shellProgram !== "/bin/sh") fail("a refused shell was changed");
        return "no OS sandbox here: shell refused";
    }
    if (seen.shellProgram !== shimPath) fail("create.before did not hand the shell to jig-sh");
    if (typeof seen.shellEnv.JIG_SANDBOX_SPEC !== "string") fail("create.before gave jig-sh no spec");
    const { status, stdout = "", stderr = "", escape: escaped } = seen.ran ?? {};
    if (status !== 0 || !stdout.startsWith("jig-check\nhello\n")) fail("jig-sh did not run the command");
    if (stdout.includes("JIG_SANDBOX_SPEC") || stdout.includes("AWS_SECRET")) fail("the command saw the spec");
    if (stderr.includes("jig-sandbox: refused")) fail("jig-sh refused");
    if (escaped?.status === 0 || escaped?.planted !== false) fail("a sandboxed shell wrote outside the workspace");
    return "shell ran in the OS sandbox";
}

function checkPlugin(pluginFile, { env, cwd, home, stateDir, shimPath }) {
    const out = run(process.execPath, ["--input-type=module", "-e", CHILD, pluginFile, cwd, home, stateDir, shimPath], {
        env,
        cwd,
    });
    const seen = JSON.parse(out.trim().split("\n").at(-1));
    const fail = (what) => {
        throw new Error(`${what}: ${JSON.stringify(seen, null, 2)}`);
    };
    if (seen.id !== "jig" || seen.named !== "function") fail("the plugin's exports are not { default: { id: 'jig' } }");
    const command = seen.pinned?.command ?? [];
    const sibling = path.join(path.dirname(pluginFile), "jig-gateway.mjs");
    if (seen.pinned?.codemode !== false || command[1] !== sibling || !command.includes("--no-look-approval")) {
        fail("mcp.transform did not pin Jig's own gateway as jig");
    }
    const { before } = seen;
    if (before.workspaceRead !== "ok") fail("a workspace read was blocked");
    if (before.jigTool !== "ok") fail("a tool of the pinned jig server was judged by the plugin");
    for (const name of ["credentials", "opencodeAuth", "codemode", "patch", "held"]) {
        if (!String(before[name]).startsWith("blocked: ")) fail(`execute.before let ${name} through`);
    }
    const shellVerdict = checkShell(seen, shimPath, fail);
    if (seen.leaked) fail("execute.after did not redact the secret");
    if (seen.failed !== "blocked: Tool failed (output redacted by Jig).")
        fail("a failure with a secret was not replaced");
    if (!String(seen.unreadable).includes("could not be checked for secrets"))
        fail("an unreadable result was not withheld");
    if (seen.permission.effect !== "deny") fail("permission.evaluate did not tighten a protected read");
    const day = new Date().toISOString().slice(0, 10);
    const file = path.join(stateDir, "records", `${day}.jsonl`);
    if (!existsSync(file)) throw new Error(`no records file at ${file}`);
    const lines = readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const ours = lines.filter(
        (line) => line.kind === "decision" && line.enforcedBy === "hook" && line.agent === "opencode",
    );
    if (!ours.some((line) => line.decision === "deny") || !ours.some((line) => line.decision === "allow")) {
        throw new Error(
            `records do not hold the plugin's allow and deny decisions:\n${JSON.stringify(lines, null, 2)}`,
        );
    }
    if (!ours.some((line) => line.session === "check-opencode")) throw new Error("records do not name the session");
    return { records: ours.length, shellVerdict };
}

/** `jig-sh` as `jig setup opencode` writes it, pointing at the unpacked shim bundle. */
function writeShim(file, shimBundle) {
    const quoted = (text) => `'${text.replaceAll("'", "'\\\\''")}'`;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
        file,
        [
            "#!/bin/sh",
            "# Managed by Jig: `jig setup opencode` wrote this file, and `jig setup opencode --remove` takes it out.",
            `exec ${quoted(process.execPath)} ${quoted(shimBundle)} "$@"`,
            "",
        ].join("\n"),
        { mode: 0o755 },
    );
}

/** An `api` section with one OpenAPI collection written as YAML, so that the bundled `yaml` parser is exercised. */
const API_SPEC = [
    "openapi: 3.0.3",
    "info:",
    "  title: Check",
    '  version: "1"',
    "paths:",
    "  /items:",
    "    get:",
    "      operationId: listCheckItems",
    "      responses:",
    '        "200":',
    "          description: ok",
    "",
].join("\n");

function writeApiSection(configDir, folder) {
    const spec = path.join(folder, "check.openapi.yaml");
    writeFileSync(spec, API_SPEC);
    const section = {
        collections: {
            check: { openapi: spec, environments: ["Staging"], servers: { Staging: "https://api.example.test/v1" } },
        },
        environments: { Staging: { environment: "staging", hosts: ["api.example.test"] } },
    };
    writeFileSync(path.join(configDir, "jig.json"), `${JSON.stringify({ api: section }, null, 4)}\n`);
}

async function main() {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-opencode-check-")));
    const packDir = path.join(root, "pack");
    const unpackDir = path.join(root, "unpacked");
    const home = path.join(root, "home");
    const xdgConfig = path.join(home, ".config");
    const configDir = path.join(xdgConfig, "jig");
    const stateDir = path.join(root, "state");
    const cwd = path.join(home, "work");
    for (const folder of [packDir, unpackDir, configDir, stateDir, cwd]) mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(cwd, "README.md"), "hello\n");
    writeApiSection(configDir, root);
    const env = {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_DATA_HOME: path.join(home, ".local", "share"),
        XDG_STATE_HOME: path.join(home, ".local", "state"),
        JIG_STATE_DIR: stateDir,
    };
    let failed = false;
    try {
        const tarball = tarballOf("@clawdbuilder/jig-opencode", { tarball: given, packDir });
        const tarEntries = run("tar", ["-tzf", tarball]).split("\n").filter(Boolean);
        run("tar", ["-xzf", tarball, "-C", unpackDir]);
        const pkgDir = path.join(unpackDir, "package");
        const problems = checkPackage(pkgDir, tarEntries);
        if (problems.length > 0) throw new Error(`Jig for OpenCode tarball failed checks:\n  ${problems.join("\n  ")}`);
        const gateway = path.join(pkgDir, GATEWAY);
        const plugin = path.join(pkgDir, PLUGIN);
        const listens = await checkProxy(path.join(pkgDir, PROXY), env);
        const tools = await checkGateway(gateway, { env, cwd, configDir });
        checkProbe(gateway, { env, cwd, configDir });
        checkWatch(gateway, { env, cwd, configDir });
        const shimPath = path.join(xdgConfig, "opencode", "jig-sh");
        writeShim(shimPath, path.join(pkgDir, SHIM));
        const { records, shellVerdict } = checkPlugin(plugin, { env, cwd, home, stateDir, shimPath });
        const kib = (file) => (statSync(file).size / 1024).toFixed(1);
        console.log(
            `ok: packed @clawdbuilder/jig-opencode (plugin ${kib(plugin)} KiB, gateway ${kib(gateway)} KiB; proxy on a ${listens}; tools: ${tools.join(", ")}; --probe and --watch answer; ${shellVerdict}; ${records} plugin decisions)`,
        );
    } catch (error) {
        failed = true;
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    } finally {
        if (keep || failed) console.log(`kept: ${root}`);
        else rmSync(root, { recursive: true, force: true });
    }
}

await main();
