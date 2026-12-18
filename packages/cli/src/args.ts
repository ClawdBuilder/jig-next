// The command line, read without a library. Each command declares its flags; a flag or command that is not declared is
// refused with the nearest one that is, so a misspelt `--dry-run` never turns into a real run.
import { UsageError } from "./errors.ts";

export type FlagKind = "boolean" | "string" | "list";

export type FlagSpec = Readonly<Record<string, FlagKind>>;

/** Flags every command takes, and the only ones that may come before the command. */
const GLOBAL_FLAGS: FlagSpec = { help: "boolean", version: "boolean", json: "boolean", "config-dir": "string" };

const SHORT: Readonly<Record<string, string>> = { h: "help", v: "version", y: "yes" };

export const COMMAND_FLAGS: Readonly<Record<string, FlagSpec>> = {
    doctor: { agent: "string" },
    setup: {
        "dry-run": "boolean",
        yes: "boolean",
        remove: "boolean",
        profile: "string",
        "allow-gateway-tools": "boolean",
        "allow-domain": "list",
    },
    status: {},
    lens: {
        days: "string",
        limit: "string",
        agent: "string",
        kind: "string",
        session: "string",
        "only-blocked": "boolean",
        format: "string",
        run: "string",
    },
    usage: {
        month: "string",
        by: "string",
        agent: "string",
        session: "string",
        format: "string",
        since: "string",
        yes: "boolean",
        "claude-config-dir": "string",
    },
    skills: { agent: "string", source: "list", overlay: "list" },
    pin: { check: "boolean", accept: "boolean" },
    ui: { "no-open": "boolean", standalone: "boolean", print: "boolean" },
    serve: { port: "string", "daemon-child": "boolean", service: "boolean" },
    daemon: { port: "string", force: "boolean", "dry-run": "boolean", yes: "boolean", "no-start": "boolean" },
    work: {
        repo: "string",
        agent: "string",
        "claude-config-dir": "string",
        prompt: "string",
        "allow-dirty": "boolean",
    },
    runs: { prompt: "string", "allow-dirty": "boolean" },
    watches: { open: "boolean", ticket: "string" },
    run: {
        cwd: "string",
        "claude-config-dir": "string",
        "codex-home": "string",
        "llm-auth": "string",
        provider: "string",
        "llm-upstream": "string",
        "allow-write": "list",
        "allow-gateway-tools": "boolean",
        headless: "boolean",
        yes: "boolean",
    },
    help: {},
};

/** The most positional arguments each command takes. */
const MAX_POSITIONALS: Readonly<Record<string, number>> = {
    doctor: 0,
    setup: 1,
    status: 0,
    lens: 0,
    usage: 2,
    skills: 1,
    pin: 1,
    ui: 0,
    serve: 0,
    daemon: 1,
    work: 1,
    runs: 2,
    watches: 2,
    run: 1,
    help: 2,
};

export interface ParsedArgs {
    command: string | undefined;
    positionals: string[];
    flags: Map<string, true | string | string[]>;
    /** Arguments passed verbatim after `--` (used by `jig run`). */
    passthrough: string[];
}

function distance(a: string, b: string): number {
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        for (let j = 1; j <= b.length; j++) {
            const changed = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
            current.push(Math.min(changed, (previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1));
        }
        previous = current;
    }
    return previous[b.length] ?? 0;
}

/** The candidate that is closest to a misspelt word, or undefined when none is close. */
export function nearest(word: string, candidates: readonly string[]): string | undefined {
    const scored = candidates.map((candidate) => ({ candidate, score: distance(word.toLowerCase(), candidate) }));
    const [best] = scored.sort((a, b) => a.score - b.score);
    return best !== undefined && best.score <= Math.max(1, Math.min(2, word.length - 2)) ? best.candidate : undefined;
}

export function unknownCommand(word: string): UsageError {
    const hint = nearest(word, Object.keys(COMMAND_FLAGS));
    return new UsageError(`unknown command "${word}"${hint === undefined ? "" : `. Did you mean "${hint}"?`}`);
}

function unknownFlag(written: string, name: string, allowed: FlagSpec): UsageError {
    const hint = nearest(name, Object.keys(allowed));
    return new UsageError(`unknown flag "${written}"${hint === undefined ? "" : `. Did you mean "--${hint}"?`}`);
}

interface Token {
    written: string;
    name: string;
    /** What followed `=`. */
    inline: string | undefined;
}

function flagToken(text: string): Token {
    if (!text.startsWith("--")) {
        const short = text.slice(1);
        return {
            written: text,
            name: Object.hasOwn(SHORT, short) ? (SHORT[short] as string) : text,
            inline: undefined,
        };
    }
    const equals = text.indexOf("=");
    if (equals === -1) return { written: text, name: text.slice(2), inline: undefined };
    return { written: text.slice(0, equals), name: text.slice(2, equals), inline: text.slice(equals + 1) };
}

/** Records one flag. Returns how many of the following arguments it took. */
function take(parsed: ParsedArgs, token: Token, next: string | undefined): number {
    const allowed: FlagSpec = { ...GLOBAL_FLAGS, ...COMMAND_FLAGS[parsed.command ?? ""] };
    const kind = Object.hasOwn(allowed, token.name) ? allowed[token.name] : undefined;
    if (kind === undefined) throw unknownFlag(token.written, token.name, allowed);
    if (kind === "boolean") {
        if (token.inline !== undefined) throw new UsageError(`${token.written} takes no value`);
        parsed.flags.set(token.name, true);
        return 0;
    }
    // A value that starts with "-" is written as --flag=value: otherwise a forgotten value would eat the next flag.
    const value = token.inline ?? (next?.startsWith("-") === true ? undefined : next);
    if (value === undefined || value.trim() === "") throw new UsageError(`${token.written} needs a value`);
    if (kind === "list") {
        const before = parsed.flags.get(token.name);
        parsed.flags.set(token.name, [...(Array.isArray(before) ? before : []), value]);
    } else {
        parsed.flags.set(token.name, value);
    }
    return token.inline === undefined ? 1 : 0;
}

function positional(parsed: ParsedArgs, word: string): void {
    if (parsed.command !== undefined) parsed.positionals.push(word);
    else if (Object.hasOwn(COMMAND_FLAGS, word)) parsed.command = word;
    else throw unknownCommand(word);
}

/** A flag given twice keeps its last value, except a list, which collects them. */
export function parseCliArgs(argv: readonly string[]): ParsedArgs {
    const parsed: ParsedArgs = { command: undefined, positionals: [], flags: new Map(), passthrough: [] };
    let onlyPositionals = false;
    for (let index = 0; index < argv.length; index++) {
        const word = argv[index] as string;
        if (onlyPositionals || word === "-" || !word.startsWith("-")) positional(parsed, word);
        else if (word === "--") {
            if (parsed.command === "run") {
                parsed.passthrough.push(...argv.slice(index + 1));
                break;
            }
            onlyPositionals = true;
        } else index += take(parsed, flagToken(word), argv[index + 1]);
    }
    const most = MAX_POSITIONALS[parsed.command ?? ""] ?? 0;
    if (parsed.positionals.length > most) {
        throw new UsageError(`unexpected argument "${parsed.positionals[most]}"`);
    }
    return parsed;
}

export const booleanFlag = (args: ParsedArgs, name: string): boolean => args.flags.get(name) === true;

export function stringFlag(args: ParsedArgs, name: string): string | undefined {
    const value = args.flags.get(name);
    return typeof value === "string" ? value : undefined;
}

export function listFlag(args: ParsedArgs, name: string): string[] {
    const value = args.flags.get(name);
    return Array.isArray(value) ? value : [];
}
