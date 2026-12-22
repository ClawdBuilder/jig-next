// Bundles Jig's command line into packages/cli/dist, the folder `npm pack` of @clawdbuilder/jig ships (`prepack`):
//   jig.mjs, chunk-*.mjs   the CLI, split so that a command loads only its own code: `jig status` never loads the UI,
//                          the gateway, the runtime, MCP or the daemon's client and server, which come in by `import()`
//                          for `ui`, `pin`, `serve` and `daemon` alone;
//   jig-plugin.js, jig-gateway.mjs, jig-sandbox-shim.mjs, jig-sandbox-proxy.mjs, review-web/
//                          Jig for OpenCode, which `jig setup opencode` points OpenCode at, here beside the CLI;
//   jig-session.mjs, jig-mcp-bridge.mjs, jig-llm-proxy.mjs, jig-hook-outer.mjs
//                          the outer-sandbox supervisor, MCP bridge, host LLM proxy and outer hook client entry points,
//                          standalone beside the CLI;
//   pi/, claude-code/      local Pi extension and Claude Code marketplace, each with its own isolated bundles;
//   ui-web/                the workbench page `jig ui` serves (packages/ui/web/dist, built and committed);
//   skills/<name>/         the built-in connectors' skills, which `jig skills sync` copies into each agent;
//   THIRD-PARTY-NOTICES.txt  every package in the bundles with its license, then the review page's and the workbench
//                          page's notices (the latter also in ui-web/).
// The build fails if a bundle needs a package it does not hold, reads a package.json at run time, or if `jig.mjs` loads
// the UI, the gateway, the runtime, a connector, MCP, the daemon (but for the reader of its files) or an HTTP or socket
// module before a command asks for it.
//   node scripts/build-cli.mjs [--out <folder>]
import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { buildClaudePlugin } from "./build-claude-plugin.mjs";
import { buildPiExtension } from "./build-pi-extension.mjs";
import { buildOpenCode } from "./build-opencode.mjs";
import {
    assertNoRuntimePackageJsonRead,
    assertSelfContained,
    cleanOut,
    confineToRepo,
    inlinePackageVersion,
    outputFiles,
    REQUIRE_BANNER,
    ROOT,
} from "./bundle.mjs";
import { collectNotices, noticesDrift, OVERRIDES } from "./notices.mjs";
import { BUILT_INS } from "../packages/cli/src/built-ins.ts";

const CLI = path.join(ROOT, "packages/cli");
const OUT = path.join(CLI, "dist");
export const ENTRY = "jig.mjs";
export const NOTICES = "THIRD-PARTY-NOTICES.txt";
const UI_WEB = path.join(ROOT, "packages/ui/web");
const UI_WEB_NOTICES = path.join(OVERRIDES, "ui-web-notices.txt");
/** What the workbench page bundles, each of which its committed notices must list at the version it is built with. */
const UI_WEB_PACKAGES = [
    "@fontsource-variable/bricolage-grotesque",
    "@fontsource-variable/jetbrains-mono",
    "marked",
    "react",
    "react-dom",
    "scheduler",
    "tailwindcss",
    "vite",
];
const REVIEW_WEB_NOTICES = path.join(ROOT, "connectors/review/web/dist", NOTICES);

/** What `jig.mjs` must not load until a command imports it: the heavy parts, and every network module. Of the daemon, only
 *  the readers of its files (`files.ts`, with the settings check `config.ts` it gives, `runs-files.ts`, `watches-files.ts`
 *  and `service-files.ts`) load at start, for `status`, `doctor`, `runs`, `watches` and `daemon`; its client and server
 *  come in by `import()` for `ui`, `serve` and `daemon`. */
const NOT_AT_START = [
    /(?:^|\/)packages\/(?:ui|gateway|runtime)\//,
    /(?:^|\/)packages\/daemon\/(?!src\/(?:files|config|runs-files|watches-files|service-files)\.ts$)/,
    /(?:^|\/)connectors\//,
    /node_modules\/@modelcontextprotocol\//,
    /node_modules\/(?:mongodb|bson|socks|marked|yaml)\//,
];
const NOT_AT_START_BUILTINS = /^(?:node:)?(?:http|https|http2|net|tls|dns|dgram)$/;

/**
 * What `jig.mjs` loads before any command runs: the outputs it reaches through static imports, and the source files and
 * external modules in them. A dynamic `import()` ends the walk, as it ends what Node loads.
 */
export function startupClosure(metafile, entry) {
    const outputs = new Set();
    const inputs = new Set();
    const external = new Set();
    const visit = (output) => {
        if (outputs.has(output)) return;
        outputs.add(output);
        const meta = metafile.outputs[output];
        if (meta === undefined) throw new Error(`no output ${output} in the metafile`);
        for (const input of Object.keys(meta.inputs)) inputs.add(input);
        for (const { path: imported, kind, external: isExternal } of meta.imports) {
            if (kind !== "import-statement" && kind !== "require-call") continue;
            if (isExternal) external.add(imported);
            else visit(imported);
        }
    };
    visit(entry);
    return { outputs: [...outputs], inputs: [...inputs], external: [...external] };
}

/** Fails if the start-up closure of the entry holds anything `NOT_AT_START`. */
export function assertLightStart(metafile, entry) {
    const { inputs, external } = startupClosure(metafile, entry);
    const heavy = [
        ...inputs.filter((input) => NOT_AT_START.some((pattern) => pattern.test(input))),
        ...external.filter((name) => NOT_AT_START_BUILTINS.test(name)),
    ];
    if (heavy.length > 0) {
        throw new Error(
            `${ENTRY} loads these before any command asks for them; import them with import() where they are used:\n  ${heavy.join("\n  ")}`,
        );
    }
}

function folderBytes(dir) {
    let total = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        total += entry.isDirectory() ? folderBytes(full) : statSync(full).size;
    }
    return total;
}

/** Copies each built-in connector's skill, found as the CLI finds it from its sources, to `skills/<name>/`. */
function copySkills(target) {
    const fromCli = createRequire(path.join(CLI, "package.json"));
    for (const { name, packageName } of BUILT_INS) {
        const skill = path.dirname(fromCli.resolve(`${packageName}/skills/${name}/SKILL.md`));
        cpSync(skill, path.join(target, "skills", name), { recursive: true });
    }
}

/** Build directly in the archive tree. Never copy a previous build, workspace links or test fixtures. */
async function buildLocalAdapters(target) {
    const pi = path.join(target, "pi");
    await buildPiExtension({ outDir: path.join(pi, "dist") });
    const source = path.join(ROOT, "adapters/pi");
    const {
        name,
        version,
        type,
        keywords,
        pi: extension,
    } = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8"));
    const manifest = { name, version, type, private: true, keywords, pi: extension };
    writeFileSync(path.join(pi, "package.json"), `${JSON.stringify(manifest, null, 4)}\n`);
    for (const file of ["LICENSE", "README.md"]) copyFileSync(path.join(source, file), path.join(pi, file));

    const claude = path.join(target, "claude-code");
    await buildClaudePlugin({ outDir: path.join(claude, "dist") });
    for (const file of [
        ".claude-plugin/plugin.json",
        ".claude-plugin/marketplace.json",
        "hooks/hooks.json",
        "skills/jig/SKILL.md",
        "README.md",
        "LICENSE",
    ]) {
        cpSync(path.join(ROOT, "adapters/claude-code", file), path.join(claude, file));
    }
}

/** Builds the CLI into `outDir`, emptied first, with the agent integrations, the two pages, the skills and the notices beside
 *  it, and gives the size of each part and the CLI's metafile. */
export async function buildCli({ outDir = OUT } = {}) {
    const target = path.resolve(outDir);
    if (!existsSync(path.join(UI_WEB, "dist", "index.html"))) {
        throw new Error(`${path.relative(ROOT, UI_WEB)}/dist has no index.html: build the workbench page first`);
    }
    const drift = noticesDrift(UI_WEB_NOTICES, path.join(UI_WEB, "package-lock.json"), UI_WEB_PACKAGES);
    if (drift.length > 0) {
        throw new Error(
            `${path.relative(ROOT, UI_WEB_NOTICES)} is not the page's dependencies: read their licenses again and update it:\n  ${drift.join("\n  ")}`,
        );
    }
    cleanOut(target);
    const opencode = await buildOpenCode({ outDir: target, clean: false });
    const sandboxBundles = [];
    for (const [name, entryPoint] of [
        ["jig-session.mjs", "packages/sandbox/src/session-main.ts"],
        ["jig-mcp-bridge.mjs", "packages/sandbox/src/mcp-bridge-main.ts"],
        ["jig-llm-proxy.mjs", "packages/sandbox/src/llm-proxy-main.ts"],
        ["jig-hook-outer.mjs", "adapters/claude-code/src/hook-outer-main.ts"],
    ]) {
        const file = path.join(target, name);
        const built = await build({
            absWorkingDir: ROOT,
            entryPoints: [entryPoint],
            outfile: file,
            platform: "node",
            target: "node22",
            format: "esm",
            bundle: true,
            packages: "bundle",
            plugins: [inlinePackageVersion, confineToRepo],
            metafile: true,
            logLevel: "warning",
        });
        assertSelfContained(built.metafile, { label: name });
        assertNoRuntimePackageJsonRead(outputFiles(built.metafile));
        sandboxBundles.push({ name, file, bytes: statSync(file).size, metafile: built.metafile });
    }
    const { metafile } = await build({
        absWorkingDir: ROOT,
        entryPoints: { jig: "packages/cli/src/main.ts" },
        outdir: target,
        entryNames: "[name]",
        chunkNames: "chunk-[hash]",
        outExtension: { ".js": ".mjs" },
        splitting: true,
        platform: "node",
        target: "node22",
        format: "esm",
        bundle: true,
        packages: "bundle",
        plugins: [inlinePackageVersion, confineToRepo],
        banner: { js: REQUIRE_BANNER },
        metafile: true,
        logLevel: "warning",
    });
    assertSelfContained(metafile, { label: "the CLI" });
    assertNoRuntimePackageJsonRead(outputFiles(metafile));
    const entry = Object.keys(metafile.outputs).find((one) => path.resolve(ROOT, one) === path.join(target, ENTRY));
    assertLightStart(metafile, entry);

    const uiWeb = path.join(target, "ui-web");
    cpSync(path.join(UI_WEB, "dist"), uiWeb, { recursive: true });
    copyFileSync(UI_WEB_NOTICES, path.join(uiWeb, NOTICES));
    copySkills(target);
    await buildLocalAdapters(target);
    const notices = path.join(target, NOTICES);
    writeFileSync(
        notices,
        collectNotices({
            title: "Jig's command line (@clawdbuilder/jig)",
            metafiles: [
                metafile,
                ...opencode.flatMap((one) => (one.metafile === undefined ? [] : [one.metafile])),
                ...sandboxBundles.map((one) => one.metafile),
            ],
            extra: [
                { title: "the review page (review-web)", file: REVIEW_WEB_NOTICES },
                { title: "the workbench page (ui-web)", file: UI_WEB_NOTICES },
            ],
        }),
    );
    const cliFiles = outputFiles(metafile);
    return {
        cli: { file: path.join(target, ENTRY), bytes: cliFiles.reduce((sum, file) => sum + statSync(file).size, 0) },
        chunks: cliFiles.length - 1,
        metafile,
        opencode,
        sandboxBundles,
        uiWeb: { file: uiWeb, bytes: folderBytes(uiWeb) },
        skills: { file: path.join(target, "skills"), bytes: folderBytes(path.join(target, "skills")) },
        notices: { file: notices, bytes: statSync(notices).size },
    };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { out: { type: "string" } } });
    const built = await buildCli(values.out === undefined ? {} : { outDir: values.out });
    const kib = (bytes) => `${(bytes / 1024).toFixed(1).padStart(8)} KiB`;
    const where = (file) => path.relative(ROOT, file);
    console.log(
        `${"jig.mjs + chunks".padEnd(24)} ${kib(built.cli.bytes)}  ${where(built.cli.file)} (${built.chunks} chunks)`,
    );
    for (const { name, file, bytes } of built.opencode.filter((one) => one.name !== NOTICES))
        console.log(`${name.padEnd(24)} ${kib(bytes)}  ${where(file)}`);
    for (const { name, file, bytes } of built.sandboxBundles)
        console.log(`${name.padEnd(24)} ${kib(bytes)}  ${where(file)}`);
    for (const [name, part] of [
        ["ui-web/", built.uiWeb],
        ["skills/", built.skills],
        [NOTICES, built.notices],
    ]) {
        console.log(`${name.padEnd(24)} ${kib(part.bytes)}  ${where(part.file)}`);
    }
}
