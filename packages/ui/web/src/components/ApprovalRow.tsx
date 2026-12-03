// One approval question that waits for the person: the same row in the Inbox and on the ticket it belongs to. The title is
// what the gateway asked, in its own words (already cleaned for the person); the buttons are the answers it offers. A no
// is sent as it is. A yes asks the passkey first, and the gateway checks the signature before anything runs.
import { createContext, Fragment, useContext, useState } from "react";
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { AnswerApi } from "../approvals.ts";
import { useNow } from "../hooks.ts";
import { Markdown } from "../markdown.tsx";
import { questionLine, rowStatus } from "../model.ts";
import { Icon } from "./Icon.tsx";

const NO_ANSWERS: AnswerApi = { states: {}, fetched: 0, signing: false, answer: () => undefined };

/** Where rows find how answers stand. Given by the page, so a row in the Inbox and one on a ticket agree. */
export const AnswerContext = createContext<AnswerApi>(NO_ANSWERS);

/** What a question wants to be shown: markdown as markdown, a diff or text in mono. Nothing in it is ever HTML. */
export function Preview({ question }: { question: WorkbenchQuestion }) {
  const body = question.body ?? "";
  return question.format === "markdown" ? <Markdown source={body} /> : <pre className="md-code aprow-pre">{body}</pre>;
}

export function ApprovalRow({ question }: { question: WorkbenchQuestion }) {
  const api = useContext(AnswerContext);
  const now = useNow(15_000);
  const [open, setOpen] = useState(false);
  const state = api.states[question.id];
  const status = rowStatus(state, question, api.fetched);
  const line = questionLine(question, now);
  const closed = Date.parse(question.expiresAt) <= now;
  const bodyId = `ask-body-${question.id}`;
  const noOff = status.busy || closed;
  // The browser shows one passkey prompt at a time.
  const yesOff = noOff || (api.signing && state?.kind !== "signing");
  const hasBody = question.body !== undefined && question.body !== "";
  return (
    <li className="row aprow">
      <span className="tile" data-tone="ask">
        <Icon name="approve" />
      </span>
      <div className="row-main">
        <p className="row-title">{question.header}</p>
        {question.summary === "" ? null : <p className="aprow-summary">{question.summary}</p>}
        <p className="row-detail">
          {line.who === undefined ? null : <>{line.who} · </>}
          <code className="mono">{line.what.join(" ")}</code>
          {line.rest.map((part) => (
            <Fragment key={part}> · {part}</Fragment>
          ))}
        </p>
        {hasBody ? (
          <button type="button" className="aprow-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
            <Icon name="chevron" size={14} />
            {open ? "Hide details" : "Show details"}
          </button>
        ) : null}
        {status.text === undefined ? null : (
          <p className="aprow-status" data-tone={status.tone} role={status.tone === "deny" ? "alert" : "status"}>
            {status.text}
          </p>
        )}
      </div>
      <div className="row-slot">
        <button
          type="button"
          className="btn btn-primary"
          disabled={yesOff}
          aria-label={`Go ahead: ${question.header}`}
          onClick={() => api.answer(question, "allow")}
        >
          Go ahead
        </button>
        {question.choices.includes("allow-session") ? (
          <button
            type="button"
            className="btn"
            disabled={yesOff}
            aria-label={`Allow for this session: ${question.header}`}
            onClick={() => api.answer(question, "allow-session")}
          >
            Allow for this session
          </button>
        ) : null}
        <button
          type="button"
          className="btn"
          disabled={noOff}
          aria-label={`Don't: ${question.header}`}
          onClick={() => api.answer(question, "decline")}
        >
          Don't
        </button>
      </div>
      {open && hasBody ? (
        <div className="aprow-body" id={bodyId}>
          <Preview question={question} />
        </div>
      ) : null}
    </li>
  );
}

/** The rows of the questions that wait, oldest first. */
export function ApprovalList({ questions, label }: { questions: readonly WorkbenchQuestion[]; label: string }) {
  return (
    <ul className="rows" aria-label={label}>
      {questions.map((question) => (
        <ApprovalRow key={question.id} question={question} />
      ))}
    </ul>
  );
}
