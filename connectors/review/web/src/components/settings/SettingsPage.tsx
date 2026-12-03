import { fetchPasskeys, fetchSettings, registerPasskey, removePasskey, updateReviewSettings } from "@web/api.js";
import { Button, TopBar } from "@web/components/ui/index.js";
import { describePasskeyError, supportsPasskeys } from "@web/passkeys.js";
import type { PasskeyListPayload, ReviewSettings } from "@web/types.js";
import type { FC } from "react";
import { useCallback, useEffect, useState } from "react";

/**
 * Review settings, and the passkeys that can approve a review: each with its SHA-256 fingerprint, and a button to remove it.
 * Registering and removing a passkey are each confirmed in the agent session, so this page only asks.
 */
export const SettingsPage: FC<{ activeReviewId?: string }> = ({ activeReviewId }) => {
  const [settings, setSettings] = useState<ReviewSettings>();
  const [passkeys, setPasskeys] = useState<PasskeyListPayload>();
  const [notice, setNotice] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      setSettings(await fetchSettings());
      setPasskeys(await fetchPasskeys());
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Unable to load settings.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (next: Partial<ReviewSettings>): Promise<void> => {
    await updateReviewSettings(next);
    setSettings((current) => (current === undefined ? current : { ...current, ...next }));
  };

  const act = async (action: () => Promise<string | undefined>): Promise<void> => {
    setIsBusy(true);
    setNotice(undefined);

    try {
      setNotice(await action());
      await load();
    } catch (cause) {
      setNotice(describePasskeyError(cause));
    } finally {
      setIsBusy(false);
    }
  };

  if (settings === undefined || passkeys === undefined) {
    return (
      <>
        <TopBar activeReviewId={activeReviewId} current="settings" />
        <p className="loading" role="status">
          {notice ?? "Loading settings…"}
        </p>
      </>
    );
  }

  return (
    <>
      <TopBar activeReviewId={activeReviewId} current="settings" />
      <main className="view" id="main">
        <header className="view-head">
          <h1 className="view-title">Settings</h1>
        </header>
        <section aria-labelledby="settings-review" className="settings-section">
          <h2 className="label" id="settings-review">
            Review
          </h2>
          <div className="settings-row">
            <label className="check" htmlFor="diff-view">
              Diff view
            </label>
            <select
              className="field"
              id="diff-view"
              onChange={(event) => {
                void change({ diffView: event.target.value === "unified" ? "unified" : "split" });
              }}
              value={settings.diffView}
            >
              <option value="split">Split</option>
              <option value="unified">Unified</option>
            </select>
          </div>
        </section>
        <section aria-labelledby="settings-passkeys" className="settings-section">
          <h2 className="label" id="settings-passkeys">
            Passkeys
          </h2>
          <p className="prose">
            A passkey approves a review here, and the agent cannot make its signature. A key is stored only after you confirm its
            fingerprint in your agent session, where Jig asks you, and removing one is confirmed there too.
          </p>
          {passkeys.problem === undefined ? undefined : (
            <p className="note note-deny">{passkeys.problem}. No passkey is used until it is fixed or deleted.</p>
          )}
          {passkeys.problems.map((problem) => (
            <p className="note note-ask" key={problem}>
              {problem}
            </p>
          ))}
          {passkeys.passkeys.length === 0 ? (
            <p className="muted">No passkey is registered.</p>
          ) : (
            <ul className="passkeys">
              {passkeys.passkeys.map((key) => (
                <li key={key.fingerprint}>
                  <div>
                    <code>{formatFingerprint(key.fingerprint)}</code>
                    <div className="muted">
                      {key.algorithm} · registered {formatDateTime(key.createdAt)}
                      {key.lastUsedAt === undefined ? "" : ` · last used ${formatDateTime(key.lastUsedAt)}`}
                    </div>
                  </div>
                  <Button
                    aria-label={`Remove passkey ${formatFingerprint(key.fingerprint).slice(0, 8)}`}
                    disabled={isBusy}
                    onClick={() => {
                      void act(async () => {
                        setNotice("Confirm the removal in your agent session: Jig asks you there.");
                        const outcome = await removePasskey(key.fingerprint);

                        return outcome.ok ? "Passkey removed." : outcome.message;
                      });
                    }}
                    small
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="settings-row register-row">
            <Button
              disabled={isBusy || passkeys.problem !== undefined || !supportsPasskeys()}
              onClick={() => {
                void act(async () => {
                  setNotice("Create the passkey in the prompt, then confirm its fingerprint in your agent session.");
                  await registerPasskey();

                  return "Passkey registered.";
                });
              }}
              variant="primary"
            >
              Register a passkey
            </Button>
            {supportsPasskeys() ? undefined : <span className="chip chip-deny">This browser has no passkey support.</span>}
          </div>
          {notice === undefined ? undefined : (
            <p className="note note-plain" role="status">
              {notice}
            </p>
          )}
        </section>
      </main>
    </>
  );
};

/** The fingerprint in groups of eight digits, as Jig shows it in the agent session, so the two can be compared by eye. */
export function formatFingerprint(fingerprint: string): string {
  return (fingerprint.match(/.{1,8}/g) ?? []).join(" ");
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}
