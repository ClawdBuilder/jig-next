// The Plugins page's agent setup: detected agents get Set up or Update/Remove setup when the host can, others keep the
// command to copy; the profile step defaults to a separate profile with an editable folder, the review lists the changes,
// and the done banner says once how to sign in and how to start that profile by hand.
import { isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UiAgent, UiSetupPreview, UiStatus } from "../../../src/types.ts";
import type { UiAgentSetupApplied } from "../setup-flow.ts";
import type { SetupApplyEntry, SetupReviewEntry } from "../setup-flow.ts";
import { AgentSetupPanel, ProfileStep, ReviewStep } from "./AgentSetupPanel.tsx";
import { PluginsView } from "./PluginsView.tsx";
import { NextSteps, SetupDone } from "./SetupParts.tsx";

const profile = (separate: string, usual: string) => ({
  separateDir: separate,
  usualDir: usual,
  envVar: "CLAUDE_CONFIG_DIR",
});

const agent = (patch: Partial<UiAgent> = {}): UiAgent => ({
  agent: "claude-code",
  detected: true,
  version: "2.1.300",
  configDir: "/home/me/.claude",
  profile: profile("/home/me/.claude-jig", "/home/me/.claude"),
  ...patch,
});

const status = (agents: UiAgent[]): UiStatus => ({
  generatedAt: new Date().toISOString(),
  configFile: { path: "/home/me/.config/jig/jig.json", exists: true, source: "xdg" },
  extendsFiles: [],
  problems: [],
  stateDir: "/home/me/.local/state/jig",
  ticketsDir: null,
  secretBackends: ["pass"],
  agents,
  doctor: [],
  connectors: [],
  connectorProblems: [],
  upstreams: [],
  upstreamProblems: [],
  skills: { sources: [], overlays: [], problems: [] },
  commands: [
    { label: "Set up claude-code", command: "jig setup claude-code" },
    { label: "Set up pi", command: "jig setup pi" },
  ],
});

const loaded = (data: UiStatus) => ({ data, error: undefined, loading: false });
const plugins = (data: UiStatus, canSetup: boolean): string =>
  renderToStaticMarkup(
    <PluginsView status={loaded(data)} canSetup={canSetup} onRefresh={() => undefined} onShowActivity={() => undefined} />,
  );

type Element = ReactElement<Record<string, any>>;

function walk(node: ReactNode, visit: (element: Element) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (!isValidElement(node)) return;
  const element = node as Element;
  visit(element);
  walk(element.props.children, visit);
}

const find = (tree: ReactNode, match: (element: Element) => boolean): Element => {
  let found: Element | undefined;
  walk(tree, (element) => {
    if (found === undefined && match(element)) found = element;
  });
  if (found === undefined) throw new Error("element not found");
  return found;
};

const button = (tree: ReactNode, text: string): Element =>
  find(tree, (element) => element.type === "button" && String(element.props.children).includes(text));

describe("the Plugins agent rows", () => {
  const clean = agent({ agent: "pi", version: "1.7.2", profile: profile("/home/me/.pi/jig-next-agent", "/home/me/.pi/agent") });
  const installed = agent({ agent: "claude-code", setUp: true });
  const missing = agent({ agent: "opencode", detected: false, version: undefined, profile: undefined });

  test("detected agents get Set up or Update setup and Remove setup when the host can set them up", () => {
    const html = plugins(status([installed, clean, missing]), true);
    expect(html).toContain(">Update setup</button>");
    expect(html).toContain(">Remove setup</button>");
    expect(html).toContain(">Set up</button>");
    expect(html).not.toContain('title="jig-v2 setup claude-code"');
    expect(html).not.toContain('title="jig-v2 setup pi"');
    expect(html).toContain('title="jig-v2 setup opencode"');
  });

  test("shows the profile Jig uses under the agent's path, in plain words", () => {
    const jig = agent({
      agent: "claude-code",
      configDir: "/home/me/.claude-jig",
      profile: profile("/home/me/.claude-jig", "/home/me/.claude"),
    });
    const usual = agent({
      agent: "pi",
      configDir: "/home/me/.pi/agent",
      profile: profile("/home/me/.pi/jig-next-agent", "/home/me/.pi/agent"),
    });
    const html = plugins(status([jig, usual]), true);
    expect(html).toContain('<span class="mono">/home/me/.claude-jig</span>');
    expect(html).toContain("Jig profile");
    expect(html).toContain('<span class="mono">/home/me/.pi/agent</span>');
    expect(html).toContain("your usual profile");
  });

  test("Codex keeps the command to copy and no profile label", () => {
    const codex = agent({ agent: "codex", configDir: "/home/me/.codex", profile: undefined });
    const html = plugins(status([codex]), true);
    expect(html).toContain('title="jig-v2 setup codex"');
    expect(html).not.toContain(">Set up</button>");
    expect(html).not.toContain("Jig profile");
    expect(html).toContain('<span class="mono">/home/me/.codex</span>');
  });

  test("hosts without setup keep the command to copy for every agent", () => {
    const html = plugins(status([installed, clean, missing]), false);
    expect(html).not.toContain(">Set up</button>");
    expect(html).not.toContain(">Update setup</button>");
    expect(html).not.toContain(">Remove setup</button>");
    for (const command of ["jig-v2 setup claude-code", "jig-v2 setup pi", "jig-v2 setup opencode"]) {
      expect(html).toContain(`title="${command}"`);
    }
  });
});

describe("choosing a profile", () => {
  test("two radio choices with plain sentences, a separate profile selected by default, and an editable folder", () => {
    const html = renderToStaticMarkup(
      <ProfileStep
        agent={agent()}
        profile="separate"
        dir="~/.claude-jig"
        onProfile={() => undefined}
        onDir={() => undefined}
        onReview={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('role="radiogroup" aria-label="Profile for Claude Code"');
    expect(html).toContain("A separate Jig profile (recommended)");
    expect(html).toContain("My usual profile");
    expect(html).toContain("Keeps your usual Claude Code profile untouched.");
    expect(html).toContain("Sets Jig up in the folder Claude Code uses today");
    expect(html).toContain("~/.claude-jig");
    expect(html).toContain("~/.claude");
    const radios = html.match(/<input type="radio"[^>]*>/g) ?? [];
    expect(radios.find((tag) => tag.includes('value="separate"'))).toContain('checked=""');
    expect(radios.find((tag) => tag.includes('value="usual"'))).not.toContain('checked=""');
    expect(html).toContain('id="setup-dir-claude-code"');
    expect(html).toContain('value="~/.claude-jig"');
    expect(html).toContain(">Review</button>");
    expect(html).toContain(">Cancel</button>");
  });

  test("the usual choice hides the folder field, and switching calls back", () => {
    const seen: string[] = [];
    const tree = ProfileStep({
      agent: agent(),
      profile: "usual",
      dir: "~/.claude-jig",
      onProfile: (choice) => seen.push(choice),
      onDir: (dir) => seen.push(dir),
      onReview: () => seen.push("review"),
      onClose: () => seen.push("cancel"),
    });
    const html = renderToStaticMarkup(tree);
    expect(html).not.toContain("setup-dir-claude-code");
    const radio = find(tree, (element) => element.props.value === "separate" && typeof element.props.onChange === "function");
    radio.props.onChange();
    button(tree, "Review").props.onClick();
    button(tree, "Cancel").props.onClick();
    expect(seen).toEqual(["separate", "review", "cancel"]);
  });

  test("a company lock shows and disables changing the profile folder", () => {
    const locked = agent({ profile: { ...profile("/home/me/.claude-jig", "/home/me/.claude"), locked: true } });
    const html = renderToStaticMarkup(
      <ProfileStep
        agent={locked}
        profile="separate"
        dir="~/.claude-jig"
        onProfile={() => undefined}
        onDir={() => undefined}
        onReview={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("locks this profile folder");
    expect((html.match(/<input type="radio"[^>]*disabled=""/g) ?? []).length).toBe(2);
    expect(html).toMatch(/<input id="setup-dir-claude-code"[^>]*disabled=""/);
  });
});

describe("reviewing and applying", () => {
  const preview: UiSetupPreview = {
    agent: "claude-code",
    action: "install",
    profile: "separate",
    profileDir: "/home/me/.claude-jig",
    envVar: "CLAUDE_CONFIG_DIR",
    changes: [
      { kind: "write", target: "/home/me/.config/jig/jig.json", summary: "Remember claude-code profile (~/.claude-jig) in jig.json" },
      { kind: "merge", target: "/home/me/.claude-jig/settings.json", summary: "Add 3 sandbox and permission entries" },
    ],
    jigConfigFile: "/home/me/.config/jig/jig.json",
    jigConfigChange: {
      kind: "merge",
      summary: "Remember claude-code profile (~/.claude-jig) in jig.json",
      key: "agents.claude-code.configDir",
      file: "/home/me/.config/jig/jig.json",
      value: "~/.claude-jig",
      diff: "--- jig.json (now)\n+++ jig.json (after setup)\n@@ -1 +1 @@\n-{}\n+{}\n",
    },
    warnings: ["An earlier setup exists elsewhere."],
    problems: [],
    token: "t".repeat(32),
  };
  const neutral: SetupApplyEntry = { running: false };
  const review = (patch: Partial<UiSetupPreview> = {}): SetupReviewEntry => ({
    running: false,
    preview: { ...preview, ...patch },
  });

  test("shows the planned changes, the jig.json diff, warnings and Set up", () => {
    const html = renderToStaticMarkup(
      <ReviewStep review={review()} apply={neutral} mode="install" onApply={() => undefined} onBack={() => undefined} onClose={() => undefined} />,
    );
    expect(html).toContain("Review changes");
    expect(html).toContain("Remember claude-code profile (~/.claude-jig) in jig.json");
    expect(html).toContain("Add 3 sandbox and permission entries");
    expect(html).toContain("--- jig.json (now)");
    expect(html).toContain("An earlier setup exists elsewhere.");
    expect(html).toContain(">Set up</button>");
    expect(html).toContain(">Back</button>");
  });

  test("Remove mode uses Remove, and a missing token disables it", () => {
    const html = renderToStaticMarkup(
      <ReviewStep
        review={review({ action: "remove", token: undefined, changes: [{ kind: "merge", target: "/x/settings.json", summary: "Take out" }] })}
        apply={neutral}
        mode="remove"
        onApply={() => undefined}
        onBack={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Review: remove setup");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Remove<\/button>/);
  });

  test("shows problems, a busy apply and next steps when there is nothing to change", () => {
    const blocked = renderToStaticMarkup(
      <ReviewStep
        review={{ running: false, preview: { ...preview, token: undefined, problems: ["The profile folder cannot be inside Jig's config or state folder."] } }}
        apply={neutral}
        mode="install"
        onApply={() => undefined}
        onBack={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(blocked).toContain("cannot be inside Jig");
    expect(blocked).toContain('role="alert"');

    const busy = renderToStaticMarkup(
      <ReviewStep review={review()} apply={{ running: true }} mode="install" onApply={() => undefined} onBack={() => undefined} onClose={() => undefined} />,
    );
    expect(busy).toContain("Setting up…");
    expect(busy).toMatch(/<button[^>]*disabled=""[^>]*>Setting up…<\/button>/);

    const clean = renderToStaticMarkup(
      <ReviewStep
        review={review({
          changes: [],
          token: undefined,
          jigConfigChange: undefined,
          warnings: [],
          nextSteps: {
            signInCommand: "CLAUDE_CONFIG_DIR=~/.claude-jig claude",
            signInThen: "Then run /login inside Claude Code.",
            launchCommand: "CLAUDE_CONFIG_DIR=~/.claude-jig claude",
          },
        })}
        apply={neutral}
        mode="install"
        onApply={() => undefined}
        onBack={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(clean).toContain("Nothing to change");
    expect(clean).toContain("CLAUDE_CONFIG_DIR=~/.claude-jig claude");
    expect(clean).toContain(">Done</button>");
    expect(clean).not.toContain(">Set up</button>");
  });

  test("remove starts with a confirmation step", () => {
    const html = renderToStaticMarkup(
      <AgentSetupPanel agent={agent({ setUp: true })} mode="remove" onApplied={() => undefined} onClose={() => undefined} />,
    );
    expect(html).toContain("Remove setup for Claude Code");
    expect(html).toContain(">Review</button>");
  });
});

describe("after a separate setup", () => {
  const applied: UiAgentSetupApplied = {
    agent: "claude-code",
    action: "install",
    profile: "separate",
    profileDir: "/home/me/.claude-jig",
    message: "Setup applied for claude-code in ~/.claude-jig.",
    history: "/home/me/.local/state/jig/settings-history/2026-03-04T05-06-07Z-jig.json",
    nextSteps: {
      about: "What to do once in the separate profile ~/.claude-jig:",
      commands: [
        "npm install -g @clawdbuilder/jig-claude-code@0.2.0-beta.2",
        "CLAUDE_CONFIG_DIR=~/.claude-jig claude plugin marketplace add \"$(npm root -g)/@clawdbuilder/jig-claude-code\"",
        "CLAUDE_CONFIG_DIR=~/.claude-jig claude plugin install jig@clawdbuilder",
      ],
      signInCommand: "CLAUDE_CONFIG_DIR=~/.claude-jig claude",
      signInThen: "Then run /login inside Claude Code.",
      launchCommand: "CLAUDE_CONFIG_DIR=~/.claude-jig claude",
      notes: ["Sign in to Claude Code once inside ~/.claude-jig."],
    },
  };

  test("says what was applied, where the old jig.json is kept, and the sign-in and hand-launch commands to copy", () => {
    const calls: string[] = [];
    const html = renderToStaticMarkup(<SetupDone applied={applied} onDismiss={() => calls.push("dismiss")} />);
    expect(html).toContain("Setup applied for claude-code in ~/.claude-jig.");
    expect(html).toContain("The old jig.json is kept in");
    expect(html).toContain("2026-03-04T05-06-07Z-jig.json");
    expect(html).toContain("Sign in once");
    expect(html).toContain("Then run /login inside Claude Code.");
    expect(html).toContain('title="CLAUDE_CONFIG_DIR=~/.claude-jig claude"');
    expect(html).toContain("Start it by hand");
    expect(html).toContain("npm install -g @clawdbuilder/jig-claude-code@0.2.0-beta.2");
    expect(html).toContain('title="CLAUDE_CONFIG_DIR=~/.claude-jig claude plugin marketplace add');
    expect(html).toContain('title="CLAUDE_CONFIG_DIR=~/.claude-jig claude plugin install jig@clawdbuilder"');
    expect(html).toContain("Sign in to Claude Code once inside ~/.claude-jig.");
    expect(html).toContain('<ol class="setup-steps" aria-label="Commands to run">');
    const firstCommand = html.indexOf("npm install -g @clawdbuilder/jig-claude-code@0.2.0-beta.2");
    const secondCommand = html.indexOf("CLAUDE_CONFIG_DIR=~/.claude-jig claude plugin marketplace add");
    const signIn = html.indexOf("Sign in once");
    expect(firstCommand).toBeGreaterThan(-1);
    expect(secondCommand).toBeGreaterThan(firstCommand);
    expect(signIn).toBeGreaterThan(secondCommand);
    expect((html.match(/<li class="setup-command">/g) ?? []).length).toBe(3);
    const tree = SetupDone({ applied, onDismiss: () => calls.push("dismiss") });
    find(tree, (element) => element.type === "button" && element.props["aria-label"] === "Dismiss").props.onClick();
    expect(calls).toEqual(["dismiss"]);
  });

  test("shows the Pi and OpenCode sign-in commands the server gave", () => {
    const pi = renderToStaticMarkup(
      <NextSteps
        steps={{
          signInCommand: "PI_CODING_AGENT_DIR=~/.pi/jig-next-agent pi",
          signInThen: "Then run /login inside Pi.",
          launchCommand: "PI_CODING_AGENT_DIR=~/.pi/jig-next-agent pi",
        }}
      />,
    );
    expect(pi).toContain('title="PI_CODING_AGENT_DIR=~/.pi/jig-next-agent pi"');
    expect(pi).toContain("Then run /login inside Pi.");
    const oc = renderToStaticMarkup(
      <NextSteps
        steps={{
          signInCommand: "OPENCODE_CONFIG_DIR=~/.config/opencode-jig opencode auth login",
          launchCommand: "OPENCODE_CONFIG_DIR=~/.config/opencode-jig opencode",
        }}
      />,
    );
    expect(oc).toContain('title="OPENCODE_CONFIG_DIR=~/.config/opencode-jig opencode auth login"');
    expect(oc).toContain('title="OPENCODE_CONFIG_DIR=~/.config/opencode-jig opencode"');
  });
});
