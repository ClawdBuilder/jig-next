// `npm run check:pi`: Jig for Pi packed the way npm ships it, unpacked into an empty folder with no node_modules and no
// Pi, then loaded the way Pi loads an extension and taken through one session:
//   1. `npm pack --workspace=@clawdbuilder/jig` runs `prepack` (esbuild) and writes the tarball;
//   2. the tarball is unpacked and checked: `dist/jig-pi.mjs` is there and is what `pi.extensions` names, the review page
//      (`dist/review-web/index.html`) is beside it, no `test/` or `EGM.md` slipped in, and the bundle names no Pi
//      (`@earendil-works`), no `typebox` and no MCP SDK;
//   3. a fresh Node with an isolated home imports the bundle, hands it a fake Pi `ExtensionAPI`, and runs
//      `session_start`, the `jig` status tool, `api list` over a YAML collection, `ci services` with no `ops` section, a
//      `tool_call` to a protected path (blocked), a workspace `read` (allowed),
//      a `tool_call` of Jig's `bash` (judged and frozen, never left to the runtime), one `bash` command (run in the OS
//      sandbox with `structuredContent`, or refused with the fix where this machine has no sandbox), a `tool_result` with a
//      secret in it (redacted), a `turn_end` and `session_shutdown`;
//   4. today's `records/YYYY-MM-DD.jsonl` holds the decisions and the turn, with `enforcedBy: "pi"` and `agent: "pi"`.
// With JIG_REQUIRE_SANDBOX=1 a machine with no working OS sandbox fails the check instead of taking the refusal path.
// The package is published, so the tarball also passes `tarballProblems` (scripts/published.mjs): the root LICENSE, the
// notices, no TypeScript, no dependencies, and the manifest npm needs.
//   node scripts/check-pi.mjs [--tarball <file>] [--keep]
import { spawnSync } from "node:child_process";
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

const BUNDLE = "dist/jig-pi.mjs";
const REQUIRED_FILES = [
    "package.json",
    "README.md",
    BUNDLE,
    "dist/review-web/index.html",
    "dist/THIRD-PARTY-NOTICES.txt",
    "LICENSE",
];
const FORBIDDEN_TOKENS = ["@earendil-works", "typebox", "@modelcontextprotocol/"];
// Jig's twelve tools, and its `bash` in place of Pi's.
const TOOLS = [
    "api",
    "bash",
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

function checkPackage(pkgDir, tarEntries) {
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
        if (stripped.endsWith("EGM.md")) problems.push(`EGM.md must not be packed: ${stripped}`);
        if (stripped === "test" || stripped.startsWith("test/"))
            problems.push(`test file must not be packed: ${stripped}`);
    }
    const manifest = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
    const outer = JSON.parse(readFileSync(path.resolve(pkgDir, "../../package.json"), "utf8"));
    if (manifest.private !== true || manifest.name !== "@clawdbuilder/jig-pi" || manifest.version !== outer.version)
        problems.push("Pi must load the private extension matching the CLI version");
    if (JSON.stringify(manifest.pi?.extensions) !== JSON.stringify([`./${BUNDLE}`])) {
        problems.push(`package.json pi.extensions must be ["./${BUNDLE}"]: ${JSON.stringify(manifest.pi)}`);
    }
    if (!manifest.keywords?.includes("pi-package")) problems.push("package.json keywords must hold pi-package");
    const bundle = path.join(pkgDir, BUNDLE);
    if (existsSync(bundle)) {
        const source = readFileSync(bundle, "utf8");
        for (const token of FORBIDDEN_TOKENS) {
            if (source.includes(token)) problems.push(`${BUNDLE} must not hold ${token}`);
        }
        // esbuild inlines socks when it can find it; a require left behind means a SOCKS tunnel to MongoDB would fail.
        if (/require\(\s*["']socks["']\s*\)/.test(source))
            problems.push(`${BUNDLE} still requires socks: it was not bundled`);
        // yaml is CommonJS: the bundle must hold it, with no require left that the unpacked package could not meet.
        if (/require\(\s*["']yaml["']\s*\)/.test(source))
            problems.push(`${BUNDLE} still requires yaml: it was not bundled`);
    }
    return problems;
}

/** The child: loads the bundle as Pi would and drives one session. It prints one JSON line with what it saw. */
const CHILD = `
import { pathToFileURL } from "node:url";
import path from "node:path";
const [bundle, cwd, home] = process.argv.slice(1);
const tools = new Map();
const handlers = new Map();
const statuses = [];
const builtin = (name, extra = {}) => ({ name, sourceInfo: { path: "builtin:" + name, source: "builtin" }, ...extra });
const api = {
    on(event, handler) {
        if (!handlers.has(event)) handlers.set(event, []);
        handlers.get(event).push(handler);
    },
    registerTool(tool) {
        tools.set(tool.name, tool);
    },
    getAllTools() {
        const mine = [...tools.values()].map((tool) => ({
            name: tool.name,
            sourceInfo: { path: bundle, source: path.dirname(path.dirname(bundle)), baseDir: path.dirname(bundle) },
        }));
        return [builtin("read"), builtin("bash"), builtin("codemode"), ...mine];
    },
};
const ctx = {
    mode: "print",
    hasUI: false,
    cwd,
    ui: {
        select: async () => undefined,
        notify: () => undefined,
        setStatus: (key, text) => statuses.push([key, text ?? null]),
    },
    sessionManager: { getSessionId: () => "check-pi" },
};
async function emit(event, payload) {
    let answer;
    for (const handler of handlers.get(event) ?? []) {
        const result = await handler({ type: event, ...payload }, ctx);
        if (result !== undefined) answer = result;
    }
    return answer;
}
const { default: extension } = await import(pathToFileURL(bundle).href);
extension(api);
const registered = [...tools.keys()].sort();
const early = await tools.get("jig").execute("t0", { action: "status" }, undefined, undefined, ctx);
await emit("session_start", { reason: "startup" });
const status = await tools.get("jig").execute("t1", { action: "status" }, undefined, undefined, ctx);
const mongo = await tools.get("mongo").execute("t8", { action: "access", environment: "staging" }, undefined, undefined, ctx);
const apiList = await tools.get("api").execute("t9", { action: "list" }, undefined, undefined, ctx);
const opsList = await tools.get("ci").execute("t10", { action: "services" }, undefined, undefined, ctx);
const watches = await tools.get("jig").execute("t11", { action: "watches" }, undefined, undefined, ctx);
const secretRead = await emit("tool_call", {
    toolName: "read",
    toolCallId: "t2",
    input: { path: path.join(home, ".aws", "credentials") },
});
const readInput = { path: "README.md" };
const workspaceRead = await emit("tool_call", { toolName: "read", toolCallId: "t3", input: readInput });
const bashInput = { command: "echo jig-check" };
const bashJudged = await emit("tool_call", { toolName: "bash", toolCallId: "t6", input: bashInput });
const bashRun = await tools.get("bash").execute("t7", bashInput, undefined, undefined, ctx);
const token = "ghp_" + "Z".repeat(36);
const cleaned = await emit("tool_result", {
    toolName: "bash",
    toolCallId: "t4",
    input: { command: "env" },
    content: [{ type: "text", text: "TOKEN=" + token }],
    details: { output: token },
    structuredContent: { output: "TOKEN=" + token, exit_code: 0 },
    isError: false,
});
await emit("turn_end", {
    turnIndex: 0,
    message: { role: "assistant", model: "example-model", usage: { input: 10, output: 5, cacheRead: 1, cacheWrite: 2, cost: { total: 0.01 } } },
});
await emit("session_shutdown", { reason: "quit" });
const late = await tools.get("jig").execute("t5", { action: "status" }, undefined, undefined, ctx);
console.log(JSON.stringify({
    registered,
    early,
    status,
    secretRead,
    workspaceRead: workspaceRead ?? null,
    frozen: Object.isFrozen(readInput),
    bashJudged: bashJudged ?? null,
    bashFrozen: Object.isFrozen(bashInput),
    bashRun,
    bashSchema: tools.get("bash").outputSchema !== undefined,
    cleaned,
    late,
    mongo,
    apiList,
    opsList,
    watches,
    statuses,
    leaked: JSON.stringify(cleaned).includes(token),
}));
`;

function checkLifecycle(bundle, { env, cwd, home, stateDir }) {
    const out = run(process.execPath, ["--input-type=module", "-e", CHILD, bundle, cwd, home], { env, cwd });
    const seen = JSON.parse(out.trim().split("\n").at(-1));
    const fail = (what) => {
        throw new Error(`${what}: ${JSON.stringify(seen, null, 2)}`);
    };
    if (JSON.stringify(seen.registered) !== JSON.stringify(TOOLS)) fail("the extension did not register Jig's tools");
    if (seen.early?.isError !== true) fail("a tool call before session_start was not refused");
    const statusText = seen.status?.content?.[0]?.text ?? "";
    if (seen.status?.isError === true || !statusText.startsWith("Jig for Pi")) fail("jig status failed");
    // The daemon's client is in the bundle: without it the jig tool would have `status` alone.
    if (seen.watches?.content?.[0]?.text !== "No watches of this session.")
        fail("jig watches did not look for watches");
    if (seen.secretRead?.block !== true) fail("a read of ~/.aws/credentials was not blocked");
    if (seen.workspaceRead !== null) fail("a workspace read was blocked");
    if (!seen.frozen) fail("the judged arguments of an allowed read were not frozen");
    if (seen.bashJudged !== null) fail("Jig's bash was blocked in the workspace");
    if (!seen.bashFrozen) fail("the judged arguments of Jig's bash were not frozen");
    if (!seen.bashSchema) fail("Jig's bash declares no outputSchema");
    const bashText = seen.bashRun?.content?.[0]?.text ?? "";
    const ranInside = seen.bashRun?.structuredContent?.exit_code === 0 && bashText.startsWith("jig-check");
    const refusedWithFix = seen.bashRun?.isError === true && /OS sandbox is not active[\s\S]*bubblewrap/.test(bashText);
    if (!ranInside && !refusedWithFix) fail("Jig's bash neither ran in the OS sandbox nor refused with the fix");
    if (!ranInside && process.env.JIG_REQUIRE_SANDBOX === "1") fail("JIG_REQUIRE_SANDBOX=1, but Jig's bash refused");
    if (seen.leaked || seen.cleaned?.structuredContent === undefined) fail("tool_result did not redact the secret");
    if (seen.late?.isError !== true) fail("a tool call after session_shutdown was not refused");
    const mongoText = seen.mongo?.content?.[0]?.text ?? "";
    if (seen.mongo?.isError !== true || !mongoText.includes('"mongo" section'))
        fail("mongo with no section did not name it");
    const apiText = seen.apiList?.content?.[0]?.text ?? "";
    if (seen.apiList?.isError === true || !apiText.includes("listCheckItems"))
        fail("api did not list the YAML collection");
    const opsText = seen.opsList?.content?.[0]?.text ?? "";
    if (seen.opsList?.isError !== true || !opsText.includes('"ops" section'))
        fail("ops with no section did not name it");
    const day = new Date().toISOString().slice(0, 10);
    const file = path.join(stateDir, "records", `${day}.jsonl`);
    if (!existsSync(file)) throw new Error(`no records file at ${file}`);
    const lines = readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const decisions = lines.filter((line) => line.kind === "decision");
    const byPi = decisions.filter((line) => line.enforcedBy === "pi" && line.agent === "pi");
    if (
        byPi.length < 2 ||
        !byPi.some((line) => line.decision === "deny") ||
        !byPi.some((line) => line.decision === "allow")
    ) {
        throw new Error(`records do not hold Pi's allow and deny decisions:\n${JSON.stringify(decisions, null, 2)}`);
    }
    if (!lines.some((line) => line.kind === "turn" && line.model === "example-model" && line.session === "check-pi")) {
        throw new Error(`records do not hold the turn:\n${JSON.stringify(lines, null, 2)}`);
    }
    return lines.length;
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

function main() {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-pi-check-")));
    const packDir = path.join(root, "pack");
    const unpackDir = path.join(root, "unpacked");
    const home = path.join(root, "home");
    const xdgConfig = path.join(root, "xdg-config");
    const stateDir = path.join(root, "state");
    const cwd = path.join(root, "work");
    for (const folder of [packDir, unpackDir, home, path.join(xdgConfig, "jig"), stateDir, cwd]) {
        mkdirSync(folder, { recursive: true });
    }
    writeApiSection(path.join(xdgConfig, "jig"), root);
    const env = {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: xdgConfig,
        JIG_STATE_DIR: stateDir,
        PI_CODING_AGENT_DIR: path.join(home, ".pi", "agent"),
    };
    let failed = false;
    try {
        const tarball = tarballOf("@clawdbuilder/jig", { tarball: given, packDir });
        const tarEntries = run("tar", ["-tzf", tarball]).split("\n").filter(Boolean);
        run("tar", ["-xzf", tarball, "-C", unpackDir]);
        const pkgDir = path.join(unpackDir, "package", "dist", "pi");
        const problems = checkPackage(pkgDir, tarEntries);
        if (problems.length > 0) throw new Error(`Jig for Pi tarball failed checks:\n  ${problems.join("\n  ")}`);
        const bundle = path.join(pkgDir, BUNDLE);
        const records = checkLifecycle(bundle, { env, cwd, home, stateDir });
        const kib = (statSync(bundle).size / 1024).toFixed(1);
        console.log(
            `ok: packed @clawdbuilder/jig (${kib} KiB extension; tools: ${TOOLS.join(", ")}; ${records} record lines)`,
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

main();
