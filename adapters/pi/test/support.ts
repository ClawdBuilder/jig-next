// A machine of its own for each test: a home, XDG folders and a state folder, all temporary. The `pi` program is a fake.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import assert from "node:assert/strict";
import type { AgentSetupContext, DoctorLine, SetupChange } from "@clawdbuilder/jig-protocol";
import { createPiAdapter, readPiSetupManifest } from "../src/index.ts";
import type { PiAdapterOptions } from "../src/index.ts";

const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

export function temporary(): string {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-pi-adapter-")));
    folders.push(folder);
    return folder;
}

export function put(file: string, text: string): string {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
}

export const read = (file: string): string => readFileSync(file, "utf8");
export const parsed = (file: string): any => JSON.parse(read(file));

export const problems = (lines: readonly DoctorLine[]): DoctorLine[] =>
    lines.filter((line) => line.status === "error" || line.status === "warn");

/** `version: null` is a machine with no `pi` program. */
/** A sandbox that works, so that doctor's answer does not hang on this machine's bubblewrap. */
export const WORKING_SANDBOX = { ok: true, backend: "bwrap", version: "0.9.0", program: "/usr/bin/bwrap" } as const;

export function machine(options: PiAdapterOptions & { version?: string | null } = {}) {
    const home = temporary();
    const { version = "1.7.2", ...rest } = options;
    const calls: string[] = [];
    const adapter = createPiAdapter({
        runProgram: async (file, args) => {
            calls.push([file, ...args].join(" "));
            if (version === null) throw new Error("no such program");
            return `${version}\n`;
        },
        env: { HOME: home },
        now: () => new Date("2026-03-04T05:06:07.000Z"),
        probeSandbox: async () => WORKING_SANDBOX,
        ...rest,
    });
    const ctx: AgentSetupContext = {
        env: { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") },
        cwd: path.join(home, "work"),
        configDir: path.join(home, ".config", "jig"),
        stateDir: path.join(home, "state"),
    };
    const piDir = path.join(home, ".pi", "agent");
    const files = {
        jig: path.join(ctx.configDir, "jig.json"),
        settings: path.join(piDir, "settings.json"),
        list: path.join(ctx.stateDir, "setup-list.json"),
    };
    const setUp = async (): Promise<SetupChange[]> => {
        const changes = await adapter.planSetup(ctx);
        await adapter.applySetup(changes);
        return changes;
    };
    const remove = async (): Promise<void> => {
        const manifest = readPiSetupManifest(ctx.stateDir);
        assert.ok(manifest, "setup recorded what it did");
        await adapter.removeSetup(manifest);
    };
    return { home, piDir, adapter, ctx, files, calls, setUp, remove };
}
