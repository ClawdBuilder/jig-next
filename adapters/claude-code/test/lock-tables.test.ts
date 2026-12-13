// The policy package's company locks need to know where a person's object replaces a company's whole, and which keys of one
// object take each other's place. The connectors say both with `replace` and `oneOf` on their sections; policy may not
// import a connector, so it keeps a copy (packages/policy/src/locks.ts). This holds the copy to the connectors' own words, so
// a new `replace` or `oneOf` in a connector cannot go unlocked.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createApiConnector } from "@clawdbuilder/jig-api";
import { createGitForgeConnector } from "@clawdbuilder/jig-git-forge";
import { createJiraConnector } from "@clawdbuilder/jig-jira";
import { createLogsConnector } from "@clawdbuilder/jig-logs";
import { createMongoConnector } from "@clawdbuilder/jig-mongo";
import { createOpsConnector } from "@clawdbuilder/jig-ops";
import { CHOICES, REPLACED_WHOLE } from "@clawdbuilder/jig-policy";
import { createReviewConnector } from "@clawdbuilder/jig-review";
import { createWorkflowConnector } from "@clawdbuilder/jig-workflow";

const sections = [
    createApiConnector(),
    createGitForgeConnector(),
    createJiraConnector(),
    createLogsConnector(),
    createMongoConnector(),
    createOpsConnector(),
    createReviewConnector(),
    createWorkflowConnector(),
].flatMap((connector) => connector.sections ?? []);

describe("the lock tables in jig-policy", () => {
    test("hold exactly the paths the built-in sections say a person's object replaces whole", () => {
        const said = sections.flatMap((section) => (section.replace ?? []).map((path) => `${section.name}.${path}`));
        assert.ok(said.length > 0, "the connectors say where an object replaces");
        assert.deepEqual([...REPLACED_WHOLE].sort(), said.sort());
    });

    test("hold exactly the choices the built-in sections say take each other's place", () => {
        const said = sections.flatMap((section) =>
            (section.oneOf ?? []).map((paths) => ({
                parent: [section.name, ...(paths[0] ?? "").split(".").slice(0, -1)].join("."),
                keys: paths.map((path) => path.split(".").at(-1) ?? "").sort(),
            })),
        );
        assert.ok(said.length > 0, "the connectors say which keys exclude each other");
        const held = CHOICES.map((choice) => ({ parent: choice.parent, keys: [...choice.keys].sort() }));
        assert.deepEqual(
            held.sort((a, b) => a.parent.localeCompare(b.parent)),
            said.sort((a, b) => a.parent.localeCompare(b.parent)),
        );
    });
});
