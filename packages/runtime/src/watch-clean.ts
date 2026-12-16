// What a poll says, made safe to keep and to show: redacted, masked where the environment masks, and cut. It is kept on disk
// and shown to the person and the agent, so every text goes through here: a summary, details, links, a title, an error and
// the string facts. A text that cannot be cleaned is withheld, never passed on.
import type { Facts, WatchResult, WatchUpdate } from "@clawdbuilder/jig-protocol";
import { cleanedFacts } from "./call-record.ts";
import type { RuntimeState } from "./state.ts";
import { oneLine } from "./text.ts";
import { cutFramed } from "./untrusted.ts";

export const MAX_SUMMARY_CHARS = 500;
export const MAX_DETAILS_CHARS = 16 * 1024;
const MAX_ERROR_CHARS = 2000;
const MAX_TITLE_CHARS = 200;
const MAX_LINKS = 5;
const MAX_LINK_CHARS = 512;

/** Characters a terminal or a reader may act on, but for a tab and a line feed. */
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export interface Cleaner {
    /** One line. */
    line(text: string, max?: number): string;
    /** The message of a failure. */
    error(text: string): string;
    title(text: string): string;
    update(update: Record<string, unknown>): WatchUpdate;
    result(result: Record<string, unknown>, outcome: WatchResult["outcome"]): WatchResult;
}

/** The cleaner for what was read in `environment`. Until that is known, everything is masked. */
export function cleanerFor(state: RuntimeState, environment: string | undefined): Cleaner {
    const masked = (): boolean => environment === undefined || state.config().environments.masks(environment);

    /** Throws when the text cannot be redacted or masked. */
    const clean = (text: string): string => {
        const redacted = state.redactor.text(text.replace(/\r\n?/g, "\n").replace(UNSEEN, "\ufffd"));
        return masked() ? state.masker.text(redacted) : redacted;
    };
    const or = (what: string, work: () => string): string => {
        try {
            return work();
        } catch {
            return `the ${what} could not be cleaned, so it is not shown`;
        }
    };

    /** The links a person may open: https, with no login in them, and nothing in them that had to be hidden. */
    const links = (raw: unknown): string[] => {
        if (!Array.isArray(raw)) return [];
        const usable = raw.filter((link: unknown): link is string => {
            if (typeof link !== "string" || link.length > MAX_LINK_CHARS || !URL.canParse(link)) return false;
            const url = new URL(link);
            return url.protocol === "https:" && url.username === "" && url.password === "" && clean(link) === link;
        });
        return usable.slice(0, MAX_LINKS);
    };

    const facts = (raw: unknown): Facts | undefined => {
        if (typeof raw !== "object" || raw === null) return undefined;
        const kept = cleanedFacts(state, raw as Record<string, unknown>);
        if (kept === undefined || !masked()) return kept;
        const entries = Object.entries(kept).map(([name, value]) => [
            name,
            typeof value === "string" ? state.masker.text(value) : value,
        ]);
        return Object.fromEntries(entries) as Facts;
    };

    const news = (raw: Record<string, unknown>): WatchUpdate => {
        const summary = oneLine(clean(String(raw.summary)), MAX_SUMMARY_CHARS);
        const details =
            typeof raw.details === "string" && raw.details !== ""
                ? cutFramed(clean(raw.details), MAX_DETAILS_CHARS)
                : undefined;
        const open = links(raw.links);
        return {
            summary,
            ...(details === undefined ? {} : { details }),
            ...(open.length === 0 ? {} : { links: open }),
        };
    };

    return {
        line: (text, max = MAX_TITLE_CHARS) => or("text", () => oneLine(clean(text), max)),
        error: (text) => or("reason", () => cutFramed(clean(text), MAX_ERROR_CHARS)),
        title: (text) => or("title", () => oneLine(clean(text), MAX_TITLE_CHARS)),
        update(update) {
            try {
                return news(update);
            } catch {
                return { summary: "the update could not be cleaned, so it is not shown" };
            }
        },
        result(result, outcome) {
            try {
                const kept = facts(result.facts);
                return { outcome, ...news(result), ...(kept === undefined ? {} : { facts: kept }) };
            } catch {
                return { outcome, summary: "the result could not be cleaned, so it is not shown" };
            }
        },
    };
}
