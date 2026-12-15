// Formatting and path filtering for `pr files` and `pr diff`, shared by GitHub and GitLab so both forges give the
// model the same plain-text shape. Whole-PR diffs stay under the runtime's 50 000-character spill threshold so the
// model sees complete files plus the list of omitted paths; a `path`-filtered diff passes through up to a high safety
// cap so the runtime's spill file can hold a very large single-file diff without losing lines.
import type { Reply } from "./call.ts";
import { plural } from "./text.ts";

export type ChangeStatus = "added" | "removed" | "modified" | "renamed" | "copied" | "changed";

export interface ChangedFile {
    path: string;
    previousPath?: string;
    status: ChangeStatus;
    additions?: number;
    deletions?: number;
    /** Unified diff hunks (or full diff block), undefined when omitted by the forge. */
    patch?: string;
    /** Why `patch` is missing, such as binary or too large. */
    omittedReason?: string;
}

export interface DiffTargetLabel {
    /** `"PR #137"` or `"MR !137"`. */
    heading: string;
    number: number;
    repoName: string;
    forge: "GitHub" | "GitLab";
}

/** Max characters for an unfiltered diff: below the runtime's 50 000-char spill cut so complete files stay inline. */
export const MAX_WHOLE_DIFF_CHARS = 45_000;
/** Safety ceiling for a `path`-filtered diff so a multi-MB generated lockfile does not exhaust memory. */
export const MAX_FILTERED_DIFF_CHARS = 500_000;
/** How many changed files to suggest when a `path` filter matches nothing. */
const NO_MATCH_PREVIEW = 20;

const STATUS_CODE: Readonly<Record<ChangeStatus, string>> = {
    added: "A",
    removed: "D",
    modified: "M",
    renamed: "R",
    copied: "C",
    changed: "M",
};

/** Exact match on new or previous path, or a directory prefix (`src/auth` matches `src/auth/login.ts`). */
export function filterByPath(files: readonly ChangedFile[], filterPath: string): ChangedFile[] {
    const prefix = `${filterPath}/`;
    const matches = (candidate: string | undefined): boolean =>
        candidate !== undefined && (candidate === filterPath || candidate.startsWith(prefix));
    return files.filter((file) => matches(file.path) || matches(file.previousPath));
}

function statsOf(file: ChangedFile): string {
    if (file.additions === undefined && file.deletions === undefined) return "";
    return ` (+${file.additions ?? 0} -${file.deletions ?? 0})`;
}

function fileLine(file: ChangedFile): string {
    const code = STATUS_CODE[file.status];
    const name =
        file.previousPath !== undefined && file.previousPath !== file.path
            ? `${file.previousPath} -> ${file.path}`
            : file.path;
    const note = file.patch === undefined && file.omittedReason !== undefined ? ` [${file.omittedReason}]` : "";
    return `${code}  ${name}${statsOf(file)}${note}`;
}

/** Lists every changed file with status and +/- totals. */
export function formatFiles(
    target: DiffTargetLabel,
    files: readonly ChangedFile[],
    more: boolean,
    maxFiles: number,
): Reply {
    if (files.length === 0) {
        return {
            text: `${target.heading} in ${target.repoName}: no changed files.`,
            facts: { pr: target.number, files: 0 },
            data: { number: target.number, files: [] },
        };
    }
    const knownStats = files.some((file) => file.additions !== undefined || file.deletions !== undefined);
    const additions = files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
    const deletions = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0);
    const totals = knownStats ? ` (+${additions} -${deletions})` : "";
    const moreLine = more
        ? `(${target.forge} holds more than ${maxFiles} changed files; only the first ${maxFiles} are read)`
        : "";
    return {
        text: [
            `${target.heading} in ${target.repoName}: ${plural(files.length, "changed file")}${totals}`,
            ...files.map(fileLine),
            moreLine,
        ]
            .filter(Boolean)
            .join("\n"),
        facts: { pr: target.number, files: files.length },
        data: { number: target.number, files: files.map((file) => file.path) },
    };
}

function fileDiffBlock(file: ChangedFile, forge: "GitHub" | "GitLab"): string {
    const oldPath = file.previousPath ?? file.path;
    const header = [`diff --git a/${oldPath} b/${file.path}`];
    if (file.status === "renamed" && file.previousPath !== undefined && file.previousPath !== file.path) {
        header.push(`rename from ${file.previousPath}`, `rename to ${file.path}`);
    }
    if (file.patch === undefined || file.patch === "") {
        const reason = file.omittedReason ?? "binary file or patch too large";
        const note =
            reason === "renamed without content changes" || reason === "no content changes"
                ? `(${reason})`
                : `(diff omitted by ${forge}: ${reason})`;
        header.push(note);
        return header.join("\n");
    }
    const patch = file.patch.trimEnd();
    if (patch.startsWith("diff --git ") || patch.startsWith("--- ")) return patch;
    const from = file.status === "added" ? "/dev/null" : `a/${oldPath}`;
    const to = file.status === "removed" ? "/dev/null" : `b/${file.path}`;
    return [...header, `--- ${from}`, `+++ ${to}`, patch].join("\n");
}

function noMatchReply(target: DiffTargetLabel, files: readonly ChangedFile[], filterPath: string): Reply {
    const sample = files.slice(0, NO_MATCH_PREVIEW).map((file) => `  ${file.path}`);
    const rest = files.length > NO_MATCH_PREVIEW ? `  ... and ${files.length - NO_MATCH_PREVIEW} more` : "";
    return {
        text: [
            `${target.heading} in ${target.repoName}: no changed file matches "${filterPath}".`,
            files.length === 0 ? "The pull request has no changed files." : `Changed files (${files.length}):`,
            ...sample,
            rest,
        ]
            .filter(Boolean)
            .join("\n"),
        facts: { pr: target.number, files: 0 },
        data: { number: target.number, files: [] },
    };
}

/** Formats unified diffs, either whole (bounded at file boundaries) or filtered to one path / directory prefix. */
export function formatDiff(
    target: DiffTargetLabel,
    files: readonly ChangedFile[],
    more: boolean,
    maxFiles: number,
    filterPath?: string,
): Reply {
    const selected = filterPath === undefined ? files : filterByPath(files, filterPath);
    if (filterPath !== undefined && selected.length === 0) return noMatchReply(target, files, filterPath);
    if (selected.length === 0) {
        return {
            text: `${target.heading} in ${target.repoName}: no diff (0 changed files).`,
            facts: { pr: target.number, files: 0 },
            data: { number: target.number, files: [] },
        };
    }

    const budget = filterPath === undefined ? MAX_WHOLE_DIFF_CHARS : MAX_FILTERED_DIFF_CHARS;
    const shownBlocks: string[] = [];
    const shownFiles: ChangedFile[] = [];
    const omittedFiles: ChangedFile[] = [];
    let size = 0;

    for (const file of selected) {
        const block = fileDiffBlock(file, target.forge);
        if (shownBlocks.length > 0 && size + block.length + 2 > budget) {
            omittedFiles.push(file);
            continue;
        }
        if (block.length > budget) {
            const cut = block.length - budget;
            const hint =
                filterPath === undefined
                    ? `pass path "${file.path}" to read more of this file`
                    : "diff reached the size limit";
            shownBlocks.push(`${block.slice(0, budget)}\n... (${cut} more characters omitted; ${hint})`);
            shownFiles.push(file);
            size = budget;
            continue;
        }
        shownBlocks.push(block);
        shownFiles.push(file);
        size += block.length + 2;
    }

    const scope = filterPath === undefined ? "" : ` for "${filterPath}"`;
    const head = `${target.heading} in ${target.repoName}: diff${scope} (${plural(shownFiles.length, "file")}${omittedFiles.length > 0 ? ` of ${selected.length}` : ""})`;
    const omittedSection =
        omittedFiles.length === 0
            ? ""
            : [
                  `... ${plural(omittedFiles.length, "more file")} omitted; pass path to read a file or folder:`,
                  ...omittedFiles.map((file) => `  ${fileLine(file)}`),
              ].join("\n");
    const moreLine = more
        ? `(${target.forge} holds more than ${maxFiles} changed files; only the first ${maxFiles} are read)`
        : "";

    return {
        text: [head, ...shownBlocks, omittedSection, moreLine].filter((part) => part !== "").join("\n\n"),
        facts: { pr: target.number, files: selected.length },
        data: {
            number: target.number,
            files: shownFiles.map((file) => file.path),
            ...(omittedFiles.length === 0 ? {} : { omitted: omittedFiles.map((file) => file.path) }),
        },
    };
}
