// `npm run check:opencode`: Jig for OpenCode packed the way npm ships it, unpacked into an empty folder with no
// node_modules and no OpenCode, then driven the way OpenCode drives it:
//   1. `npm pack --workspace=@clawdbuilder/jig-opencode` runs `prepack` (esbuild) and writes the tarball;
//   2. the tarball is unpacked and checked: both bundles are there, no `test/` or `EGM.md` slipped in, the plugin holds
//      no runtime, gateway, MCP, HTTP, Markdown, connector or OpenCode code, and the gateway names no OpenCode;
//   3. `dist/jig-gateway.mjs` speaks MCP over stdio with the arguments setup writes: `initialize`, then `tools/list` gives
//      jig, jira, logs, pr, release and workflow (no review), and `jig status` answers;
//   4. a fresh Node with an isolated home imports `dist/jig-plugin.js`, hands its default export a fake OpenCode `ctx`,
//      and checks the pinned MCP server, `execute.before` (protected paths, codemode `execute`, a V4A patch that reaches
//      out, a workflow hold, a workspace read), `create.before`, `execute.after` and `permission.evaluate`;
//   5. today's `records/YYYY-MM-DD.jsonl` holds the plugin's decisions, with `enforcedBy: "hook"` and `agent: "opencode"`.
//   node scripts/check-opencode.mjs [--keep]
import { spawn, spawnSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "..");
const PLUGIN = "dist/jig-plugin.js";
const GATEWAY = "dist/jig-gateway.mjs";
const REQUIRED_FILES = [
    "package.json",
    "README.md",
    PLUGIN,
    GATEWAY,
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
    "marked",
    "@opencode",
    "@earendil-works",
    "typebox",
];
const NOT_IN_GATEWAY = ["@opencode", "@earendil-works", "typebox"];
const TOOLS = ["jig", "jira", "logs", "pr", "release", "workflow"];
const keep = process.argv.includes("--keep");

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
    if (manifest.dependencies?.["@clawdbuilder/jig-review"] !== undefined) {
        problems.push("package.json must not depend on @clawdbuilder/jig-review in this phase");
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
    }
    return problems;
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
        if (JSON.stringify(names) !== JSON.stringify(TOOLS)) {
            throw new Error(`gateway listed ${names.join(", ")}, not ${TOOLS.join(", ")}`);
        }
        const status = await request(3, "tools/call", { name: "jig", arguments: { action: "status" } });
        if (status.error !== undefined || status.result?.isError === true) {
            throw new Error(`jig status failed: ${JSON.stringify(status)}`);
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

/** The child: loads the plugin as OpenCode would and drives its hooks. It prints one JSON line with what it saw. */
const CHILD = `
import path from "node:path";
import { pathToFileURL } from "node:url";
const [bundle, cwd, home, stateDir] = process.argv.slice(1);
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
await plugin.setup(ctx);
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
const shell = { command: "env", env: { PATH: "/usr/bin", AWS_SECRET_ACCESS_KEY: "s", OPENCODE_SERVER_PASSWORD: "p" } };
await fire("create.before", shell);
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
    shellEnv: shell.env,
    leaked: JSON.stringify(after.result).includes(token),
    failed,
    unreadable,
    permission,
}));
`;

function checkPlugin(pluginFile, { env, cwd, home, stateDir }) {
    const out = run(process.execPath, ["--input-type=module", "-e", CHILD, pluginFile, cwd, home, stateDir], {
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
    if (JSON.stringify(seen.shellEnv) !== JSON.stringify({ PATH: "/usr/bin" })) fail("create.before kept a credential");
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
    return ours.length;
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
    writeFileSync(path.join(configDir, "jig.json"), "{}\n");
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
        run("npm", ["pack", "--workspace=@clawdbuilder/jig-opencode", "--pack-destination", packDir], { cwd: REPO });
        const filename = readdirSync(packDir).find((entry) => entry.endsWith(".tgz"));
        if (filename === undefined) throw new Error("npm pack did not write a tarball");
        const tarball = path.join(packDir, filename);
        const tarEntries = run("tar", ["-tzf", tarball]).split("\n").filter(Boolean);
        run("tar", ["-xzf", tarball, "-C", unpackDir]);
        const pkgDir = path.join(unpackDir, "package");
        const problems = checkPackage(pkgDir, tarEntries);
        if (problems.length > 0) throw new Error(`Jig for OpenCode tarball failed checks:\n  ${problems.join("\n  ")}`);
        const gateway = path.join(pkgDir, GATEWAY);
        const plugin = path.join(pkgDir, PLUGIN);
        const tools = await checkGateway(gateway, { env, cwd, configDir });
        const records = checkPlugin(plugin, { env, cwd, home, stateDir });
        const kib = (file) => (statSync(file).size / 1024).toFixed(1);
        console.log(
            `ok: packed @clawdbuilder/jig-opencode (plugin ${kib(plugin)} KiB, gateway ${kib(gateway)} KiB; tools: ${tools.join(", ")}; ${records} plugin decisions)`,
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
