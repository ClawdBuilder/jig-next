// What a secret reference looks like, and why one could not be resolved. Nothing here reads a secret.
//
//   pass:<entry>              the pass password store; the first line of the entry
//   env:<NAME>                a variable of the environment the runtime was given
//   keychain:<service>/<account>   the macOS Keychain (the part before the first `/` is the service)
//   op://<vault>/<item>/<field>    the 1Password command-line tool
//   cmd:<name>                a command declared by name in `secrets.commands`; its trimmed standard output
//   file:<absolute path>      the first line of a file, trimmed (`~/` is the home folder)
import { SECRET_BACKENDS } from "@clawdbuilder/jig-policy";

export type SecretBackend = "pass" | "env" | "keychain" | "op" | "cmd" | "file";

export type SecretErrorCode = "invalid_ref" | "backend_disabled" | "missing" | "locked" | "unavailable";

/** Why a secret could not be resolved. The message never holds the reference text or a value, because a mistaken
 *  reference may be a pasted secret. */
export class SecretError extends Error {
    readonly code: SecretErrorCode;
    constructor(code: SecretErrorCode, message: string) {
        super(message);
        this.name = "SecretError";
        this.code = code;
    }
}

const PASS_ENTRY = /^[A-Za-z0-9_][A-Za-z0-9_.@+/-]*$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Whether `entry` is a name `pass:<entry>` accepts: letters, digits and `. _ @ + - /`, with no empty, `.` or `..` part. */
export function isPassEntry(entry: string): boolean {
    return PASS_ENTRY.test(entry) && !entry.split("/").some((part) => part === "" || part === "." || part === "..");
}

/** Whether `name` is a variable `env:<NAME>` accepts. */
export function isEnvName(name: string): boolean {
    return ENV_NAME.test(name);
}

/** The backend and the part after its prefix, or undefined when `ref` is not one of the six references. It does not
 *  check the shape of `rest` (a pass entry, an env name and so on). */
export function parseSecretReference(ref: string): { backend: SecretBackend; rest: string } | undefined {
    if (ref.startsWith("op://")) return { backend: "op", rest: ref };
    const match = /^(pass|env|keychain|cmd|file):([\s\S]+)$/.exec(ref);
    if (match === null) return undefined;
    const backend = match[1] as string;
    if (!(SECRET_BACKENDS as readonly string[]).includes(backend)) return undefined;
    return { backend: backend as SecretBackend, rest: match[2] as string };
}
