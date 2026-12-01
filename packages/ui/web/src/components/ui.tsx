// Small pieces every tab uses. Text from the server is always rendered as text.
import { useState } from "react";
import type { ReactNode } from "react";

export type Tone = "ok" | "warn" | "error" | "info" | "muted";

export function Badge({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Card({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-4">
      {title === undefined && actions === undefined ? null : (
        <header className="mb-3 flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function SectionTitle({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <h2 className="mb-2 flex items-center gap-2 text-xs font-semibold tracking-wide uppercase muted">
      {children}
      {count === undefined ? null : <span className="badge badge-muted">{count}</span>}
    </h2>
  );
}

/** A command the person copies and runs in their own terminal. The page itself never changes anything. */
export function CopyCommand({ command, label }: { command: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(command).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => setCopied(false),
    );
  };
  return (
    <div className="flex min-w-0 items-center gap-2">
      {label === undefined ? null : <span className="shrink-0 text-xs muted">{label}</span>}
      <code className="mono min-w-0 flex-1 truncate rounded-md surface px-2 py-1 text-xs" title={command}>
        {command}
      </code>
      <button type="button" className="btn shrink-0" onClick={copy} aria-label={`Copy ${command}`}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
      <div className="text-sm font-semibold">{title}</div>
      {children === undefined ? null : <div className="max-w-md text-sm muted">{children}</div>}
    </div>
  );
}

export function ErrorNote({ message }: { message: string | undefined }) {
  if (message === undefined) return null;
  return <div className="banner-error px-3 py-2 text-sm">{message}</div>;
}

export function statusTone(status: string): Tone {
  if (status === "ok") return "ok";
  if (status === "warn") return "warn";
  if (status === "error") return "error";
  return "info";
}
