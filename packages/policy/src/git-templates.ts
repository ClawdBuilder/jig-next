// Rule templates for branch names, commit messages and pull request titles: a few words a person can read, that Jig
// compiles to a regular expression itself. Pure, so the hook, the gateway, the CLI and the connector read a rule the same
// way, and the workbench can show it in words.
//
// A branch format is text with these parts:
//   {ticket}   a ticket: a key from `git.ticketKeys`, a dash and digits (ABC-123); any capital-letter key when none are set
//   {number}   digits
//   {word}     letters and digits
//   {words}    letters, digits and dashes
//   [ ... ]    an optional part
//   [ ... ]... an optional part that may repeat
// Everything else is the text itself, so `feature/{ticket}[-{word}]` is feature/ABC-123 and feature/ABC-123-login.

export const PLACEHOLDERS = ["ticket", "number", "word", "words"] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

/** The longest format and the most formats a rule may have: a rule is a few words, not a program. */
export const MAX_FORMAT_LENGTH = 200;
export const MAX_FORMATS = 10;
const MAX_TICKET_KEYS = 50;

/** A ticket key as trackers write one: capital letters and digits, starting with a letter. */
const TICKET_KEY = /^[A-Z][A-Z0-9_]{0,19}$/;
/** What a name may be made of between the placeholders: what git allows and what reads as a name. */
const LITERAL = /^[A-Za-z0-9._/+#=@,-]$/;
/** What may start a repeating part: a separator that no placeholder inside it can match, so it cannot match two ways. */
const SEPARATOR = /^[-_./]$/;

const SLOT_PATTERNS: Readonly<Record<Exclude<Placeholder, "ticket">, string>> = {
    number: "\\d+",
    word: "[A-Za-z0-9]+",
    words: "[A-Za-z0-9-]+",
};

interface Text {
    kind: "text";
    text: string;
}
interface Slot {
    kind: "slot";
    name: Placeholder;
}
type Piece = Text | Slot;
export interface Optional {
    kind: "optional";
    pieces: Piece[];
    repeat: boolean;
}
export type Node = Piece | Optional;

/** The answer of a parse: the parts of a format, or why it is not one. */
export type Parsed = { nodes: Node[] } | { error: string };

/** Text added to the last text piece of a list, or as a new one. */
function addText(into: Node[], char: string): void {
    const last = into.at(-1);
    if (last?.kind === "text") last.text += char;
    else into.push({ kind: "text", text: char });
}

function shown(char: string): string {
    return char === " " ? "a space" : `"${char}"`;
}

/** The first thing wrong with a repeating part, or undefined. */
function repeatProblem(pieces: readonly Piece[]): string | undefined {
    const first = pieces[0];
    const fine =
        first?.kind === "text" &&
        SEPARATOR.test(first.text.charAt(0)) &&
        pieces.every((piece) => piece.kind === "text" || piece.name === "number" || piece.name === "word");
    return fine
        ? undefined
        : "a part that may repeat (the ... after ]) starts with - _ . or / and holds only {number} and {word}";
}

/** The placeholder that starts at `i` (a `{`): the slot and where it ends, or why it is not one. */
function readSlot(format: string, i: number): { slot: Slot; end: number } | { error: string } {
    const end = format.indexOf("}", i);
    if (end < 0) return { error: "has a { with no }" };
    const name = format.slice(i + 1, end);
    if (!(PLACEHOLDERS as readonly string[]).includes(name)) {
        return {
            error: `has {${name.slice(0, 20)}}, which is not a placeholder; they are {ticket}, {number}, {word} and {words}`,
        };
    }
    return { slot: { kind: "slot", name: name as Placeholder }, end };
}

/** One character of plain text, added to `into`, or why a name cannot hold it. */
function readPlain(char: string, into: Node[]): string | undefined {
    if (LITERAL.test(char)) {
        addText(into, char);
        return undefined;
    }
    if (/\s/.test(char)) return "has a space: a branch name has none";
    return `has ${shown(char)}, which a branch name does not use here`;
}

/** The optional part that a `]` at `i` closes, and how many characters follow it (the `...` of a repeat), or why it is not one. */
function closeOptional(
    format: string,
    i: number,
    open: Piece[] | undefined,
): { node: Optional; skip: number } | { error: string } {
    if (open === undefined) return { error: "has a ] with no [" };
    if (open.length === 0) return { error: "has an empty [ ]" };
    const repeat = format.startsWith("...", i + 1);
    const problem = repeat ? repeatProblem(open) : undefined;
    if (problem !== undefined) return { error: problem };
    return { node: { kind: "optional", pieces: open, repeat }, skip: repeat ? 3 : 0 };
}

/** Reads a format. The error says what is wrong in words that start with a verb, to follow the format's own quote. */
export function parseFormat(format: string): Parsed {
    if (format.trim() === "") return { error: "is empty" };
    if (format.length > MAX_FORMAT_LENGTH) return { error: `is longer than ${MAX_FORMAT_LENGTH} characters` };
    const nodes: Node[] = [];
    let open: Piece[] | undefined;
    for (let i = 0; i < format.length; i++) {
        const char = format.charAt(i);
        const into: Node[] = open ?? nodes;
        if (char === "{") {
            const read = readSlot(format, i);
            if ("error" in read) return read;
            into.push(read.slot);
            i = read.end;
        } else if (char === "}") return { error: "has a } with no {" };
        else if (char === "[") {
            if (open !== undefined) return { error: "has a [ inside a [ ]: an optional part cannot hold another" };
            open = [];
        } else if (char === "]") {
            const closed = closeOptional(format, i, open);
            if ("error" in closed) return closed;
            nodes.push(closed.node);
            open = undefined;
            i += closed.skip;
        } else if (format.startsWith("...", i)) {
            return { error: "has ... that does not follow a ]: write the part that may repeat in [ ] first" };
        } else {
            const problem = readPlain(char, into);
            if (problem !== undefined) return { error: problem };
        }
    }
    if (open !== undefined) return { error: "has a [ with no ]" };
    if (nodes.every((node) => node.kind === "optional"))
        return { error: "has no fixed part: add some text or a placeholder outside [ ]" };
    return { nodes };
}

/** Whether a format has a ticket in it. */
export const usesTicket = (nodes: readonly Node[]): boolean =>
    nodes.some((node) =>
        (node.kind === "optional" ? node.pieces : [node]).some(
            (piece) => piece.kind === "slot" && piece.name === "ticket",
        ),
    );

// Ticket keys ------------------------------------------------------------------------------------------------------------

/** The keys of `git.ticketKeys`, or why they are not. Unset is an empty list: any capital-letter key is a ticket. */
export function readTicketKeys(raw: unknown, at = "git.ticketKeys"): { keys: string[] } | { error: string } {
    if (raw === undefined) return { keys: [] };
    const example = '["ABC", "XYZ"]';
    if (!Array.isArray(raw) || raw.length === 0 || raw.some((key) => typeof key !== "string")) {
        return { error: `${at} must be a list of ticket keys such as ${example}` };
    }
    if (raw.length > MAX_TICKET_KEYS) return { error: `${at} lists more than ${MAX_TICKET_KEYS} keys` };
    const keys = raw as string[];
    const bad = keys.find((key) => !TICKET_KEY.test(key));
    if (bad !== undefined) {
        return {
            error: `${at}: "${bad.slice(0, 30)}" is not a ticket key: capital letters and digits, starting with a letter, such as ABC`,
        };
    }
    const twice = keys.find((key, index) => keys.indexOf(key) !== index);
    return twice === undefined ? { keys } : { error: `${at}: ${twice} is listed twice` };
}

/** The regular expression for one ticket: `(?:ABC|XYZ)-\d+`. */
export function ticketPattern(keys: readonly string[]): string {
    if (keys.length === 0) return "[A-Z][A-Z0-9_]*-\\d+";
    return `${keys.length === 1 ? keys[0] : `(?:${keys.join("|")})`}-\\d+`;
}

/** "A ticket is ABC-123 or XYZ-123." */
export function ticketSentence(keys: readonly string[]): string {
    if (keys.length === 0) return "A ticket is a project key in capital letters, a dash and a number, such as ABC-123.";
    const listed = keys.slice(0, 3).map((key) => `${key}-123`);
    const more = keys.length - listed.length;
    const words = listed.length === 1 ? listed[0] : `${listed.slice(0, -1).join(", ")} or ${listed.at(-1)}`;
    if (more <= 0) return `A ticket is ${words}.`;
    return `A ticket is ${listed.join(", ")} (and ${more} more ${more === 1 ? "key" : "keys"}).`;
}

// Compiling --------------------------------------------------------------------------------------------------------------

/** Text as a regular expression matches it literally. */
export function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Every letter as a pair, so `Co-authored-by` matches in any case without making the rest of a pattern case-blind. */
export function anyCase(text: string): string {
    return Array.from(text, (char) => {
        const lower = char.toLowerCase();
        const upper = char.toUpperCase();
        return lower === upper ? escapeRegExp(char) : `[${upper}${lower}]`;
    }).join("");
}

function pieceSource(piece: Piece, keys: readonly string[]): string {
    if (piece.kind === "text") return escapeRegExp(piece.text);
    return piece.name === "ticket" ? ticketPattern(keys) : SLOT_PATTERNS[piece.name];
}

function nodeSource(node: Node, keys: readonly string[]): string {
    if (node.kind !== "optional") return pieceSource(node, keys);
    return `(?:${node.pieces.map((piece) => pieceSource(piece, keys)).join("")})${node.repeat ? "*" : "?"}`;
}

/** The regular expression's source for a list of formats: the name is one of them, whole. */
export function formatsSource(formats: readonly (readonly Node[])[], keys: readonly string[]): string {
    const each = formats.map((nodes) => nodes.map((node) => nodeSource(node, keys)).join(""));
    return `^${each.length === 1 ? each[0] : `(?:${each.join("|")})`}$`;
}

// Words ------------------------------------------------------------------------------------------------------------------

const show = (piece: Piece): string => (piece.kind === "text" ? piece.text : `<${piece.name}>`);

/** One format in words: "feature/<ticket>, optionally followed by -<word>". */
export function describeFormat(nodes: readonly Node[]): string {
    let out = "";
    let chunk = "";
    const flush = (): void => {
        if (chunk === "") return;
        out += out === "" ? chunk : `, then ${chunk}`;
        chunk = "";
    };
    for (const node of nodes) {
        if (node.kind !== "optional") {
            chunk += show(node);
            continue;
        }
        flush();
        const inner = node.pieces.map(show).join("");
        if (node.repeat) out += out === "" ? `any number of ${inner}` : ` followed by any number of ${inner}`;
        else out += out === "" ? `optionally ${inner}` : `, optionally followed by ${inner}`;
    }
    flush();
    return out;
}

/** "a, or b" and "a, b, or c": the formats of a rule in one list. */
export function orList(items: readonly string[]): string {
    if (items.length <= 1) return items[0] ?? "";
    return `${items.slice(0, -1).join(", ")}, or ${items.at(-1)}`;
}

/** "a or b" and "a, b or c": a plain list of short things. */
export function plainOr(items: readonly string[]): string {
    if (items.length <= 1) return items[0] ?? "";
    return `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

// Examples ---------------------------------------------------------------------------------------------------------------

const TICKET_NUMBERS = ["123", "45", "678", "9"];
const NUMBERS = ["2", "14", "7"];
const WORDS = ["login", "fix", "api"];
const MANY_WORDS = ["login-page", "fix-api", "retry-upload"];

/** A ticket of the `seed`-th example: the keys in turn, with different numbers. */
export function sampleTicket(keys: readonly string[], seed: number): string {
    const key = keys.length === 0 ? ["ABC", "XYZ"][seed % 2] : keys[seed % keys.length];
    return `${key}-${TICKET_NUMBERS[seed % TICKET_NUMBERS.length]}`;
}

function sample(piece: Piece, keys: readonly string[], seed: number): string {
    if (piece.kind === "text") return piece.text;
    switch (piece.name) {
        case "ticket":
            return sampleTicket(keys, seed);
        case "number":
            return NUMBERS[seed % NUMBERS.length] as string;
        case "word":
            return WORDS[seed % WORDS.length] as string;
        default:
            return MANY_WORDS[seed % MANY_WORDS.length] as string;
    }
}

/** A name made from a format, with its optional parts left out or put in (a repeating one twice). */
export function sampleName(nodes: readonly Node[], keys: readonly string[], seed: number, optional: boolean): string {
    let out = "";
    for (const node of nodes) {
        if (node.kind !== "optional") out += sample(node, keys, seed);
        else if (optional) {
            for (let round = 0; round < (node.repeat ? 2 : 1); round++) {
                out += node.pieces.map((piece) => sample(piece, keys, seed + round)).join("");
            }
        }
    }
    return out;
}
