// Pure model for the Plugins page's agent setup: names, folder labels, the request built from the two choices and the
// folder field, and which controls a row shows. No network and no server code.
import type { UiAgent, UiAgentProfileInfo, UiSetupRequest } from "../../src/types.ts";
import { agentDisplayName } from "./setup-flow.ts";

/** The two profile choices the page offers. */
export type ProfileChoice = "separate" | "usual";

export type SetupMode = "install" | "remove";

const FALLBACK: Readonly<Record<string, { separate: string; usual: string }>> = {
    "claude-code": { separate: "~/.claude-jig", usual: "~/.claude" },
    pi: { separate: "~/.pi/jig-next-agent", usual: "~/.pi/agent" },
    opencode: { separate: "~/.config/opencode-jig", usual: "~/.config/opencode" },
};

/** A folder as the page writes it: `~` when it starts at a usual home folder, else as the server gave it. */
export function shownDir(dir: string | undefined): string {
    if (dir === undefined || dir === "") return "";
    const match = /^(?:\/home|\/Users)\/[^/]+/.exec(dir);
    return match === null ? dir : `~${dir.slice(match[0].length)}`;
}

export function profileInfoOf(agent: UiAgent): UiAgentProfileInfo {
    const fallback = FALLBACK[agent.agent] ?? { separate: "", usual: "" };
    const profile = agent.profile;
    return (
        profile ?? {
            separateDir: fallback.separate,
            usualDir: fallback.usual,
            envVar: "",
        }
    );
}

/** A separate profile is always the default choice, and its folder starts at the default shown by the server. */
export function initialSetupState(agent: UiAgent): { profile: ProfileChoice; dir: string } {
    return { profile: "separate", dir: shownDir(profileInfoOf(agent).separateDir) };
}

/** The request the page sends for a review. `dir` goes only with a separate profile, and is left out when blank. */
export function setupRequestOf(
    agent: UiAgent,
    state: { profile: ProfileChoice; dir: string },
    action: SetupMode,
): UiSetupRequest {
    if (action === "remove") return { agent: agent.agent, profile: "usual", action: "remove" };
    const dir = state.dir.trim();
    return {
        agent: agent.agent,
        profile: state.profile,
        ...(state.profile === "separate" && dir !== "" ? { dir } : {}),
    };
}

/** One plain sentence for each profile choice, said under its radio button. */
export function profileSentence(agent: string, choice: ProfileChoice): string {
    if (choice === "separate") {
        if (agent === "claude-code") {
            return "Keeps your usual Claude Code profile untouched. Jig's sandbox, deny rules and plugin go only in this folder.";
        }
        if (agent === "pi") return "Keeps your usual Pi profile untouched. Jig's extension goes only in this folder.";
        if (agent === "opencode") {
            return "Keeps your usual OpenCode profile untouched. Jig's plugin and gateway go only in this folder.";
        }
        return "Keeps your usual profile untouched and sets Jig up in a separate folder.";
    }
    if (agent === "claude-code") {
        return "Sets Jig up in the folder Claude Code uses today, so its sandbox and deny rules apply to every session there.";
    }
    if (agent === "pi") return "Adds Jig's extension to the Pi profile you already use.";
    if (agent === "opencode") return "Adds Jig's plugin and gateway to the OpenCode profile you already use.";
    return "Sets Jig up in the profile the agent uses today.";
}

export const profileTitle = (choice: ProfileChoice): string =>
    choice === "separate" ? "A separate Jig profile (recommended)" : "My usual profile";

export const agentName = (agent: string): string => agentDisplayName(agent);
