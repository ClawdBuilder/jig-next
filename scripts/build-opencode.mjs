// Bundles Jig for OpenCode into adapters/opencode/dist: the plugin OpenCode loads (`jig-plugin.js`: a `.js` file, since
// OpenCode does not load `.mjs` plugins), the MCP gateway it starts (`jig-gateway.mjs`), the program `jig-sh` runs to put
// a shell in the OS sandbox (`jig-sandbox-shim.mjs`), and the filtered-network proxy the plugin starts as its own process
// (`jig-sandbox-proxy.mjs`). It copies the review connector's built page to dist/review-web, where the gateway's
// `review` serves it. The plugin holds the policy engine and the pure part of jig-sandbox, and the build fails if
// anything heavier gets in. Each bundle holds everything it needs, so none reads a node_modules. dist/ is never
// committed; `npm pack` of the adapter builds it (`prepack`).
//   node scripts/build-opencode.mjs [--out <folder>]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "adapters/opencode/dist");
export const PLUGIN_BUNDLE = "jig-plugin.js";
export const GATEWAY_BUNDLE = "jig-gateway.mjs";
export const SHIM_BUNDLE = "jig-sandbox-shim.mjs";
export const PROXY_BUNDLE = "jig-sandbox-proxy.mjs";
// The review page, built and committed in the review connector.
const REVIEW_WEB = path.join(ROOT, "connectors/review/web/dist");

/** Source folders whose code must never be in the plugin: the managed sandbox, its proxy, the runtime, the gateway and
 *  the connectors. The plugin may take from jig-sandbox only what `@clawdbuilder/jig-sandbox/pure` exports. */
const NOT_IN_PLUGIN = [
    /^packages\/sandbox\/src\/(proxy|proxy-main|linux|macos|provider|shim-main)\.ts$/,
    /^packages\/runtime\//,
    /^packages\/gateway\//,
    /^connectors\//,
    /^node_modules\//,
];

// A CommonJS dependency of the gateway asks for Node modules with `require`, which an ES module does not have.
const REQUIRE = [
    'import { createRequire as jigCreateRequire } from "node:module";',
    "const require = jigCreateRequire(import.meta.url);",
].join("\n");

const BUNDLES = [
    { name: PLUGIN_BUNDLE, entry: "adapters/opencode/src/plugin-main.ts" },
    // The gateway with Jig's connectors built in: the adapter's own entry, so the gateway package names no connector.
    { name: GATEWAY_BUNDLE, entry: "adapters/opencode/src/gateway-main.ts", banner: REQUIRE },
    { name: SHIM_BUNDLE, entry: "packages/sandbox/src/shim-main.ts" },
    { name: PROXY_BUNDLE, entry: "packages/sandbox/src/proxy-main.ts" },
];

/** The gateway reads its version from the package.json beside its sources, and a bundle has none: it is written in. */
const gatewayVersion = {
    name: "gateway-version",
    setup(bundler) {
        bundler.onLoad({ filter: /[\\/]packages[\\/]gateway[\\/]src[\\/]gateway\.ts$/ }, (args) => {
            const read = 'readFileSync(new URL("../package.json", import.meta.url), "utf8")';
            const source = readFileSync(args.path, "utf8");
            if (!source.includes(read)) {
                throw new Error(
                    `${args.path} no longer reads its version as the build expects: update the build script`,
                );
            }
            const manifest = readFileSync(path.join(path.dirname(args.path), "../package.json"), "utf8");
            const inline = JSON.stringify(JSON.stringify({ version: JSON.parse(manifest).version }));
            return { contents: source.replace(read, () => inline), loader: "ts" };
        });
    },
};

const folderBytes = (folder) =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .reduce((sum, entry) => sum + statSync(path.join(entry.parentPath, entry.name)).size, 0);

/** Fails when a source the plugin must not hold went into it. */
function checkPluginInputs(metafile) {
    const inputs = Object.keys(metafile.inputs).map((input) => input.replaceAll("\\", "/"));
    const held = inputs.filter((input) => NOT_IN_PLUGIN.some((pattern) => pattern.test(input)));
    if (held.length > 0) throw new Error(`${PLUGIN_BUNDLE} holds what it must not: ${held.join(", ")}`);
}

/** Builds the four programs into `outDir`, copies the review page beside them, and gives their sizes. */
export async function buildOpenCode({ outDir = OUT } = {}) {
    const target = path.resolve(outDir);
    mkdirSync(target, { recursive: true });
    const built = [];
    for (const { name, entry, banner } of BUNDLES) {
        const file = path.join(target, name);
        const result = await build({
            absWorkingDir: ROOT,
            entryPoints: [entry],
            outfile: file,
            platform: "node",
            target: "node22",
            format: "esm",
            bundle: true,
            packages: "bundle",
            plugins: [gatewayVersion],
            logLevel: "warning",
            metafile: name === PLUGIN_BUNDLE,
            ...(banner === undefined ? {} : { banner: { js: banner } }),
        });
        if (name === PLUGIN_BUNDLE) checkPluginInputs(result.metafile);
        built.push({ name, file, bytes: statSync(file).size });
    }
    if (!existsSync(path.join(REVIEW_WEB, "index.html"))) {
        throw new Error(`${path.relative(ROOT, REVIEW_WEB)} has no index.html: build the review page first`);
    }
    const web = path.join(target, "review-web");
    rmSync(web, { recursive: true, force: true });
    cpSync(REVIEW_WEB, web, { recursive: true });
    built.push({ name: "review-web/", file: web, bytes: folderBytes(web) });
    return built;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { out: { type: "string" } } });
    const built = await buildOpenCode(values.out === undefined ? {} : { outDir: values.out });
    for (const { name, file, bytes } of built) {
        console.log(`${name.padEnd(22)} ${(bytes / 1024).toFixed(1).padStart(8)} KiB  ${path.relative(ROOT, file)}`);
    }
}
