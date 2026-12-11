// One connection on the overview: a card that is one button, so the whole of it opens the connection's page and the keyboard
// reaches it. It says what the connection is (title, address, a few facts), whose it is, and what environment it is in; only a
// problem is coloured.
import type { ConnectionCard } from "../connection-cards.ts";
import { Chip } from "./ui.tsx";
import { ConnectionTile, EnvironmentChip, FactLine } from "./ConnectionParts.tsx";

export function ConnectionCardView({ card, onOpen }: { card: ConnectionCard; onOpen: (id: string) => void }) {
  return (
    <button type="button" className="conn-card" data-connection={card.id} onClick={() => onOpen(card.id)}>
      <span className="conn-top">
        <ConnectionTile card={card} />
        <span className="conn-title">{card.title}</span>
        <span className="conn-origin">{card.origin}</span>
      </span>
      {card.address === "" ? null : <span className="conn-address">{card.address}</span>}
      {card.facts.length === 0 ? null : (
        <span className="conn-facts">
          {card.facts.map((line, index) => (
            <FactLine key={index} line={line} />
          ))}
        </span>
      )}
      <span className="conn-foot">
        {card.environment === undefined ? null : <EnvironmentChip environment={card.environment} />}
        {card.problem === undefined ? null : (
          <Chip tone={card.problem.tone} title={card.problem.title}>
            {card.problem.text}
          </Chip>
        )}
        <span className="conn-go" aria-hidden="true">
          →
        </span>
      </span>
    </button>
  );
}
