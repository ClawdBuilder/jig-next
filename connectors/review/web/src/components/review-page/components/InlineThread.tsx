import type { ReviewThread, ThreadResolution } from "@web/discussions/types.js";
import { Chevron, Chip, type ChipTone } from "@web/components/ui/index.js";
import type { ReviewFile } from "@web/review-file.js";
import type { DraftComment, ReviewComment, ReviewRecord, ReviewResolution } from "@web/types.js";
import type { FC, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { DraftConversationMessage } from "./components/DraftConversationMessage.js";
import { ConversationDiffSnippet } from "./ConversationDiffSnippet.js";
import { ConversationMessageBubble } from "./ConversationMessageBubble.js";
import { InlineCommentForm } from "./InlineCommentForm.js";
import { getCommentLines, getDiffLines } from "./suggestions.js";

type InlineThreadProps = {
  /** The file the thread is in, for the text of the lines a draft is on. */
  file: ReviewFile;
  onAddDraft: (comment: DraftComment) => void;
  onAskDraft: (comment: DraftComment) => Promise<void>;
  onRemoveDraft: (draftId: string) => void;
  onUpdateDraft: (draft: DraftComment) => void;
  /** The review, for the lines a submitted comment was written on in the round it was submitted. */
  review: ReviewRecord;
  thread: ReviewThread;
  threadKey: string;
};

/**
 * Shows current user/agent discussion next to the diff line it belongs to.
 */
export const InlineThread: FC<InlineThreadProps> = ({
  file,
  onAddDraft,
  onAskDraft,
  onRemoveDraft,
  onUpdateDraft,
  review,
  thread,
  threadKey,
}) => {
  const [isCollapsed, setIsCollapsed] = useState(thread.defaultCollapsed);
  // The reply box opens on demand, so a page of threads is not a page of empty text boxes. Closing it puts focus back on the
  // button that opened it.
  const [isReplying, setIsReplying] = useState(false);
  const replyButton = useRef<HTMLButtonElement>(null);
  const closedReply = useRef(false);
  const messages = getConversationMessages({ file, onAskDraft, onRemoveDraft, onUpdateDraft, review, thread });
  const previousMessageCount = useRef(messages.length);
  const hasNewMessageActivity =
    thread.current.drafts.length > 0 || thread.current.comments.some((comment) => comment.status === "submitted");
  const isThreadCollapsed = isCollapsed && !hasNewMessageActivity;

  useEffect(() => {
    if (!thread.defaultCollapsed || messages.length > previousMessageCount.current) {
      setIsCollapsed(false);
    }

    previousMessageCount.current = messages.length;
  }, [messages.length, thread.defaultCollapsed]);

  useEffect(() => {
    if (!isReplying && closedReply.current) {
      closedReply.current = false;
      replyButton.current?.focus();
    }
  }, [isReplying]);

  const closeReply = (): void => {
    closedReply.current = true;
    setIsReplying(false);
  };

  return (
    <div className="thread" data-thread-key={threadKey}>
      <button
        aria-expanded={!isThreadCollapsed}
        className="thread-head"
        onClick={() => {
          setIsCollapsed((current) => !current);
        }}
        type="button"
      >
        <Chevron />
        <span className="label">
          Conversation · {messages.length.toString()} {messages.length === 1 ? "message" : "messages"}
          {thread.endLine === undefined ? "" : ` · Lines ${thread.line.toString()}–${thread.endLine.toString()}`}
        </span>
        <span className="muted">{isThreadCollapsed ? "Expand" : "Collapse"}</span>
      </button>
      {isThreadCollapsed ? undefined : (
        <>
          {messages.map((item) => item.node)}
          {isReplying ? (
            <InlineCommentForm
              endLine={thread.endLine}
              filePath={thread.filePath}
              line={thread.line}
              onAsk={async (comment) => {
                await onAskDraft(comment);
                closeReply();
              }}
              onCancel={closeReply}
              onSubmit={(comment) => {
                onAddDraft(comment);
                closeReply();
              }}
              side={thread.side}
              suggestion={getDiffLines(file, thread.side, thread.line, thread.endLine ?? thread.line)}
            />
          ) : (
            <div className="thread-reply">
              <button
                className="btn btn-sm"
                onClick={() => {
                  setIsReplying(true);
                }}
                ref={replyButton}
                type="button"
              >
                Reply
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

type ConversationMessage = {
  createdAt: string;
  node: ReactNode;
};

type ConversationMessageOptions = Pick<
  InlineThreadProps,
  "file" | "onAskDraft" | "onRemoveDraft" | "onUpdateDraft" | "review" | "thread"
>;

function getConversationMessages(options: ConversationMessageOptions): ConversationMessage[] {
  const latestResolutionId = getLatestResolutionId(options.thread.current.resolutions);
  const resolutionsById = new Map(
    options.thread.current.resolutions.map((item) => [item.resolution.id, item] satisfies [string, ThreadResolution]),
  );
  const renderedResolutionIds = new Set<string>();
  const messages: ConversationMessage[] = [
    ...options.thread.current.drafts.map((draft) =>
      getDraftMessage({
        before: getDiffLines(options.file, draft.side ?? "new", draft.line ?? 0, draft.endLine ?? draft.line ?? 0),
        draft,
        onAskDraft: options.onAskDraft,
        onRemoveDraft: options.onRemoveDraft,
        onUpdateDraft: options.onUpdateDraft,
      }),
    ),
    ...options.thread.current.comments.flatMap((comment) =>
      getCommentMessages({
        comment,
        filePath: options.thread.filePath,
        isAgentAnswering: options.thread.isAgentAnswering,
        latestResolutionId,
        renderedResolutionIds,
        resolutionsById,
        review: options.review,
      }),
    ),
  ];

  messages.push(
    ...options.thread.current.resolutions
      .filter((item) => !renderedResolutionIds.has(item.resolution.id))
      .map((item) => getAgentMessage(item, item.resolution.id !== latestResolutionId, options.thread.filePath)),
  );

  return messages.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

type DraftMessageOptions = {
  before: string[] | undefined;
  draft: DraftComment;
  onAskDraft: (draft: DraftComment) => Promise<void>;
  onRemoveDraft: (draftId: string) => void;
  onUpdateDraft: (draft: DraftComment) => void;
};

function getDraftMessage(options: DraftMessageOptions): ConversationMessage {
  return {
    createdAt: new Date().toISOString(),
    node: <DraftConversationMessage key={options.draft.id} {...options} />,
  };
}

type SubmittedCommentOptions = {
  comment: ReviewComment;
  filePath: string;
  isAgentAnswering: boolean;
  latestResolutionId: string | undefined;
  renderedResolutionIds: Set<string>;
  resolutionsById: Map<string, ThreadResolution>;
  review: ReviewRecord;
};

function getCommentMessages(options: SubmittedCommentOptions): ConversationMessage[] {
  const resolution =
    options.comment.resolutionId === undefined ? undefined : options.resolutionsById.get(options.comment.resolutionId);
  const messages: ConversationMessage[] = [getUserCommentMessage(options.comment, options.review, options.filePath)];

  if (resolution !== undefined) {
    options.renderedResolutionIds.add(resolution.resolution.id);
    messages.push(
      getAgentMessage(resolution, resolution.resolution.id !== options.latestResolutionId, options.filePath),
    );
  } else if (shouldShowAgentTyping(options.comment, options.isAgentAnswering)) {
    messages.push({
      createdAt: new Date().toISOString(),
      node: renderAgentTyping(options.comment.id),
    });
  }

  return messages;
}

function getUserCommentMessage(comment: ReviewComment, review: ReviewRecord, filePath: string): ConversationMessage {
  return {
    createdAt: comment.createdAt,
    node: (
      <ConversationMessageBubble
        before={getCommentLines(review, comment)}
        body={comment.body}
        fileName={filePath}
        key={comment.id}
        speaker="user"
        speakerLabel="You"
        startLine={comment.line}
        time={[formatDateTime(comment.createdAt), comment.status === "submitted" ? "submitted" : undefined]
          .filter(Boolean)
          .join(" · ")}
      />
    ),
  };
}

function getAgentMessage(item: ThreadResolution, isEarlier: boolean, filePath: string): ConversationMessage {
  const text = item.body ?? item.resolution.summary;

  return {
    createdAt: item.resolution.createdAt,
    node: (
      <ConversationMessageBubble
        body={text}
        chip={<ResolutionKindChip kind={item.resolution.kind} />}
        footer={
          item.resolution.beforeAfter === undefined ? undefined : (
            <div className="suggest">
              <div className="suggest-head">
                <span className="label">Changed diff</span>
              </div>
              <ConversationDiffSnippet diff={item.resolution.beforeAfter} fileName={filePath} />
            </div>
          )
        }
        isEarlier={isEarlier}
        key={item.resolution.id}
        speaker="agent"
        speakerLabel="Agent"
        time={[formatDateTime(item.resolution.createdAt), isEarlier ? "earlier" : undefined].filter(Boolean).join(" · ")}
      />
    ),
  };
}

const KIND_WORDS: Record<ReviewResolution["kind"], { tone: ChipTone; words: string }> = {
  answered: { tone: "quiet", words: "answered" },
  fixed: { tone: "allow", words: "fixed" },
  "wont-fix": { tone: "ask", words: "won't fix" },
};

/** What the agent did about a comment, in words: fixed (allow), answered (quiet), won't fix (ask). */
export const ResolutionKindChip: FC<{ kind: ReviewResolution["kind"] }> = ({ kind }) => (
  <Chip tone={KIND_WORDS[kind].tone}>{KIND_WORDS[kind].words}</Chip>
);

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}

function getLatestResolutionId(resolutions: ThreadResolution[]): string | undefined {
  return [...resolutions]
    .sort((left, right) => left.resolution.createdAt.localeCompare(right.resolution.createdAt))
    .at(-1)?.resolution.id;
}

function shouldShowAgentTyping(comment: ReviewComment, isAgentAnswering: boolean): boolean {
  return isAgentAnswering && comment.status === "submitted";
}

function renderAgentTyping(commentId: string): ReactNode {
  return (
    <div className="msg" data-speaker="agent" key={`${commentId}-agent-typing`}>
      <div className="typing" role="status">
        <span className="label">Agent</span>
        <span>is answering</span>
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
