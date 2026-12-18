// Build a native connector for a minimal gateway. Use a fresh output so an unrelated install is never overwritten.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import {
    assertNoRuntimePackageJsonRead,
    assertSelfContained,
    confineToRepo,
    inlinePackageVersion,
    outputFiles,
    ROOT,
} from "./bundle.mjs";
import { collectNotices } from "./notices.mjs";

const source = path.join(ROOT, "connectors/logs");
const name = "@clawdbuilder/jig-connector-logs";

export async function buildLogsConnector(outDir) {
    const target = path.resolve(outDir);
    const { version, engines, license, description } = JSON.parse(
        readFileSync(path.join(source, "package.json"), "utf8"),
    );
    mkdirSync(target);
    try {
        const dist = path.join(target, "dist");
        const { metafile } = await build({
            absWorkingDir: ROOT,
            stdin: {
                contents: 'export { createLogsConnector as createConnector } from "./connectors/logs/src/index.ts";',
                resolveDir: ROOT,
                sourcefile: "logs-entry.mjs",
            },
            outfile: path.join(dist, "index.mjs"),
            platform: "node",
            target: "node22",
            format: "esm",
            bundle: true,
            plugins: [inlinePackageVersion, confineToRepo],
            metafile: true,
        });
        assertSelfContained(metafile, { label: name });
        assertNoRuntimePackageJsonRead(outputFiles(metafile));
        for (const file of Object.keys(metafile.inputs)) {
            if (/^(?:adapters|connectors\/(?!logs\/)|packages\/(?!protocol\/|policy\/|runtime\/))/.test(file)) {
                throw new Error(`Unexpected input for ${name}: ${file}`);
            }
        }
        // The connector locates ../skills relative to import.meta.url in the installed dist entry.
        mkdirSync(path.join(target, "skills/logs"), { recursive: true });
        const files = ["dist/index.mjs", "skills/logs/SKILL.md", "THIRD-PARTY-NOTICES.txt", "LICENSE", "README.md"];
        for (const file of ["skills/logs/SKILL.md", "README.md"]) {
            copyFileSync(path.join(source, file), path.join(target, file));
        }
        copyFileSync(path.join(ROOT, "LICENSE"), path.join(target, "LICENSE"));
        writeFileSync(
            path.join(target, "THIRD-PARTY-NOTICES.txt"),
            collectNotices({ title: name, metafiles: [metafile] }),
        );
        const manifest = {
            name,
            version,
            private: true,
            type: "module",
            license,
            engines,
            description,
            files,
            exports: { ".": "./dist/index.mjs", "./skills/*": "./skills/*" },
        };
        writeFileSync(path.join(target, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    } catch (error) {
        rmSync(target, { recursive: true, force: true });
        throw error;
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (process.argv.length !== 3) throw new Error("Usage: node scripts/build-logs-connector.mjs <new-folder>");
    await buildLogsConnector(process.argv[2]);
}
