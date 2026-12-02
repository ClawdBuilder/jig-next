// What a tool gives back, before the model reads it, and the environment a shell starts with.
//
// OpenCode puts the message of an error thrown in `execute.after` in place of the tool's output, so the whole handler is
// one `try`: a result that cannot be checked is replaced by a fixed note, and never passed on as it was.
import { createRedactor, isSecretEnvVar, SECRET_ENV_VARS } from "@clawdbuilder/jig-policy";
import type { Redactor } from "@clawdbuilder/jig-policy";
import type { ShellCreateBefore, ToolCallAfter } from "./opencode-types.ts";

export const WITHHELD = "[Jig withheld this output: it could not be checked for secrets]";
export const FAILED_REDACTED = "Tool failed (output redacted by Jig).";
/** OpenCode's own server passwords, which no command it runs needs. */
export const OPENCODE_SECRETS: readonly string[] = ["OPENCODE_SERVER_PASSWORD", "OPENCODE_PASSWORD"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Parts whose bytes are left alone: changing them would only break them. */
const BINARY = new Set(["image", "audio", "file"]);

/** A redactor that also knows the values of the credential variables this process has. */
export function redactorFor(env: NodeJS.ProcessEnv): Redactor {
    const redactor = createRedactor();
    for (const name of [...SECRET_ENV_VARS, ...OPENCODE_SECRETS]) {
        const value = env[name];
        // A short value would take ordinary words out of every result.
        if (typeof value === "string" && value.length >= 8) redactor.register(value);
    }
    return redactor;
}

/** Takes secrets out of a call's result in place. Throws a fixed message when it cannot, or when a failed call's
 *  message holds one. */
export function cleanResult(call: ToolCallAfter, redactor: Redactor): void {
    let failedWithSecret = false;
    try {
        const message = call.error?.message;
        if (typeof message === "string" && redactor.text(message) !== message) failedWithSecret = true;
        const result = call.result;
        if (!failedWithSecret && isRecord(result)) {
            if (Array.isArray(result.content)) {
                result.content = result.content.map((part: unknown) => {
                    if (!isRecord(part)) return redactor.value(part);
                    if (part.type === "text" && typeof part.text === "string") {
                        return { ...part, text: redactor.text(part.text) };
                    }
                    return typeof part.type === "string" && BINARY.has(part.type) ? part : redactor.value(part);
                });
            } else if (result.content !== undefined) result.content = redactor.value(result.content);
            if (result.output !== undefined) result.output = redactor.value(result.output);
            if (result.metadata !== undefined) result.metadata = redactor.value(result.metadata);
        }
    } catch {
        throw new Error(WITHHELD);
    }
    if (failedWithSecret) throw new Error(FAILED_REDACTED);
}

/** Starts a shell without the credentials of `SECRET_ENV_VARS` and OpenCode's own passwords. */
export function stripShellEnv(shell: ShellCreateBefore): void {
    const env = shell.env;
    if (!isRecord(env)) return;
    const own = new Set(OPENCODE_SECRETS);
    for (const name of Object.keys(env)) {
        if (isSecretEnvVar(name) || own.has(name.toUpperCase())) delete env[name];
    }
}
