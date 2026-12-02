// Bundles Jig for OpenCode's two programs into adapters/opencode/dist: the plugin OpenCode loads (`jig-plugin.js`: a
// `.js` file, since OpenCode does not load `.mjs` plugins) and the MCP gateway it starts (`jig-gateway.mjs`). The plugin
// holds the policy engine and nothing heavier; the gateway holds the gateway with Jig's connectors. Each bundle holds
// everything it needs, so neither reads a node_modules. dist/ is never committed; `npm pack` of the adapter builds it
// (`prepack`).
//   node scripts/build-opencode.mjs [--out <folder>]
import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "adapters/opencode/dist");
export const PLUGIN_BUNDLE = "jig-plugin.js";
export const GATEWAY_BUNDLE = "jig-gateway.mjs";

// A CommonJS dependency of the gateway asks for Node modules with `require`, which an ES module does not have.
const REQUIRE = [
    'import { createRequire as jigCreateRequire } from "node:module";',
    "const require = jigCreateRequire(import.meta.url);",
].join("\n");

const BUNDLES = [
    { name: PLUGIN_BUNDLE, entry: "adapters/opencode/src/plugin-main.ts" },
    // The gateway with Jig's connectors built in: the adapter's own entry, so the gateway package names no connector.
    { name: GATEWAY_BUNDLE, entry: "adapters/opencode/src/gateway-main.ts", banner: REQUIRE },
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

/** Builds both programs into `outDir` and gives each one's size. */
export async function buildOpenCode({ outDir = OUT } = {}) {
    const target = path.resolve(outDir);
    mkdirSync(target, { recursive: true });
    const built = [];
    for (const { name, entry, banner } of BUNDLES) {
        const file = path.join(target, name);
        await build({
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
            ...(banner === undefined ? {} : { banner: { js: banner } }),
        });
        built.push({ name, file, bytes: statSync(file).size });
    }
    return built;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { out: { type: "string" } } });
    const built = await buildOpenCode(values.out === undefined ? {} : { outDir: values.out });
    for (const { name, file, bytes } of built) {
        console.log(`${name.padEnd(16)} ${(bytes / 1024).toFixed(1).padStart(8)} KiB  ${path.relative(ROOT, file)}`);
    }
}
