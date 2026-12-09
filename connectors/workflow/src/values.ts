// Small pure helpers the workflow files share: hashes and digests, and putting names and counts into messages.
import { createHash } from "node:crypto";

/** The SHA-256 of a text, in hex. */
export function sha256(text: string): string {
    return createHash("sha256").update(text).digest("hex");
}

/** A digest of what a person was shown, from its parts: equal digests mean the same thing was asked about. */
export function digest(...parts: readonly unknown[]): string {
    return sha256(JSON.stringify(parts));
}

/** The short form of a commit, for messages. */
export function short(commit: string | undefined): string {
    return commit === undefined ? "no commit" : commit.slice(0, 7);
}

/** How long before `now` a time was, for a message: `just now`, `5 min ago`, `3 h ago`, `2 d ago`. */
export function ago(at: string, now: Date): string {
    const seconds = Math.round((now.getTime() - Date.parse(at)) / 1000);
    if (Number.isNaN(seconds) || seconds < 45) return "just now";
    if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
    if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
    return `${Math.round(seconds / 86_400)} d ago`;
}

/** `1 scenario`, `2 scenarios`. */
export function count(n: number, one: string, many = `${one}s`): string {
    return `${n} ${n === 1 ? one : many}`;
}

/** A value from a file or a call, safe in a message: as JSON writes it (text in quotes), control characters made visible,
 *  and cut. */
export function quoted(value: unknown, max = 60): string {
    const text = typeof value === "string" ? value : String(JSON.stringify(value));
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, "?");
    const cut = clean.length > max ? `${clean.slice(0, max)}...` : clean;
    return typeof value === "string" ? JSON.stringify(cut) : cut;
}

/** The first line of some output that says something, cut to 200 characters. */
export function firstLine(text: string): string {
    const line = text.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
    return line.trim().slice(0, 200);
}

/** Lines indented under a heading line. */
export function indented(lines: readonly string[], by = "  "): string[] {
    return lines.map((line) => `${by}${line}`);
}
