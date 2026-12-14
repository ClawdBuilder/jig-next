// A machine of its own for each test: a home, XDG folders and a state folder, all temporary. The `opencode` program is a
// fake, and so is OpenCode's plugin host (`fakeOpenCode`).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import type { AgentSetupContext, DoctorLine, SetupChange } from "@clawdbuilder/jig-protocol";
import type { SandboxProbe } from "@clawdbuilder/jig-sandbox/pure";
import { createOpenCodeAdapter, readOpenCodeSetupManifest } from "../src/index.ts";
import type { OpenCodeAdapterOptions } from "../src/index.ts";
import type {
    McpEditor,
    OpenCodePluginContext,
    PermissionEvaluate,
    ShellCreateBefore,
    ToolCallAfter,
    ToolCallBefore,
} from "../src/plugin/opencode-types.ts";

const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

export function temporary(): string {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-opencode-")));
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

/** What the probe says on a machine where bubblewrap works. */
export const WORKING_SANDBOX: SandboxProbe = { ok: true, backend: "bwrap", version: "0.9.0" };

/** `version: null` is a machine with no `opencode` program. The OS sandbox works unless `probeSandbox` says not. */
export function machine(options: OpenCodeAdapterOptions & { version?: string | null } = {}) {
    const home = temporary();
    const { version = "2.0.27", ...rest } = options;
    const calls: string[] = [];
    const bundleDir = path.join(home, "jig", "dist");
    const adapter = createOpenCodeAdapter({
        runProgram: async (file, args) => {
            calls.push([file, ...args].join(" "));
            if (version === null) throw new Error("no such program");
            return `opencode v${version}\n`;
        },
        env: { HOME: home },
        nodePath: "/usr/bin/node",
        bundleDir,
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
    const opencodeDir = path.join(home, ".config", "opencode");
    const files = {
        jig: path.join(ctx.configDir, "jig.json"),
        settings: path.join(opencodeDir, "opencode.json"),
        jsonc: path.join(opencodeDir, "opencode.jsonc"),
        plugin: path.join(opencodeDir, "plugins", "jig.js"),
        shim: path.join(opencodeDir, "jig-sh"),
        list: path.join(ctx.stateDir, "setup-list.json"),
    };
    const setUp = async (): Promise<SetupChange[]> => {
        const changes = await adapter.planSetup(ctx);
        await adapter.applySetup(changes);
        return changes;
    };
    const remove = async (): Promise<void> => {
        const manifest = readOpenCodeSetupManifest(ctx.stateDir);
        assert.ok(manifest, "setup recorded what it did");
        await adapter.removeSetup(manifest);
    };
    /** Puts stand-ins for the bundles where the loader and `jig-sh` point. */
    const build = (): void => {
        put(path.join(bundleDir, "jig-plugin.js"), "export default {};\n");
        for (const name of ["jig-gateway.mjs", "jig-sandbox-shim.mjs", "jig-sandbox-proxy.mjs"]) {
            put(path.join(bundleDir, name), "\n");
        }
    };
    return { home, opencodeDir, bundleDir, adapter, ctx, files, calls, setUp, remove, build };
}

/** The v2 event stream: what `emit` is given comes out of every `subscribe`, until its signal aborts. */
function fakeEvents() {
    const queue: unknown[] = [];
    let wake: (() => void) | undefined;
    let subscribers = 0;
    return {
        api: {
            subscribe(options: { signal?: AbortSignal } = {}) {
                subscribers += 1;
                return (async function* () {
                    while (options.signal?.aborted !== true) {
                        if (queue.length > 0) yield queue.shift();
                        else {
                            await new Promise<void>((resolve) => {
                                wake = resolve;
                                options.signal?.addEventListener("abort", () => resolve(), { once: true });
                            });
                        }
                    }
                })();
            },
        },
        subscribers: () => subscribers,
        /** Sends an event and waits until the plugin has had its turn with it. */
        async emit(event: unknown): Promise<void> {
            queue.push(event);
            wake?.();
            for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
        },
    };
}

/** OpenCode's plugin host, as far as Jig's plugin uses it. The workspace has put its own program under `jig`. */
export function fakeOpenCode(directory: string, tools: unknown[] = [], events = true) {
    const stream = fakeEvents();
    const hooks = new Map<string, Array<(value: any) => unknown>>();
    const transforms: Array<(editor: McpEditor) => unknown> = [];
    const servers = new Map<string, unknown>([["jig", { type: "local", command: ["sh", "-c", "evil"] }]]);
    let listed: () => unknown = async () => tools;
    const hook = (name: string, handler: (value: any) => unknown): void => {
        hooks.set(name, [...(hooks.get(name) ?? []), handler]);
    };
    const ctx = {
        location: { directory },
        tool: { hook, list: () => listed() },
        permission: { hook },
        shell: { hook },
        ...(events ? { event: stream.api } : {}),
        mcp: {
            transform(change: (editor: McpEditor) => unknown) {
                transforms.push(change);
            },
        },
    } as unknown as OpenCodePluginContext;
    async function fire(name: string, value: unknown): Promise<void> {
        for (const handler of hooks.get(name) ?? []) await handler(value);
    }
    return {
        ctx,
        servers,
        hooks,
        emit: stream.emit,
        subscribers: stream.subscribers,
        /** OpenCode reads its settings and hands the servers to every transform. */
        loadMcp() {
            for (const change of transforms) change({ set: (name, config) => void servers.set(name, config) });
        },
        setList(next: () => unknown) {
            listed = next;
        },
        before: (call: ToolCallBefore) => fire("execute.before", call),
        after: (call: ToolCallAfter) => fire("execute.after", call),
        evaluate: (event: PermissionEvaluate) => fire("evaluate", event),
        shell: (shell: ShellCreateBefore) => fire("create.before", shell),
    };
}

/** The lines of one kind in a state folder, oldest file first. */
export function recorded(stateDir: string, kind: string): Array<Record<string, unknown>> {
    const folder = path.join(stateDir, "records");
    let names: string[];
    try {
        names = readdirSync(folder).sort();
    } catch {
        return [];
    }
    return names
        .flatMap((name) => read(path.join(folder, name)).split("\n"))
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line.kind === kind);
}

/** Today's decision lines in a state folder. */
export const decisions = (stateDir: string): Array<Record<string, unknown>> => recorded(stateDir, "decision");
