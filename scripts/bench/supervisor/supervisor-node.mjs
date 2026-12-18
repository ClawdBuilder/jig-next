// Minimal supervisor boundary: start a peer with inherited stdio and mirror its exit status.
import { spawn } from "node:child_process";
import { constants } from "node:os";

const [program, ...args] = process.argv.slice(2);
if (program === undefined) {
    process.stderr.write("usage: supervisor-node.mjs <program> [args...]\n");
    process.exit(64);
}

let done = false;
const finish = (code) => {
    if (done) return;
    done = true;
    process.exit(code);
};

const child = spawn(program, args, { stdio: "inherit" });
child.on("error", (error) => {
    process.stderr.write(`supervisor-node: could not start ${program}: ${error.message}\n`);
    finish(127);
});
child.on("exit", (code, signal) => {
    if (code !== null) {
        finish(code);
        return;
    }
    finish(128 + (constants.signals[signal] ?? 0));
});
