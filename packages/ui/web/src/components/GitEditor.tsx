// The form of the git section: the base branch, the protected branches, the ticket keys, the three naming rules and the
// accounts. A rule is written as a template (formats, "starts with a ticket", lines it must not contain) and the server says
// what it means while it is typed, as a sentence with names that fit and names that do not; "Use a custom pattern instead"
// takes a regular expression of one's own. It never writes by itself: it opens the same review as the other connections
// (a diff, then Save for exactly that review). There is nothing to test, so there is no "Test this draft". Text from the
// server is rendered as text.
import { useMemo, useState } from "react";
import type { UiConnectionForm, UiRuleName } from "../../../src/types.ts";
import { runReview, runSave, serverApi } from "../connection-edit-flow.ts";
import type { EditApi, ReviewEntry, SaveEntry } from "../connection-edit-flow.ts";
import { isFullyLocked, keyOf } from "../connection-edit.ts";
import { useExplanation } from "../connection-git-flow.ts";
import {
  addAccount,
  companyAccounts,
  companyWords,
  draftOf,
  explainRequestFor,
  lockedKey,
  problemsOf,
  RULES,
  removalOf,
  removeAccount,
  setAccount,
  setBase,
  setList,
  setMode,
  setRule,
  startState,
} from "../connection-git.ts";
import type { GitKey, GitState } from "../connection-git.ts";
import { LockMark } from "./ConnectionParts.tsx";
import { Review } from "./ConnectionReview.tsx";
import type { EditorHost } from "./ConnectionReview.tsx";
import { Examples, RULE_TITLES, Tried, TRY_LABELS } from "./GitRules.tsx";
import { Icon } from "./Icon.tsx";

const text = (event: { target: { value: string } }): string => event.target.value;

// Lists as chips ----------------------------------------------------------------------------------------------------------

/** A list of short names as chips, each with a button that takes it out, and a box that adds one (Enter, a comma or leaving the box). */
function ChipEditor({
  id,
  label,
  items,
  disabled,
  problem,
  hint,
  placeholder,
  normalise = (one) => one.trim(),
  locked,
  onChange,
}: {
  id: string;
  label: string;
  items: readonly string[];
  disabled: boolean;
  problem: string | undefined;
  hint?: string;
  placeholder: string;
  normalise?: (text: string) => string;
  locked: boolean;
  onChange: (items: string[]) => void;
}) {
  const [typed, setTyped] = useState("");
  const add = (value: string): void => {
    const names = value.split(",").map(normalise).filter((one) => one !== "" && !items.includes(one));
    if (names.length > 0) onChange([...items, ...new Set(names)]);
    setTyped("");
  };
  return (
    <div className="edit-row">
      <label className="edit-label" htmlFor={id}>
        {label}
        {locked ? <LockMark /> : null}
      </label>
      <div className="edit-control">
        {items.length === 0 ? null : (
          <ul className="git-chips" aria-label={label}>
            {items.map((one) => (
              <li key={one} className="git-chip">
                {one}
                <button
                  type="button"
                  className="btn btn-icon"
                  aria-label={`Remove ${one}`}
                  disabled={disabled}
                  onClick={() => onChange(items.filter((other) => other !== one))}
                >
                  <Icon name="close" size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="git-add">
          <input
            id={id}
            className="field edit-input mono"
            type="text"
            value={typed}
            disabled={disabled}
            placeholder={placeholder}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={problem === undefined ? undefined : true}
            onChange={(event) => {
              const value = text(event);
              if (value.includes(",")) add(value);
              else setTyped(value);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              add(typed);
            }}
            onBlur={() => add(typed)}
          />
          <button type="button" className="btn" disabled={disabled || typed.trim() === ""} onClick={() => add(typed)}>
            Add
          </button>
        </div>
        {hint === undefined ? null : <p className="edit-hint">{hint}</p>}
        {problem === undefined ? null : <p className="edit-problem">{problem}</p>}
      </div>
    </div>
  );
}

// One rule ------------------------------------------------------------------------------------------------------------------

/** One line of a list the person types a line at a time (the formats of a branch rule, the lines a message must not contain). */
function LineRows({
  name,
  lines,
  disabled,
  problems,
  placeholder,
  addLabel,
  onChange,
}: {
  name: string;
  lines: readonly string[];
  disabled: boolean;
  problems: ReadonlyMap<number, string>;
  placeholder: string;
  addLabel: string;
  onChange: (lines: string[]) => void;
}) {
  return (
    <>
      <div className="git-rows">
        {lines.map((line, index) => (
          <div key={index}>
            <div className="git-row">
              <input
                className="field edit-input mono"
                type="text"
                aria-label={`${name} ${index + 1}`}
                value={line}
                disabled={disabled}
                placeholder={placeholder}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-invalid={problems.has(index) ? true : undefined}
                onChange={(event) => onChange(lines.map((one, at) => (at === index ? text(event) : one)))}
              />
              <button
                type="button"
                className="btn btn-icon"
                aria-label={`Remove ${name.toLowerCase()} ${index + 1}`}
                disabled={disabled}
                onClick={() => onChange(lines.filter((_, at) => at !== index))}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
            {problems.has(index) ? <p className="edit-problem">{problems.get(index)}</p> : null}
          </div>
        ))}
      </div>
      {disabled ? null : (
        <p className="edit-add">
          <button type="button" className="btn" onClick={() => onChange([...lines, ""])}>
            {addLabel}
          </button>
        </p>
      )}
    </>
  );
}

/** What the server found wrong with each format, by the row it is on (a blank row is not sent, so it has no answer). */
function formatProblemsByRow(formats: readonly string[], answers: readonly (string | null)[] | undefined): Map<number, string> {
  const found = new Map<number, string>();
  let sent = 0;
  for (const [row, format] of formats.entries()) {
    if (format.trim() === "") continue;
    const said = answers?.[sent];
    sent += 1;
    if (typeof said === "string") found.set(row, `This format ${said}.`);
  }
  return found;
}

function RuleEditor({
  name,
  form,
  state,
  api,
  canExplain,
  problem,
  onChange,
}: {
  name: UiRuleName;
  form: UiConnectionForm;
  state: GitState;
  api: EditApi;
  canExplain: boolean;
  problem: string | undefined;
  onChange: (next: GitState) => void;
}) {
  const rule = state.rules[name];
  const [attempt, setAttempt] = useState("");
  const locked = lockedKey(form, name);
  const said = useExplanation(explainRequestFor(state, name, attempt), canExplain, api.explain);
  const company = form.defaults[name] as Record<string, unknown> | string | undefined;
  const requiredByCompany = typeof company === "object" && company !== null && company.startsWith === "ticket";
  const id = `f-${name}`;
  const set = (patch: Parameters<typeof setRule>[2]): void => onChange(setRule(state, name, patch));
  return (
    <div className="edit-row">
      <span className="edit-label" id={`${id}-label`}>
        {RULE_TITLES[name]}
        {locked ? <LockMark /> : null}
      </span>
      <div className="edit-control" role="group" aria-labelledby={`${id}-label`}>
        {rule.mode === "none" ? <p className="edit-hint git-none">No rule. Agents may name these as they like.</p> : null}
        {rule.mode === "template" && name === "branchName" ? (
          <>
            <LineRows
              name="Format"
              lines={rule.formats}
              disabled={locked}
              problems={formatProblemsByRow(rule.formats, said?.formatProblems)}
              placeholder="feature/{ticket}[-{word}]"
              addLabel="Add a format"
              onChange={(formats) => set({ formats })}
            />
            <p className="edit-hint">
              A format is a name with <span className="mono">{"{ticket}"}</span>, <span className="mono">{"{number}"}</span>,{" "}
              <span className="mono">{"{word}"}</span> or <span className="mono">{"{words}"}</span> in it; the rest is written as it is. Square brackets make a
              part optional, and <span className="mono">...</span> after one lets it repeat.
            </p>
          </>
        ) : null}
        {rule.mode === "template" && name !== "branchName" ? (
          <>
            <label className="git-check">
              <input type="checkbox" checked={rule.ticket} disabled={locked || requiredByCompany} onChange={(event) => set({ ticket: event.target.checked })} />
              Starts with a ticket
            </label>
            {requiredByCompany ? <p className="edit-hint">Your company requires this.</p> : null}
            {name === "commitMessage" ? (
              <>
                <p className="edit-hint">Lines it must not contain, in any case and anywhere:</p>
                <LineRows
                  name="Line"
                  lines={rule.forbid}
                  disabled={locked}
                  problems={new Map()}
                  placeholder="Co-authored-by"
                  addLabel="Add a line"
                  onChange={(forbid) => set({ forbid })}
                />
              </>
            ) : null}
          </>
        ) : null}
        {rule.mode === "custom" ? (
          <>
            <input
              id={id}
              className="field edit-input mono"
              type="text"
              aria-label={`${RULE_TITLES[name]}: the pattern`}
              value={rule.pattern}
              disabled={locked}
              placeholder="^PROJ-\d+"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-invalid={problem === undefined ? undefined : true}
              onChange={(event) => set({ pattern: text(event) })}
            />
            <p className="edit-hint">A regular expression the whole text is tested against. A template says what it means; use this only when one cannot.</p>
          </>
        ) : null}
        {problem === undefined ? null : <p className="edit-problem">{problem}</p>}
        {rule.mode !== "none" && said?.problem !== undefined && problem === undefined ? <p className="edit-problem">{said.problem}</p> : null}
        {said?.sentence === undefined ? null : <p className="git-sentence">{said.sentence}</p>}
        {said === undefined ? null : <Examples pass={said.pass} fail={said.fail} />}
        {rule.mode !== "none" && !canExplain ? (
          <p className="edit-hint">This workbench cannot show examples while you type. The review checks the rule.</p>
        ) : null}
        {rule.mode !== "none" && canExplain ? (
          <div className="git-try">
            <label className="git-try-label" htmlFor={`${id}-try`}>
              {TRY_LABELS[name]}
            </label>
            <input
              id={`${id}-try`}
              className="field edit-input mono"
              type="text"
              value={attempt}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(event) => setAttempt(text(event))}
            />
            {attempt === "" || said?.tried === undefined ? null : <Tried fits={said.tried.fits} words={said.tried.words} />}
          </div>
        ) : null}
        {typeof company === "string" || (company !== undefined && rule.mode !== "none") ? (
          <p className="edit-hint">Your company gives {typeof company === "string" ? "a custom pattern" : "part of"} this rule. What you set here is laid over it.</p>
        ) : null}
        {locked ? null : (
          <div className="git-modes">
            {rule.mode === "none" ? (
              <button type="button" className="btn" onClick={() => onChange(setMode(state, name, "template"))}>
                Add a rule
              </button>
            ) : (
              <>
                <button type="button" className="btn" onClick={() => onChange(setMode(state, name, rule.mode === "custom" ? "template" : "custom"))}>
                  {rule.mode === "custom" ? "Use a template instead" : "Use a custom pattern instead"}
                </button>
                <button type="button" className="btn" onClick={() => onChange(setMode(state, name, "none"))}>
                  Remove this rule
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// Accounts ---------------------------------------------------------------------------------------------------------------------

function AccountsEditor({
  form,
  state,
  problems,
  onChange,
}: {
  form: UiConnectionForm;
  state: GitState;
  problems: Record<string, string>;
  onChange: (next: GitState) => void;
}) {
  const locked = lockedKey(form, "accounts");
  const theirs = companyAccounts(form);
  return (
    <section className="group" aria-label="Accounts">
      <h2 className="label group-title">
        Accounts {locked ? <LockMark /> : null}
      </h2>
      {state.accounts.length === 0 && theirs.length === 0 ? <p className="edit-hint">No account is set. Each remote uses the one that is signed in.</p> : null}
      {state.accounts.length === 0 && theirs.length === 0 ? null : (
        <div className="conn-table-wrap">
          <table className="conn-table edit-table">
            <thead>
              <tr>
                <th scope="col">Remote</th>
                <th scope="col">Account</th>
                <th scope="col">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {state.accounts.map((row) => {
                const remoteProblem = problems[`accounts.${row.key}.remote`];
                const accountProblem = problems[`accounts.${row.key}.account`];
                return (
                  <tr key={row.key}>
                    <td>
                      <input
                        className="field edit-input mono"
                        type="text"
                        aria-label="Remote"
                        value={row.remote}
                        disabled={locked}
                        placeholder="github.com:acme/*"
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={remoteProblem === undefined ? undefined : true}
                        onChange={(event) => onChange(setAccount(state, row.key, { remote: text(event) }))}
                      />
                      {remoteProblem === undefined ? null : <p className="edit-problem">{remoteProblem}</p>}
                    </td>
                    <td>
                      <input
                        className="field edit-input mono"
                        type="text"
                        aria-label="Account"
                        value={row.account}
                        disabled={locked}
                        placeholder="acme-work"
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={accountProblem === undefined ? undefined : true}
                        onChange={(event) => onChange(setAccount(state, row.key, { account: text(event) }))}
                      />
                      {accountProblem === undefined ? null : <p className="edit-problem">{accountProblem}</p>}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label={`Remove the account for ${row.remote.trim() === "" ? "this remote" : row.remote.trim()}`}
                        disabled={locked}
                        onClick={() => onChange(removeAccount(state, row.key))}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
              {theirs.map((row) => (
                <tr key={`company-${row.remote}`}>
                  <td>{row.remote}</td>
                  <td>{row.account}</td>
                  <td className="conn-kind">
                    <span className="text-muted">Your company's</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {problems.accounts === undefined ? null : <p className="edit-problem">{problems.accounts}</p>}
      {locked ? null : (
        <p className="edit-add">
          <button type="button" className="btn" onClick={() => onChange(addAccount(state))}>
            Add an account
          </button>
        </p>
      )}
      <p className="edit-hint">A remote is used with the first account whose pattern matches it: yours are tried before your company's. A * stands for any characters.</p>
    </section>
  );
}

// The form --------------------------------------------------------------------------------------------------------------------

const KEY_LABELS: Readonly<Record<"base" | "protected" | "ticketKeys", string>> = {
  base: "Base branch",
  protected: "Protected branches",
  ticketKeys: "Ticket keys",
};

/** The form of the git section, once the server has given it. */
export function GitEditorForm({ form, host, api = serverApi }: { form: UiConnectionForm; host: EditorHost; api?: EditApi }) {
  const [state, setState] = useState<GitState>(() => startState(form));
  const [attempted, setAttempted] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [review, setReview] = useState<ReviewEntry | undefined>();
  const [save, setSave] = useState<SaveEntry>({ running: false });
  const canExplain = host.canExplain === true;
  const draft = useMemo(() => (removing ? removalOf() : draftOf(form, state)), [form, state, removing]);
  const key = keyOf(draft);
  const shown = problemsOf(form, state, attempted);
  const current = review !== undefined && review.key === key ? review : undefined;
  const token = current?.preview?.token;
  const canSave = token !== undefined && current?.preview?.problems.length === 0 && !save.running && !current.running;
  const whole = isFullyLocked(form);

  const change = (next: GitState): void => {
    setState(next);
    setRemoving(false);
    setReview(undefined);
    setSave({ running: false });
  };
  const askReview = (): void => {
    if (whole) return;
    setAttempted(true);
    if (Object.keys(problemsOf(form, state, true)).length > 0) return;
    setSave({ running: false });
    void runReview(draft, api, setReview);
  };
  const askRemoval = (): void => {
    setRemoving(true);
    setSave({ running: false });
    void runReview(removalOf(), api, setReview);
  };
  const doSave = (): void => {
    if (token === undefined) return;
    void runSave(token, api, (entry) => {
      setSave(entry);
      if (entry.saved !== undefined) host.onSaved(entry.saved, removing);
      // A token is used once: after a refusal the review has to be made again.
      else if (entry.error !== undefined) setReview(undefined);
    });
  };

  const hint = (key: GitKey): string | undefined => {
    const given = companyWords(form, key);
    return given === undefined || given === "" ? undefined : `Your company: ${given}`;
  };
  return (
    <form
      className="edit"
      aria-label={state.action === "add" ? "Add git rules" : "Change the git rules"}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        askReview();
      }}
    >
      {whole ? (
        <p className="note-lock">
          <LockMark /> Your company locks the git rules, so your own jig.json cannot change them.
        </p>
      ) : (
        <>
          <section className="group" aria-label="Git">
            <h2 className="label group-title">{state.action === "add" ? "New git rules" : "Git"}</h2>
            <div className="edit-rows">
              <div className="edit-row">
                <label className="edit-label" htmlFor="f-base">
                  {KEY_LABELS.base}
                  {lockedKey(form, "base") ? <LockMark /> : null}
                </label>
                <div className="edit-control">
                  <input
                    id="f-base"
                    className="field edit-input mono"
                    type="text"
                    value={state.base}
                    disabled={lockedKey(form, "base")}
                    placeholder={companyWords(form, "base") ?? "main"}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    aria-invalid={shown.base === undefined ? undefined : true}
                    onChange={(event) => change(setBase(state, text(event)))}
                  />
                  <p className="edit-hint">The branch a pull request goes to when the tool is not told another.</p>
                  {shown.base === undefined ? null : <p className="edit-problem">{shown.base}</p>}
                </div>
              </div>
              <ChipEditor
                id="f-protected"
                label={KEY_LABELS.protected}
                items={state.protected}
                disabled={lockedKey(form, "protected")}
                locked={lockedKey(form, "protected")}
                problem={shown.protected}
                placeholder="main, release/*"
                hint={`Agents cannot commit to, push to, merge into, rename or delete these. A * stands for any characters.${hint("protected") === undefined ? "" : ` ${hint("protected")}`}`}
                onChange={(items) => change(setList(state, "protected", items))}
              />
              <ChipEditor
                id="f-ticketKeys"
                label={KEY_LABELS.ticketKeys}
                items={state.ticketKeys}
                disabled={lockedKey(form, "ticketKeys")}
                locked={lockedKey(form, "ticketKeys")}
                problem={shown.ticketKeys}
                placeholder="ABC"
                normalise={(one) => one.trim().toUpperCase()}
                hint={`The project keys a ticket may start with. With none, any capital-letter key is a ticket.${hint("ticketKeys") === undefined ? "" : ` ${hint("ticketKeys")}`}`}
                onChange={(items) => change(setList(state, "ticketKeys", items))}
              />
            </div>
          </section>
          <section className="group" aria-label="Naming rules">
            <h2 className="label group-title">Naming rules</h2>
            <div className="edit-rows">
              {RULES.map((name) => (
                <RuleEditor key={name} name={name} form={form} state={state} api={api} canExplain={canExplain} problem={shown[name]} onChange={change} />
              ))}
            </div>
            <p className="edit-hint">Jig holds an agent to the branch and commit rules when it runs git, and the pr tool to the title rule. Your own terminal is not held to them.</p>
          </section>
          <AccountsEditor form={form} state={state} problems={shown} onChange={change} />
        </>
      )}
      <div className="edit-actions">
        {whole ? null : (
          <button type="submit" className="btn btn-primary" disabled={review?.running === true}>
            Review changes
          </button>
        )}
        <button type="button" className="btn" onClick={host.onCancel}>
          Cancel
        </button>
        {form.own && form.id !== undefined ? (
          <button type="button" className="btn edit-remove" disabled={review?.running === true} onClick={askRemoval}>
            Remove my git settings
          </button>
        ) : null}
      </div>
      <p className="edit-hint">Nothing is written until you review the changes and press Save.</p>
      {current === undefined ? null : (
        <Review
          entry={current}
          removing={removing}
          save={save}
          canSave={canSave}
          onSave={doSave}
          onBack={() => {
            setReview(undefined);
            setRemoving(false);
          }}
        />
      )}
    </form>
  );
}
