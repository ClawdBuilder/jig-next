// A machine of its own for each test: a home, XDG folders, a state folder, and Claude Code's, Pi's, OpenCode's and
// Codex's folders, all temporary. The `claude`, `pi`, `opencode` and `codex` programs are fakes and no terminal is
// attached unless a test says so. No agent's folder is made, so Pi, OpenCode and Codex are found only by a test that
// gives them a version or makes their folder.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { defaultAdapters, runCli } from "../src/index.ts";
import type { CliOptions, RegisteredAdapter } from "../src/index.ts";

export const NOW = new Date("2026-03-04T05:06:07.000Z");

const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

export interface Result {
    code: number;
    stdout: string;
    stderr: string;
    /** The questions that were asked. */
    asked: string[];
    json(): any;
}

export interface RunOptions extends Omit<CliOptions, "io"> {
    /** What the person answers. Giving it attaches a terminal. */
    answer?: boolean;
}

export async function run(argv: string[], options: RunOptions = {}): Promise<Result> {
    const { answer, ...rest } = options;
    let stdout = "";
    let stderr = "";
    const asked: string[] = [];
    const code = await runCli(argv, {
        now: () => NOW,
        ...rest,
        io: {
            stdout: (text) => {
                stdout += text;
            },
            stderr: (text) => {
                stderr += text;
            },
            isTty: answer !== undefined,
            confirm: async (question) => {
                asked.push(question);
                return answer === true;
            },
        },
    });
    return { code, stdout, stderr, asked, json: () => JSON.parse(stdout) };
}

export interface Machine {
    root: string;
    home: string;
    cwd: string;
    configDir: string;
    stateDir: string;
    claudeDir: string;
    piDir: string;
    opencodeDir: string;
    codexDir: string;
    env: NodeJS.ProcessEnv;
    files: {
        jig: string;
        settings: string;
        piSettings: string;
        opencodeSettings: string;
        codexConfig: string;
        list: string;
    };
    /** Writes a file, making its folder: text as it is, anything else as JSON. */
    put(file: string, value: unknown): string;
    /** Writes your `jig.json`. */
    settings(value: unknown): void;
    /** A version of `null` is a program that is not there. */
    adapters(
        claudeVersion?: string | null,
        piVersion?: string | null,
        opencodeVersion?: string | null,
        codexVersion?: string | null,
    ): RegisteredAdapter[];
    run(argv: string[], options?: RunOptions): Promise<Result>;
    /** Every file under the machine, to show that nothing was written. */
    tree(): string[];
}

const walk = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(folder, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
    });

export function machine(): Machine {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-cli-")));
    folders.push(root);
    const home = path.join(root, "home");
    const cwd = path.join(home, "work");
    const xdg = path.join(home, ".config");
    const configDir = path.join(xdg, "jig");
    const stateDir = path.join(root, "state");
    const claudeDir = path.join(root, "claude");
    const piDir = path.join(root, "pi-agent");
    const opencodeDir = path.join(root, "opencode");
    const codexDir = path.join(root, "codex");
    mkdirSync(cwd, { recursive: true });
    const env: NodeJS.ProcessEnv = {
        HOME: home,
        PATH: "/usr/bin:/bin",
        XDG_CONFIG_HOME: xdg,
        JIG_STATE_DIR: stateDir,
        CLAUDE_CONFIG_DIR: claudeDir,
        PI_CODING_AGENT_DIR: piDir,
        OPENCODE_CONFIG_DIR: opencodeDir,
        CODEX_HOME: codexDir,
    };
    const files = {
        jig: path.join(configDir, "jig.json"),
        settings: path.join(claudeDir, "settings.json"),
        piSettings: path.join(piDir, "settings.json"),
        opencodeSettings: path.join(opencodeDir, "opencode.json"),
        codexConfig: path.join(codexDir, "config.toml"),
        list: path.join(stateDir, "setup-list.json"),
    };
    const put = (file: string, value: unknown): string => {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2));
        return file;
    };
    const adapters = (
        claudeVersion: string | null = "2.1.300",
        piVersion: string | null = null,
        opencodeVersion: string | null = null,
        codexVersion: string | null = null,
    ) =>
        defaultAdapters({
            env,
            now: () => NOW,
            // Pi's, OpenCode's and Codex's doctor say the same on every machine: the OS sandbox works.
            probeSandbox: async () => ({ ok: true, backend: "bwrap", version: "0.9.0" }),
            runProgram: async (file) => {
                const version =
                    file === "pi"
                        ? piVersion
                        : file === "opencode"
                          ? opencodeVersion
                          : file === "codex"
                            ? codexVersion
                            : claudeVersion;
                if (version === null) throw new Error("no such program");
                if (file === "opencode") return `opencode v${version}\n`;
                if (file === "codex") return `codex-cli ${version}\n`;
                return file === "pi" ? `${version}\n` : `${version} (Claude Code)\n`;
            },
        });
    return {
        root,
        home,
        cwd,
        configDir,
        stateDir,
        claudeDir,
        piDir,
        opencodeDir,
        codexDir,
        env,
        files,
        put,
        settings: (value) => void put(files.jig, value),
        adapters,
        run: (argv, options = {}) => run(argv, { env, cwd, adapters: adapters(), ...options }),
        tree: () => (existsSync(root) ? walk(root).sort() : []),
    };
}

export const read = (file: string): string => readFileSync(file, "utf8");
export const readJson = (file: string): any => JSON.parse(read(file));
