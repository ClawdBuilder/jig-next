// A stage's `onStart`: ordinary Jig tool calls the workflow makes when a ticket enters the stage. A file only names them.
// Each is judged, asked about, run and recorded like an agent's call (the runtime's `calls.run`), and the person's rules say
// which may run unasked. Strings in an input may hold `{ticket}` and `{values.NAME}`; both are checked when the file is
// read, and `{{` and `}}` write a brace.
import { isObject } from "@clawdbuilder/jig-runtime";
import { quoted } from "./values.ts";

export interface OnStartCall {
    tool: string;
    action: string;
    /** Plain JSON. Its strings may hold placeholders. The `action` is not in it: the entry's own is used. */
    input: Record<string, unknown>;
}

/** What a placeholder is filled from: the ticket's key and the person's own `workflow.values`. */
export interface Fillings {
    ticket: string;
    values: Readonly<Record<string, string>>;
}

export const MAX_ON_START = 10;
const FIELDS = ["tool", "action", "input"];
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}$/;
/** The name of one of the person's values. */
export const VALUE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const MAX_DEPTH = 8;
const MAX_NODES = 200;
const MAX_STRING = 2000;

type Piece = string | { ticket: true } | { value: string };

/** A text cut into what is written and what is filled in, or the reason it cannot be: a brace that is not a placeholder. */
function piecesOf(text: string): Piece[] | { problem: string } {
    const pieces: Piece[] = [];
    let last = 0;
    for (const found of text.matchAll(/\{\{|\}\}|\{([^{}]*)\}|[{}]/g)) {
        const [token, inner] = found;
        pieces.push(text.slice(last, found.index));
        last = found.index + token.length;
        if (token === "{{" || token === "}}") pieces.push(token.slice(1));
        else if (inner === "ticket") pieces.push({ ticket: true });
        else if (inner?.startsWith("values.") === true && VALUE_NAME.test(inner.slice("values.".length))) {
            pieces.push({ value: inner.slice("values.".length) });
        } else {
            return {
                problem: `${quoted(token)} is not a placeholder: use {ticket} or {values.NAME}, and {{ or }} to write a brace`,
            };
        }
    }
    pieces.push(text.slice(last));
    return pieces;
}

/** Walks an input, giving each string to `visit`; the input is plain JSON of a sensible size. */
function strings(value: unknown, at: string, errors: string[], visit: (text: string, at: string) => void): void {
    let nodes = 0;
    let tooBig = false;
    const walk = (node: unknown, here: string, depth: number): void => {
        if (depth > MAX_DEPTH || ++nodes > MAX_NODES) {
            tooBig = true;
            return;
        }
        if (typeof node === "string") {
            if (node.length > MAX_STRING) errors.push(`${here}: text over ${MAX_STRING} characters`);
            else visit(node, here);
        } else if (Array.isArray(node)) {
            for (const [index, item] of node.entries()) walk(item, `${here}[${index}]`, depth + 1);
        } else if (isObject(node)) {
            for (const [key, item] of Object.entries(node)) {
                if (key === "__proto__") errors.push(`${here}.${key}: is not allowed as a name`);
                else walk(item, `${here}.${key}`, depth + 1);
            }
        }
    };
    walk(value, at, 0);
    if (tooBig) errors.push(`${at}: is too large or nested too deeply`);
}

function parseCall(entry: unknown, at: string, errors: string[]): OnStartCall | undefined {
    if (!isObject(entry)) {
        errors.push(`${at}: must be an object with tool, action and input`);
        return undefined;
    }
    const before = errors.length;
    for (const key of Object.keys(entry)) if (!FIELDS.includes(key)) errors.push(`${at}.${key}: unknown field`);
    const { tool, action, input } = entry;
    if (typeof tool !== "string" || !NAME.test(tool))
        errors.push(`${at}.tool: must be the name of a Jig tool, such as "jira"`);
    else if (tool === "workflow") errors.push(`${at}.tool: a workflow does not call the workflow tool`);
    if (typeof action !== "string" || !NAME.test(action)) {
        errors.push(`${at}.action: must be the name of one of the tool's actions, such as "transition"`);
    }
    if (input !== undefined && !isObject(input)) errors.push(`${at}.input: must be an object`);
    if (isObject(input) && Object.hasOwn(input, "action")) {
        errors.push(`${at}.input.action: name the action in "action", not in the input`);
    }
    if (isObject(input)) {
        strings(input, `${at}.input`, errors, (text, here) => {
            const pieces = piecesOf(text);
            if ("problem" in pieces) errors.push(`${here}: ${pieces.problem}`);
        });
    }
    if (errors.length > before) return undefined;
    return { tool: tool as string, action: action as string, input: isObject(input) ? { ...input } : {} };
}

/** The calls of a stage's `onStart`, checked: at most ten, each a tool, an action and an input. */
export function parseOnStart(raw: unknown, at: string, errors: string[]): OnStartCall[] {
    if (!Array.isArray(raw) || raw.length > MAX_ON_START) {
        errors.push(`${at}: must be a list of at most ${MAX_ON_START} calls`);
        return [];
    }
    return raw.flatMap((entry, index) => parseCall(entry, `${at}[${index}]`, errors) ?? []);
}

/** The input with every placeholder filled, or why this call cannot be made now: a value the person has not set. */
export function fillInput(
    input: Record<string, unknown>,
    fill: Fillings,
): { input: Record<string, unknown> } | { skip: string } {
    let skip: string | undefined;
    const text = (source: string): string => {
        const pieces = piecesOf(source);
        if ("problem" in pieces) return source;
        return pieces
            .map((piece) => {
                if (typeof piece === "string") return piece;
                if ("ticket" in piece) return fill.ticket;
                const value = Object.hasOwn(fill.values, piece.value) ? fill.values[piece.value] : undefined;
                if (value === undefined)
                    skip ??= `there is no value ${quoted(piece.value)}: add it to workflow.values in jig.json`;
                return value ?? "";
            })
            .join("");
    };
    const walk = (node: unknown): unknown => {
        if (typeof node === "string") return text(node);
        if (Array.isArray(node)) return node.map(walk);
        if (isObject(node)) return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, walk(item)]));
        return node;
    };
    const filled = walk(input) as Record<string, unknown>;
    return skip === undefined ? { input: filled } : { skip };
}
