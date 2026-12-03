// "Look in browser": the preview as a page on this machine with buttons, opened in the person's browser while their tool
// call waits. The page's address goes to the browser opener and nowhere else.
//
// Buttons on a local page are only as good as the wall between the agent's shell and loopback, which an OS sandbox
// keeps. Where there is none, the gateway shows the page without buttons (`showPreview`) and asks again in the form.
import type { ApprovalDecision, Runtime } from "@clawdbuilder/jig-runtime";
import type { PendingApproval } from "./approval-state.ts";

/** How often a waiting call says it is still waiting, so a client that resets its timeout on progress keeps waiting. */
export const HEARTBEAT_MS = 15_000;
const WAITING = "Waiting for your answer on the page Jig opened in your browser.";
/** How long a view-only page waits for the browser opener before the form is asked again without it. */
const OPEN_WAIT_MS = 10_000;
export const PREVIEW_SHOWN = "(The whole preview is open in your browser, to read only. Answer here.)";
export const PREVIEW_NOT_SHOWN = "(Jig could not open the preview in a browser. Answer here, or choose Don't.)";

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

/** A view-only page: what the form says about it, and how to close it once the question is settled. */
export interface Shown {
    note: string;
    release?: () => void;
}

/** Whether the opener said it opened the page, within `OPEN_WAIT_MS` and before the wait is aborted. */
async function opened(deps: LookDeps, url: string, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    const gaveUp = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), OPEN_WAIT_MS);
        onAbort = () => resolve(false);
        signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
        return await Promise.race([deps.openBrowser(url).catch(() => false), gaveUp]);
    } finally {
        clearTimeout(timer);
        if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    }
}

/** The preview as a page with no buttons, opened in the person's browser. It answers nothing: the form asks again. */
export async function showPreview(deps: LookDeps, pending: PendingApproval, signal: AbortSignal): Promise<Shown> {
    const { request } = pending;
    let session: Awaited<ReturnType<Runtime["previews"]["open"]>>;
    try {
        session = await deps.runtime.previews.open({
            preview: request.preview,
            header: request.header,
            ...(deps.ttlMs === undefined ? {} : { ttlMs: deps.ttlMs }),
        });
    } catch {
        return { note: PREVIEW_NOT_SHOWN };
    }
    if (!(await opened(deps, session.url, signal))) {
        session.close();
        return { note: PREVIEW_NOT_SHOWN };
    }
    return { note: PREVIEW_SHOWN, release: () => session.close() };
}
