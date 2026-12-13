// A daemon in a process of its own, for a test that kills it: `node daemon-main.ts <stateDir>`. It prints "ready" once
// it answers, with the fake agent's launcher and a stand-in workbench that listens nowhere.
import path from "node:path";
import { startDaemon } from "../../src/serve.ts";
import type { UiModule } from "../../src/serve.ts";
import { testLauncher } from "./test-launcher.ts";

const stateDir = process.argv[2];
if (stateDir === undefined) throw new Error("usage: daemon-main.ts <stateDir>");
const ui = {
    openBrowserUrl: async () => false,
    startUi: async () => ({
        url: "http://localhost:4321/#t=first",
        origin: "http://localhost:4321",
        port: 4321,
        opened: Promise.resolve(false),
        bootUrl: () => "http://localhost:4321/#t=boot",
        listeners: () => 0,
        polling: () => false,
        close: async () => {},
    }),
} as unknown as UiModule;
await startDaemon({
    stateDir,
    configDir: path.join(path.dirname(stateDir), "config"),
    cliVersion: "9.9.9",
    settings: { maintenance: { spillDays: 14 }, runs: { maxConcurrent: 2, streamCapMiB: 512, streamDays: 14 } },
    loadUi: async () => ui,
    source: () => ({}) as never,
    launchers: { fake: testLauncher() },
    runHost: { tickMs: 20, watchMs: 50 },
});
process.stdout.write("ready\n");
setInterval(() => {}, 60_000);
