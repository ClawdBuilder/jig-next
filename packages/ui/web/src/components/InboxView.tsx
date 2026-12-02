// The inbox: what needs the person now. Problems first, then the holds agents are waiting at, then today's blocked
// calls. Approvals and review sessions take the last place when a later version can answer them.
import type { ReactNode } from "react";
import { baseName } from "../format.ts";
import type { InboxItem } from "../model.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./Icon.tsx";
import { CopyCommand, Empty, Loading, Ticks } from "./ui.tsx";

const GROUPS: readonly { group: InboxItem["group"]; title: string; icon: IconName }[] = [
  { group: "problems", title: "Problems", icon: "alert" },
  { group: "held", title: "Held", icon: "lock" },
  { group: "blocked", title: "Blocked", icon: "shield" },
];

function Row({ item, icon, slot }: { item: InboxItem; icon: IconName; slot: ReactNode }) {
  const hold = item.hold;
  return (
    <li className="row">
      <span className="tile" data-tone={item.tone}>
        <Icon name={icon} />
      </span>
      <div className="row-main">
        <p className="row-title">
          {hold === undefined ? (
            <Ticks text={item.title} />
          ) : (
            <>
              {hold.calls.map((call, index) => (
                <span key={call}>
                  {index > 0 ? ", " : null}
                  <code className="mono">{call}</code>
                </span>
              ))}{" "}
              waits for <b>{hold.until}</b>
            </>
          )}
        </p>
        {hold !== undefined ? (
          <p className="row-detail">
            <span className="mono">{hold.ticket}</span> · {hold.workflow}, {hold.stage} stage
            {hold.repos.length > 0 ? ` · ${hold.repos.map(baseName).join(", ")}` : null}
          </p>
        ) : item.detail === undefined ? null : (
          <p className="row-detail">
            <Ticks text={item.detail} />
          </p>
        )}
      </div>
      <div className="row-slot">{slot}</div>
    </li>
  );
}

export function InboxView(props: {
  items: readonly InboxItem[];
  loading: boolean;
  onOpenTicket: (key: string) => void;
  onShowBlocked: () => void;
}) {
  const { items } = props;
  return (
    <div className="view">
      <header className="view-head">
        <h1 className="view-title">Inbox</h1>
        <p className="view-meta">
          {items.length === 0 ? "Nothing needs you" : items.length === 1 ? "1 thing needs you" : `${items.length} things need you`}
        </p>
      </header>
      <div className="view-body">
        {props.loading && items.length === 0 ? <Loading what="the inbox" /> : null}
        {!props.loading && items.length === 0 ? (
          <Empty title="Nothing needs you">No holds, no problems and no blocked calls today. Tickets that change are marked in the sidebar.</Empty>
        ) : null}
        {GROUPS.map(({ group, title, icon }) => {
          const rows = items.filter((item) => item.group === group);
          if (rows.length === 0) return null;
          return (
            <section key={group} className="group" aria-labelledby={`inbox-${group}`}>
              <h2 className="label group-title" id={`inbox-${group}`}>
                {title} <span className="num">{rows.length}</span>
              </h2>
              <ul className="rows">
                {rows.map((item) => (
                  <Row
                    key={item.id}
                    item={item}
                    icon={icon}
                    slot={
                      <>
                        {item.command === undefined ? null : <CopyCommand command={item.command} />}
                        {item.ticket === undefined ? null : (
                          <button type="button" className="btn" onClick={() => props.onOpenTicket(item.ticket as string)}>
                            Open <span className="mono">{item.ticket}</span>
                          </button>
                        )}
                        {item.group === "blocked" ? (
                          <button type="button" className="btn" onClick={props.onShowBlocked}>
                            Show in Activity
                          </button>
                        ) : null}
                      </>
                    }
                  />
                ))}
              </ul>
            </section>
          );
        })}
        <section className="group" aria-labelledby="inbox-approvals">
          <h2 className="label group-title" id="inbox-approvals">
            Approvals and reviews
          </h2>
          <div className="slot-later">
            <span className="tile" data-tone="later">
              <Icon name="approve" />
            </span>
            <p>
              When an agent asks for your approval, or a change is ready for your review, it will wait here and you will answer
              it with your passkey. This version only reads: nothing waits here yet.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}