// The setup flow's requests and answers: no throw, plain words for a refusal or lost server, and the answer checked.
import { describe, expect, test } from "vitest";
import { ApiError } from "./api.ts";
import type { UiAgentSetupApplied } from "./api.ts";
import type { UiSetupPreview, UiSetupRequest } from "../../src/types.ts";
import { setupApply, setupPreview, setupWordsFor } from "./setup-flow.ts";
import type { SetupApplyEntry, SetupReviewEntry, SetupServer } from "./setup-flow.ts";

const PREVIEW: UiSetupPreview = {
  agent: "claude-code",
  action: "install",
  profile: "separate",
  profileDir: "/home/me/.claude-jig",
  envVar: "CLAUDE_CONFIG_DIR",
  changes: [],
  jigConfigFile: "/home/me/.config/jig/jig.json",
  warnings: [],
  problems: [],
  token: "t".repeat(32),
};
const APPLIED: UiAgentSetupApplied = {
  agent: "claude-code",
  action: "install",
  profile: "separate",
  profileDir: "/home/me/.claude-jig",
  message: "Setup applied.",
};

const server = (patch: Partial<SetupServer> = {}): SetupServer => ({
  preview: async () => PREVIEW,
  apply: async () => APPLIED,
  ...patch,
});

describe("the setup flow", () => {
  test("asks for a preview and keeps the answer", async () => {
    const seen: UiSetupRequest[] = [];
    const entries: SetupReviewEntry[] = [];
    await setupPreview({ agent: "pi", profile: "usual" }, server({ preview: async (request) => (seen.push(request), PREVIEW) }), (entry) => entries.push(entry));
    expect(seen).toEqual([{ agent: "pi", profile: "usual" }]);
    expect(entries).toEqual([{ running: true }, { running: false, preview: PREVIEW }]);
  });

  test("applies a token and keeps the applied answer", async () => {
    const seen: string[] = [];
    const entries: SetupApplyEntry[] = [];
    await setupApply("abc", server({ apply: async (token) => (seen.push(token), APPLIED) }), (entry) => entries.push(entry));
    expect(seen).toEqual(["abc"]);
    expect(entries).toEqual([{ running: true }, { running: false, applied: APPLIED }]);
  });

  test("turns a refusal, an unavailable workbench or a lost server into words", async () => {
    expect(setupWordsFor(new ApiError(404, "Not found"), "preview")).toBe("This workbench cannot set up agents.");
    expect(setupWordsFor(new ApiError(409, "jig.json changed."), "apply")).toBe("jig.json changed.");
    expect(setupWordsFor(new Error("fetch failed"), "preview")).toBe("The workbench could not be reached. Nothing was changed.");
    expect(setupWordsFor(new Error("fetch failed"), "apply")).toBe("The workbench could not be reached. Nothing was applied.");
    const entries: SetupReviewEntry[] = [];
    await setupPreview({ agent: "pi", profile: "separate" }, server({ preview: async () => { throw new ApiError(409, "No."); } }), (entry) => entries.push(entry));
    expect(entries.at(-1)).toEqual({ running: false, error: "No." });
    const applied: SetupApplyEntry[] = [];
    await setupApply("abc", server({ apply: async () => ({}) as never }), (entry) => applied.push(entry));
    expect(applied.at(-1)?.error).toMatch(/answer could not be read/);
  });
});
