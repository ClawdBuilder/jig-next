// The inbox: what needs the person now. The questions agents wait on come first, since each one holds an agent and closes
// after a while; then problems, the holds agents are waiting at, and today's blocked calls. With no question waiting,
// "Approvals and reviews" keeps its dashed place at the end and says whether questions can come here.
import type { ReactNode } from "react";
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { UiApprovals } from "../../../src/types.ts";
import { baseName } from "../format.ts";
import { approvalsPlace } from "../model.ts";
import type { InboxItem } from "../model.ts";
import { ApprovalList } from "./ApprovalRow.tsx";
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
  /** The approval questions that wait for the person. */
  questions: readonly WorkbenchQuestion[];
  actionable: number;
  /** What the server last said about approvals, and whether this host has none. */
  approvals: UiApprovals | undefined;
  approvalsUnavailable: boolean;
  loading: boolean;
  onOpenTicket: (key: string) => void;
  onShowBlocked: () => void;
}) {
  const { items, questions, actionable } = props;
  const total = items.length + questions.length;
  const subtitle = props.approvalsUnavailable ? "Approvals unavailable here"
    : props.approvals === undefined ? "Checking for questions…"
    : actionable === 0 ? "No questions waiting for you"
    : actionable === 1 ? "1 question needs your answer"
    : `${actionable} questions need your answer`;
  const approvals = (
    <section className="group" aria-labelledby="inbox-approvals">
      <h2 className="label group-title" id="inbox-approvals">
        Approvals and reviews {actionable > 0 ? <span className="num">{actionable}</span> : null}
      </h2>
      {questions.length > 0 ? (
        <ApprovalList questions={questions} label="Questions waiting for you" />
      ) : (
        <div className="slot-later">
          <span className="tile" data-tone="later">
            <Icon name="approve" />
          </span>
          <p>{approvalsPlace(props.approvals, props.approvalsUnavailable)}</p>
        </div>
      )}
    </section>
  );
  return (
    <div className="view">
      <header className="view-head">
        <h1 className="view-title">Inbox</h1>
        <p className="view-meta">{subtitle}</p>
      </header>
      <div className="view-body">
        {props.loading && total === 0 ? <Loading what="the inbox" /> : null}
        {!props.loading && props.approvals !== undefined && total === 0 ? (
          <Empty title="Nothing needs you">
            No question waits for you, and there are no holds, no problems and no blocked calls today. Tickets that change are marked in the sidebar.
          </Empty>
        ) : null}
        {questions.length > 0 ? approvals : null}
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
        {questions.length === 0 ? approvals : null}
      </div>
    </div>
  );
}
