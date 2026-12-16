// Validation for extra writable/read-only binds (agent profile dirs and their guarded config files) against the
// sandbox rules' secret and guarded floors. A bind may never expose a secret, nor make a guarded path writable.
import { canonicalPath, isInsideOrEqual } from "./git-discovery.ts";
import type { SandboxRules } from "./types.ts";

function secretProblem(pathText: string, secrets: readonly string[]): string | undefined {
    const real = canonicalPath(pathText);
    for (const secret of secrets) {
        if (isInsideOrEqual(real, secret) || isInsideOrEqual(secret, real)) {
            return `${pathText} overlaps secret path ${secret}`;
        }
    }
    return undefined;
}

function writableProblem(pathText: string, rules: SandboxRules): string | undefined {
    const secret = secretProblem(pathText, rules.allSecrets);
    if (secret !== undefined) return secret;
    const real = canonicalPath(pathText);
    for (const guarded of rules.allGuarded) {
        if (real === canonicalPath(guarded) || isInsideOrEqual(real, guarded)) {
            return `${pathText} would make guarded path ${guarded} writable`;
        }
    }
    if (real === "/") return `${pathText} would make the filesystem root writable`;
    return undefined;
}

function readOnlyProblem(pathText: string, rules: SandboxRules): string | undefined {
    const secret = secretProblem(pathText, rules.allSecrets);
    if (secret !== undefined) return secret;
    if (canonicalPath(pathText) === "/") return `${pathText} cannot be an extra read-only bind of the root`;
    return undefined;
}

/** Throws when any extra bind would weaken the secret or guarded-path floor. */
export function validateExtraBinds(options: {
    rules: SandboxRules;
    extraWritable?: readonly string[];
    extraReadOnly?: readonly string[];
}): void {
    for (const pathText of options.extraWritable ?? []) {
        const problem = writableProblem(pathText, options.rules);
        if (problem !== undefined) throw new Error(`refused extra writable bind: ${problem}`);
    }
    for (const pathText of options.extraReadOnly ?? []) {
        const problem = readOnlyProblem(pathText, options.rules);
        if (problem !== undefined) throw new Error(`refused extra read-only bind: ${problem}`);
    }
}
