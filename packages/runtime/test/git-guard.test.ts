// The runtime's git guard reads the policy package's list, so the runtime and the daemon refuse the same settings.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as policy from "@clawdbuilder/jig-policy";
import { isDangerousGitSetting, isDangerousKey, refusalFromList } from "../src/git-config-guard.ts";

describe("the runtime's git guard", () => {
    test("is the policy package's list, re-exported", () => {
        assert.equal(isDangerousGitSetting, policy.isDangerousGitSetting);
        assert.equal(refusalFromList, policy.refusalFromList);
        assert.equal(isDangerousKey("core.fsmonitor", "touch marker"), true);
        assert.equal(isDangerousKey("core.fsmonitor", "false"), false);
    });
});
