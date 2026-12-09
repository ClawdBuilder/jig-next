// A real Jig runtime for the connector's tests, over folders of its own. What it would reach outside the process is made up:
// secrets come from a map, and programs are started from an argument list with a short environment whose PATH starts with
// a folder a test names (a fake `ssh`). The kinds of the environments and the `mongo` section are written to jig.json;
// the runtime reads that file once, so a change to either makes a new runtime before the next call.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import type {
    ConnectorModule,
    EnvironmentKind,
    Facts,
    JigApi,
    RunOptions,
    RunResult,
} from "@clawdbuilder/jig-protocol";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";

const folders: string[] = [];
after(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** One program the connector started. */
export interface Started {
    file: string;
    args: string[];
    options: RunOptions;
}

export interface FakeJig {
    /** The API of the runtime as it stands. */
    readonly api: JigApi;
    readonly runtime: Runtime;
    /** The folder the runtime runs in. */
    readonly root: string;
    /** The check of each section the connector declared. */
    sections: Map<string, (raw: unknown) => readonly string[]>;
    /** The keys each section named that replace a company's defaults instead of merging into them. */
    sectionReplace: Map<string, readonly string[] | undefined>;
    /** The facts of each call, by call id. */
    facts: Map<string, Facts[]>;
    /** Secret values by reference, and every reference resolved, in order. */
    secrets: Map<string, string>;
    resolved: string[];
    /** The kind of each environment. A name that is not here counts as production, as in Jig. */
    kinds: Map<string, EnvironmentKind>;
    /** Every program the connector asked to start, in order. */
    started: Started[];
    /** Sets a section of jig.json, as a person would write it. */
    setSection(name: string, value: unknown): void;
    /** The folder that starts the PATH of the programs run. */
    useProgramsIn(bin: string): void;
    /** The connectors of the runtime as it stands. */
    readonly connectors: readonly ConnectorModule[];
    /** A new runtime, with connectors made by `make` (default: the last way), as at a restart. A connector serves one
     *  runtime, so each runtime gets new ones. */
    load(make?: () => readonly ConnectorModule[]): Runtime;
    /** A new runtime now, if jig.json changed since the last one. */
    refresh(): Runtime;
    reset(): void;
    /** Stops the runtime: its connectors close. */
    remove(): Promise<void>;
}

/** Environments Jig defines itself, with their kinds. */
const BUILT_IN = new Set(["local", "external", "production"]);

/** What Jig passes on from its own environment. */
const PASSED_ON = ["HOME", "USER", "LANG", "TMPDIR"];

const defaultKinds = (): Array<[string, EnvironmentKind]> => [
    ["local", "local"],
    ["external", "external"],
    ["production", "production"],
    ["prod", "production"],
    ["staging", "test"],
    ["qa", "test"],
    ["dev", "test"],
];

/** A map that says when it changed, so that jig.json is written again. */
class Watched<K, V> extends Map<K, V> {
    // Not a field with a value: the Map constructor calls `set` before a field is made.
    declare onChange: (() => void) | undefined;
    override set(key: K, value: V): this {
        super.set(key, value);
        this.onChange?.();
        return this;
    }
    override delete(key: K): boolean {
        const had = super.delete(key);
        this.onChange?.();
        return had;
    }
    override clear(): void {
        super.clear();
        this.onChange?.();
    }
}

export function installFakeJig(make: () => readonly ConnectorModule[] = () => []): FakeJig {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-mongo-")));
    folders.push(root);
    const configDir = path.join(root, "config");
    const stateDir = path.join(root, "state");
    mkdirSync(configDir);
    const values = new Map<string, unknown>();
    const sections = new Map<string, (raw: unknown) => readonly string[]>();
    const sectionReplace = new Map<string, readonly string[] | undefined>();
    const facts = new Map<string, Facts[]>();
    const secrets = new Map<string, string>();
    const resolved: string[] = [];
    const kinds = new Watched<string, EnvironmentKind>(defaultKinds());
    const started: Started[] = [];
    const programs = { bin: "" };
    let dirty = true;
    kinds.onChange = () => void (dirty = true);
    let current: Runtime | undefined;
    let making = make;
    let loaded: readonly ConnectorModule[] = [];

    function spawnProgram(file: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
        return new Promise((resolve, reject) => {
            const env: Record<string, string> = {};
            for (const name of PASSED_ON) {
                const value = process.env[name];
                if (value !== undefined) env[name] = value;
            }
            env.PATH = [programs.bin, process.env.PATH ?? ""].filter(Boolean).join(path.delimiter);
            Object.assign(env, options.env);
            const child = spawn(file, [...args], {
                env,
                shell: false,
                stdio: ["pipe", "pipe", "pipe"],
                detached: true,
            });
            const out: Buffer[] = [];
            const err: Buffer[] = [];
            let stop: "timeout" | "aborted" | undefined;
            const kill = (why: "timeout" | "aborted"): void => {
                stop ??= why;
                try {
                    if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
                } catch {
                    child.kill("SIGKILL");
                }
                child.stdout.destroy();
                child.stderr.destroy();
            };
            child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
            child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
            const timer = setTimeout(() => kill("timeout"), options.timeoutMs ?? 60_000);
            const onAbort = (): void => kill("aborted");
            if (options.signal?.aborted) onAbort();
            else options.signal?.addEventListener("abort", onAbort, { once: true });
            child.once("error", (error: NodeJS.ErrnoException) => {
                clearTimeout(timer);
                reject(
                    new Error(
                        error.code === "ENOENT" ? `${file} is not installed or not on PATH` : `${file} could not start`,
                    ),
                );
            });
            child.once("close", (code) => {
                clearTimeout(timer);
                options.signal?.removeEventListener("abort", onAbort);
                if (stop === "aborted") return reject(new Error(`${file} was aborted`));
                const stdout = Buffer.concat(out).toString("utf8");
                const stderr = Buffer.concat(err).toString("utf8");
                if (stop === "timeout") return resolve({ code: 124, stdout, stderr, timedOut: true });
                resolve({ code: code ?? 1, stdout, stderr, timedOut: false });
            });
            child.stdin.on("error", () => {});
            child.stdin.end(options.input);
        });
    }

    function settings(): Record<string, unknown> {
        const environments: Record<string, { kind: EnvironmentKind }> = {};
        // The built-in ones cannot be written again.
        for (const [name, kind] of kinds) if (!BUILT_IN.has(name)) environments[name] = { kind };
        return { environments, ...Object.fromEntries(values) };
    }

    function build(): Runtime {
        if (current !== undefined) void current.stop();
        writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(settings()));
        dirty = false;
        loaded = making();
        const runtime = createRuntime({
            cwd: root,
            configDir,
            stateDir,
            home: root,
            env: { PATH: process.env.PATH, HOME: root },
            connectors: loaded,
            // Never used: the harness answers each question itself, as a host that asks between two calls does.
            askApproval: async () => "decline",
        });
        const api = runtime.api as { secrets: JigApi["secrets"]; exec: JigApi["exec"] };
        api.secrets = {
            async resolve(reference) {
                resolved.push(reference);
                const value = secrets.get(reference);
                // Like Jig, the error does not repeat the reference.
                if (value === undefined) throw new Error("the secret could not be resolved");
                return value;
            },
        };
        api.exec = {
            ...api.exec,
            run: async (file, args, options = {}) => {
                started.push({ file, args: [...args], options });
                return spawnProgram(file, args, options);
            },
        };
        sections.clear();
        sectionReplace.clear();
        for (const connector of loaded) {
            for (const section of connector.sections ?? []) {
                sections.set(section.name, (raw) => section.validate?.(structuredClone(raw)) ?? []);
                sectionReplace.set(section.name, section.replace);
            }
        }
        current = runtime;
        return runtime;
    }

    const made: FakeJig = {
        get api() {
            return made.refresh().api;
        },
        get runtime() {
            return made.refresh();
        },
        get connectors() {
            made.refresh();
            return loaded;
        },
        root,
        sections,
        sectionReplace,
        facts,
        secrets,
        resolved,
        kinds,
        started,
        setSection(name, value) {
            values.set(name, value);
            dirty = true;
        },
        useProgramsIn: (bin) => void (programs.bin = bin),
        load(given = making) {
            making = given;
            return build();
        },
        refresh: () => (dirty || current === undefined ? build() : current),
        reset() {
            values.clear();
            facts.clear();
            resolved.length = 0;
            started.length = 0;
            kinds.clear();
            for (const [name, kind] of defaultKinds()) kinds.set(name, kind);
            dirty = true;
        },
        async remove() {
            await current?.stop();
        },
    };
    return made;
}
