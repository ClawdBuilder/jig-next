// Questions to the person in Pi's terminal. One lock is shared by every question of a session, so the calls a
// `codemode` script makes at once, and the connectors' own questions, are asked one at a time and never over each other.
// Only Pi's interactive terminal (`tui`) asks: in `rpc`, `json` and `print` nobody Jig can trust is at a screen.
import { openBrowserUrl } from "@clawdbuilder/jig-gateway";
import type { ApprovalDecision, ApprovalRequest, Runtime } from "@clawdbuilder/jig-runtime";
import type { Preview } from "@clawdbuilder/jig-protocol";
import type { PiContext, PiUi } from "./pi-types.ts";

/** How long a question waits for an answer: as long as the gateway keeps a question open. */
export const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_TITLE_CHARS = 1200;

export const GO_AHEAD = "Go ahead";
export const ALLOW_ONCE = "Allow once";
export const ALLOW_SESSION = "Allow for this session";
export const LOOK = "Look in browser";
export const DONT = "Don't";
export const DENY = "Deny";

export type UiLock = <T>(job: () => Promise<T>) => Promise<T>;

/** Runs one job at a time, in the order they came. A job that fails does not stop the next. */
export function createUiLock(): UiLock {
    let tail: Promise<unknown> = Promise.resolve();
    return <T>(job: () => Promise<T>): Promise<T> => {
        const run = tail.then(job, job);
        tail = run.catch(() => undefined);
        return run;
    };
}

/** Whether a person at Pi's interactive terminal can be asked. */
export const canAsk = (ctx: Pick<PiContext, "mode">): boolean => ctx.mode === "tui";

export const cut = (text: string, max: number = MAX_TITLE_CHARS): string =>
    text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** One choice from the person; undefined for Esc, the time running out, an abort or a screen that fails. */
export async function choose(
    ui: PiUi,
    title: string,
    choices: string[],
    signal: AbortSignal,
    timeoutMs: number = APPROVAL_TIMEOUT_MS,
): Promise<string | undefined> {
    if (signal.aborted) return undefined;
    try {
        const picked = await ui.select(title, choices, { signal, timeout: timeoutMs, blockedKind: "permission" });
        return signal.aborted || picked === undefined || !choices.includes(picked) ? undefined : picked;
    } catch {
        return undefined;
    }
}

/** The question as the person sees it: never a secret, and masked where the environment's results are. */
export function forPerson(runtime: Runtime, request: ApprovalRequest): ApprovalRequest {
    const masked = runtime.config.environments.masks(request.classification.environment);
    const clean = (text: string): string => {
        const redacted = runtime.redactor.text(text);
        return masked ? runtime.masker.text(redacted) : redacted;
    };
    const { summary, body, html } = request.preview;
    const preview: Preview = {
        ...runtime.redactor.value(request.preview),
        summary: clean(summary),
        ...(body === undefined ? {} : { body: clean(body) }),
        ...(html === undefined ? {} : { html: clean(html) }),
    };
    return { ...request, header: clean(request.header), preview };
}

export interface ApprovalDeps {
    /** The runtime of the session, once it is made. */
    runtime(): Runtime | undefined;
    ctx: PiContext;
    lock: UiLock;
    /** Aborted when the session ends. */
    session: AbortSignal;
    env: NodeJS.ProcessEnv;
    /** Opens a view-only preview page. Default: the platform's opener, never from the agent's folder. */
    openBrowser?: (url: string) => Promise<boolean>;
    timeoutMs?: number;
}

function decisionOf(picked: string | undefined): ApprovalDecision {
    if (picked === GO_AHEAD) return "allow";
    if (picked === ALLOW_SESSION) return "allow-session";
    return picked === DONT ? "decline" : "dismissed";
}

/**
 * The runtime's `askApproval` for the connectors' tools. "Look in browser" opens the preview as a page that only shows:
 * its address answers nothing, so the answer is always given here, in Pi.
 */
export function createAskApproval(
    deps: ApprovalDeps,
): (request: ApprovalRequest, signal: AbortSignal) => Promise<ApprovalDecision> {
    const open =
        deps.openBrowser ?? ((url: string) => openBrowserUrl(url, { env: deps.env, agentFolders: [deps.ctx.cwd] }));
    const timeoutMs = deps.timeoutMs ?? APPROVAL_TIMEOUT_MS;
    return async (request, signal) => {
        const runtime = deps.runtime();
        if (!canAsk(deps.ctx) || runtime === undefined) return "dismissed";
        let shown: ApprovalRequest;
        try {
            shown = forPerson(runtime, request);
        } catch {
            return "dismissed";
        }
        const both = AbortSignal.any([signal, deps.session]);
        const title = cut(`${shown.header}\n\n${shown.preview.summary}`);
        const answers = [GO_AHEAD, ...(shown.allowSession ? [ALLOW_SESSION] : []), DONT];
        const { ui } = deps.ctx;
        return deps.lock(async () => {
            let picked = await choose(ui, title, [...answers.slice(0, -1), LOOK, DONT], both, timeoutMs);
            if (picked !== LOOK) return decisionOf(picked);
            let page: Awaited<ReturnType<Runtime["previews"]["open"]>> | undefined;
            try {
                page = await runtime.previews.open({ preview: shown.preview, header: shown.header });
                const opened = await open(page.url).catch(() => false);
                if (!opened) ui.notify("Jig could not open a browser to show the preview.", "warning");
            } catch {
                ui.notify("Jig could not serve the preview page.", "warning");
            }
            try {
                picked = await choose(ui, title, answers, both, timeoutMs);
            } finally {
                page?.close();
            }
            return decisionOf(picked);
        });
    };
}
