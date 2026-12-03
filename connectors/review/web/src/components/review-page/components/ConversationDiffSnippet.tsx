import { ReviewFileDiff } from "@web/diff/ReviewFileDiff.js";
import { parseReviewDiff, type ReviewFile } from "@web/review-file.js";
import type { FC } from "react";
import { useMemo } from "react";

type ConversationDiffSnippetProps = {
  diff: string;
  /** The file the snippet is about, for its name and language, when the diff text names none. */
  fileName?: string;
};

/**
 * Renders a compact unified-diff snippet inside an agent conversation message or a suggested change: with the diff library
 * when the text is a diff it can parse, else line by line as plain text. Read-only.
 */
export const ConversationDiffSnippet: FC<ConversationDiffSnippetProps> = ({ diff, fileName }) => {
  const files = useMemo(() => parseSnippet(diff, fileName), [diff, fileName]);

  if (files === undefined) {
    return <PlainDiffSnippet diff={diff} />;
  }

  return (
    <div className="snippet">
      {files.map((file, index) => (
        <ReviewFileDiff file={file} key={`${index.toString()}-${file.name}`} viewType="unified" />
      ))}
    </div>
  );
};

/** The files of the snippet, or `undefined` when the text is not a diff the library parses cleanly. */
function parseSnippet(diff: string, fileName: string | undefined): ReviewFile[] | undefined {
  const text = withFileHeader(diff, fileName);

  if (text === undefined) {
    return undefined;
  }

  try {
    const files = parseReviewDiff(text, { throwOnError: true });

    return files.length > 0 && files.every((file) => file.hunks.length > 0) ? files : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An agent may send a diff with git's file header, with only `---` and `+++` lines, or just hunks. The parser wants the
 * git header, so the other two get one.
 */
function withFileHeader(diff: string, fileName: string | undefined): string | undefined {
  if (/^diff --git /m.test(diff)) {
    return diff;
  }

  const lines = diff.split("\n");
  const firstHunk = lines.findIndex((line) => line.startsWith("@@"));

  if (firstHunk < 0) {
    return undefined;
  }

  const named = lines
    .slice(0, firstHunk)
    .map((line) => /^\+\+\+ (?:b\/)?(.+)$/.exec(line)?.[1])
    .find((name) => name !== undefined && name !== "/dev/null");
  const name = named ?? fileName ?? "snippet";

  return [`diff --git a/${name} b/${name}`, `--- a/${name}`, `+++ b/${name}`, ...lines.slice(firstHunk)].join(
    "\n",
  );
}

const PlainDiffSnippet: FC<{ diff: string }> = ({ diff }) => (
  <pre className="snippet-plain snippet">
    {diff.split("\n").map((line, index) => (
      <div className={getDiffLineClassName(line)} key={`${index.toString()}-${line}`}>
        <span className="p-mark">{getDiffLineMarker(line)}</span>
        {getDiffLineText(line)}
      </div>
    ))}
  </pre>
);

function getDiffLineClassName(line: string): string | undefined {
  if (line.startsWith("+")) {
    return "p-add";
  }

  return line.startsWith("-") ? "p-del" : undefined;
}

function getDiffLineMarker(line: string): string {
  return line.startsWith("+") || line.startsWith("-") ? line.charAt(0) : "";
}

function getDiffLineText(line: string): string {
  return line.startsWith("+") || line.startsWith("-") ? line.slice(1) : line;
}
