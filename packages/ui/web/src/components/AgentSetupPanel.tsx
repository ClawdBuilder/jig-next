// Setting up or removing one detected agent from the Plugins page: choose the profile (a separate Jig profile by
// default, or the agent's usual one), edit the separate folder, review the exact changes, then Set up or Remove. After
// a separate setup the done banner says once how to sign in and how to start that profile by hand.
import { useState } from "react";
import type { UiAgent, UiSetupPreview } from "../../../src/types.ts";
import type { UiAgentSetupApplied } from "../setup-flow.ts";
import { setupApply, setupPreview, setupServer } from "../setup-flow.ts";
import type { SetupApplyEntry, SetupReviewEntry, SetupServer } from "../setup-flow.ts";
import {
  agentName,
  initialSetupState,
  profileInfoOf,
  profileSentence,
  profileTitle,
  setupRequestOf,
  shownDir,
} from "../setup.ts";
import type { ProfileChoice, SetupMode } from "../setup.ts";
import { Diff } from "./ConnectionReview.tsx";
import { Icon } from "./Icon.tsx";
import { NextSteps } from "./SetupParts.tsx";
import { ErrorNote, Loading } from "./ui.tsx";

export interface ProfileStepProps {
  agent: UiAgent;
  profile: ProfileChoice;
  dir: string;
  onProfile: (choice: ProfileChoice) => void;
  onDir: (dir: string) => void;
  onReview: () => void;
  onClose: () => void;
  running?: boolean;
  error?: string;
}

/** Step 1: the two profile choices, each with one plain sentence, and the separate profile's folder field. */
export function ProfileStep({
  agent,
  profile,
  dir,
  onProfile,
  onDir,
  onReview,
  onClose,
  running = false,
  error,
}: ProfileStepProps) {
  const info = profileInfoOf(agent);
  const name = agentName(agent.agent);
  const locked = info.locked === true;
  const radioName = `setup-profile-${agent.agent}`;
  const fieldId = `setup-dir-${agent.agent}`;
  return (
    <section className="group setup-panel" aria-label={`Set up ${name}`} aria-busy={running}>
      <h2 className="label group-title">
        {agent.setUp === true ? `Update setup for ${name}` : `Set up ${name}`}
      </h2>
      {locked ? (
        <p className="note-lock">
          <Icon name="lock" size={14} />
          <span>Your company locks this profile folder, so it cannot be changed here.</span>
        </p>
      ) : null}
      <div className="setup-choices" role="radiogroup" aria-label={`Profile for ${name}`}>
        <label className="setup-choice" data-disabled={locked ? "true" : undefined}>
          <input
            type="radio"
            name={radioName}
            value="separate"
            checked={profile === "separate"}
            disabled={locked}
            onChange={() => onProfile("separate")}
          />
          <span className="setup-choice-body">
            <span className="setup-choice-title">{profileTitle("separate")}</span>
            <span className="setup-choice-dir mono">{shownDir(info.separateDir)}</span>
            <span className="setup-choice-note">{profileSentence(agent.agent, "separate")}</span>
          </span>
        </label>
        <label className="setup-choice" data-disabled={locked ? "true" : undefined}>
          <input
            type="radio"
            name={radioName}
            value="usual"
            checked={profile === "usual"}
            disabled={locked}
            onChange={() => onProfile("usual")}
          />
          <span className="setup-choice-body">
            <span className="setup-choice-title">{profileTitle("usual")}</span>
            <span className="setup-choice-dir mono">{shownDir(info.usualDir)}</span>
            <span className="setup-choice-note">{profileSentence(agent.agent, "usual")}</span>
          </span>
        </label>
      </div>
      {profile === "separate" ? (
        <div className="edit-row setup-folder">
          <label className="edit-label" htmlFor={fieldId}>
            Profile folder
          </label>
          <div className="edit-control">
            <input
              id={fieldId}
              className="field edit-input mono"
              type="text"
              value={dir}
              disabled={locked}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={shownDir(info.separateDir)}
              onChange={(event) => onDir(event.target.value)}
            />
            <p className="edit-hint">
              Absolute, or starting with ~/. Default: <span className="mono">{shownDir(info.separateDir)}</span>. A new folder
              is created private.
            </p>
          </div>
        </div>
      ) : null}
      <ErrorNote message={error} />
      <div className="edit-actions">
        <button type="button" className="btn btn-primary" disabled={running} onClick={onReview}>
          {running ? "Checking…" : "Review"}
        </button>
        <button type="button" className="btn" disabled={running} onClick={onClose}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export interface ReviewStepProps {
  review: SetupReviewEntry;
  apply: SetupApplyEntry;
  mode: SetupMode;
  onApply: () => void;
  onBack: () => void;
  onClose: () => void;
}

/** Step 2: the exact list of changes, the jig.json diff, warnings and problems, then Set up or Remove. */
export function ReviewStep({ review, apply, mode, onApply, onBack, onClose }: ReviewStepProps) {
  const preview: UiSetupPreview | undefined = review.preview;
  const busy = review.running || apply.running;
  const removing = mode === "remove" || preview?.action === "remove";
  const jigChange = preview?.jigConfigChange;
  const allChanges =
    preview === undefined
      ? []
      : [
          ...preview.changes,
          ...(jigChange === undefined
            ? []
            : [
                {
                  kind: jigChange.kind ?? "merge",
                  target: jigChange.file,
                  summary: jigChange.summary ?? `${jigChange.remove === true ? "Forget" : "Remember"} ${jigChange.key}`,
                },
              ]),
        ];
  const zeroChanges = preview !== undefined && allChanges.length === 0 && preview.problems.length === 0;
  const canApply =
    preview !== undefined &&
    preview.token !== undefined &&
    preview.problems.length === 0 &&
    allChanges.length > 0 &&
    !busy &&
    apply.error === undefined;
  return (
    <section className="group edit-review setup-review" aria-label="Review agent setup" aria-busy={busy}>
      <h2 className="label group-title">{removing ? "Review: remove setup" : "Review changes"}</h2>
      {review.running ? <Loading what="the setup changes" /> : null}
      <ErrorNote message={review.error} />
      {preview === undefined
        ? null
        : preview.problems.map((problem) => <ErrorNote key={problem} message={problem} />)}
      {preview === undefined
        ? null
        : preview.warnings.map((warning) => (
            <p key={warning} className="note-ask">
              <Icon name="alert" size={16} />
              <span>{warning}</span>
            </p>
          ))}
      {allChanges.length === 0 ? null : (
        <ul className="setup-changes" aria-label="Planned changes">
          {allChanges.map((change, index) => (
            <li key={`${change.target}:${index}`} className="setup-change">
              <p className="setup-change-head">
                <span className="setup-change-kind">{change.kind}</span>
                <span className="mono setup-change-target">{change.target}</span>
              </p>
              <p className="setup-change-summary">{change.summary}</p>
            </li>
          ))}
        </ul>
      )}
      {preview?.jigConfigChange?.diff === undefined || preview.jigConfigChange.diff === "" ? null : (
        <Diff text={preview.jigConfigChange.diff} />
      )}
      {zeroChanges ? (
        <p className="edit-hint">
          {removing
            ? "Nothing to remove: no setup is recorded for this agent."
            : "Nothing to change: Jig is already set up in this profile."}
        </p>
      ) : null}
      {zeroChanges && preview?.nextSteps !== undefined ? <NextSteps steps={preview.nextSteps} /> : null}
      <ErrorNote message={apply.error} />
      <div className="edit-actions">
        {zeroChanges ? (
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canApply}
            aria-busy={apply.running}
            onClick={onApply}
          >
            {apply.running ? (removing ? "Removing…" : "Setting up…") : removing ? "Remove" : "Set up"}
          </button>
        )}
        <button type="button" className="btn" disabled={apply.running} onClick={onBack}>
          Back
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export function AgentSetupPanel({
  agent,
  mode,
  api = setupServer,
  onApplied,
  onClose,
}: {
  agent: UiAgent;
  mode: SetupMode;
  api?: SetupServer;
  onApplied: (applied: UiAgentSetupApplied) => void;
  onClose: () => void;
}) {
  const initial = initialSetupState(agent);
  const [profile, setProfile] = useState<ProfileChoice>(initial.profile);
  const [dir, setDir] = useState(initial.dir);
  const [step, setStep] = useState<"choose" | "confirm" | "review">(mode === "remove" ? "confirm" : "choose");
  const [review, setReview] = useState<SetupReviewEntry>({ running: false });
  const [apply, setApply] = useState<SetupApplyEntry>({ running: false });
  const name = agentName(agent.agent);

  const begin = (): void => {
    setApply({ running: false });
    setStep("review");
    void setupPreview(setupRequestOf(agent, { profile, dir }, "install"), api, setReview);
  };
  const beginRemove = (): void => {
    setApply({ running: false });
    setStep("review");
    void setupPreview(setupRequestOf(agent, { profile, dir }, "remove"), api, setReview);
  };
  const back = (): void => {
    setApply({ running: false });
    setReview({ running: false });
    setStep(mode === "remove" ? "confirm" : "choose");
  };
  const runApply = (): void => {
    const token = review.preview?.token;
    if (token === undefined || review.preview?.problems.length !== 0) return;
    void setupApply(token, api, (entry) => {
      setApply(entry);
      if (entry.applied !== undefined) onApplied(entry.applied);
    });
  };

  if (step === "confirm") {
    return (
      <section className="group setup-panel" aria-label={`Remove setup for ${name}`}>
        <h2 className="label group-title">Remove setup for {name}</h2>
        <p className="edit-hint">
          Takes out what setup changed for {name}. Your profile folder and anything you changed since are kept.
        </p>
        <div className="edit-actions">
          <button type="button" className="btn btn-primary" onClick={beginRemove}>
            Review
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    );
  }
  if (step === "choose") {
    return (
      <ProfileStep
        agent={agent}
        profile={profile}
        dir={dir}
        onProfile={setProfile}
        onDir={setDir}
        onReview={begin}
        onClose={onClose}
        running={review.running}
        {...(review.error === undefined ? {} : { error: review.error })}
      />
    );
  }
  return (
    <ReviewStep
      review={review}
      apply={apply}
      mode={mode}
      onApply={runApply}
      onBack={back}
      onClose={onClose}
    />
  );
}
