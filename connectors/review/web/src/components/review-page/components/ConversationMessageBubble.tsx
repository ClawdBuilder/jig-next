import type { FC, ReactNode } from "react";

import { CommentBody } from "./CommentBody.js";

export type ConversationSpeaker = "agent" | "system" | "user";

type ConversationMessageBubbleProps = {
  body: string;
  /** The lines of the file the comment is on, as the reviewer saw them, for drawing a suggestion's before and after. */
  before?: string[];
  /** A chip beside the label, such as the kind of an agent's resolution. */
  chip?: ReactNode;
  fileName?: string;
  footer?: ReactNode;
  isDraft?: boolean;
  isEarlier?: boolean;
  /**
   * `row` sits in a thread, divided from the next message by a rule; `box` stands alone on the Conversation page, outlined.
   */
  layout?: "box" | "row";
  /** Who says it and when, in small capitals: "You", "Agent", "Review". */
  speakerLabel: string;
  speaker: ConversationSpeaker;
  startLine?: number;
  time?: string;
  title?: string;
};

/**
 * Renders a conversation message for inline threads and the review's Conversation page: a small label (who · time) with an
 * optional chip, then the text in prose, never in mono.
 */
export const ConversationMessageBubble: FC<ConversationMessageBubbleProps> = ({
  before,
  body,
  chip,
  fileName,
  footer,
  isDraft = false,
  isEarlier = false,
  layout = "row",
  speaker,
  speakerLabel,
  startLine,
  time,
  title,
}) => (
  <div
    className={layout === "row" ? "msg" : "bubble"}
    data-draft={isDraft ? "" : undefined}
    data-earlier={isEarlier ? "" : undefined}
    data-speaker={speaker}
  >
    <div className="msg-meta">
      <span className="label">{speakerLabel}</span>
      {time === undefined ? undefined : <span className="msg-time">{time}</span>}
      {chip}
    </div>
    {title === undefined ? undefined : <p className="msg-title">{title}</p>}
    {isEarlier ? (
      <p className="msg-note">Earlier agent response. It may refer to a previous version of this line.</p>
    ) : undefined}
    <CommentBody before={before} body={body} fileName={fileName} startLine={startLine} />
    {footer}
  </div>
);
