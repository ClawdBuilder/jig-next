// Pieces the agent setup flow shows: the copyable steps after setting up a separate profile (sign in once, then start
// the agent by hand), any adapter install commands, and the confirmation banner after an apply.
import type { UiSetupNextSteps } from "../../../src/types.ts";
import type { UiAgentSetupApplied } from "../setup-flow.ts";
import { Icon } from "./Icon.tsx";
import { CopyCommand } from "./ui.tsx";

/** What the person does once after setup: sign-in, hand launch, adapter commands and notes. */
export function NextSteps({ steps }: { steps: UiSetupNextSteps }) {
  return (
    <div className="setup-next">
      {steps.about === undefined ? null : <p className="setup-next-about">{steps.about}</p>}
      {(steps.commands ?? []).length === 0 ? null : (
        <ol className="setup-steps" aria-label="Commands to run">
          {(steps.commands ?? []).map((command) => (
            <li key={command} className="setup-command">
              <CopyCommand command={command} />
            </li>
          ))}
        </ol>
      )}
      {steps.signInCommand === undefined ? null : (
        <p className="setup-command setup-signin">
          <span className="text-muted">Sign in once</span>
          <CopyCommand command={steps.signInCommand} />
          {steps.signInThen === undefined ? null : <span className="setup-then">{steps.signInThen}</span>}
        </p>
      )}
      {steps.launchCommand === undefined ? null : (
        <p className="setup-command setup-launch">
          <span className="text-muted">Start it by hand</span>
          <CopyCommand command={steps.launchCommand} />
        </p>
      )}
      {(steps.notes ?? []).map((note) => (
        <p key={note} className="setup-note">
          {note}
        </p>
      ))}
    </div>
  );
}

/** The banner after a setup or removal was applied: what was written, where the old jig.json is kept, and next steps. */
export function SetupDone({ applied, onDismiss }: { applied: UiAgentSetupApplied; onDismiss: () => void }) {
  return (
    <div className="note-saved setup-done" role="status">
      <span className="conn-test-ok">
        <Icon name="check" size={16} />
      </span>
      <div className="setup-done-body">
        <span>{applied.message}</span>
        {applied.history === undefined ? null : (
          <span className="note-more">
            The old jig.json is kept in <span className="mono">{applied.history}</span>.
          </span>
        )}
        {applied.nextSteps === undefined ? null : <NextSteps steps={applied.nextSteps} />}
      </div>
      <button type="button" className="btn btn-icon" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
