// The program that polls, as the daemon keeps it: its environment, how it greets, what a crash, a hang and a change of the
// settings do to the watches in flight, and when it ends. The program is a fake that speaks the real lines.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { pidAlive } from "../src/files.ts";
import { buildWatchEnv } from "../src/watch-child.ts";
import { readWatchEvents } from "../src/watches-files.ts";
import { tarballProblems } from "../../../scripts/published.mjs";
import { stateFolder } from "./support.ts";
import { bench, CONFIG_DIR, inStatus, refused, until } from "./watch-support.ts";
import type { Bench } from "./watch-support.ts";

const starts = (b: Bench): number[] =>
    b
        .asked()
        .filter((line) => line.startsWith("start "))
        .map((line) => Number(line.slice("start ".length)));
const errorsOf = (b: Bench, id: string): number =>
    readWatchEvents(b.stateDir, id).filter((event) => event.type === "error").length;

describe("the environment of the program that polls", () => {
    const env = {
        HOME: "/home/dev",
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        PATH: "/usr/bin:relative:/start/node_modules/.bin",
        PASSWORD_STORE_DIR: "/home/dev/.password-store",
        GNUPGHOME: "/home/dev/.gnupg",
        SSH_AUTH_SOCK: "/run/ssh",
        XDG_RUNTIME_DIR: "/run/user/1000",
        DISPLAY: ":0",
        WAYLAND_DISPLAY: "wayland-0",
        XAUTHORITY: "/home/dev/.Xauthority",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
        NODE_OPTIONS: "--import=/x.mjs",
        LD_PRELOAD: "/x.so",
        KUBECONFIG: "/x",
        GH_TOKEN: "not-a-real-one",
        JIG_TICKET: "ABC-1",
        JIG_STATE_DIR: "/elsewhere",
        BROWSER: "/x",
    };

    test("is built from nothing: no screen, no desktop bus, no flags for Node, no token, no session's own values", () => {
        assert.deepEqual(buildWatchEnv({ env, startCwd: "/start", stateDir: "/state", configDir: "/config" }), {
            HOME: "/home/dev",
            LANG: "C.UTF-8",
            LC_ALL: "C.UTF-8",
            PASSWORD_STORE_DIR: "/home/dev/.password-store",
            GNUPGHOME: "/home/dev/.gnupg",
            SSH_AUTH_SOCK: "/run/ssh",
            XDG_RUNTIME_DIR: "/run/user/1000",
            PATH: "/usr/bin",
            JIG_STATE_DIR: "/state",
            JIG_CONFIG_DIR: "/config",
        });
    });

    test("is what the program gets, in the daemon's own folder", async () => {
        const b = bench({ env });
        await inStatus(b, await b.start(["done"]), "done");
        const seen = JSON.parse(readFileSync(path.join(b.stateDir, "daemon", "fake-watch-env.json"), "utf8"));
        for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "NODE_OPTIONS"]) {
            assert.equal(name in seen, false, name);
        }
        assert.equal(seen.JIG_STATE_DIR, b.stateDir);
    });
});

describe("how it greets", () => {
    test("another watch protocol is refused, and the person is told to restart the daemon", async () => {
        const b = bench({ setup: { watchProtocol: 2 } });
        await assert.rejects(b.start(["done"]), (error: Error & { code?: string }) => {
            assert.equal(error.code, "child");
            assert.match(error.message, /watch protocol 2; this daemon speaks 1\)\. Run `jig-v2 daemon restart`/);
            return true;
        });
    });

    test("one that reads other settings is refused, and so is one that says nothing or ends", async () => {
        const other = bench({ setup: { configDir: "/elsewhere" } });
        await assert.rejects(other.start(["done"]), /read the settings in \/elsewhere/);
        const mute = bench({ setup: { mute: true }, child: { helloMs: 300 } });
        await assert.rejects(mute.start(["done"]), /did not start in time/);
        const gone = bench({ setup: { exit: true } });
        await assert.rejects(gone.start(["done"]), /ended by itself/);
        const missing = bench({ entry: path.join(stateFolder(), "none.mjs") });
        await assert.rejects(missing.start(["done"]), /ended by itself/);
        assert.equal(await refused(() => bench({ entry: null }).start(["done"])), "no-program");
    });

    test("what did not load in it is told", async () => {
        const b = bench({ setup: { notes: ["the connector acme did not load"] } });
        await b.start(["slowly"]);
        assert.deepEqual(b.runner.status().notes, ["the connector acme did not load"]);
        assert.ok(b.logs.some((line) => line.includes("the connector acme did not load")));
    });
});

describe("when it fails with polls under way", () => {
    test("a crash counts one error for the watch, and a new program goes on", async () => {
        const b = bench();
        const id = await b.start(["pending", "crash-once", "done"]);
        const done = await inStatus(b, id, "done");
        assert.equal(done.result?.outcome, "passed");
        assert.equal(errorsOf(b, id), 1);
        assert.equal(starts(b).length, 2);
        const error = readWatchEvents(b.stateDir, id).find((event) => event.type === "error");
        assert.match((error as { message: string }).message, /the watch program failed: it ended by itself/);
    });

    test("one that stops answering is killed, with one error for each watch it held", async () => {
        const b = bench({ child: { pollTimeoutMs: 100, hangMs: 100 } });
        const hung = await b.start(["hang"]);
        const beside = await b.start(["hang"]);
        await until("an error each", () => errorsOf(b, hung) === 1 && errorsOf(b, beside) === 1);
        const [pid] = starts(b);
        await until("its end", () => !pidAlive(pid as number));
        assert.ok(b.asked().includes("cancel"), "it was told to give up first");
        await inStatus(b, hung, "paused");
    });

    test("a line that is not its protocol ends it", async () => {
        const b = bench();
        const id = await b.start(["garbage"]);
        assert.match((await inStatus(b, id, "paused")).lastError ?? "", /not JSON/);
    });

    test("a change of the settings is no error: a new program is asked the same", async () => {
        const b = bench();
        const id = await b.start(["pending", "restart-once", "done"]);
        assert.equal((await inStatus(b, id, "done")).polls, 3);
        assert.equal(errorsOf(b, id), 0);
        assert.equal(starts(b).length, 2);
        assert.ok(!b.logs.some((line) => line.includes("failed")), b.logs.join("\n"));
    });

    test("each failure makes the wait longer, and after a few every watch is paused until someone resumes one", async () => {
        const b = bench({ child: { maxFailures: 2, backoffMs: 100, maxBackoffMs: 1000 } });
        const first = await b.start(["slowly", "slowly", "done"]);
        await until("the poll", () => b.record(first)?.polls === 1);
        const crashing = await b.start(["crash"]);
        await until("the first failure", () => b.child.readiness().state === "wait");
        assert.equal(await refused(() => b.start(["done"])), "child");
        for (const id of [first, crashing]) assert.equal((await inStatus(b, id, "paused")).paused?.code, "child");
        assert.match(b.record(first)?.paused?.reason ?? "", /keeps failing.*jig doctor/);
        assert.equal(b.runner.status().program, "failing");
        b.runner.resume({ id: first });
        await until("the next poll", () => b.record(first)?.polls === 2);
        assert.equal(b.runner.status().program, "running");
    });
});

describe("when it ends", () => {
    test("with nothing to watch, after its idle time; not while a watch is open", async () => {
        const b = bench({ child: { idleMs: 60 } });
        const id = await b.start(["slowly"]);
        const [pid] = starts(b);
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.ok(pidAlive(pid as number));
        b.runner.stop({ id });
        await until("its end", () => !pidAlive(pid as number));
        assert.equal(b.runner.status().program, "idle");
    });

    test("after it ran long enough, once its polls are answered", async () => {
        const b = bench({ child: { recycleMs: 0 } });
        await inStatus(b, await b.start(["pending", "done"]), "done");
        assert.equal(starts(b).length, 3, "one for the check and one for each poll");
        const all = starts(b);
        await until("the first ones' end", () => all.slice(0, 2).every((pid) => !pidAlive(pid)));
    });

    test("a close of the daemon leaves no process, even of one that does not listen", async () => {
        const b = bench({ setup: { deaf: true }, child: { stopMs: 100 } });
        await b.start(["hang"]);
        const [pid] = starts(b);
        await b.runner.close();
        assert.equal(pidAlive(pid as number), false);
        assert.equal(await refused(() => b.start(["done"])), "stopping");
    });
});

describe("the tests' fake program", () => {
    test("is refused in a tarball", () => {
        const problems = tarballProblems(
            path.resolve(import.meta.dirname, "../../cli"),
            ["dist/fake-watch-child.mjs"],
            "packages/cli",
        );
        assert.ok(problems.some((problem: string) => problem.includes("fake watch program")));
        assert.equal(CONFIG_DIR.startsWith("/"), true);
    });
});
