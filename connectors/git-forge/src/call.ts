// Plan, preview, run. Each action works out what it would do (checks the input, reads the state, builds the text the
// person would see, and a digest of it), and only then does it. The same plan serves two callers:
//   - `preview`, which Jig shows to the person when a call asks;
//   - `execute`, which plans again, refuses when the plan differs from the one the person saw, and runs it.
// So whatever changed while the person was reading (a new commit, a moved head, another origin) is caught, not sent.
//
// Everything a plan reaches comes with its `Call`: the working folder and the Jig API of this call. Nothing is kept
// between calls.
import type { Facts, JigApi, Preview } from "@clawdbuilder/jig-protocol";
import { RefusedError } from "@clawdbuilder/jig-runtime";
import { createHash } from "node:crypto";
import { gitSettings } from "./config.ts";
import type { GitSettings } from "./config.ts";
import { previewChanged } from "./kit.ts";

/** What every action is given. */
export interface Call {
    /** The working folder of this call: where the repository is looked for. */
    cwd: string;
    jig: JigApi;
    signal: AbortSignal | undefined;
    /** The `git` section as it was when the call began. */
    settings: GitSettings;
}

export function callOf(cwd: string, jig: JigApi, signal: AbortSignal | undefined): Call {
    return { cwd, jig, signal, settings: gitSettings(jig) };
}

/**
 * The call for the one read that follows a lost reply. A cancelled call has an aborted signal, and the check must still
 * run: it is how we learn whether the request went through before it was cancelled.
 */
export function afterwards(call: Call): Call {
    return { ...call, signal: undefined };
}

/** What an action gives back to the model. */
export interface Reply {
    text: string;
    /** Named numbers or short codes for this call's record. */
    facts?: Facts;
    /** Structured data. Never needed to understand `text`. */
    data?: unknown;
}

/** What a call will do, worked out before it is done. */
export interface Planned {
    preview: Preview;
    run(): Promise<Reply>;
}

/** The SHA-256 digest of whatever was shown to the person. Equal digests mean the same plan. */
export function digest(...parts: readonly unknown[]): string {
    return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** A preview for the review screen: one summary line and the text to read. */
export function reviewPreview(
    summary: string,
    body: string,
    fingerprint: string,
    format: Preview["format"] = "markdown",
): Preview {
    return { summary, body, format, fingerprint };
}

/** A plan for an action that changes nothing: the preview is one line. */
export function readOnly(summary: string, run: () => Promise<Reply>): Planned {
    return { preview: { summary }, run };
}

/**
 * Refuses to run when the person approved a preview and the call would now do something else. When the call did not
 * ask, there is no approved preview and there is nothing to compare.
 */
export function checkUnchanged(seen: Preview | undefined, planned: Planned, label: string): void {
    if (seen?.fingerprint === undefined) return;
    if (seen.fingerprint !== planned.preview.fingerprint) throw new RefusedError(previewChanged(label));
}
