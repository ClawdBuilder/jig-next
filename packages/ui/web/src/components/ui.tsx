// Small pieces every view uses. Text from the server is always rendered as text.
import { useState } from "react";
import type { ReactNode } from "react";
import { tickParts } from "../model.ts";
import { Icon, MarkIcon } from "./Icon.tsx";

export type Tone = "deny" | "ask" | "allow" | "quiet";

/** The Jira mark as a link to the ticket's issue, opened in a new tab. */
export function JiraLink({ href, ticketKey, className }: { href: string; ticketKey: string; className?: string }) {
  return (
    <a
      className={className === undefined ? "jira-link" : `jira-link ${className}`}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open ${ticketKey} in Jira`}
      aria-label={`Open ${ticketKey} in Jira`}
    >
      <MarkIcon mark={{ brand: "jira" }} size={14} />
    </a>
  );
}

/** A word in a decision colour: only what needs attention gets one. */
export function Chip({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`chip chip-${tone}`} title={title}>
      {children}
    </span>
  );
}

function useCopy(text: string): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => setCopied(false),
    );
  };
  return [copied, copy];
}

/** A Copy button for any text. */
export function CopyButton({ text, label = "Copy", what }: { text: string; label?: string; what: string }) {
  const [copied, copy] = useCopy(text);
  return (
    <button type="button" className="btn" onClick={copy} aria-label={copied ? `Copied ${what}` : `Copy ${what}`}>
      <Icon name={copied ? "check" : "copy"} size={14} />
      {copied ? "Copied" : label}
    </button>
  );
}

/** A command the person copies and runs in their own terminal. The page itself never changes anything. */
export function CopyCommand({ command: original }: { command: string }) {
  // Older hosts describe Jig actions as "jig ...". Keep other executables and arguments verbatim.
  const command = original.replace(/^jig (?=(?:doctor|setup|skills|pin|lens|usage|work|runs|watches|daemon|ui)\b)/, "jig-v2 ");
  const [copied, copy] = useCopy(command);
  return (
    <span className="cmd">
      <code className="cmd-text" title={command}>
        {command}
      </code>
      <button type="button" className="cmd-copy" onClick={copy} aria-label={copied ? `Copied ${command}` : `Copy ${command}`} title="Copy">
        <Icon name={copied ? "check" : "copy"} size={14} />
      </button>
    </span>
  );
}

/** Text from the server in which backticks quote code, as doctor lines write it. */
export function Ticks({ text }: { text: string }) {
  return (
    <>
      {tickParts(text).map((part, index) =>
        part.code ? (
          <code key={index} className="mono tick">
            {part.text}
          </code>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children === undefined ? null : <p className="empty-text">{children}</p>}
    </div>
  );
}

/** An error in the deny pair; `detail`, when there is one, is a second line under the message. */
export function ErrorNote({ message, detail }: { message: string | undefined; detail?: string | undefined }) {
  if (message === undefined) return null;
  return (
    <div className="note-deny" role="alert">
      <Icon name="alert" size={16} />
      <span>
        {message}
        {detail === undefined ? null : <span className="note-more">{detail}</span>}
      </span>
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return <p className="loading">Loading {what}…</p>;
}