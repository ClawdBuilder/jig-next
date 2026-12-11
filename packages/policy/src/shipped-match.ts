// Finding a shipped rule's program in a shell command. This reads the text the way a person would skim it, not as a shell
// parses it: it sees chained commands, common wrappers and `sh -c` text. A command built from variables, an alias or a
// script file is not seen, so this points the model to the right tool and is no sandbox. Where the reading is unsure it
// errs toward a match.
import { SHIPPED_RULES } from "./shipped-rules.ts";
import type { ShippedHit, ShippedRule } from "./shipped-rules.ts";

/** How deep `sh -c` text inside `sh -c` text is followed. */
export const MAX_DEPTH = 8;

const SEPARATORS = /[;&|<>`(){}\r\n]/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const NUMBER = /^\d+(\.\d+)?[smhd]?$/;
const KEYWORDS: ReadonlySet<string> = new Set(["then", "do", "else", "elif", "if", "while", "until", "!"]);
const SHELLS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/** The programs that run another program, each with its flags that take the next word as their value. */
const WRAPPERS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
    Object.entries({
        env: "-u --unset -C --chdir",
        command: "",
        exec: "-a",
        builtin: "",
        time: "-o -f --output --format",
        nice: "-n --adjustment",
        nohup: "",
        sudo: "-u -g -h -p -C -D -R -r -t -T -U --user --group --host --prompt --chdir --role --type",
        timeout: "-s -k --signal --kill-after",
        xargs: "-I -n -L -P -s -E -d -a --max-args --max-procs --delimiter --arg-file",
    }).map(([name, flags]) => [name, new Set(flags.split(" ").filter(Boolean))]),
);

/** The words of one segment, split on white space outside quotes, with quotes and escapes removed. A quote that is not
 *  closed runs to the end. */
export function wordsOf(segment: string): string[] {
    const words: string[] = [];
    let word = "";
    let started = false;
    let quote: string | undefined;
    for (let i = 0; i < segment.length; i++) {
        const char = segment.charAt(i);
        if (quote !== "'" && char === "\\") {
            const next = segment.charAt(i + 1);
            // Inside double quotes a backslash escapes only these; before anything else it is itself.
            if (quote === '"' && !['"', "\\", "$", "`"].includes(next)) word += char;
            else {
                word += next;
                i++;
            }
            started = true;
        } else if (quote !== undefined) {
            if (char === quote) quote = undefined;
            else word += char;
        } else if (char === '"' || char === "'") {
            quote = char;
            started = true;
        } else if (/\s/.test(char)) {
            if (started) words.push(word);
            word = "";
            started = false;
        } else {
            word += char;
            started = true;
        }
    }
    if (started) words.push(word);
    return words;
}

/** `/usr/bin/gh` and `gh.exe` are `gh`. */
function programName(word: string): string {
    return (word.split(/[\\/]/).at(-1) ?? word).replace(/\.exe$/i, "");
}

/** The program a segment runs, and the words after it. Assignments, shell keywords and wrappers come first. */
export function commandOf(words: readonly string[]): { program: string; args: string[]; text?: string } | undefined {
    let wrapper: string | undefined;
    for (let i = 0; i < words.length; i++) {
        const word = words[i] as string;
        if (ASSIGNMENT.test(word) || KEYWORDS.has(word)) continue;
        const name = programName(word);
        if (WRAPPERS.has(name)) {
            wrapper = name;
            continue;
        }
        if (wrapper !== undefined) {
            // `env -S` takes a whole command as one word.
            if (wrapper === "env" && (word === "-S" || word === "--split-string")) {
                return { program: "env", args: [], text: words.slice(i + 1).join(" ") };
            }
            if (word.startsWith("-")) {
                if (WRAPPERS.get(wrapper)?.has(word) === true) i++;
                continue;
            }
            if (NUMBER.test(word)) continue;
        }
        return { program: name, args: words.slice(i + 1) };
    }
    return undefined;
}

/** The text a shell is given with `-c`, also inside a group of flags such as `-lc`. */
export function shellText(args: readonly string[]): string | undefined {
    let takesText = false;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i] as string;
        if (arg === "-o" || arg === "-O" || arg === "+o" || arg === "+O") i++;
        else if (/^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) takesText = true;
        else if (!arg.startsWith("-") && !arg.startsWith("+")) return takesText ? arg : undefined;
    }
    return undefined;
}

/** The first `count` subcommand words: flags are skipped, and `-R`/`--repo` (and any of `valueFlags`) with the value
 *  that follows. */
export function subcommands(args: readonly string[], count: number, valueFlags: readonly string[] = []): string[] {
    const out: string[] = [];
    for (let i = 0; i < args.length && out.length < count; i++) {
        const arg = args[i] as string;
        if (arg === "-R" || arg === "--repo" || valueFlags.includes(arg)) i++;
        else if (!arg.startsWith("-")) out.push(arg);
    }
    return out;
}

/** Whether a program is a shell, whose `-c` text is a command of its own. */
export function isShell(program: string): boolean {
    return SHELLS.has(program);
}

/** A command with its line continuations joined: a backslash before a line break joins the lines; a doubled backslash
 *  is a backslash, and the break stays. */
export function joinedLines(command: string): string {
    return command.replace(/(\\\\)|\\\r?\n/g, (_match, pair: string | undefined) => pair ?? "");
}

function collect(command: string, rules: readonly ShippedRule[], depth: number, hits: ShippedHit[]): void {
    for (const segment of joinedLines(command).split(SEPARATORS)) {
        const run = commandOf(wordsOf(segment));
        if (run === undefined) continue;
        const nested = run.text ?? (SHELLS.has(run.program) ? shellText(run.args) : undefined);
        if (nested !== undefined) {
            if (depth < MAX_DEPTH) collect(nested, rules, depth + 1, hits);
            continue;
        }
        for (const rule of rules) {
            if (rule.program !== run.program) continue;
            const length = Math.max(0, ...rule.sequences.map((sequence) => sequence.length));
            const words = subcommands(run.args, length, rule.valueFlags);
            const found = rule.sequences.find((sequence) => sequence.every((word, at) => words[at] === word));
            if (found !== undefined) hits.push({ rule, matched: [rule.program, ...found].join(" ") });
        }
    }
}

/** The shipped rule a command runs into, or undefined. With several, a refusal comes before a question. */
export function matchShipped(command: string, rules: readonly ShippedRule[] = SHIPPED_RULES): ShippedHit | undefined {
    const hits: ShippedHit[] = [];
    collect(command, rules, 0, hits);
    return hits.find((hit) => hit.rule.decision === "deny") ?? hits[0];
}
