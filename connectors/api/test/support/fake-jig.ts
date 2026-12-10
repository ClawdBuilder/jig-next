// A real Jig runtime for the connector's tests, over folders of its own. What it would reach outside the process is made up
// or recorded: secrets are `env:` references whose values come from a map (every read is recorded), sign-in services and
// transports are functions a test sets (every request is recorded), and the kinds of the environments and the `api` section
// are written to jig.json. The runtime reads that file once, so a change to either makes a new runtime before the next call.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import type {
    ConnectorModule,
    EngineTool,
    EnvironmentKind,
    Facts,
    JigApi,
    Preview,
    SignInRequest,
    Transport,
    TransportRequest,
} from "@clawdbuilder/jig-protocol";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";

const folders: string[] = [];
after(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

type Headers = Record<string, string>;

/** The environment variables that hold the tests' secrets start with this. */
export const SECRET_PREFIX = "JIGT_";

/** A secret reference of the tests: `env:JIGT_<NAME>`. */
export const secretRef = (name: string): string => `env:${SECRET_PREFIX}${name}`;

export interface FakeJig {
    /** The API of the runtime as it stands. */
    readonly api: JigApi;
    readonly runtime: Runtime;
    /** The folder the runtime runs in. */
    readonly root: string;
    readonly stateDir: string;
    /** The tools the runtime holds, by name. */
    readonly declared: ReadonlyMap<string, EngineTool>;
    /** The check of each section the connector declared. */
    sections: Map<string, (raw: unknown) => readonly string[]>;
    /** The keys each section named that replace a company's defaults instead of merging into them. */
    sectionReplace: Map<string, readonly string[] | undefined>;
    /** The preview the person approved for a call that asked, by call id. */
    approved: Map<string, Preview>;
    /** The facts of each call, by call id. */
    facts: Map<string, Facts[]>;
    /** Secret values by reference (`env:JIGT_...`), and every reference read, in order. */
    secrets: Map<string, string>;
    secretCalls: string[];
    /** Sign-in services by name: the headers for a request. Every request asked about is recorded. */
    signIn: Map<string, (request: SignInRequest) => Headers | Promise<Headers>>;
    signInCalls: Array<{ name: string; request: SignInRequest }>;
    /** Transports by name. Every request sent through one is recorded, as the transport received it. */
    transports: Map<string, Transport>;
    transportCalls: Array<{ name: string; request: TransportRequest }>;
    /** The kind of each environment. A name that is not here counts as production, as in Jig. */
    kinds: Map<string, EnvironmentKind>;
    /** Sets a section of jig.json, as a person would write it. */
    setSection(name: string, value: unknown): void;
    /** The section as jig.json holds it now. */
    section(name: string): unknown;
    /** The clock the runtime reads, in milliseconds. */
    setNow(now: () => number): void;
    /** A new runtime, with connectors made by `make` (default: the last way), as at a restart. */
    load(make?: () => readonly ConnectorModule[]): Runtime;
    /** A new runtime now, if jig.json changed since the last one. */
    refresh(): Runtime;
    reset(): void;
    /** Stops the runtime. */
    remove(): Promise<void>;
}

/** Environments Jig defines itself, with their kinds. */
const BUILT_IN = new Set(["local", "external", "production"]);

const defaultKinds = (): Array<[string, EnvironmentKind]> => [
    ["local", "local"],
    ["external", "external"],
    ["production", "production"],
    ["prod", "production"],
    ["staging", "test"],
    ["qa", "test"],
    ["dev", "test"],
];

/** A map that says when it changed. */
class Watched<K, V> extends Map<K, V> {
    // Not a field with a value: the Map constructor calls `set` before a field is made.
    declare onChange: ((key?: K) => void) | undefined;
    override set(key: K, value: V): this {
        super.set(key, value);
        this.onChange?.(key);
        return this;
    }
    override delete(key: K): boolean {
        const had = super.delete(key);
        this.onChange?.(key);
        return had;
    }
    override clear(): void {
        super.clear();
        this.onChange?.();
    }
}

export function installFakeJig(make: () => readonly ConnectorModule[] = () => []): FakeJig {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-api-")));
    folders.push(root);
    const configDir = path.join(root, "config");
    const stateDir = path.join(root, "state");
    mkdirSync(configDir);
    const values = new Map<string, unknown>();
    const sections = new Map<string, (raw: unknown) => readonly string[]>();
    const sectionReplace = new Map<string, readonly string[] | undefined>();
    const approved = new Map<string, Preview>();
    const facts = new Map<string, Facts[]>();
    const secrets = new Map<string, string>();
    const secretCalls: string[] = [];
    const signIn = new Watched<string, (request: SignInRequest) => Headers | Promise<Headers>>();
    const signInCalls: FakeJig["signInCalls"] = [];
    const transports = new Watched<string, Transport>();
    const transportCalls: FakeJig["transportCalls"] = [];
    const kinds = new Watched<string, EnvironmentKind>(defaultKinds());
    let dirty = true;
    kinds.onChange = () => void (dirty = true);
    let current: Runtime | undefined;
    let making = make;
    let now: () => number = Date.now;

    // The environment the runtime reads. A secret's variable is read from the map when it is asked for, and recorded.
    const base: Record<string, string | undefined> = { PATH: process.env.PATH, HOME: root };
    const env = new Proxy(base, {
        get(target, name) {
            if (typeof name === "string" && name.startsWith(SECRET_PREFIX)) {
                const reference = `env:${name}`;
                secretCalls.push(reference);
                return secrets.get(reference);
            }
            return Reflect.get(target, name);
        },
    }) as NodeJS.ProcessEnv;

    /** The services and transports a test set, on the runtime, recording what each is asked. */
    function register(runtime: Runtime, key?: string): void {
        for (const [name, service] of signIn) {
            if (key !== undefined && key !== name) continue;
            runtime.api.signIn.register(name, {
                headers: async (request) => {
                    signInCalls.push({ name, request });
                    return await service(request);
                },
            });
        }
        for (const [name, transport] of transports) {
            if (key !== undefined && key !== name) continue;
            runtime.api.transports.register(name, {
                request: async (request, signal) => {
                    transportCalls.push({ name, request });
                    return await transport.request(request, signal);
                },
            });
        }
    }
    signIn.onChange = (key) => {
        if (current !== undefined && key !== undefined && signIn.has(key)) register(current, key);
    };
    transports.onChange = (key) => {
        if (current !== undefined && key !== undefined && transports.has(key)) register(current, key);
    };

    function settings(): Record<string, unknown> {
        const environments: Record<string, { kind: EnvironmentKind }> = {};
        // The built-in ones cannot be written again.
        for (const [name, kind] of kinds) if (!BUILT_IN.has(name)) environments[name] = { kind };
        return { environments, secrets: { backends: ["env"] }, ...Object.fromEntries(values) };
    }

    function build(): Runtime {
        if (current !== undefined) void current.stop();
        writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(settings()));
        dirty = false;
        const loaded = making();
        const runtime = createRuntime({
            cwd: root,
            configDir,
            stateDir,
            home: root,
            env,
            connectors: loaded,
            now: () => new Date(now()),
            // Never used: the harness answers each question itself, as a host that asks between two calls does.
            askApproval: async () => "decline",
        });
        sections.clear();
        sectionReplace.clear();
        for (const connector of loaded) {
            for (const section of connector.sections ?? []) {
                sections.set(section.name, (raw) => section.validate?.(structuredClone(raw)) ?? []);
                sectionReplace.set(section.name, section.replace);
            }
        }
        current = runtime;
        register(runtime);
        return runtime;
    }

    const made: FakeJig = {
        get api() {
            return made.refresh().api;
        },
        get runtime() {
            return made.refresh();
        },
        get declared() {
            return made.refresh().tools;
        },
        root,
        stateDir,
        sections,
        sectionReplace,
        approved,
        facts,
        secrets,
        secretCalls,
        signIn,
        signInCalls,
        transports,
        transportCalls,
        kinds,
        setSection(name, value) {
            values.set(name, value);
            dirty = true;
        },
        section: (name) => values.get(name),
        setNow(given) {
            now = given;
        },
        load(given = making) {
            making = given;
            return build();
        },
        refresh: () => (dirty || current === undefined ? build() : current),
        reset() {
            values.clear();
            approved.clear();
            facts.clear();
            secrets.clear();
            secretCalls.length = 0;
            signIn.clear();
            signInCalls.length = 0;
            transports.clear();
            transportCalls.length = 0;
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
