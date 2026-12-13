// Company locks: a company file may lock a connector's section, or a path inside one, so that the person's own jig.json
// cannot set it. The check runs where the layers are merged, so the hook and the gateway fail closed on a lock that is
// broken, and not only the page that offers the form.
//
// A lock is a section name or a dotted path into a section (`jira`, `logs.backend.auth`, `mongo.connections.prod`). It
// reserves the path whether or not any company file sets a value there. A name that holds a dot (a log store's
// environment can) cannot be addressed by a lock: lock the part above it.
//
// What the person's file may not do, whether the section is written at the top level or under `sections`:
//   - set a value at or below a locked path;
//   - write a `null` at or above it, which would delete it;
//   - replace a parent object of it with something that is not an object;
//   - write an object where the section says the person's object replaces the company's whole (REPLACED_WHOLE), when the
//     locked path is inside it;
//   - write a sibling that takes the place of a locked choice (CHOICES).
// The last two tables are the policy package's copy of what the built-in sections say with `replace` and `oneOf`; a test in
// adapters/claude-code holds them to the connectors' own words. A section the table does not know can be locked at its
// own path, and at any parent of the part it wants kept.
import type { Fail } from "./config-parse.ts";
import { printable } from "./config-parse.ts";
import type { PolicyProblem } from "./environments.ts";
import { isObject } from "./values.ts";

const MAX_LOCKS = 200;
const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

/** Where an object of the person's replaces the company's whole (the sections' `replace`); `*` is any one name. */
export const REPLACED_WHOLE: readonly string[] = [
    "api.collections.*",
    "api.environments.*",
    "jira.auth",
    "logs.backend.auth",
    "mongo.connections.*.via",
    "mongo.connections.*.*.via",
    "ops.services.*.ci.auth",
    "ops.services.*.ci.trigger",
    "ops.services.*.environments.*.deploy",
    "ops.services.*.environments.*.job.auth",
    "ops.services.*.environments.*.job.trigger",
];

/** Keys of one object that take each other's place (the sections' `oneOf`): the object's path and the keys. */
export const CHOICES: readonly { parent: string; keys: readonly string[] }[] = [
    { parent: "logs.backend", keys: ["auth", "transport"] },
];

/** The locks of one file: a list of section names or dotted paths. A wrong entry is a problem and is left out. */
export function parseLocks(raw: unknown, fail: Fail, reserved: ReadonlySet<string>): string[] {
    if (!Array.isArray(raw)) {
        fail("locks", 'must be a list of section names or dotted paths, such as ["jira", "logs.backend.auth"]');
        return [];
    }
    if (raw.length > MAX_LOCKS) {
        fail("locks", `holds more than ${MAX_LOCKS} entries`);
        return [];
    }
    const out: string[] = [];
    raw.forEach((item, index) => {
        const here = `locks[${index}]`;
        const parts = typeof item === "string" ? item.split(".") : [];
        if (typeof item !== "string" || parts.some((part) => !SEGMENT.test(part))) {
            fail(
                here,
                'must be a section name or a dotted path of letters, digits, "_" and "-", such as "logs.backend"',
            );
        } else if (reserved.has(parts[0] as string)) {
            fail(
                here,
                `"${printable(parts[0] as string)}" is one of Jig's own keys, not a connector's section, so it cannot be locked`,
            );
        } else if (!out.includes(item)) {
            out.push(item);
        }
    });
    return out;
}

const split = (path: string): string[] => path.split(".");

/** Whether a path of names fits a pattern in which `*` is any one name. */
function fits(pattern: string, path: readonly string[]): boolean {
    const parts = split(pattern);
    return parts.length === path.length && parts.every((part, index) => part === "*" || part === path[index]);
}

/** The lock that covers a path: the lock itself, or one above it. Undefined when none does. */
export function lockOf(locks: readonly string[], path: readonly string[]): string | undefined {
    return locks.find((lock) => {
        const parts = split(lock);
        return parts.length <= path.length && parts.every((part, index) => part === path[index]);
    });
}

/** Where the person's sections break one lock, or undefined: the key as it is written, and what is wrong with it. */
function breaking(
    lock: string,
    sections: Readonly<Record<string, unknown>>,
): { key: string; message: string } | undefined {
    const path = split(lock);
    const name = path[0] as string;
    if (!Object.hasOwn(sections, name)) return undefined;
    const reserved = `"${lock}", which a company file locks`;
    let here: unknown = sections[name];
    for (let depth = 1; depth <= path.length; depth++) {
        const at = path.slice(0, depth);
        const key = at.join(".");
        if (depth === path.length) {
            return { key, message: here === null ? `is null, which would delete ${reserved}` : `sets ${reserved}` };
        }
        if (here === null) return { key, message: `is null, which would delete ${reserved}` };
        if (!isObject(here)) return { key, message: `is not an object, which would replace ${reserved}` };
        if (REPLACED_WHOLE.some((pattern) => fits(pattern, at))) {
            return { key, message: `replaces the company's whole value here, which holds ${reserved}` };
        }
        const next = path[depth] as string;
        for (const group of CHOICES) {
            if (!fits(group.parent, at) || !group.keys.includes(next)) continue;
            const rival = group.keys.find(
                (one) =>
                    one !== next &&
                    Object.hasOwn(here as object, one) &&
                    (here as Record<string, unknown>)[one] !== null,
            );
            if (rival !== undefined) return { key: `${key}.${rival}`, message: `takes the place of ${reserved}` };
        }
        if (!Object.hasOwn(here, next)) return undefined;
        here = here[next];
    }
    return undefined;
}

/** The problems with the person's sections against the company's locks: one for each lock that is broken. */
export function lockProblems(
    locks: readonly string[],
    sections: Readonly<Record<string, unknown>>,
    file: string,
): PolicyProblem[] {
    return locks.flatMap((lock) => {
        const hit = breaking(lock, sections);
        return hit === undefined ? [] : [{ source: file, key: hit.key, message: hit.message }];
    });
}
