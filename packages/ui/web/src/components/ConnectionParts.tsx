// The pieces the overview's cards and a connection's page share: the tile, a line of words with its secret's state, and the
// environment chip. Text from jig.json is always rendered as text.
import { Fragment } from "react";
import type { UiSecretState } from "../../../src/types.ts";
import type { ConnectionCard, Line, Part } from "../connection-cards.ts";
import { environmentChip } from "../connection-labels.ts";
import type { EnvironmentView } from "../connection-labels.ts";
import { needsAttention, SECRET_TONE, SECRET_WORD } from "../connections.ts";
import { Icon, MarkIcon } from "./Icon.tsx";
import { fillOf, monogram } from "./PluginRow.tsx";
import { Chip } from "./ui.tsx";

/** The connection's tile: its connector's mark, or the section's letters; in the ask or deny pair while a secret needs attention. */
export function ConnectionTile({ card, large = false }: { card: ConnectionCard; large?: boolean }) {
  const fill = card.problem === undefined ? "solid" : fillOf(card.problem.tone);
  const brand = card.mark !== undefined && "brand" in card.mark;
  return (
    <span className={`tile tile-letters conn-tile${large ? " conn-tile-lg" : ""}`} data-fill={fill} aria-hidden="true">
      {card.mark === undefined ? monogram(card.section) : <MarkIcon mark={card.mark} size={large ? (brand ? 30 : 22) : brand ? 22 : 16} />}
    </span>
  );
}

/** The pieces of a line: words, with names, addresses and references in mono. */
export function Parts({ parts }: { parts: readonly Part[] }) {
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index === 0 ? null : " "}
          <span className={part.mono ? "mono" : part.muted ? "text-muted" : undefined}>{part.text}</span>
        </Fragment>
      ))}
    </>
  );
}

/** A secret's state on a card: a chip only when it needs attention, as found, set and declared are quiet. */
export function NeedChip({ secret }: { secret: UiSecretState | undefined }) {
  if (secret === undefined || !needsAttention(secret)) return null;
  return <Chip tone={SECRET_TONE[secret.state]}>{SECRET_WORD[secret.state]}</Chip>;
}

/** A secret's state on a page: quiet text when it is fine, "not checked" muted, a chip when it needs attention. */
export function SecretState({ secret }: { secret: UiSecretState | undefined }) {
  if (secret === undefined) return null;
  if (needsAttention(secret)) return <NeedChip secret={secret} />;
  return <span className={secret.state === "not-checked" ? "text-muted" : "state"}>{SECRET_WORD[secret.state]}</span>;
}

/** The mark of a value the company locks: your own jig.json may not set it. Said in words for a screen reader and on hover. */
export function LockMark() {
  return (
    <span className="conn-lock" title="Locked by your company: your own jig.json cannot change this.">
      <Icon name="lock" size={13} />
      <span className="sr-only">Locked by your company</span>
    </span>
  );
}

/** One line of a card's facts: it is cut with an ellipsis, and its secret's chip stays. */
export function FactLine({ line }: { line: Line }) {
  return (
    <span className="conn-fact">
      <span className="conn-fact-text">
        <Parts parts={line.parts} />
      </span>
      <NeedChip secret={line.secret} />
    </span>
  );
}

/** The environment a connection is in, named with its kind; production takes the deny pair, the rest a quiet outline. */
export function EnvironmentChip({ environment }: { environment: EnvironmentView }) {
  const label = environmentChip(environment);
  const title = environment.words === "" ? undefined : environment.words;
  if (environment.kind === "production") {
    return (
      <Chip tone="deny" title={title}>
        {label}
      </Chip>
    );
  }
  return (
    <span className="conn-env" title={title}>
      {label}
    </span>
  );
}
