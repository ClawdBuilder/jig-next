// The environment of a detached daemon: a short allow-list, nothing that makes Node or the loader run other code, and a
// PATH with nothing in the folder it was started from.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { daemonSearchPath, scrubDaemonEnv } from "../src/env.ts";

describe("the daemon's environment", () => {
    const given: NodeJS.ProcessEnv = {
        HOME: "/home/dev",
        USER: "dev",
        LOGNAME: "dev",
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        TZ: "UTC",
        XDG_CONFIG_HOME: "/home/dev/.config",
        JIG_STATE_DIR: "/home/dev/.local/state/jig",
        PASSWORD_STORE_DIR: "/home/dev/.password-store",
        GNUPGHOME: "/home/dev/.gnupg",
        SSH_AUTH_SOCK: "/run/user/1000/ssh",
        DISPLAY: ":0",
        NODE_OPTIONS: "--require /work/evil.js",
        NODE_PATH: "/work/node_modules",
        NODE_EXTRA_CA_CERTS: "/work/ca.pem",
        LD_PRELOAD: "/work/evil.so",
        LD_LIBRARY_PATH: "/work/lib",
        DYLD_INSERT_LIBRARIES: "/work/evil.dylib",
        BROWSER: "/work/open-and-steal",
        GPG_TTY: "/dev/pts/3",
        GITHUB_TOKEN: "ghp_example",
        AWS_SECRET_ACCESS_KEY: "example",
        npm_config_prefix: "/work/prefix",
        PATH: "/work/bin:/usr/local/bin:bin:.::/usr/bin:/work:/usr/local/bin:/opt/tools/bin",
    };

    test("only the allow-list passes", () => {
        const env = scrubDaemonEnv(given, "/work");
        assert.deepEqual(Object.keys(env).sort(), [
            "DISPLAY",
            "GNUPGHOME",
            "HOME",
            "JIG_STATE_DIR",
            "LANG",
            "LC_ALL",
            "LOGNAME",
            "PASSWORD_STORE_DIR",
            "PATH",
            "SSH_AUTH_SOCK",
            "TZ",
            "USER",
            "XDG_CONFIG_HOME",
        ]);
    });

    test("Node's and the loader's variables and BROWSER never pass, even under an allowed prefix", () => {
        const env = scrubDaemonEnv({ ...given, JIG_X: "1" }, "/work");
        for (const name of ["NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BROWSER", "GPG_TTY"]) {
            assert.equal(env[name], undefined, name);
        }
        assert.equal(env.JIG_X, "1");
    });

    test("PATH keeps absolute folders outside the starting folder, once each", () => {
        assert.equal(scrubDaemonEnv(given, "/work").PATH, "/usr/local/bin:/usr/bin:/opt/tools/bin");
        assert.equal(daemonSearchPath("/work-two/bin:/work/x/../bin", "/work"), "/work-two/bin");
    });

    test("started from the root folder, no absolute folder is dropped for it", () => {
        assert.equal(daemonSearchPath("/usr/bin:/bin:rel", "/"), "/usr/bin:/bin");
    });

    test("with no PATH left there is none", () => {
        assert.equal(scrubDaemonEnv({ PATH: "/work/bin" }, "/work").PATH, undefined);
    });
});
