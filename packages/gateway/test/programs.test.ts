// The programs the gateway starts: the browser opener, which is never really run here, and the `PATH` it and an upstream
// are given.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { describe, test } from "node:test";
import { browserCommand, openBrowserUrl } from "@clawdbuilder/jig-gateway";
import type { OpenerOptions } from "@clawdbuilder/jig-gateway";
import { world } from "./support.ts";

describe("opening the browser", () => {
    const URL_OF_PAGE = "http://127.0.0.1:4000/p/abc_DEF-123";

    function opener(ends: "error" | "exit 0" | "exit 3" | "runs") {
        const started: Array<{ command: string; args: readonly string[]; shell: unknown; detached: unknown }> = [];
        let released = 0;
        const spawn: NonNullable<OpenerOptions["spawn"]> = (command, args, options) => {
            started.push({ command, args, shell: options.shell, detached: options.detached });
            const child = Object.assign(new EventEmitter(), { unref: () => void (released += 1) });
            queueMicrotask(() => {
                if (ends === "error") child.emit("error", new Error("not found"));
                else if (ends !== "runs") child.emit("exit", ends === "exit 0" ? 0 : 3);
            });
            return child as unknown as ReturnType<NonNullable<OpenerOptions["spawn"]>>;
        };
        return { spawn, started, released: () => released };
    }

    test("uses the platform's opener, without a shell, detached", async () => {
        const fake = opener("exit 0");
        assert.equal(await openBrowserUrl(URL_OF_PAGE, { platform: "linux", spawn: fake.spawn }), true);
        assert.deepEqual(fake.started, [{ command: "xdg-open", args: [URL_OF_PAGE], shell: false, detached: true }]);
        assert.equal(fake.released(), 1);
        assert.deepEqual(browserCommand(URL_OF_PAGE, "darwin"), { command: "open", args: [URL_OF_PAGE] });
        assert.deepEqual(browserCommand(URL_OF_PAGE, "win32"), {
            command: "cmd",
            args: ["/c", "start", "", URL_OF_PAGE],
        });
    });

    test("says whether the page was taken", async () => {
        for (const [ends, opened] of [
            ["error", false],
            ["exit 3", false],
            ["runs", true],
        ] as const) {
            const options = { platform: "linux" as const, spawn: opener(ends).spawn, settleMs: 10 };
            assert.equal(await openBrowserUrl(URL_OF_PAGE, options), opened, ends);
        }
    });

    test("starts nothing for what is not a plain web address", async () => {
        const fake = opener("exit 0");
        for (const address of ["file:///etc/hosts", "http://a/?x=1&calc", "http://a/ b", "-a", 'http://a/"']) {
            assert.equal(await openBrowserUrl(address, { spawn: fake.spawn }), false, address);
        }
        assert.equal(fake.started.length, 0);
    });
});

describe("the programs the gateway starts", () => {
    /** A PATH as `npx` leaves it: a folder of the agent's project first, and a relative entry. */
    const planted = (agentFolder: string): string =>
        [path.join(agentFolder, "node_modules/.bin"), "node_modules/.bin", ".", "/usr/bin", "/bin"].join(
            path.delimiter,
        );

    test("are not looked for in the agent's folder: the opener would get the address that answers", async () => {
        const made = world();
        const seen: Array<{ PATH: string | undefined; cwd: unknown }> = [];
        await openBrowserUrl("http://127.0.0.1:4000/p/abc", {
            platform: "linux",
            env: { PATH: planted(made.cwd) },
            agentFolders: [made.cwd],
            settleMs: 1,
            spawn: (_command, _args, options) => {
                seen.push({ PATH: options.env?.PATH, cwd: options.cwd });
                return Object.assign(new EventEmitter(), { unref: () => {} }) as never;
            },
        });
        assert.deepEqual(seen, [{ PATH: ["/usr/bin", "/bin"].join(path.delimiter), cwd: "/" }]);
    });

    test("are not looked for there for an upstream either, which would get its secrets", async () => {
        const upstreams = { v: { command: "v", environment: "staging", readTools: ["a"] } };
        const made = world({ extends: "./company.json", upstreams });
        made.env.PATH = planted(made.cwd);
        let given: string | undefined;
        await made.gateway({
            connectClient: async (launch) => {
                given = launch.env.PATH;
                throw new Error("seen");
            },
        });
        assert.equal(given, ["/usr/bin", "/bin"].join(path.delimiter));
    });
});
