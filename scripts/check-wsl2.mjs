// Opt-in local check. Compare the host's working Windows interop with the sandbox probe before running the suites.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { release } from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const WSL_INTEROP_PROGRAM = "/mnt/c/Windows/System32/cmd.exe";

function fail(message) {
    console.error(`check:wsl2: ${message}`);
    process.exit(1);
}

function runStep(what, command, args, env = process.env) {
    console.log(`\ncheck:wsl2: ${what}`);
    console.log(`$ ${[command, ...args].join(" ")}`);
    const result = spawnSync(command, args, { cwd: ROOT, env, stdio: "inherit" });
    if (result.error !== undefined) fail(`${what} could not start: ${result.error.message}`);
    if (result.status !== 0) {
        const how = result.status === null ? `signal ${result.signal ?? "unknown"}` : `exit ${result.status}`;
        fail(`${what} failed (${how})`);
    }
}

async function main() {
    if (process.platform !== "linux" || !/\bwsl2\b/i.test(release())) {
        fail(`Expected a WSL2 Linux kernel. Found ${process.platform} ${release()}.`);
    }

    const { detectWsl, probeSandbox } = await import("../packages/sandbox/src/pure.ts");
    if (!detectWsl()) fail("The sandbox could not identify this Linux host as WSL.");
    if (!existsSync(WSL_INTEROP_PROGRAM)) {
        fail(`Missing ${WSL_INTEROP_PROGRAM}. Windows interop could not be tested.`);
    }

    // A host with disabled interop would otherwise pass even if the sandbox did nothing.
    const control = spawnSync(WSL_INTEROP_PROGRAM, ["/d", "/c", "echo", "jig-wsl2-check"], {
        cwd: path.dirname(WSL_INTEROP_PROGRAM),
        encoding: "utf8",
        timeout: 5000,
    });
    if (control.status !== 0 || control.stdout?.trim() !== "jig-wsl2-check") {
        fail("Windows interop is unavailable outside the sandbox. The isolation check is inconclusive.");
    }

    const probe = await probeSandbox();
    if (!probe.ok) {
        const fix = probe.fix ? `\n${probe.fix}` : "";
        fail(`${probe.reason ?? "The sandbox probe failed."}${fix}`);
    }
    if (!probe.wsl || probe.wslInteropBlocked !== true) {
        fail("The sandbox probe did not confirm that Windows interop was blocked.");
    }
    console.log(`check:wsl2: ${probe.backend} blocked Windows interop. The host control passed.`);

    const requireSandbox = { ...process.env, JIG_REQUIRE_SANDBOX: "1" };
    runStep(
        "real sandbox tests (required)",
        process.execPath,
        ["--test", "--test-timeout=600000", "packages/sandbox/test/*.test.ts"],
        requireSandbox,
    );
    runStep("daemon process recovery tests", process.execPath, [
        "--test",
        "--test-timeout=600000",
        "packages/daemon/test/runs-reattach.test.ts",
    ]);
    runStep("packed Pi extension check with sandboxed bash", "npm", ["run", "check:pi"], requireSandbox);

    console.log("\ncheck:wsl2: passed");
}

await main();
