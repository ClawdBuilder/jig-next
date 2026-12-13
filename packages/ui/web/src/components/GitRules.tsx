// The git rules as the Git connection's page shows them: each rule as a plain sentence with names that fit and names that do
// not, the ticket keys as chips, the protected branches as a list, the accounts as a table. A rule written as a regular
// expression is called a custom pattern, with the expression folded away. Where the workbench can, a box tries a name against
// a rule. What a rule means is said by the server (the page holds no policy code). Text from jig.json is rendered as text.
import { useState } from "react";
import type { UiGitList, UiGitRuleView, UiGitView, UiRuleName } from "../../../src/types.ts";
import { useExplanation } from "../connection-git-flow.ts";
import type { Explain } from "../connection-git-flow.ts";
import { YOURS_TAG } from "../connection-labels.ts";
import { LockMark } from "./ConnectionParts.tsx";
import { Icon } from "./Icon.tsx";
import { ErrorNote } from "./ui.tsx";

export const RULE_TITLES: Readonly<Record<UiRuleName, string>> = {
  branchName: "Branch names",
  commitMessage: "Commit messages",
  prTitle: "Pull request titles",
};

/** What a person types to try a rule, by what it judges. */
export const TRY_LABELS: Readonly<Record<UiRuleName, string>> = {
  branchName: "Try a branch name",
  commitMessage: "Try a commit message",
  prTitle: "Try a pull request title",
};

const TRY_PLACEHOLDERS: Readonly<Record<UiRuleName, string>> = {
  branchName: "feature/ABC-123",
  commitMessage: "ABC-123 Fix the login",
  prTitle: "ABC-123 Fix the login",
};

/** Names that fit, each with a tick, and names that do not, each with a cross; the words are for a screen reader too. */
export function Examples({ pass, fail }: { pass: readonly string[]; fail: readonly string[] }) {
  if (pass.length === 0 && fail.length === 0) return null;
  return (
    <ul className="git-examples" aria-label="Examples">
      {pass.map((one) => (
        <li key={`y-${one}`}>
          <span className="git-yes">
            <Icon name="check" size={14} />
          </span>
          <span className="sr-only">Fits: </span>
          <span className="mono">{one}</span>
        </li>
      ))}
      {fail.map((one) => (
        <li key={`n-${one}`}>
          <span className="git-no">
            <Icon name="close" size={14} />
          </span>
          <span className="sr-only">Does not fit: </span>
          <span className="mono">{one}</span>
        </li>
      ))}
    </ul>
  );
}

/** What trying a name found: it fits, or how it does not. */
export function Tried({ fits, words }: { fits: boolean; words: string }) {
  return (
    <p className="git-tried" role="status">
      <span className={fits ? "git-yes" : "git-no"}>
        <Icon name={fits ? "check" : "close"} size={14} />
      </span>
      <span>{words}</span>
    </p>
  );
}

/** A box to try a name or message against a rule, with the answer under it. */
export function TryName({
  name,
  value,
  ticketKeys,
  explain,
}: {
  name: UiRuleName;
  value: unknown;
  ticketKeys: readonly string[];
  explain: Explain;
}) {
  const [text, setText] = useState("");
  const answer = useExplanation(
    text === "" ? undefined : { name, value, ticketKeys: ticketKeys.length === 0 ? undefined : ticketKeys, attempt: text },
    true,
    explain,
  );
  const id = `try-${name}`;
  return (
    <div className="git-try">
      <label htmlFor={id} className="git-try-label">
        {TRY_LABELS[name]}
      </label>
      <input
        id={id}
        className="field edit-input mono"
        type="text"
        value={text}
        placeholder={TRY_PLACEHOLDERS[name]}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
      />
      {answer?.tried === undefined ? null : <Tried fits={answer.tried.fits} words={answer.tried.words} />}
      {answer?.problem === undefined ? null : <p className="edit-problem">{answer.problem}</p>}
    </div>
  );
}

/** A custom pattern's regular expression, folded away: it is for the person who wrote it, not for the first look. */
export function PatternDetails({ pattern }: { pattern: string }) {
  return (
    <details className="git-pattern">
      <summary>Show the regular expression</summary>
      <pre className="mono" tabIndex={0}>
        {pattern}
      </pre>
    </details>
  );
}

function Origin({ origin, locked }: { origin: UiGitRuleView["origin"]; locked: boolean | undefined }) {
  const tag = YOURS_TAG[origin];
  return (
    <>
      {tag === undefined ? null : <span className="conn-yours">{tag}</span>}
      {locked === true ? <LockMark /> : null}
    </>
  );
}

function Rule({ rule, ticketKeys, explain }: { rule: UiGitRuleView; ticketKeys: readonly string[]; explain: Explain | undefined }) {
  return (
    <div className="git-rule" role="group" aria-label={RULE_TITLES[rule.name]}>
      <h3 className="git-rule-title">
        {RULE_TITLES[rule.name]} <Origin origin={rule.origin} locked={rule.locked} />
      </h3>
      {rule.kind === "invalid" ? (
        rule.problems.map((problem) => <ErrorNote key={problem} message={problem} />)
      ) : (
        <>
          <p className="git-sentence">{rule.sentence}</p>
          {rule.pattern === undefined ? null : <PatternDetails pattern={rule.pattern} />}
          <Examples pass={rule.pass} fail={rule.fail} />
          {explain === undefined ? null : <TryName name={rule.name} value={rule.value} ticketKeys={ticketKeys} explain={explain} />}
        </>
      )}
    </div>
  );
}

/** Ticket keys as chips: the page's own quiet outline, no colour, since a key is a name and not a state. */
export function Chips({ items }: { items: readonly string[] }) {
  return (
    <ul className="git-chips">
      {items.map((one) => (
        <li key={one} className="git-chip">
          {one}
        </li>
      ))}
    </ul>
  );
}

function ListGroup({ title, list, children }: { title: string; list: UiGitList; children: React.ReactNode }) {
  return (
    <section className="group" aria-label={title}>
      <h2 className="label group-title">
        {title} <Origin origin={list.origin} locked={list.locked} />
      </h2>
      {list.problem === undefined ? children : <ErrorNote message={list.problem} />}
    </section>
  );
}

/** Which remote uses which account: yours first, then your company's, and the first that matches wins. */
export function AccountsTable({ accounts }: { accounts: UiGitView["accounts"] }) {
  return (
    <div className="conn-table-wrap">
      <table className="conn-table">
        <thead>
          <tr>
            <th scope="col">Remote</th>
            <th scope="col">Account</th>
            <th scope="col">
              <span className="sr-only">Where it came from</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((row) => (
            <tr key={row.remote}>
              <td>{row.remote}</td>
              <td>{row.account}</td>
              <td className="conn-kind">
                <Origin origin={row.origin} locked={row.locked} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The git section's rules, lists and accounts. `explain` is given where the workbench can try a name. */
export function GitRules({ view, explain }: { view: UiGitView; explain?: Explain | undefined }) {
  const ticketKeys = view.ticketKeys?.items ?? [];
  return (
    <>
      {view.ticketKeys === undefined ? null : (
        <ListGroup title="Ticket keys" list={view.ticketKeys}>
          <Chips items={view.ticketKeys.items} />
          <p className="conn-note">A ticket is one of these keys, a dash and a number, such as {view.ticketKeys.items[0] ?? "ABC"}-123.</p>
        </ListGroup>
      )}
      {view.protected === undefined ? null : (
        <ListGroup title="Protected branches" list={view.protected}>
          <ul className="git-list">
            {view.protected.items.map((one) => (
              <li key={one} className="mono">
                {one}
              </li>
            ))}
          </ul>
          <p className="conn-note">
            Jig refuses an agent that commits to, pushes to, merges or rebases onto, renames or deletes one of these. A * stands for any characters.
          </p>
        </ListGroup>
      )}
      {view.rules.length === 0 ? null : (
        <section className="group" aria-label="Naming rules">
          <h2 className="label group-title">Naming rules</h2>
          {view.rules.map((rule) => (
            <Rule key={rule.name} rule={rule} ticketKeys={ticketKeys} explain={explain} />
          ))}
          <p className="conn-note">Jig holds an agent to these when it names a branch or writes a commit message, and the pr tool when it titles a pull request.</p>
        </section>
      )}
      {view.accounts.length === 0 ? null : (
        <section className="group" aria-label="Accounts">
          <h2 className="label group-title">
            Accounts <span className="num">{view.accounts.length}</span>
          </h2>
          <AccountsTable accounts={view.accounts} />
          <p className="conn-note">A remote is used with the first account whose pattern matches it.</p>
        </section>
      )}
    </>
  );
}
