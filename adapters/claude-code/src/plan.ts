// What Claude Code's settings have to say for Jig to hold: the shell in its sandbox with no way out, and the files
// Jig protects closed to the shell as well as to the file tools. The hook judges file tools; only the sandbox confines a
// shell command. Pure: it reads nothing but what it is given.
import { basename, posix, resolve } from "node:path";
import { configFile, coversHome, expandProtected } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig, ProtectedPath } from "@clawdbuilder/jig-policy";

/** The optional rule that lets this plugin's gateway tools run without Claude Code's own question. The gateway asks. */
export const GATEWAY_ALLOW_RULE = "mcp__plugin_jig_gateway__*";

export interface ClaudePlanInput {
    /** The configuration with everything it extends merged in. */
    jig: LoadedPolicyConfig;
    /** What has to be protected wherever the session is: no project's own files. */
    protectedPaths: readonly ProtectedPath[];
    home: string;
    env: NodeJS.ProcessEnv;
    /** The folder of `jig.json`. */
    configDir: string;
}

export interface ClaudeWants {
    sandbox: {
        enabled: true;
        allowUnsandboxedCommands: false;
        filesystem: { denyRead: string[] };
        credentials: { files: { path: string; mode: "deny" }[]; envVars: { name: string; mode: "deny" }[] };
    };
    permissions: { deny: string[] };
}

export interface ClaudePlan {
    wants: ClaudeWants;
    /** Offered, never needed: permission rules a person may want to allow. */
    allow: string[];
}

interface References {
    pass: boolean;
    files: string[];
    variables: string[];
}

/** Every `pass:`, `file:` and `env:` reference among the strings of a value. */
function collectReferences(value: unknown, found: References): void {
    if (typeof value === "object" && value !== null) {
        for (const item of Object.values(value)) collectReferences(item, found);
        return;
    }
    if (typeof value !== "string") return;
    const [, backend, rest = ""] = /^(pass|file|env):(.+)$/.exec(value) ?? [];
    if (backend === "pass") found.pass = true;
    // `file://...` is an address, not a reference.
    if (backend === "file" && !rest.startsWith("//")) found.files.push(rest);
    if (backend === "env" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(rest)) found.variables.push(rest);
}

/** Ambient credential variables denied to sandboxed Bash even when no `env:` reference names them. */
const DEFAULT_DENIED_ENV_VARS = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"];

/** The folder `git push` over SSH needs inside the sandbox. `gh` and `glab` stay closed because `pr` and `release` run
 *  in Jig's MCP gateway outside the sandbox, so sandboxed Bash never reads plaintext forge tokens (`hosts.yml`). */
function neededInSandbox({ home }: ClaudePlanInput): Set<string> {
    const ssh = expandProtected("~/.ssh", home);
    return new Set(ssh === undefined ? [] : [ssh]);
}

/** `~/x` for a path in the home folder. */
function fromHome(absolute: string, home: string): string | undefined {
    const relative = home === "" ? "" : posix.relative(home, absolute);
    return relative === "" || relative === ".." || relative.startsWith("../") ? undefined : `~/${relative}`;
}

/** In a permission rule one leading slash means "from the settings file's folder", so an absolute path takes two. */
function rulePath(absolute: string, home: string): string {
    return (fromHome(absolute, home) ?? `/${absolute}`).replace(/[*?[]/g, "\\$&");
}

const FILE_NAMES = new Set([".netrc", ".git-credentials", ".npmrc", ".pypirc", ".envrc"]);

/** A rule for a path, and one for what is inside it when it may be a folder. */
function rules(tool: "Read" | "Edit", absolute: string, home: string): string[] {
    const target = rulePath(absolute, home);
    const name = basename(absolute);
    const file = FILE_NAMES.has(name) || /\.(json|toml|ya?ml)$/.test(name);
    return file ? [`${tool}(${target})`] : [`${tool}(${target})`, `${tool}(${target}/**)`];
}

/** The password store and the files that the configuration's secret references read. */
function referencedPaths({ jig, home, env }: ClaudePlanInput, references: References): string[] {
    const expand = (text: string | undefined) => (text ? expandProtected(text, home) : undefined);
    const store = references.pass
        ? (expand(jig.secrets.pass.storeDir) ?? expand(env.PASSWORD_STORE_DIR) ?? expand("~/.password-store"))
        : undefined;
    const files = references.files.flatMap((text) => expand(text) ?? []);
    return [...(store === undefined ? [] : [store]), ...files].filter((path) => !coversHome(path, home));
}

function configuredPaths({ jig, home }: ClaudePlanInput, kind: "secret" | "guarded"): string[] {
    const written = [...jig.protectedPaths.personal[kind], ...jig.protectedPaths.company[kind]];
    return written.flatMap((text) => expandProtected(text, home) ?? []);
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];

export function buildClaudePlan(input: ClaudePlanInput): ClaudePlan {
    const { jig, protectedPaths, home, configDir } = input;
    const references: References = { pass: false, files: [], variables: [] };
    collectReferences([jig.sections, jig.sectionDefaults], references);

    const listed = (kind: "secret" | "guarded") =>
        protectedPaths.filter((item) => item.kind === kind && item.ask !== true).map((item) => item.path);
    const secrets = unique(
        [...listed("secret"), ...configuredPaths(input, "secret"), ...referencedPaths(input, references)].map((path) =>
            resolve(path),
        ),
    );
    // A path that only asks stays out: a deny rule would refuse what Jig lets a person allow.
    const asking = new Set(protectedPaths.filter((item) => item.ask === true).map((item) => resolve(item.path)));
    const guarded = unique(
        [
            ...listed("guarded"),
            ...configuredPaths(input, "guarded"),
            configFile(configDir),
            jig.configFile,
            ...jig.files,
        ].map((path) => resolve(path)),
    ).filter((path) => !secrets.includes(path) && !asking.has(path));

    const open = neededInSandbox(input);
    // A `Read` deny rule closes the path to the sandbox too, so what the sandbox needs gets none.
    const closed = secrets.filter((path) => !open.has(path));
    const sandboxPaths = closed.map((path) => fromHome(path, home) ?? path);
    const deny = [
        ...secrets.flatMap((path) => [
            ...(open.has(path) ? [] : rules("Read", path, home)),
            ...rules("Edit", path, home),
        ]),
        ...guarded.flatMap((path) => rules("Edit", path, home)),
    ];

    return {
        wants: {
            sandbox: {
                enabled: true,
                allowUnsandboxedCommands: false,
                filesystem: { denyRead: sandboxPaths },
                credentials: {
                    files: sandboxPaths.map((path) => ({ path, mode: "deny" })),
                    envVars: unique([...DEFAULT_DENIED_ENV_VARS, ...references.variables]).map((name) => ({
                        name,
                        mode: "deny",
                    })),
                },
            },
            permissions: { deny: unique(deny) },
        },
        allow: [GATEWAY_ALLOW_RULE],
    };
}
