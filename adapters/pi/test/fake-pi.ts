// A fake Pi for the extension: the parts of `ExtensionAPI` and `ExtensionContext` it uses, with a home of its own. Pi
// itself is never run.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createJigPiExtension } from "../src/extension/extension.ts";
import type { JigPiOptions } from "../src/extension/extension.ts";
import type {
    PiContext,
    PiExtensionApi,
    PiMode,
    PiToolDefinition,
    PiToolInfo,
    PiToolResult,
} from "../src/extension/pi-types.ts";
import { temporary } from "./support.ts";

export interface Asked {
    title: string;
    choices: string[];
    options: { signal?: AbortSignal; timeout?: number; blockedKind?: string } | undefined;
}

export interface FakePiOptions extends Omit<JigPiOptions, "env" | "home" | "selfSource"> {
    mode?: PiMode;
    /** What the person picks: a choice, or a function of the question. Default: nothing (Esc). */
    answer?: string | ((asked: Asked) => string | undefined | Promise<string | undefined>);
    /** Other tools Pi has, besides its built-in ones and Jig's. */
    otherTools?: PiToolInfo[];
    jig?: unknown;
}

export const builtin = (name: string): PiToolInfo => ({
    name,
    sourceInfo: { path: `builtin:${name}`, source: "builtin", scope: "temporary", origin: "top-level" },
});

const PI_BUILTINS = ["read", "write", "edit", "bash", "grep", "find", "ls", "codemode"].map(builtin);

export function fakePi(options: FakePiOptions = {}) {
    const root = temporary();
    const home = path.join(root, "home");
    const cwd = path.join(root, "work");
    const stateDir = path.join(root, "state");
    const configDir = path.join(root, "xdg-config", "jig");
    for (const folder of [home, cwd, stateDir, configDir]) mkdirSync(folder, { recursive: true });
    if (options.jig !== undefined) writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(options.jig));
    // The file Pi says Jig's tools came from: the extension takes it for its own.
    const self = path.join(root, "package", "dist", "jig-pi.mjs");
    mkdirSync(path.dirname(self), { recursive: true });
    writeFileSync(self, "");
    const env: NodeJS.ProcessEnv = {
        HOME: home,
        PATH: process.env.PATH,
        XDG_CONFIG_HOME: path.dirname(configDir),
        XDG_STATE_HOME: path.join(root, "xdg-state"),
        JIG_STATE_DIR: stateDir,
        PI_CODING_AGENT_DIR: path.join(home, ".pi", "agent"),
    };

    const tools = new Map<string, PiToolDefinition>();
    const handlers = new Map<string, Array<(event: any, ctx: PiContext) => unknown>>();
    const asked: Asked[] = [];
    const notices: Array<[string, string | undefined]> = [];
    const statuses: Array<[string, string | undefined]> = [];
    const api: PiExtensionApi = {
        on(event: string, handler: (event: any, ctx: PiContext) => unknown) {
            handlers.set(event, [...(handlers.get(event) ?? []), handler]);
        },
        registerTool(tool: PiToolDefinition) {
            tools.set(tool.name, tool);
        },
        getAllTools: () => [
            ...PI_BUILTINS,
            ...[...tools.keys()].map((name) => ({
                name,
                // As Pi lists a package's extension: the path as listed, and the folder it resolved.
                sourceInfo: {
                    path: "dist/jig-pi.mjs",
                    source: "npm:@clawdbuilder/jig-pi",
                    baseDir: path.dirname(self),
                },
            })),
            ...(options.otherTools ?? []),
        ],
    } as PiExtensionApi;
    const ctx: PiContext = {
        mode: options.mode ?? "print",
        hasUI: options.mode === "tui",
        cwd,
        sessionManager: { getSessionId: () => "session-1" },
        ui: {
            async select(title: string, choices: string[], dialog?: Asked["options"]) {
                const one: Asked = { title, choices, options: dialog };
                asked.push(one);
                const { answer } = options;
                return typeof answer === "function" ? answer(one) : answer;
            },
            notify: (message: string, kind?: string) => void notices.push([message, kind]),
            setStatus: (key: string, text: string | undefined) => void statuses.push([key, text]),
        },
    } as PiContext;

    const { mode: _mode, answer: _answer, otherTools: _other, jig: _jig, ...rest } = options;
    createJigPiExtension({
        env,
        home,
        selfSource: realpathSync(self),
        now: () => new Date("2026-05-06T07:08:09.000Z"),
        ...rest,
    })(api);

    async function emit(event: string, payload: Record<string, unknown> = {}): Promise<any> {
        let answer: unknown;
        for (const handler of handlers.get(event) ?? []) {
            const result = await handler({ type: event, ...payload }, ctx);
            if (result !== undefined) answer = result;
        }
        return answer;
    }
    let calls = 0;
    const call = (toolName: string, input: Record<string, unknown>) =>
        emit("tool_call", { toolName, toolCallId: `call-${++calls}`, input });
    const execute = (name: string, params: Record<string, unknown> = {}, onUpdate?: (partial: PiToolResult) => void) =>
        tools.get(name)!.execute(`run-${++calls}`, params, undefined, onUpdate, ctx);
    return {
        root,
        home,
        cwd,
        stateDir,
        configDir,
        env,
        api,
        ctx,
        tools,
        handlers,
        asked,
        notices,
        statuses,
        emit,
        call,
        execute,
    };
}

/** The decision and turn lines the session wrote. */
export function records(stateDir: string): any[] {
    const file = path.join(stateDir, "records", "2026-05-06.jsonl");
    try {
        return readFileSync(file, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line));
    } catch {
        return [];
    }
}
