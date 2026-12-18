// Bundles the Claude Code plugin's two programs into adapters/claude-code/dist: the hook and the gateway, and copies the
// review connector's built page to dist/review-web, where the bundled gateway serves it. A plugin is installed with no
// node_modules, so each bundle holds everything it needs, and the build fails if one needs a package it does not hold.
// dist/THIRD-PARTY-NOTICES.txt lists every package in them, with its license. dist/ is never committed; `npm pack` of
// the adapter builds it (`prepack`).
//   node scripts/build-claude-plugin.mjs [--minimal] [--out <folder>]
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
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
const MINIMAL_OUT = path.join(ROOT, "dist/claude-gateway-minimal");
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

async function buildProgram(target, { name, entry, banner }) {
    const file = path.join(target, name);
    const { metafile } = await build({
        absWorkingDir: ROOT,
        entryPoints: [entry],
        outfile: file,
        platform: "node",
        target: "node22",
        format: "esm",
        bundle: true,
        // Keep the per-call hook within its size budget while preserving names and line breaks.
        minifySyntax: name === "jig-hook.mjs",
        packages: "bundle",
        plugins: [inlinePackageVersion, confineToRepo],
        metafile: true,
        logLevel: "warning",
        ...(banner === undefined ? {} : { banner: { js: banner } }),
    });
    assertSelfContained(metafile, { label: name });
    assertNoRuntimePackageJsonRead(outputFiles(metafile));
    return { name, file, bytes: statSync(file).size, metafile };
}

const GATEWAY = "jig-gateway.mjs";
const MINIMAL_FILES = [GATEWAY, NOTICES, "LICENSE"];

// Resolve existing parents too, so a symlink cannot put a new folder under the plugin's published dist.
function outputPath(dir) {
    if (existsSync(dir)) return realpathSync(dir);
    return path.join(outputPath(path.dirname(dir)), path.basename(dir));
}

function checkMinimalDestination(target) {
    const plugin = outputPath(OUT);
    if (target === plugin || target.startsWith(plugin + path.sep)) {
        throw new Error("Keep the minimal gateway outside the plugin's dist directory");
    }
    if (!existsSync(target)) return;
    const entries = readdirSync(target, { withFileTypes: true });
    if (entries.length === 0) return;
    if (
        entries.length !== MINIMAL_FILES.length ||
        !entries.every((entry) => entry.isFile() && MINIMAL_FILES.includes(entry.name)) ||
        !readFileSync(path.join(target, NOTICES), "utf8").startsWith("Third-party notices for Jig minimal gateway\n")
    ) {
        throw new Error(`Use a separate, empty directory for the minimal gateway: ${target}`);
    }
}

/** Validate the bundle and assemble its own licenses before replacing a previous build. */
export async function buildMinimalGateway({ outDir = MINIMAL_OUT } = {}) {
    const target = outputPath(path.resolve(outDir));
    checkMinimalDestination(target);
    mkdirSync(target, { recursive: true });
    const stage = mkdtempSync(path.join(target, ".build-"));
    try {
        const gateway = await buildProgram(stage, {
            name: GATEWAY,
            entry: "scripts/gateway-minimal.mjs",
            banner: REQUIRE_BANNER,
        });
        const { metafile } = gateway;
        for (const input of Object.keys(metafile.inputs)) {
            if (/(^|\/)(connectors|skills|review-web)\//.test(input)) {
                throw new Error(`Unexpected input in the minimal gateway: ${input}`);
            }
        }
        const notices = collectNotices({ title: "Jig minimal gateway", metafiles: [metafile] });
        writeFileSync(path.join(stage, NOTICES), notices);
        cpSync(path.join(ROOT, "LICENSE"), path.join(stage, "LICENSE"));
        for (const name of [NOTICES, "LICENSE", GATEWAY]) renameSync(path.join(stage, name), path.join(target, name));
        // Keep the returned metadata usable after removing the staging directory.
        const file = path.join(target, GATEWAY);
        metafile.outputs = {
            [path.relative(ROOT, file).split(path.sep).join("/")]: Object.values(metafile.outputs)[0],
        };
        return MINIMAL_FILES.map((name) => {
            const file = path.join(target, name);
            return { name, file, bytes: statSync(file).size, ...(name === GATEWAY ? { metafile } : {}) };
        });
    } finally {
        rmSync(stage, { recursive: true, force: true });
    }
}

/** Builds both programs into `outDir`, emptied first unless `clean` is false, copies the review page beside them, writes
 *  the notices, and gives each one's size (and a bundle's metafile). */
export async function buildClaudePlugin({ outDir = OUT, clean = true } = {}) {
    const target = path.resolve(outDir);
    if (clean) cleanOut(target);
    const built = [];
    for (const program of BUNDLES) built.push(await buildProgram(target, program));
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
    const { values } = parseArgs({ options: { out: { type: "string" }, minimal: { type: "boolean" } } });
    const buildTarget = values.minimal ? buildMinimalGateway : buildClaudePlugin;
    const built = await buildTarget({ outDir: values.out });
    for (const { name, file, bytes } of built) {
        console.log(`${name.padEnd(24)} ${(bytes / 1024).toFixed(1).padStart(8)} KiB  ${path.relative(ROOT, file)}`);
    }
}
