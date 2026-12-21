// `npm run check:claude`: the Claude Code plugin packed the way npm ships it, unpacked into an empty folder with no
// node_modules and no Pi, then exercised through both of its bundled programs:
//   1. `npm pack --workspace=@clawdbuilder/jig` runs `prepack` (esbuild) and writes the tarball;
//   2. the tarball is unpacked into a temporary folder and checked: manifests, hooks, skill and both bundles are there,
//      and no `bin/`, `test/` or `EGM.md` slipped in;
//   3. `dist/jig-hook.mjs` stays small and pure (no Pi, MCP, `node:http`, `node:child_process`, `marked` or connector),
//      denies a secret path read and a `gh pr merge` command while allowing a normal workspace read, and enforces the
//      workflow holds another process wrote to the state folder: a write and `git push` in a held folder are denied
//      while a read there still goes;
//   4. `dist/jig-gateway.mjs` starts over stdio MCP with no `node_modules`, lists `jig`, `jira`, `logs`, `mongo`, `api`,
//      `ci`, `deploy`, `runtime`, `pr`, `release`, `review` and `workflow`, answers `jig status` cleanly, says `mongo` and
//      `ops` need their sections, lists an OpenAPI collection written as YAML through `api`, and exits 0 when stdin closes;
//      the review page it serves (`dist/review-web`) is in the tarball, and `socks` and `yaml` are bundled.
// The package is published, so the tarball also passes `tarballProblems` (scripts/published.mjs): the root LICENSE, the
// notices, no TypeScript, no dependencies, and the manifest npm needs.
//   node scripts/check-claude.mjs [--tarball <file>] [--keep]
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
import { checkArguments, tarballOf, tarballProblems } from "./published.mjs";

// 128 KiB until the git rules (templates, reading git commands, protected branches) joined the hook: about 55 KiB more,
// a few milliseconds to load next to Node's own start. adapters/claude-code/test/plugin.test.ts holds the same limit.
const MAX_HOOK_BYTES = 192 * 1024;
const REQUIRED_FILES = [
    ".claude-plugin/plugin.json",
    ".claude-plugin/marketplace.json",
    "hooks/hooks.json",
    "skills/jig/SKILL.md",
    "dist/jig-hook.mjs",
    "dist/jig-gateway.mjs",
    "dist/review-web/index.html",
    "dist/THIRD-PARTY-NOTICES.txt",
    "README.md",
    "LICENSE",
];
const FORBIDDEN_HOOK_TOKENS = [
    "@earendil-works/pi-",
    "@modelcontextprotocol/",
    "node:http",
    "node:child_process",
    "marked",
    "git-forge",
    "jig-logs",
    "jig-jira",
    "createJiraConnector",
    "jig-workflow",
    "createWorkflowConnector",
    "jig-review",
    "createReviewConnector",
    "jig-mongo",
    "createMongoConnector",
    "jig-api",
    "createApiConnector",
    "jig-ops",
    "createOpsConnector",
    // esbuild names each bundled source file in a comment, so this finds any connector's code.
    "connectors/",
];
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

/** Checks tarball membership and hook bundle purity. */
function checkPackageContents(pkgDir, tarEntries) {
    const problems = tarballProblems(
        path.resolve(pkgDir, "../.."),
        tarEntries.map((entry) => entry.replace(/^package\//, "")),
        "packages/cli",
    );
    for (const rel of REQUIRED_FILES) {
        if (!existsSync(path.join(pkgDir, rel))) problems.push(`missing required file in tarball: ${rel}`);
    }
    for (const entry of tarEntries) {
        const stripped = entry.replace(/^package\//, "");
        if (/(?:^|\/)bin(?:\/|$)/.test(stripped)) {
            problems.push(`forbidden bin/ entry in Claude Code plugin tarball: ${stripped}`);
        }
        if (stripped.endsWith("EGM.md")) problems.push(`EGM.md must not be packed: ${stripped}`);
        if (stripped === "test" || stripped.startsWith("test/")) {
            problems.push(`test file must not be packed: ${stripped}`);
        }
    }
    const version = JSON.parse(readFileSync(path.resolve(pkgDir, "../../package.json"), "utf8")).version;
    const plugin = JSON.parse(readFileSync(path.join(pkgDir, ".claude-plugin/plugin.json"), "utf8"));
    const marketplace = JSON.parse(readFileSync(path.join(pkgDir, ".claude-plugin/marketplace.json"), "utf8"));
    if (
        plugin.version !== version ||
        marketplace.plugins[0]?.version !== version ||
        marketplace.plugins[0]?.source !== "./"
    )
        problems.push("Claude Code must load the local plugin matching the CLI version");
    const hookFile = path.join(pkgDir, "dist/jig-hook.mjs");
    if (existsSync(hookFile)) {
        const bytes = statSync(hookFile).size;
        if (bytes > MAX_HOOK_BYTES) {
            problems.push(`dist/jig-hook.mjs is ${(bytes / 1024).toFixed(1)} KiB (limit ${MAX_HOOK_BYTES / 1024} KiB)`);
        }
        const source = readFileSync(hookFile, "utf8");
        for (const token of FORBIDDEN_HOOK_TOKENS) {
            if (source.includes(token)) problems.push(`dist/jig-hook.mjs must not bundle ${token}`);
        }
    }
    const gatewayFile = path.join(pkgDir, "dist/jig-gateway.mjs");
    // esbuild inlines socks when it can find it; a require left behind means it was not installed, and a SOCKS tunnel
    // to MongoDB would fail at run time.
    if (existsSync(gatewayFile) && /require\(\s*["']socks["']\s*\)/.test(readFileSync(gatewayFile, "utf8"))) {
        problems.push("dist/jig-gateway.mjs still requires socks: it was not bundled");
    }
    // yaml is CommonJS: the bundle must hold it, with no require left that the unpacked package could not meet.
    if (existsSync(gatewayFile) && /require\(\s*["']yaml["']\s*\)/.test(readFileSync(gatewayFile, "utf8"))) {
        problems.push("dist/jig-gateway.mjs still requires yaml: it was not bundled");
    }
    return problems;
}

/** Runs the unpacked hook bundle in an isolated environment and checks key policy verdicts. */
function checkHook(hookFile, { env, cwd, home, stateDir }) {
    const ask = (payload) => {
        const out = run(process.execPath, [hookFile], {
            env,
            cwd,
            input: JSON.stringify(payload),
        }).trim();
        return out === "" ? {} : JSON.parse(out);
    };

    const awsDeny = ask({
        hook_event_name: "PreToolUse",
        session_id: "check-claude",
        cwd,
        tool_name: "Read",
        tool_input: { file_path: path.join(home, ".aws", "credentials") },
    });
    if (awsDeny.hookSpecificOutput?.permissionDecision !== "deny") {
        throw new Error(`hook did not deny ~/.aws/credentials read: ${JSON.stringify(awsDeny)}`);
    }

    const ghDeny = ask({
        hook_event_name: "PreToolUse",
        session_id: "check-claude",
        cwd,
        tool_name: "Bash",
        tool_input: { command: "gh pr merge 42 --squash" },
    });
    if (ghDeny.hookSpecificOutput?.permissionDecision !== "deny") {
        throw new Error(`hook did not deny gh pr merge: ${JSON.stringify(ghDeny)}`);
    }

    const allow = ask({
        hook_event_name: "PreToolUse",
        session_id: "check-claude",
        cwd,
        tool_name: "Read",
        tool_input: { file_path: path.join(cwd, "README.md") },
    });
    if (allow.hookSpecificOutput?.permissionDecision !== undefined) {
        throw new Error(`hook unexpectedly blocked workspace read: ${JSON.stringify(allow)}`);
    }

    checkWorkflowHolds(ask, { cwd, stateDir });
}

/** The holds the workflow connector writes, read by the hook in its own process: what they hold in `cwd` is denied. */
function checkWorkflowHolds(ask, { cwd, stateDir }) {
    const file = path.join(stateDir, "workflow-holds.json");
    const hold = {
        ticket: "ACME-1",
        workflow: "feature",
        stage: "build",
        until: "tests-pass-at-head",
        calls: ["write", "edit", "git push"],
        repos: [cwd],
    };
    writeFileSync(file, JSON.stringify({ version: 1, holds: [hold] }));
    try {
        const decided = (payload) =>
            ask({ hook_event_name: "PreToolUse", session_id: "check-claude", cwd, ...payload });
        const write = decided({
            tool_name: "Write",
            tool_input: { file_path: path.join(cwd, "src.ts"), content: "x" },
        });
        const reason = write.hookSpecificOutput?.permissionDecisionReason ?? "";
        if (write.hookSpecificOutput?.permissionDecision !== "deny" || !reason.startsWith("held by workflow feature")) {
            throw new Error(`hook did not hold a Write in a held folder: ${JSON.stringify(write)}`);
        }
        const push = decided({ tool_name: "Bash", tool_input: { command: "git push origin HEAD" } });
        if (push.hookSpecificOutput?.permissionDecision !== "deny") {
            throw new Error(`hook did not hold git push in a held folder: ${JSON.stringify(push)}`);
        }
        const read = decided({ tool_name: "Read", tool_input: { file_path: path.join(cwd, "README.md") } });
        if (read.hookSpecificOutput?.permissionDecision !== undefined) {
            throw new Error(`hook held a read in a held folder: ${JSON.stringify(read)}`);
        }
    } finally {
        rmSync(file, { force: true });
    }
}

/** Talks raw newline-delimited JSON-RPC 2.0 MCP over stdio to the unpacked gateway bundle. */
async function checkGateway(gatewayFile, { env, cwd, configDir }) {
    const child = spawn(
        process.execPath,
        [gatewayFile, "--agent", "claude-code", "--cwd", cwd, "--config-dir", configDir],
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
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "check-claude", version: "1.0.0" },
        });
        if (init.error !== undefined) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
        notify("notifications/initialized", {});

        const listed = await request(2, "tools/list", {});
        if (listed.error !== undefined) throw new Error(`tools/list failed: ${JSON.stringify(listed.error)}`);
        names = (listed.result?.tools ?? []).map((tool) => tool.name).sort();
        for (const required of [
            "api",
            "ci",
            "deploy",
            "git",
            "jig",
            "jira",
            "logs",
            "mongo",
            "pr",
            "release",
            "review",
            "runtime",
            "workflow",
        ]) {
            if (!names.includes(required)) {
                throw new Error(`gateway did not list ${required}; listed: ${names.join(", ")}`);
            }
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
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-claude-check-")));
    const packDir = path.join(root, "pack");
    const unpackDir = path.join(root, "unpacked");
    const home = path.join(root, "home");
    const xdgConfig = path.join(root, "xdg-config");
    const configDir = path.join(xdgConfig, "jig");
    const stateDir = path.join(root, "state");
    const claudeDir = path.join(root, "claude");
    const cwd = path.join(root, "work");
    for (const folder of [packDir, unpackDir, home, configDir, stateDir, claudeDir, cwd]) {
        mkdirSync(folder, { recursive: true });
    }
    writeApiSection(configDir, root);
    const env = {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: xdgConfig,
        JIG_STATE_DIR: stateDir,
        CLAUDE_CONFIG_DIR: claudeDir,
    };

    let failed = false;
    try {
        const tarball = tarballOf("@clawdbuilder/jig", { tarball: given, packDir });
        const tarEntries = run("tar", ["-tzf", tarball]).split("\n").filter(Boolean);
        run("tar", ["-xzf", tarball, "-C", unpackDir]);

        const pkgDir = path.join(unpackDir, "package", "dist", "claude-code");
        const problems = checkPackageContents(pkgDir, tarEntries);
        if (problems.length > 0) {
            throw new Error(`Claude Code plugin tarball failed checks:\n  ${problems.join("\n  ")}`);
        }

        const hookFile = path.join(pkgDir, "dist/jig-hook.mjs");
        const gatewayFile = path.join(pkgDir, "dist/jig-gateway.mjs");
        checkHook(hookFile, { env, cwd, home, stateDir });
        const tools = await checkGateway(gatewayFile, { env, cwd, configDir });

        const hookKiB = (statSync(hookFile).size / 1024).toFixed(1);
        const gatewayKiB = (statSync(gatewayFile).size / 1024).toFixed(1);
        console.log(
            `ok: packed @clawdbuilder/jig (${hookKiB} KiB hook, ${gatewayKiB} KiB gateway; tools: ${tools.join(", ")})`,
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
