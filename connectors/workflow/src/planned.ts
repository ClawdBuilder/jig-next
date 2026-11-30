// Plan, preview, run. Each action first works out what it would do (checks the input, reads the state, builds what the
// person would see and a digest of it), and only then does it. The same plan serves two callers: `preview`, which Jig
// shows when a call asks, and `execute`, which plans again and refuses when the plan is not the one the person saw.
import type { Facts, Preview, StageDoneEvent } from "@clawdbuilder/jig-protocol";
import { RefusedError } from "@clawdbuilder/jig-runtime";

/** What an action gives back. */
export interface Reply {
    text: string;
    data?: unknown;
    facts?: Facts;
    /** A stage move, announced as `JIG_EVENTS.stageDone`. */
    move?: StageDoneEvent;
}

/** What a call will do, worked out before it is done. */
export interface Planned {
    preview: Preview;
    /** Runs only with the person's yes to this preview: the call must have asked, and been shown this fingerprint. */
    needsApproval: boolean;
    run(): Promise<Reply>;
}

/** A plan for an action that runs without asking: its preview is one line. */
export function plain(summary: string, run: () => Promise<Reply> | Reply): Planned {
    return { preview: { summary }, needsApproval: false, run: async () => run() };
}

/**
 * Refuses to run a plan the person did not approve as it is now: one that needs a yes and was not asked, or one whose
 * fingerprint differs from the preview the person saw.
 */
export function checkApproved(seen: Preview | undefined, planned: Planned, label: string): void {
    if (planned.needsApproval && seen === undefined) {
        throw new RefusedError(
            `${label} needs the person's yes, and this call did not ask. Nothing was changed; call it again.`,
        );
    }
    const changed = seen !== undefined && (seen.fingerprint !== undefined || planned.needsApproval);
    if (changed && seen.fingerprint !== planned.preview.fingerprint) {
        throw new RefusedError(
            `${label}: changed since the preview. Nothing was changed; call it again to see the new one.`,
        );
    }
}
