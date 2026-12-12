// A stand-in coding agent for the daemon's tests: it reads its prompt on standard input, writes JSON lines on standard
// output as a real agent's stream would, and behaves as the mode in its first argument says. It knows no real agent.
//   fake-agent.mjs <mode> <session id> [go file]
// A mode that waits does so until the go file exists.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const [mode = "complete", session = "", go = ""] = process.argv.slice(2);
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const goAhead = () => go === "" || existsSync(go);
const forever = () => setInterval(() => {}, 60_000);

let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
if (prompt === "") {
    process.stderr.write("Error: Input must be provided either through stdin or as a prompt argument\n");
    process.exit(1);
}

const init = (extra = {}) => out({ type: "init", session, cwd: process.cwd(), governed: true, ...extra });
const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, costUsd: 0.01, turns: 1 };
const result = (ok = true, extra = {}) =>
    out({ type: "result", session, ok, summary: "done with the ticket", usage, denials: 1, ...extra });

switch (mode) {
    case "complete":
        init();
        while (!goAhead()) await wait(20);
        result();
        break;
    case "fail":
        init();
        result(false, { failure: "boom" });
        break;
    case "hang":
        init();
        forever();
        break;
    case "no-init":
        forever();
        break;
    case "ungoverned":
        init({ governed: false });
        forever();
        break;
    case "exit-without-result":
        init();
        break;
    case "count": {
        init();
        let n = 0;
        while (!goAhead()) {
            out({ type: "tick", n: n++ });
            await wait(5);
        }
        out({ type: "tick-end", n });
        result();
        break;
    }
    case "env":
        init();
        out({ type: "env", env: process.env, prompt });
        result();
        break;
    case "spam": {
        init();
        const line = `${JSON.stringify({ type: "noise", text: "x".repeat(64 * 1024) })}\n`;
        for (;;) process.stdout.write(line);
    }
    case "long-line":
        init();
        process.stdout.write(`{"type":"noise","text":"${"y".repeat(9 * 1024 * 1024)}"}\n`);
        result();
        break;
    case "stubborn": {
        process.on("SIGTERM", () => {});
        const child = spawn("sleep", ["60"], { stdio: "ignore" });
        out({ type: "child", pid: child.pid });
        init();
        forever();
        break;
    }
    default:
        process.stderr.write(`unknown mode ${mode}\n`);
        process.exit(2);
}
