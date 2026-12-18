// How the Plugins page's agent setup requests run and what it shows while they do: a review of the exact changes (which
// writes nothing) and the apply of the token that review gave it. Each reports where it stands through `set`, and none
// rejects: what goes wrong becomes words for the person. The server is passed in, so setup-flow.test.ts needs no
// network.
import type { UiSetupPreview, UiSetupRequest } from "../../src/types.ts";
import { ApiError, applyAgentSetup, previewAgentSetup } from "./api.ts";
import type { UiAgentSetupApplied } from "./api.ts";

export type { UiAgentSetupApplied } from "./api.ts";

export interface SetupServer {
    preview(request: UiSetupRequest): Promise<UiSetupPreview>;
    apply(token: string): Promise<UiAgentSetupApplied>;
}

export const setupServer: SetupServer = {
    preview: (request) => previewAgentSetup(request),
    apply: (token) => applyAgentSetup(token),
};

/** A review: running, or the preview it came to, or why none came. */
export interface SetupReviewEntry {
    running: boolean;
    preview?: UiSetupPreview;
    error?: string;
}

/** An apply: running, or what it applied, or why it did not. */
export interface SetupApplyEntry {
    running: boolean;
    applied?: UiAgentSetupApplied;
    error?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** The words for a request that did not answer: the server's own line, or that it could not be reached. */
export function setupWordsFor(error: unknown, what: "preview" | "apply"): string {
    if (error instanceof ApiError) {
        if (error.status === 404 && error.message === "Not found") return "This workbench cannot set up agents.";
        return error.message;
    }
    return what === "apply"
        ? "The workbench could not be reached. Nothing was applied."
        : "The workbench could not be reached. Nothing was changed.";
}

const isPreview = (value: unknown): value is UiSetupPreview => {
    if (!isRecord(value)) return false;
    return (
        typeof value.agent === "string" &&
        typeof value.profile === "string" &&
        typeof value.profileDir === "string" &&
        Array.isArray(value.changes) &&
        Array.isArray(value.warnings) &&
        Array.isArray(value.problems)
    );
};

const isApplied = (value: unknown): value is UiAgentSetupApplied => {
    if (!isRecord(value)) return false;
    return (
        typeof value.agent === "string" &&
        typeof value.profile === "string" &&
        typeof value.profileDir === "string" &&
        typeof value.message === "string"
    );
};

/** Asks what setting up or removing this agent in that profile would change, writing nothing. */
export async function setupPreview(
    request: UiSetupRequest,
    api: SetupServer,
    set: (entry: SetupReviewEntry) => void,
): Promise<void> {
    set({ running: true });
    try {
        const answer: unknown = await api.preview(request);
        if (isPreview(answer)) set({ running: false, preview: answer });
        else set({ running: false, error: "The workbench's answer could not be read." });
    } catch (error) {
        set({ running: false, error: setupWordsFor(error, "preview") });
    }
}

/** Applies what a review offered. A refusal is words, and the token is spent: it needs another review. */
export async function setupApply(
    token: string,
    api: SetupServer,
    set: (entry: SetupApplyEntry) => void,
): Promise<void> {
    set({ running: true });
    try {
        const answer: unknown = await api.apply(token);
        if (isApplied(answer)) set({ running: false, applied: answer });
        else {
            set({
                running: false,
                error: "The workbench's answer could not be read. Look at the Plugins page before trying again.",
            });
        }
    } catch (error) {
        set({ running: false, error: setupWordsFor(error, "apply") });
    }
}

const NAMES: Readonly<Record<string, string>> = {
    "claude-code": "Claude Code",
    pi: "Pi",
    opencode: "OpenCode",
};

/** An agent's name as the page writes it. */
export function agentDisplayName(agent: string): string {
    return NAMES[agent] ?? agent;
}
