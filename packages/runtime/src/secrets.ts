// Secrets: resolving a reference such as `pass:work/token` to its value, just before a tool needs it.
//
// The reference says where the secret lives; the value never appears in what the model sees, in output, in records or on a
// command line. Every resolved value is registered with the redactor before it is returned, which removes it (and its
// encodings) from every result from then on. Only the backends the configuration turns on may resolve a reference.
// Where the references point and how they are written: secret-refs.ts; how each is read: secret-backends.ts.
import type { Redactor } from "@clawdbuilder/jig-policy";
import type { RunOptions, RunResult } from "@clawdbuilder/jig-protocol";
import { homedir } from "node:os";
import { execRun } from "./exec.ts";
import { createBackends } from "./secret-backends.ts";
import type { SecretsConfig } from "./secret-backends.ts";
import { parseSecretReference, SecretError } from "./secret-refs.ts";
import type { SecretBackend } from "./secret-refs.ts";

export interface ResolveOptions {
    /** Read the backend again even when this call's signal already has the value, such as after a token was turned down. */
    fresh?: boolean;
}

export interface Secrets {
    /** The value of a reference. Calls that share one `signal` (the requests of one tool call) read it once. */
    resolve(ref: string, signal?: AbortSignal, options?: ResolveOptions): Promise<string>;
    /** The folder `pass` reads: `secrets.pass`, then the environment, then `~/.password-store`. */
    passStoreDir(): string;
    /**
     * Gets the pass store unlocked: runs `pass show` for one entry and drops what it printed. The value is not registered
     * with the redactor, because nothing uses it and an entry picked at random may be short enough to blank ordinary words.
     */
    unlockPass(entry: string, signal?: AbortSignal): Promise<void>;
}

export interface SecretsOptions {
    /** The `secrets` part of the configuration. Read on every call, so a reload applies. */
    config: () => SecretsConfig;
    /** The environment `env:` references and the backend programs see. Required: nothing is read from elsewhere. */
    env: NodeJS.ProcessEnv;
    redactor: Redactor;
    /** How programs are started. Default: `execRun` over `env`. */
    run?: (file: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;
    platform?: NodeJS.Platform;
    /** Longest a backend may take, including time for the user to unlock it. Default 60 s. */
    timeoutMs?: number;
    /** The home folder, for `file:~/...`. Default: the user's. */
    home?: string;
    /** Folders a `file:` reference may not read from. */
    deniedDirs?: () => readonly string[];
}

const DEFAULT_TIMEOUT_MS = 60_000;

export function createSecrets(options: SecretsOptions): Secrets {
    const env = options.env;
    const backends = createBackends({
        config: options.config,
        env,
        home: options.home ?? homedir(),
        platform: options.platform ?? process.platform,
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        run: options.run ?? ((file, args, runOptions) => execRun(file, args, runOptions, { env })),
        deniedDirs: options.deniedDirs ?? (() => []),
    });
    // Callers that need the same secret at the same moment share one lookup.
    const inFlight = new Map<string, Promise<string>>();
    // The values read for one signal, for as long as the signal lives. A failed read is not kept.
    const reads = new WeakMap<AbortSignal, Map<string, Promise<string>>>();

    /** Refuses a backend that is not on, and says whether the user turned it off or it was never turned on. */
    function requireBackend(backend: SecretBackend): void {
        const config = options.config();
        if (config.backends.includes(backend)) return;
        throw new SecretError(
            "backend_disabled",
            config.disabledBackends.includes(backend)
                ? `the ${backend} secret backend is not enabled: you turned it off in secrets.disabledBackends in jig.json`
                : `the ${backend} secret backend is not enabled: add "${backend}" to secrets.backends in jig.json`,
        );
    }

    async function lookup(ref: string, signal: AbortSignal | undefined): Promise<string> {
        const parsed = parseSecretReference(ref);
        if (parsed === undefined) {
            // The reference is not echoed: a pasted secret value must not end up in an error.
            throw new SecretError(
                "invalid_ref",
                "not a secret reference: use pass:<entry>, env:<NAME>, keychain:<service>/<account>, op://<vault>/<item>/<field>, cmd:<name> or file:<absolute path>",
            );
        }
        requireBackend(parsed.backend);
        const value = await backends.read(parsed.backend, ref, parsed.rest, signal);
        // Registered before it is returned, so it is hidden from output from this moment on.
        options.redactor.register(value);
        return value;
    }

    function shared(ref: string, signal: AbortSignal | undefined): Promise<string> {
        let pending = inFlight.get(ref);
        if (pending === undefined) {
            pending = lookup(ref, signal).finally(() => inFlight.delete(ref));
            inFlight.set(ref, pending);
        }
        return pending;
    }

    return {
        resolve(ref, signal, resolveOptions) {
            if (typeof ref !== "string")
                return Promise.reject(new SecretError("invalid_ref", "a secret reference is a string"));
            if (signal === undefined) return shared(ref, signal);
            const kept = reads.get(signal) ?? new Map<string, Promise<string>>();
            reads.set(signal, kept);
            const before = resolveOptions?.fresh === true ? undefined : kept.get(ref);
            if (before !== undefined) return before;
            const started = shared(ref, signal);
            kept.set(ref, started);
            started.catch(() => kept.delete(ref));
            return started;
        },
        passStoreDir: () => backends.passStoreDir(),
        async unlockPass(entry, signal) {
            requireBackend("pass");
            // The value is dropped here, unregistered: see the interface.
            await backends.fromPass(entry, signal);
        },
    };
}
