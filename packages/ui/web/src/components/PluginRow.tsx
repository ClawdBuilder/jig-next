// One plugin as a row: a tile, a name with tags, one muted line, and at the far right a slot with its state and the command
// that changes it. The Plugins and Connections pages share it, so a row reads the same on both. A later version puts a
// passkey-gated control in that same slot.
import { useState } from "react";
import type { ReactNode } from "react";
import { Icon, MarkIcon } from "./Icon.tsx";
import type { Mark } from "./Icon.tsx";
import { Chip, CopyCommand } from "./ui.tsx";
import type { Tone } from "./ui.tsx";

/** Two letters for a tile: the first of each word, or the first two. */
export function monogram(name: string): string {
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const letters = words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}` : name.replace(/[^A-Za-z0-9]/g, "").slice(0, 2);
  return (letters || "?").toUpperCase();
}

export function State({ tone, children }: { tone: Tone; children: ReactNode }) {
  return tone === "quiet" ? <span className="state">{children}</span> : <Chip tone={tone}>{children}</Chip>;
}

/** How a plugin's tile is drawn: filled when it is there and working, an outline when it is not, a decision colour when it needs you. */
export type Fill = "brand" | "solid" | "outline" | "ask" | "deny";

export const fillOf = (tone: Tone): Fill => (tone === "deny" ? "deny" : tone === "ask" ? "ask" : "solid");

export function PluginRow(props: {
  name: string;
  /** Two letters for the tile when it has no mark; default: from the name. */
  letters?: string;
  mark?: Mark | undefined;
  fill?: Fill;
  mono?: boolean;
  tags?: readonly string[];
  line?: ReactNode;
  state?: ReactNode;
  action?: ReactNode;
  command?: string;
  details?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const name = <span className={props.mono ? "mono" : undefined}>{props.name}</span>;
  return (
    <li className="prow">
      <span className="tile tile-letters" data-fill={props.fill ?? "solid"} aria-hidden="true">
        {props.mark === undefined ? (props.letters ?? monogram(props.name)) : <MarkIcon mark={props.mark} size={"brand" in props.mark ? 24 : 18} />}
      </span>
      <div className="prow-main">
        <p className="prow-head">
          {props.details === undefined ? (
            <span className="prow-name">{name}</span>
          ) : (
            <button type="button" className="prow-name prow-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
              {name}
              <Icon name="chevron" size={14} />
            </button>
          )}
          {(props.tags ?? []).map((tag) => (
            <span key={tag} className="tag">
              {tag}
            </span>
          ))}
        </p>
        {props.line === undefined ? null : <p className="prow-line">{props.line}</p>}
        {open ? <div className="prow-details">{props.details}</div> : null}
      </div>
      <div className="prow-slot">
        {props.state}
        {props.action}
        {props.command === undefined ? null : <CopyCommand command={props.command} />}
      </div>
    </li>
  );
}
