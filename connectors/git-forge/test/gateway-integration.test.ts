// The connector in the gateway, over a real MCP server and client: the tool list, `dir`, a read, a write approved and
// declined through the client's form, and a clean status.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { describe, test } from "node:test";
import { createGitForgeConnector } from "@clawdbuilder/jig-git-forge";
import { choose, connect, ERAS, status, world } from "../../../packages/gateway/test/support.ts";
import { fakeExec, githubForge, newWorld } from "./support.ts";

async function start() {
    const made = world();
    const repo = newWorld();
    repo.forge = githubForge();
    mkdirSync(made.cwd, { recursive: true });
    const gateway = await made.gateway({ connectors: [createGitForgeConnector()] });
    fakeExec(gateway.runtime.api, repo);
    const merged = () => repo.runs.filter((run) => run.args.join(" ").startsWith("pr merge")).length;
    return { made, repo, gateway, merged };
}

const merge = (dir: string) => ({ action: "merge", number: 7, method: "squash", dir });

describe("pr and release in the gateway", () => {
    test("are listed beside jig, each with dir", async () => {
        const { gateway } = await start();
        const { client } = await connect(gateway);
        const { tools } = await client.listTools();
        assert.deepEqual(
            tools.map((tool) => tool.name),
            ["jig", "pr", "release", "git"],
        );
        for (const tool of tools.slice(1)) {
            const properties = tool.inputSchema.properties as Record<string, { type?: string }>;
            assert.equal(properties.dir?.type, "string", tool.name);
            assert.equal(properties.repo?.type, "string", tool.name);
        }
        assert.deepEqual(gateway.notes, []);
    });

    for (const era of ERAS) {
        test(`reads through dir, and merges only on the form's yes (${era})`, async () => {
            const { repo, gateway, merged } = await start();
            let answer = "decline";
            const { call, asked } = await connect(gateway, { era, answer: () => choose(answer) });
            const view = await call("pr", { action: "view", number: 7, dir: repo.root });
            assert.equal(view.isError, false, view.text);
            assert.match(view.text, /^PR #7 Round the totals/);
            assert.equal(asked.length, 0);

            const declined = await call("pr", merge(repo.root));
            assert.equal(declined.isError, true);
            assert.match(declined.text, /declined/);
            assert.equal(asked.length, 1);
            assert.match(asked[0]?.message ?? "", /squash-merge pull request 7 into main in orders-api/);
            assert.equal(merged(), 0);

            answer = "allow";
            const done = await call("pr", merge(repo.root));
            assert.equal(done.isError, false, done.text);
            assert.match(done.text, /^Merged pull request #7 into main \(squash\)/);
            assert.equal(merged(), 1);
        });
    }

    test("refuses what moved while the form was open", async () => {
        const { repo, gateway, merged } = await start();
        const { call } = await connect(gateway, {
            answer: () => {
                repo.origin = "https://github.com/other/elsewhere.git";
                return choose("allow");
            },
        });
        const result = await call("pr", merge(repo.root));
        assert.match(result.text, /changed since the preview/);
        assert.equal(merged(), 0);
    });

    test("without dir works in the gateway's folder, and says so in any agent's words", async () => {
        const { gateway } = await start();
        const { call } = await connect(gateway);
        const result = await call("pr", { action: "view", number: 7 });
        assert.equal(result.isError, true);
        assert.match(result.text, /the working folder is not inside a git repository/);
        assert.doesNotMatch(result.text, /\bPi\b/);
    });

    test("leaves the status healthy, and says when the git section is wrong", async () => {
        const { gateway } = await start();
        const text = await status(gateway);
        assert.match(text, /Tools: jig, pr, release, git\n/);
        assert.match(text, /Configuration problems:\n- none/);
        assert.match(text, /Startup and upstream notes:\n- none/);
        assert.doesNotMatch(text, /has a problem/);
        const wrong = await world({ git: { base: 7 } }).gateway({ connectors: [createGitForgeConnector()] });
        assert.match(await status(wrong), /git has a problem: git\.base must be a branch name/);
    });
});
