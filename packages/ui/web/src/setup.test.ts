// The pure model of the Plugins page's agent setup: two choices, the folder field, and the request the page sends.
import { describe, expect, test } from "vitest";
import type { UiAgent } from "../../src/types.ts";
import {
  agentName,
  initialSetupState,
  profileInfoOf,
  profileSentence,
  profileTitle,
  setupRequestOf,
  shownDir,
} from "./setup.ts";

const agent = (patch: Partial<UiAgent> = {}): UiAgent => ({
  agent: "claude-code",
  detected: true,
  version: "2.1.300",
  configDir: "/home/me/.claude",
  profile: {
    separateDir: "/home/me/.claude-jig",
    usualDir: "/home/me/.claude",
    envVar: "CLAUDE_CONFIG_DIR",
  },
  ...patch,
});

describe("the setup model", () => {
  test("shows folders with ~ under a home folder and leaves other paths alone", () => {
    expect(shownDir("/home/me/.claude-jig")).toBe("~/.claude-jig");
    expect(shownDir("/Users/me/.pi/jig-next-agent")).toBe("~/.pi/jig-next-agent");
    expect(shownDir("/work/profile")).toBe("/work/profile");
    expect(shownDir(undefined)).toBe("");
    expect(shownDir("")).toBe("");
  });

  test("defaults to a separate Jig profile and its default folder", () => {
    expect(initialSetupState(agent())).toEqual({ profile: "separate", dir: "~/.claude-jig" });
    expect(initialSetupState(agent({ agent: "pi", profile: undefined }))).toEqual({
      profile: "separate",
      dir: "~/.pi/jig-next-agent",
    });
    expect(initialSetupState(agent({ agent: "opencode", profile: undefined }))).toEqual({
      profile: "separate",
      dir: "~/.config/opencode-jig",
    });
  });

  test("names the two choices and says in one plain sentence what each does", () => {
    expect(profileTitle("separate")).toBe("A separate Jig profile (recommended)");
    expect(profileTitle("usual")).toBe("My usual profile");
    for (const name of ["claude-code", "pi", "opencode"]) {
      expect(profileSentence(name, "separate")).toMatch(/usual .* untouched/);
      expect(profileSentence(name, "usual")).toMatch(/today|profile you already use|OpenCode profile/);
    }
    expect(agentName("claude-code")).toBe("Claude Code");
    expect(agentName("pi")).toBe("Pi");
    expect(agentName("opencode")).toBe("OpenCode");
    expect(profileInfoOf(agent({ agent: "pi", profile: undefined })).usualDir).toBe("~/.pi/agent");
  });

  test("builds the preview request: the edited folder only for a separate profile, remove without one", () => {
    expect(setupRequestOf(agent(), { profile: "separate", dir: " ~/.claude-own " }, "install")).toEqual({
      agent: "claude-code",
      profile: "separate",
      dir: "~/.claude-own",
    });
    expect(setupRequestOf(agent(), { profile: "separate", dir: "  " }, "install")).toEqual({
      agent: "claude-code",
      profile: "separate",
    });
    expect(setupRequestOf(agent(), { profile: "usual", dir: "~/.claude-jig" }, "install")).toEqual({
      agent: "claude-code",
      profile: "usual",
    });
    expect(setupRequestOf(agent(), { profile: "separate", dir: "/tmp/x" }, "remove")).toEqual({
      agent: "claude-code",
      profile: "usual",
      action: "remove",
    });
  });
});
