// "Look in browser": the preview as a page on this machine with buttons, opened in the person's browser while their tool
// call waits. The page's address goes to the browser opener and nowhere else.
import type { ApprovalDecision, Runtime } from "@clawdbuilder/jig-runtime";
import type { PendingApproval } from "./approval-state.ts";

/** How often a waiting call says it is still waiting, so a client that resets its timeout on progress keeps waiting. */
const HEARTBEAT_MS = 15_000;
const WAITING = "Waiting for your answer on the page Jig opened in your browser.";

export interface LookDeps {
    runtime: Runtime;
    openBrowser(url: string): Promise<boolean>;
    /** How long the page lives. Default: the preview server's. */
    ttlMs?: number | undefined;
}

export type Looked =
    | { decision: ApprovalDecision }
    | { refusal: { errorKind: "no-screen" | "internal"; reason: string } };

export async function look(
    deps: LookDeps,
    pending: PendingApproval,
    signal: AbortSignal,
    progress: ((text: string) => void) | undefined,
): Promise<Looked> {
    const { request } = pending;
    let session: Awaited<ReturnType<Runtime["previews"]["open"]>>;
    try {
        session = await deps.runtime.previews.open({
            preview: request.preview,
            header: request.header,
            approval: { allowSession: pending.allowSession },
            ...(deps.ttlMs === undefined ? {} : { ttlMs: deps.ttlMs }),
        });
    } catch {
        return { refusal: { errorKind: "internal", reason: "Jig could not serve the preview page" } };
    }
    let heartbeat: NodeJS.Timeout | undefined;
    try {
        const answer = session.waitForAnswer(signal);
        // An opener that fails or never settles must not leave the call waiting on it.
        const opened =
            signal.aborted ||
            (await Promise.race([deps.openBrowser(session.url).catch(() => false), answer.then(() => true)]));
        if (!opened) {
            const reason =
                "Jig could not open a browser to show the preview; call the tool again and answer in the form";
            return { refusal: { errorKind: "no-screen", reason } };
        }
        if (progress !== undefined) {
            progress(WAITING);
            heartbeat = setInterval(() => progress(WAITING), HEARTBEAT_MS);
        }
        return { decision: (await answer).decision };
    } finally {
        clearInterval(heartbeat);
        session.close();
    }
}
