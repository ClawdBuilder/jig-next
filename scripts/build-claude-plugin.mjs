// Bundles the Claude Code plugin's two programs into adapters/claude-code/dist: the hook and the gateway, and copies the
// review connector's built page to dist/review-web, where the bundled gateway serves it. A plugin is installed with no
// node_modules, so each bundle holds everything it needs, and the build fails if one needs a package it does not hold.
// dist/THIRD-PARTY-NOTICES.txt lists every package in them, with its license. dist/ is never committed; `npm pack` of
// the adapter builds it (`prepack`).
//   node scripts/build-claude-plugin.mjs [--out <folder>]
import { cpSync, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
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
import { collectNotices } from "./notices.mjs";

const OUT = path.join(ROOT, "adapters/claude-code/dist");
// The review page, built and committed in the review connector: the bundled gateway serves it from `dist/review-web`.
const REVIEW_WEB = path.join(ROOT, "connectors/review/web/dist");
export const NOTICES = "THIRD-PARTY-NOTICES.txt";

const BUNDLES = [
    { name: "jig-hook.mjs", entry: "adapters/claude-code/src/hook-main.ts" },
    // The gateway with Jig's connectors built in: the adapter's own entry, so the gateway package names no connector.
    { name: "jig-gateway.mjs", entry: "adapters/claude-code/src/gateway-main.ts", banner: REQUIRE_BANNER },
];

/** The bytes of every file under a folder. */
function folderBytes(dir) {
    let total = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        total += entry.isDirectory() ? folderBytes(full) : statSync(full).size;
    }
    return total;
}

/** Builds both programs into `outDir`, emptied first unless `clean` is false, copies the review page beside them, writes
 *  the notices, and gives each one's size (and a bundle's metafile). */
export async function buildClaudePlugin({ outDir = OUT, clean = true } = {}) {
    const target = path.resolve(outDir);
    if (clean) cleanOut(target);
    const built = [];
    for (const { name, entry, banner } of BUNDLES) {
        const file = path.join(target, name);
        const { metafile } = await build({
            absWorkingDir: ROOT,
            entryPoints: [entry],
            outfile: file,
            platform: "node",
            target: "node22",
            format: "esm",
            bundle: true,
            packages: "bundle",
            plugins: [inlinePackageVersion, confineToRepo],
            metafile: true,
            logLevel: "warning",
            ...(banner === undefined ? {} : { banner: { js: banner } }),
        });
        assertSelfContained(metafile, { label: name });
        assertNoRuntimePackageJsonRead(outputFiles(metafile));
        built.push({ name, file, bytes: statSync(file).size, metafile });
    }
    if (!existsSync(path.join(REVIEW_WEB, "index.html"))) {
        throw new Error(`${path.relative(ROOT, REVIEW_WEB)} has no index.html: build the review page first`);
    }
    const web = path.join(target, "review-web");
    cpSync(REVIEW_WEB, web, { recursive: true });
    const notices = path.join(target, NOTICES);
    writeFileSync(
        notices,
        collectNotices({
            title: "Jig for Claude Code (@clawdbuilder/jig-claude-code)",
            metafiles: built.map((one) => one.metafile),
            extra: [{ title: "the review page (dist/review-web)", file: path.join(REVIEW_WEB, NOTICES) }],
        }),
    );
    built.push({ name: "review-web/", file: web, bytes: folderBytes(web) });
    built.push({ name: NOTICES, file: notices, bytes: statSync(notices).size });
    return built;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { out: { type: "string" } } });
    const built = await buildClaudePlugin(values.out === undefined ? {} : { outDir: values.out });
    for (const { name, file, bytes } of built) {
        console.log(`${name.padEnd(24)} ${(bytes / 1024).toFixed(1).padStart(8)} KiB  ${path.relative(ROOT, file)}`);
    }
}
