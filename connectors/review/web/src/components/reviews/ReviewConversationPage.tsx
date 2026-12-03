import { ConversationDiffSnippet } from "@web/components/review-page/components/ConversationDiffSnippet.js";
import { ConversationMessageBubble } from "@web/components/review-page/components/ConversationMessageBubble.js";
import { ResolutionKindChip } from "@web/components/review-page/components/InlineThread.js";
import { getCommentLines } from "@web/components/review-page/components/suggestions.js";
import { shortHead } from "@web/components/reviewLabels.js";
import { Chip, TopBar } from "@web/components/ui/index.js";
import type { ReviewComment, ReviewRecord, ReviewResolution } from "@web/types.js";
import type { FC, ReactNode } from "react";

type ReviewConversationPageProps = {
  isActive: boolean;
  review: ReviewRecord;
};

/**
 * Shows review-level discussion and lifecycle events separately from file diffs.
 */
export const ReviewConversationPage: FC<ReviewConversationPageProps> = ({ isActive, review }) => {
  const events = getReviewEvents(review);

  return (
    <>
      <TopBar current="conversation" isActive={isActive} review={review} />
      <main className="view" id="main">
        <header className="view-head">
          <h1 className="view-title">Conversation</h1>
          <p className="view-meta">Review comments, agent responses, and lifecycle events for this review record.</p>
        </header>
        <dl className="tally">
          {renderTally("Comments", review.comments.length)}
          {renderTally("Agent responses", review.resolutions.length)}
          {renderTally("Iterations", review.iterations.length)}
          {renderTally("Files scope", review.fileScope)}
        </dl>
        <ol className="events">
          {events.map((event) => (
            <li className="event" data-kind={event.kind} key={event.key}>
              {event.node}
            </li>
          ))}
        </ol>
      </main>
    </>
  );
};

type ReviewEvent = {
  key: string;
  kind: "agent" | "system" | "user";
  node: ReactNode;
  timestamp: string;
};

function getReviewEvents(review: ReviewRecord): ReviewEvent[] {
  const events: ReviewEvent[] = [
    {
      key: `${review.id}-created`,
      kind: "system",
      timestamp: review.createdAt,
      node: (
        <ConversationMessageBubble
          body={`Review created against HEAD ${shortHead(review.headSha)}.`}
          layout="box"
          speaker="system"
          speakerLabel="Review"
          time={formatDateTime(review.createdAt)}
          title="Review created"
        />
      ),
    },
    ...review.comments.map((comment) => getCommentEvent(comment, review)),
    ...review.resolutions.map((resolution) => getResolutionEvent(resolution, review)),
    ...review.iterations.slice(1).map((iteration) => ({
      key: `${review.id}-iteration-${iteration.id.toString()}`,
      kind: "system" as const,
      timestamp: iteration.createdAt,
      node: (
        <ConversationMessageBubble
          body={`Agent response recorded; diff iteration ${iteration.id.toString()} created.`}
          layout="box"
          speaker="system"
          speakerLabel="Review"
          time={formatDateTime(iteration.createdAt)}
          title="New diff iteration"
        />
      ),
    })),
  ];

  if (review.approvedAt !== undefined) {
    events.push({
      key: `${review.id}-approved`,
      kind: "system",
      timestamp: review.approvedAt,
      node: (
        <ConversationMessageBubble
          body={getApprovalText(review)}
          chip={<Chip tone="allow">approved</Chip>}
          layout="box"
          speaker="system"
          speakerLabel="Review"
          time={formatDateTime(review.approvedAt)}
          title="Approved"
        />
      ),
    });
  }

  return events.sort((left, right) => left.timestamp.localeCompare(right.timestamp));
}

function getApprovalText(review: ReviewRecord): string {
  if (review.approval?.method === "passkey") {
    return `Review approved with a passkey${review.approval.fingerprint === undefined ? "" : ` (key ${review.approval.fingerprint.slice(0, 16)})`}.`;
  }

  return review.approval === undefined ? "Review approved." : "Review approved and confirmed in the agent session.";
}

function getCommentEvent(comment: ReviewComment, review: ReviewRecord): ReviewEvent {
  return {
    key: comment.id,
    kind: "user",
    timestamp: comment.createdAt,
    node: (
      <ConversationMessageBubble
        before={getCommentLines(review, comment)}
        body={comment.body}
        fileName={comment.filePath}
        footer={renderCommentFooter(comment)}
        layout="box"
        speaker="user"
        speakerLabel="You"
        startLine={comment.line}
        time={[formatDateTime(comment.createdAt), comment.status].filter(Boolean).join(" · ")}
        title={`Comment · ${formatLocation(comment)}`}
      />
    ),
  };
}

function getResolutionEvent(resolution: ReviewResolution, review: ReviewRecord): ReviewEvent {
  return {
    key: resolution.id,
    kind: "agent",
    timestamp: resolution.createdAt,
    node: (
      <ConversationMessageBubble
        body={resolution.summary}
        chip={<ResolutionKindChip kind={resolution.kind} />}
        footer={
          resolution.beforeAfter === undefined ? undefined : (
            <div className="suggest">
              <div className="suggest-head">
                <span className="label">Changed diff</span>
              </div>
              <ConversationDiffSnippet
                diff={resolution.beforeAfter}
                fileName={getResolutionFile(resolution, review)}
              />
            </div>
          )
        }
        layout="box"
        speaker="agent"
        speakerLabel="Agent"
        time={formatDateTime(resolution.createdAt)}
        title="Agent response"
      />
    ),
  };
}

/** The file a resolution is about: where it says it touched, else where the first comment it answers was left. */
function getResolutionFile(resolution: ReviewResolution, review: ReviewRecord): string | undefined {
  return (
    resolution.addressedLocations?.[0]?.filePath ??
    review.comments.find((comment) => resolution.commentIds.includes(comment.id))?.filePath
  );
}

function renderTally(label: string, value: number | string): ReactNode {
  return (
    <div key={label}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function renderCommentFooter(comment: ReviewComment): ReactNode {
  if (comment.filePath === undefined) {
    return undefined;
  }

  return (
    <p className="msg-note">
      <a className="link" href={getFileLink(comment)}>
        Open in files changed
      </a>
    </p>
  );
}

function getFileLink(comment: ReviewComment): string {
  const filePath = comment.filePath ?? "";

  return `/review/${window.location.pathname.split("/")[2] ?? ""}/files#file-${filePath.replaceAll(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function formatLocation(comment: ReviewComment): string {
  if (comment.filePath === undefined) {
    return "General";
  }

  if (comment.line === undefined) {
    return comment.filePath;
  }

  const span =
    comment.endLine === undefined
      ? comment.line.toString()
      : `${comment.line.toString()}-${comment.endLine.toString()}`;

  return `${comment.filePath}:${span} ${comment.side ?? "new"}`;
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}
