// The six places a secret can come from. Each reads one value, from the environment, the program or the file the reference
// names, and turns every failure into a SecretError that repeats neither the reference nor a value.
import { expandProtected } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { RunOptions, RunResult } from "@clawdbuilder/jig-protocol";
import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { errorMessage } from "./errors.ts";
import { isEnvName, isPassEntry, SecretError } from "./secret-refs.ts";
import type { SecretBackend } from "./secret-refs.ts";

/** The `secrets` part of a loaded configuration. */
export type SecretsConfig = LoadedPolicyConfig["secrets"];

/** What the backends need from outside. Nothing is read from this process's environment. */
export interface BackendDeps {
    /** Read on every call, so a configuration reload applies. */
    config: () => SecretsConfig;
    env: NodeJS.ProcessEnv;
    home: string;
    platform: NodeJS.Platform;
    timeoutMs: number;
    run: (file: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;
    /** Folders a `file:` reference may not read from, such as an agent's own folder with its logins. */
    deniedDirs: () => readonly string[];
}

/** 1Password references: `op://vault/item/field`, optionally with a section before the field. No spaces or control
 *  characters. */
const OP_REF = /^op:\/\/[^\s/\u0000-\u001f\u007f]+(?:\/[^\s/\u0000-\u001f\u007f]+){2,3}$/;
const MAX_SECRET_BYTES = 64 * 1024;
/** A command's output is at most this long, trimmed. A token is far shorter. */
const MAX_COMMAND_BYTES = 16 * 1024;
/** A file holds at most this much. Only its first line is used. */
export const MAX_FILE_BYTES = 64 * 1024;
const COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** The most names an error lists. */
const MAX_NAMES_SHOWN = 10;

/** What a declared command may also see of the environment, beyond the short list every program gets: where a
 *  desktop keyring or a pinentry shows its prompt, and where the common command-line tools keep their configuration.
 *  Tokens and keys in the environment are not passed. */
const CMD_ENV = [
    "DBUS_SESSION_BUS_ADDRESS",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "GH_CONFIG_DIR",
    "GLAB_CONFIG_DIR",
    "CLOUDSDK_CONFIG",
    "AWS_PROFILE",
    "AWS_CONFIG_FILE",
    "AWS_SHARED_CREDENTIALS_FILE",
    "KUBECONFIG",
];

/** Variables a `pass` run needs to find the store and to show a graphical passphrase prompt. */
const PASS_ENV = [
    "PASSWORD_STORE_DIR",
    "GNUPGHOME",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS",
];

export interface Backends {
    read(backend: SecretBackend, ref: string, rest: string, signal: AbortSignal | undefined): Promise<string>;
    fromPass(entry: string, signal: AbortSignal | undefined): Promise<string>;
    passStoreDir(): string;
}

export function createBackends(deps: BackendDeps): Backends {
    const { env, home, platform, timeoutMs } = deps;

    // Lookups through the same program run one after another, so a locked store asks to be unlocked once.
    const queues = new Map<string, Promise<unknown>>();

    function inTurn<T>(program: string, job: () => Promise<T>): Promise<T> {
        const turn = (queues.get(program) ?? Promise.resolve()).then(job, job);
        queues.set(
            program,
            turn.catch(() => undefined),
        );
        return turn;
    }

    async function ask(
        program: string,
        args: string[],
        programEnv: Record<string, string>,
        signal: AbortSignal | undefined,
        maxOutputBytes: number = MAX_SECRET_BYTES,
    ): Promise<RunResult> {
        return inTurn(program, () =>
            deps.run(program, args, {
                env: programEnv,
                timeoutMs,
                maxOutputBytes,
                ...(signal === undefined ? {} : { signal }),
            }),
        );
    }

    function fromEnvironment(name: string): string {
        if (!isEnvName(name)) {
            throw new SecretError(
                "invalid_ref",
                "an env: reference names an environment variable with letters, digits and _ only",
            );
        }
        const value = env[name];
        if (value === undefined || value === "")
            throw new SecretError("missing", `the environment variable ${name} is not set`);
        return value;
    }

    /** What `pass` is started with: its two folders, from `secrets.pass` first, then the environment, then (when neither
     *  names one) nothing, so that pass's own defaults apply. Plus the variables a graphical passphrase prompt needs. */
    function passEnvironment(): Record<string, string> {
        const bound = deps.config().pass;
        const configured: Record<string, string | undefined> = {
            PASSWORD_STORE_DIR:
                bound.storeDir === undefined ? undefined : expandProtected(bound.storeDir, home, platform),
            GNUPGHOME: bound.gnupgHome === undefined ? undefined : expandProtected(bound.gnupgHome, home, platform),
        };
        const passEnv: Record<string, string> = { LC_ALL: "C" };
        for (const name of PASS_ENV) {
            const value = configured[name] ?? env[name];
            if (value !== undefined) passEnv[name] = value;
        }
        return passEnv;
    }

    async function fromPass(entry: string, signal: AbortSignal | undefined): Promise<string> {
        if (!isPassEntry(entry)) {
            throw new SecretError("invalid_ref", "a pass: entry uses letters, digits and . _ @ + - / only");
        }
        const passEnv = passEnvironment();
        const result = await runBackend("pass", ["show", entry], passEnv, signal);
        if (result.code === 0) {
            const value = firstLine(result.stdout);
            if (value === "") throw new SecretError("missing", "the pass entry is empty");
            return value;
        }
        if (/is not in the password store/i.test(result.stderr))
            throw new SecretError("missing", "the pass entry does not exist");
        if (/pinentry|inappropriate ioctl|passphrase|cancelled|decryption failed|no secret key/i.test(result.stderr)) {
            throw new SecretError(
                "locked",
                "the pass store is locked: unlock it (for example run `pass show` in a terminal) and try again",
            );
        }
        throw new SecretError("unavailable", "pass failed: check that pass and gpg work");
    }

    async function fromKeychain(rest: string, signal: AbortSignal | undefined): Promise<string> {
        if (platform !== "darwin") throw new SecretError("unavailable", "the keychain backend needs macOS");
        const slash = rest.indexOf("/");
        const service = slash < 0 ? "" : rest.slice(0, slash);
        const account = slash < 0 ? "" : rest.slice(slash + 1);
        // Control characters and a leading dash do not belong in a service or account name; the dash would read as an option.
        const fine = (part: string) => part !== "" && !part.startsWith("-") && !/[\u0000-\u001f\u007f]/.test(part);
        if (!fine(service) || !fine(account)) {
            throw new SecretError("invalid_ref", "a keychain: reference is keychain:<service>/<account>");
        }
        const result = await runBackend(
            "security",
            ["find-generic-password", "-s", service, "-a", account, "-w"],
            {},
            signal,
        );
        if (result.code !== 0) throw new SecretError("missing", "the keychain has no such item, or it is locked");
        return withoutFinalNewline(result.stdout);
    }

    async function fromOnePassword(ref: string, signal: AbortSignal | undefined): Promise<string> {
        if (!OP_REF.test(ref))
            throw new SecretError("invalid_ref", "an op:// reference is op://<vault>/<item>/<field>");
        const opEnv: Record<string, string> = {};
        for (const [name, value] of Object.entries(env))
            if (name.startsWith("OP_") && value !== undefined) opEnv[name] = value;
        const result = await runBackend("op", ["read", ref], opEnv, signal);
        if (result.code !== 0)
            throw new SecretError("missing", "1Password could not read the item: is it there, and are you signed in?");
        return withoutFinalNewline(result.stdout);
    }

    /** A command the user (or a company plugin) declared by name. A name that is not declared is refused, so a model
     *  cannot slip in a command of its own through a parameter. The error never shows the name asked for, because a
     *  mistaken reference may be a pasted secret, and never the command's error output: only its exit code. */
    async function fromCommand(name: string, signal: AbortSignal | undefined): Promise<string> {
        const declared = deps.config().commands;
        const words = COMMAND_NAME.test(name) && Object.hasOwn(declared, name) ? declared[name] : undefined;
        if (words === undefined || words.length === 0) {
            const known = Object.keys(declared).slice(0, MAX_NAMES_SHOWN);
            throw new SecretError(
                "invalid_ref",
                `that cmd: reference names no declared command (${known.length === 0 ? "none is declared" : `declared: ${known.join(", ")}`}): ` +
                    "declare it in secrets.commands in jig.json",
            );
        }
        const [program, ...args] = words as [string, ...string[]];
        const commandEnv: Record<string, string> = {};
        for (const variable of CMD_ENV) {
            const value = env[variable];
            if (value !== undefined) commandEnv[variable] = value;
        }
        const result = await runBackend(program, args, commandEnv, signal, name, MAX_COMMAND_BYTES + 1);
        if (result.code !== 0) {
            throw new SecretError("unavailable", `the command "${name}" failed with exit code ${result.code}`);
        }
        const value = result.stdout.trim();
        if (value === "") throw new SecretError("missing", `the command "${name}" printed nothing`);
        if (Buffer.byteLength(value) > MAX_COMMAND_BYTES) {
            throw new SecretError(
                "invalid_ref",
                `the command "${name}" printed more than 16 KiB, which is not a secret`,
            );
        }
        return value;
    }

    /** The first line of a file, from a path the user configured. No permission bits are checked: files on a Windows
     *  drive seen from WSL all show 0777. A denied folder is refused, even through a link. */
    async function fromFile(rest: string): Promise<string> {
        if (/[\u0000-\u001f\u007f]/.test(rest)) {
            throw new SecretError("invalid_ref", "a file: reference holds a control character");
        }
        const expanded = rest === "~" || rest.startsWith("~/") ? path.join(home, rest.slice(2)) : rest;
        if (!path.isAbsolute(expanded)) {
            throw new SecretError("invalid_ref", "a file: reference is file:<absolute path>, or file:~/<path>");
        }
        const where = path.resolve(expanded);
        const real = await realpath(where).catch(() => undefined);
        if (real === undefined) throw new SecretError("missing", "the file does not exist or cannot be reached");
        for (const denied of deps.deniedDirs()) {
            const folder = await realpath(denied).catch(() => path.resolve(denied));
            for (const place of [where, real]) {
                if (place === folder || place.startsWith(folder + path.sep)) {
                    throw new SecretError("invalid_ref", "a file: reference may not read from a protected folder");
                }
            }
        }
        const info = await stat(real).catch(() => undefined);
        if (info === undefined || !info.isFile())
            throw new SecretError("invalid_ref", "the path is not a regular file");
        if (info.size > MAX_FILE_BYTES)
            throw new SecretError("invalid_ref", "the file is larger than 64 KiB, which is not a secret");
        let text: string;
        try {
            const handle = await open(real, "r");
            try {
                const buffer = Buffer.alloc(Math.min(info.size, MAX_FILE_BYTES));
                const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
                text = buffer.subarray(0, bytesRead).toString("utf8");
            } finally {
                await handle.close();
            }
        } catch {
            throw new SecretError("unavailable", "the file could not be read");
        }
        const value = firstLine(text).trim();
        if (value === "") throw new SecretError("missing", "the file's first line is empty");
        return value;
    }

    /** Starts a backend program and turns "could not run" and "took too long" into one clear error each. */
    async function runBackend(
        program: string,
        args: string[],
        backendEnv: Record<string, string>,
        signal: AbortSignal | undefined,
        shownAs: string = program,
        maxOutputBytes: number = MAX_SECRET_BYTES,
    ): Promise<RunResult> {
        let result: RunResult;
        try {
            result = await ask(program, args, backendEnv, signal, maxOutputBytes);
        } catch (error) {
            throw new SecretError("unavailable", `${shownAs} could not run: ${errorMessage(error)}`);
        }
        if (result.timedOut)
            throw new SecretError("unavailable", `${shownAs} did not answer in ${Math.round(timeoutMs / 1000)} s`);
        return result;
    }

    return {
        read(backend, ref, rest, signal) {
            switch (backend) {
                case "env":
                    return Promise.resolve().then(() => fromEnvironment(rest));
                case "pass":
                    return fromPass(rest, signal);
                case "keychain":
                    return fromKeychain(rest, signal);
                case "op":
                    return fromOnePassword(ref, signal);
                case "cmd":
                    return fromCommand(rest, signal);
                case "file":
                    return fromFile(rest);
            }
        },
        fromPass,
        passStoreDir: () => passEnvironment().PASSWORD_STORE_DIR ?? path.join(home, ".password-store"),
    };
}

function firstLine(text: string): string {
    const end = text.search(/\r?\n/);
    return end === -1 ? text : text.slice(0, end);
}

function withoutFinalNewline(text: string): string {
    return text.replace(/\r?\n$/, "");
}
