// The control socket when it closes: a client that never ends its own side, as a suspended one does, holds up nothing.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { listenControl } from "../src/control.ts";
import type { ControlHandlers } from "../src/control.ts";
import { DAEMON_METHODS } from "../src/wire.ts";

const folder = mkdtempSync(path.join(tmpdir(), "jig-control-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const handlers = Object.fromEntries(
    DAEMON_METHODS.map((method) => [method, () => ({ method })]),
) as unknown as ControlHandlers;

describe("the control socket closes", () => {
    test("at once, although a client that has its reply keeps its side open, and the reply still arrives", async () => {
        const file = path.join(folder, "control.sock");
        const control = await listenControl(file, "the-token", handlers);
        const client = connect({ path: file, allowHalfOpen: true });
        let text = "";
        client.on("data", (chunk: Buffer) => {
            text += chunk.toString("utf8");
        });
        const ended = new Promise((resolve) => client.once("end", resolve));
        client.write(`${JSON.stringify({ id: 1, token: "the-token", method: "hello" })}\n`);
        await ended;
        assert.deepEqual(JSON.parse(text), { id: 1, ok: true, result: { method: "hello" } });
        const idle = connect({ path: file, allowHalfOpen: true });
        idle.on("error", () => undefined);
        await new Promise((resolve) => idle.once("connect", resolve));
        const from = Date.now();
        await control.close();
        assert.ok(Date.now() - from < 900, "the close waited for a client");
        client.destroy();
        idle.destroy();
    });
});
