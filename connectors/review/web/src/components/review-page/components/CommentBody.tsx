import type { FC } from "react";
import { useMemo } from "react";

import { Chip } from "@web/components/ui/Chip.js";

import { ConversationDiffSnippet } from "./ConversationDiffSnippet.js";
import { buildSuggestionPatch, parseSuggestions } from "./suggestions.js";

type CommentBodyProps = {
  body: string;
  /** The lines the comment is on, as the reviewer saw them. Without them a suggestion shows only its new lines. */
  before?: string[];
  /** The file, for the language the suggestion is highlighted as. */
  fileName?: string;
  /** The line number of the first of `before`. */
  startLine?: number;
};

/**
 * A comment's text, in the page's sans font, with each fenced `suggestion` block drawn as a small before/after diff by the
 * diff library instead of raw text. The text itself is never changed: the agent receives the body as it was written.
 */
export const CommentBody: FC<CommentBodyProps> = ({ before, body, fileName, startLine }) => {
  const segments = useMemo(() => parseSuggestions(body), [body]);

  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === "text" ? (
          <p className="prose" key={`text-${index.toString()}`}>
            {segment.text}
          </p>
        ) : (
          <SuggestionBlock
            before={before}
            fileName={fileName}
            key={`suggestion-${index.toString()}`}
            lines={segment.lines}
            startLine={startLine}
          />
        ),
      )}
    </>
  );
};

type SuggestionBlockProps = {
  before?: string[];
  fileName?: string;
  lines: string[];
  startLine?: number;
};

const SuggestionBlock: FC<SuggestionBlockProps> = ({ before, fileName, lines, startLine }) => {
  const patch = useMemo(
    () =>
      before === undefined
        ? undefined
        : buildSuggestionPatch({ after: lines, before, fileName: fileName ?? "suggestion", startLine: startLine ?? 1 }),
    [before, fileName, lines, startLine],
  );

  return (
    <div className="suggest">
      <div className="suggest-head">
        <span className="label">Suggested change</span>
        {lines.length === 0 ? <Chip tone="quiet">delete these lines</Chip> : undefined}
      </div>
      {patch === undefined ? (
        // Without the lines it replaces (an agent's answer quoting a suggestion), the block is plain code: marking every line
        // as added would claim a change nobody can see.
        <pre className="snippet snippet-plain snippet-code">{lines.join("\n")}</pre>
      ) : (
        <ConversationDiffSnippet diff={patch} fileName={fileName} />
      )}
    </div>
  );
};
