// Temporary folders and a machine of its own for Codex adapter tests: a fake `codex --version`, a working sandbox probe
// unless a test says otherwise, and a state folder for the shared setup manifest.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import type { AgentSetupContext, DoctorLine, SetupChange } from "@clawdbuilder/jig-protocol";
import type { SandboxProbe } from "@clawdbuilder/jig-sandbox/pure";
import { createCodexAdapter, readCodexSetupManifest } from "../src/index.ts";
import type { CodexAdapterOptions } from "../src/index.ts";

const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

export function temporary(prefix = "jig-codex-"): string {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
    folders.push(folder);
    return folder;
}

export function put(file: string, text: string, mode = 0o644): string {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, { mode });
    chmodSync(file, mode);
    return file;
}

export const read = (file: string): string => readFileSync(file, "utf8");
export const parsed = (file: string): any => JSON.parse(read(file));

export const WORKING_SANDBOX: SandboxProbe = { ok: true, backend: "bwrap", version: "0.9.0" };
export const problems = (lines: readonly DoctorLine[]): DoctorLine[] =>
    lines.filter((line) => line.status === "error" || line.status === "warn");

export function machine(options: CodexAdapterOptions & { version?: string | null } = {}) {
    const home = temporary();
    const { version = "0.25.0", ...rest } = options;
    const calls: string[] = [];
    const codexHome = path.join(home, ".codex");
    const bundleDir = path.join(home, "jig", "dist");
    const adapter = createCodexAdapter({
        runProgram: async (file, args) => {
            calls.push([file, ...args].join(" "));
            if (version === null) throw new Error("no such program");
            return `codex-cli ${version}\n`;
        },
        env: { HOME: home, CODEX_HOME: codexHome },
        home,
        nodePath: "/usr/bin/node",
        bundleDir,
        now: () => new Date("2026-03-04T05:06:07.000Z"),
        probeSandbox: async () => WORKING_SANDBOX,
        ...rest,
    });
    const ctx: AgentSetupContext = {
        env: { HOME: home, CODEX_HOME: codexHome, XDG_CONFIG_HOME: path.join(home, ".config") },
        cwd: path.join(home, "work"),
        configDir: path.join(home, ".config", "jig"),
        stateDir: path.join(home, "state"),
    };
    const files = {
        jig: path.join(ctx.configDir, "jig.json"),
        configToml: path.join(codexHome, "config.toml"),
        list: path.join(ctx.stateDir, "setup-list.json"),
    };
    const setUp = async (): Promise<SetupChange[]> => {
        const changes = await adapter.planSetup(ctx);
        await adapter.applySetup(changes);
        return changes;
    };
    const remove = async (): Promise<void> => {
        const manifest = readCodexSetupManifest(ctx.stateDir);
        assert.ok(manifest, "setup recorded what it did");
        await adapter.removeSetup(manifest);
    };
    return { home, codexHome, bundleDir, adapter, ctx, files, calls, setUp, remove };
}
