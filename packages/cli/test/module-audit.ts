// Which modules a new process loads while it runs commands, to show that the everyday ones load nothing heavy.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPOSITORY = path.resolve(import.meta.dirname, "../../..");

/** Pi, `typebox`, MCP, the network, `marked`, the gateway, the runtime, the daemon's client and server (its file
 *  readers are light), every plugin and connector, and their heavy dependencies (the MongoDB driver, `socks`, `yaml`). */
export const HEAVY_MODULES =
    /@earendil-works|typebox|@modelcontextprotocol|^node:(http|https|http2|net|tls)$|\/marked\/|\/packages\/(gateway|runtime)\/|\/packages\/daemon\/src\/(?!(files|config|runs-files|watches-files|service-files)\.ts$)|\/plugins\/|\/connectors\/|\/node_modules\/(mongodb|bson|socks|yaml)\//;

/** Runs the commands in one new process and gives every module it loaded. A command that keeps running, such as
 *  `ui`, is stopped through its `signal` as soon as it has printed its address. Only what is loaded counts: a file that is
 *  merely resolved, such as a built-in connector's skill found through `require.resolve`, runs nothing and is not listed. */
export function loadedBy(commands: string[][], env: NodeJS.ProcessEnv, cwd: string): string[] {
    const script = [
        'import { registerHooks } from "node:module";',
        "const loaded = [];",
        "registerHooks({ load(url, context, next) {",
        "    loaded.push(url);",
        "    return next(url, context);",
        "} });",
        // The sources, by path: the published package is a bundle and exports nothing.
        `const { runCli } = await import(${JSON.stringify(pathToFileURL(path.join(REPOSITORY, "packages/cli/src/index.ts")).href)});`,
        "let said = '';",
        "let stop = new AbortController();",
        "const io = { stdout: (t) => { said += t; if (t.includes('http://localhost:')) stop.abort(); }, stderr: (t) => { said += t; }, isTty: false };",
        `for (const argv of ${JSON.stringify(commands)}) {`,
        "    stop = new AbortController();",
        `    const code = await runCli(argv, { env: ${JSON.stringify(env)}, cwd: ${JSON.stringify(cwd)}, io, signal: stop.signal });`,
        "    if (code > 1) throw new Error(argv.join(' ') + ' exited ' + code + ': ' + said);",
        "}",
        "console.log(JSON.stringify(loaded));",
    ].join("\n");
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    delete childEnv.NODE_OPTIONS;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: REPOSITORY,
        env: childEnv,
        encoding: "utf8",
        timeout: 60_000,
    });
    assert.equal(child.status, 0, child.stderr);
    const loaded = JSON.parse(child.stdout) as string[];
    // The hook is live: it saw the CLI itself load. A hook that saw nothing would pass every "does not load" check.
    assert.ok(
        loaded.some((url) => url.endsWith("/packages/cli/src/index.ts")),
        "the module audit saw no module load",
    );
    return loaded;
}
