// Job logs from any CI system: cleaned, cut down to what a person would look at, scrubbed of anything that looks like a
// credential, and framed as outside text. A CI system already masks the secrets a project registered; the scrub here is a
// second net for the tokens a failing step printed by accident, and it runs before the frame is made.
import { frame, LOG_BUDGET } from "../framing.ts";
import { clean } from "../values.ts";

/** The first `maxLines` lines. `cut` counts the lines left out, so the caller can say how to see the rest. */
function firstLines(text: string, maxLines: number): { text: string; cut: number } {
    const all = text.replace(/\n$/, "").split("\n");
    return { text: all.slice(0, maxLines).join("\n"), cut: Math.max(0, all.length - maxLines) };
}

/** The last `maxLines` lines. `cut` counts the lines left out before them. */
function lastLines(text: string, maxLines: number): { text: string; cut: number } {
    const all = text.replace(/\n$/, "").split("\n");
    return { text: all.slice(-maxLines).join("\n"), cut: Math.max(0, all.length - maxLines) };
}

const STAMP = /^(?:﻿)?\d{4}-\d{2}-\d{2}T[\d:.]+Z ?/;
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/**
 * One log line per line: no carriage returns, no colour codes, no time stamp in front. Terminal sequences and other
 * control characters go too: a hostile log line must not be able to act on the terminal that shows it.
 */
export function cleanLog(raw: string): string {
    return clean(raw)
        .replace(/\r/g, "")
        .replace(ANSI, "")
        .split("\n")
        .map((line) => line.replace(STAMP, ""))
        .join("\n");
}

const SECRETS: Array<[RegExp, string]> = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[redacted private key]"],
    [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, "[redacted]"],
    [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted]"],
    [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted]"],
    [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, "[redacted]"],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted token]"],
    [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, "$1 [redacted]"],
    [
        /\b([A-Za-z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY)[A-Za-z0-9_]*)(\s*[=:]\s*)(?!\*\*\*)[^\s'"]{6,}/gi,
        "$1$2[redacted]",
    ],
];

/** Replaces what looks like a credential. A second net: jig-core also removes every secret value it knows. */
export function redactLog(text: string): string {
    return SECRETS.reduce((current, [pattern, replacement]) => current.replace(pattern, replacement), text);
}

const ERROR_LINE = /##\[error\]|^Error:|\bFAILED\b|\bfatal:|Traceback \(most recent call last\)/;

/**
 * The part of a failed log worth reading first: the lines leading up to the first error and the error itself, or the
 * of the log when nothing says "error". Cut to `maxLines` lines and `maxChars` characters.
 */
export function failureExcerpt(log: string, maxLines = 20, maxChars = 2000): string {
    const lines = cleanLog(log).replace(/\n$/, "").split("\n");
    const at = lines.findIndex((line) => ERROR_LINE.test(line));
    const picked = at < 0 ? lines.slice(-maxLines) : lines.slice(Math.max(0, at - (maxLines - 3)), at + 3);
    const text = redactLog(picked.join("\n"));
    return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
}

/** The most lines a log excerpt has, whatever a call asks for. */
export const LOG_LINES = 400;

/** Whose text a log is, in the line above its frame. */
const LOG_WHOSE = "the output of the CI job, read from the CI server";

/** What a call read of a log: its lines as text, a note for the head of the result, and which end of the log they are. */
export interface Picked {
    text: string;
    note: string;
    /** The end of the log the text comes from, which a frame that has to cut keeps. */
    keep: "head" | "tail";
}

/**
 * The end of a log, or the lines that contain a search text, cut to `LOG_LINES` lines. The search is a literal substring
 * and its case does not matter: it is never a pattern, because a pattern from outside run over a log of megabytes can
 * freeze the process that runs every tool.
 */
export function selectLog(log: string, options: { tail?: number; grep?: string }): Picked {
    const cleaned = redactLog(cleanLog(log));
    if (options.grep !== undefined) {
        const needle = options.grep.toLowerCase();
        const matches = cleaned
            .split("\n")
            .flatMap((line, index) => (line.toLowerCase().includes(needle) ? [`${index + 1}: ${line}`] : []));
        if (matches.length === 0) return { text: "", note: `no line contains ${options.grep}`, keep: "head" };
        const shown = firstLines(matches.join("\n"), LOG_LINES);
        return {
            text: shown.text,
            note: `${matches.length} matching lines${shown.cut > 0 ? `, the first ${LOG_LINES} shown` : ""}`,
            keep: "head",
        };
    }
    const want = Math.max(1, Math.min(LOG_LINES, Math.trunc(options.tail ?? 80)));
    const shown = lastLines(cleaned, want);
    return {
        text: shown.text,
        note: shown.cut > 0 ? `the last ${want} lines; ${shown.cut} earlier lines left out` : "the whole log",
        keep: "tail",
    };
}

/** The result of a log read: the head line, and the lines under it between markers that the log cannot forge. */
export function logResult(head: string, picked: Picked, tag: string): string {
    if (picked.text === "") return head;
    return `${head}\n${frame(picked.text, "ci log", LOG_WHOSE, LOG_BUDGET, { keep: picked.keep, tag })}`;
}

/** The part of a failed log a watch carries, framed: `failureExcerpt`, whose tail is kept when it has to be cut. */
export function framedExcerpt(log: string, tag: string): string | undefined {
    const excerpt = failureExcerpt(log);
    if (excerpt.trim() === "") return undefined;
    return frame(excerpt, "ci log excerpt", LOG_WHOSE, LOG_BUDGET, { keep: "tail", tag });
}

/** The last `lines` lines of a log, scrubbed and framed, or undefined when the log has nothing in it. */
export function framedTail(log: string, tag: string, lines: number): string | undefined {
    const picked = selectLog(log, { tail: lines });
    if (picked.text.trim() === "") return undefined;
    return frame(picked.text, "ci log", LOG_WHOSE, LOG_BUDGET, { keep: "tail", tag });
}
