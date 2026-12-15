// Checks on every name and text the model supplies, before it reaches a git, gh or glab argument list. A value that is not
// plainly what it claims to be is refused, so it can never be read as an option.
import { InputError } from "@clawdbuilder/jig-runtime";

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const REV = /^[A-Za-z0-9_@][A-Za-z0-9._/@^~{}+-]*$/;
const REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function checkBranch(value: unknown, label = "branch"): string {
    if (typeof value !== "string" || value === "") throw new InputError(`${label} is required`);
    const parts = value.split("/");
    const bad =
        value.length > 200 ||
        !BRANCH.test(value) ||
        value.includes("..") ||
        value.includes("//") ||
        value.endsWith("/") ||
        value.endsWith(".") ||
        parts.some((part) => part.startsWith(".") || part.endsWith(".lock"));
    if (bad) throw new InputError(`${label} "${value.slice(0, 80)}" is not a valid branch name`);
    return value;
}

/** A tag name follows the same rules as a branch name. */
export const checkTag = (value: unknown): string => checkBranch(value, "tag");

export function checkRemote(value: unknown): string {
    if (typeof value !== "string" || !REMOTE.test(value) || value.length > 100) {
        throw new InputError(`remote "${String(value).slice(0, 80)}" is not a valid remote name`);
    }
    return value;
}

/** A revision such as `HEAD~2`, `origin/main` or `abc1234`. It never starts with `-`, so it cannot be an option. */
export function checkRev(value: unknown, label = "rev"): string {
    if (typeof value !== "string" || value === "") throw new InputError(`${label} is required`);
    if (value.length > 200 || !REV.test(value) || value.includes("..")) {
        throw new InputError(`${label} "${value.slice(0, 80)}" is not a valid revision`);
    }
    return value;
}

/** The message of an annotated tag. */
export function checkMessage(value: unknown): string {
    if (typeof value !== "string" || value.trim() === "") throw new InputError("message is required");
    if (value.length > 10_000) throw new InputError("message is too long (10000 characters at most)");
    if (value.includes("\0")) throw new InputError("message contains a NUL character");
    return value.trim();
}

export function checkTitle(value: unknown): string {
    if (typeof value !== "string" || value.trim() === "") throw new InputError("title is required");
    const title = value.trim();
    if (title.length > 256 || /[\r\n\0]/.test(title)) {
        throw new InputError("title must be one line of at most 256 characters");
    }
    return title;
}

export function checkBody(value: unknown, label = "body"): string {
    if (typeof value !== "string" || value.trim() === "") throw new InputError(`${label} is required`);
    if (value.length > 60_000 || value.includes("\0")) {
        throw new InputError(`${label} is too long or contains a NUL character`);
    }
    return value;
}

export function checkNumber(value: unknown, label = "number"): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100_000_000) {
        throw new InputError(`${label} is required: a positive whole number`);
    }
    return value;
}

/** Free text that becomes the value of an option such as `--author=`: one line, nothing odd. */
export function checkLine(value: unknown, label: string): string {
    if (typeof value !== "string" || value.trim() === "") throw new InputError(`${label} is required`);
    if (value.length > 300 || /[\0\r\n]/.test(value)) {
        throw new InputError(`${label} must be one line of at most 300 characters`);
    }
    return value;
}

/** A repository-relative file or folder path for filtering a diff. Never passed to a shell or command option. */
export function checkPath(value: unknown, label = "path"): string {
    if (typeof value !== "string" || value.trim() === "") throw new InputError(`${label} is required`);
    if (value.length > 500 || /[\0\r\n]/.test(value)) {
        throw new InputError(`${label} must be one line of at most 500 characters`);
    }
    const normalized = value
        .trim()
        .replace(/^(?:\.\/|\/)+/, "")
        .replace(/\/+$/, "");
    if (normalized === "" || normalized === "." || normalized.split("/").includes("..")) {
        throw new InputError(`${label} "${value.slice(0, 80)}" is not a valid file path`);
    }
    return normalized;
}

/** A list of short words such as labels or logins. */
export function checkWords(value: unknown, label: string): string[] {
    if (!Array.isArray(value) || value.length === 0) throw new InputError(`${label} must list at least one name`);
    if (value.length > 30) throw new InputError(`${label}: at most 30 names`);
    return value.map((item) => {
        if (typeof item !== "string" || item.trim() === "" || item.length > 100 || /[\0\r\n,]/.test(item)) {
            throw new InputError(`${label}: "${String(item).slice(0, 40)}" is not a valid name`);
        }
        return item.trim();
    });
}

/** How many rows a list gives: `fallback` when the call says nothing, and from 1 to `max`. */
export function checkCount(value: number | undefined, max: number, fallback = 20): number {
    return Math.max(1, Math.min(max, Math.trunc(value ?? fallback)));
}
