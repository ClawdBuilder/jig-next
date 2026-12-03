import { Button } from "@web/components/ui/index.js";
import type { FC } from "react";

import type { ApprovalState } from "./useApproval.js";

type ApprovalPanelProps = {
  onApprove: () => void;
  onApproveWithoutPasskey: () => void;
  onRegister: () => void;
  onReset: () => void;
  state: ApprovalState;
};

/**
 * Shows what the approval is waiting for: the passkey prompt, the agent session's question, a choice when no passkey is registered, or why
 * it failed.
 */
export const ApprovalPanel: FC<ApprovalPanelProps> = ({ onApprove, onApproveWithoutPasskey, onRegister, onReset, state }) => {
  if (state.step === "idle") {
    return undefined;
  }

  if (state.step === "working") {
    return (
      <p className="note note-plain" role="status">
        {state.message}
      </p>
    );
  }

  if (state.step === "done") {
    return (
      <p className="note note-allow" role="status">
        Approved {state.method === "passkey" ? "with your passkey" : "and confirmed in your agent session"}.
      </p>
    );
  }

  if (state.step === "failed") {
    return (
      <div className="note note-deny" role="alert">
        <p>{state.message}</p>
        <div className="modal-actions">
          {state.canTryAgain ? <Button onClick={onApprove}>Try again</Button> : undefined}
          <Button onClick={onReset} variant="quiet">
            Dismiss
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="note note-ask">
      <p>
        <b>No passkey is registered on this machine.</b>
      </p>
      <p>
        A passkey (Windows Hello or Touch ID) lets you approve here, and the agent cannot make your signature. Jig shows the key&apos;s
        fingerprint in your agent session and asks you to confirm it before it is stored.
      </p>
      {state.problem === undefined ? undefined : <p>Cannot register: {state.problem}.</p>}
      {state.hasBrowserSupport ? undefined : <p>This browser has no passkey support.</p>}
      <div className="modal-actions">
        {state.canRegister && state.hasBrowserSupport ? (
          <Button onClick={onRegister} variant="approve">
            Register a passkey and approve
          </Button>
        ) : undefined}
        <Button onClick={onApproveWithoutPasskey}>Approve without a passkey</Button>
        <Button onClick={onReset} variant="quiet">
          Cancel
        </Button>
      </div>
      <p>
        &quot;Approve without a passkey&quot; approves nothing by itself: the agent is told, and Jig asks you to approve the change in
        your agent session.
      </p>
    </div>
  );
};
