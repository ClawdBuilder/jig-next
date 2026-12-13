// Where the configuration and the state live: the order the configuration folder is chosen in, the fallback folders, the
// state folder from a given environment, and private files.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
    appendPrivateLine,
    CONFIG_FILE_NAME,
    configDir,
    configFile,
    createPrivateFile,
    earlyStateSecretFolders,
    privateDir,
    privateDirIn,
    removeIfEmpty,
    removeOldFiles,
    replacePrivateFile,
    resolveConfigFile,
    stateDir,
    stateFolderPaths,
} from "@clawdbuilder/jig-policy";

const root = mkdtempSync(path.join(tmpdir(), "jig-policy-paths-"));
after(() => rmSync(root, { recursive: true, force: true }));

const mode = (file: string): number => statSync(file).mode & 0o777;

describe("the configuration folder", () => {
    const all = {
        JIG_CONFIG_DIR: "/srv/from-config-dir",
        JIG_HOME: "/srv/from-home",
        XDG_CONFIG_HOME: "/srv/xdg",
    };

    test("an explicit folder comes first, then JIG_CONFIG_DIR, JIG_HOME, XDG_CONFIG_HOME and ~/.config/jig", () => {
        assert.equal(configDir(all, "  /srv/explicit  "), "/srv/explicit");
        assert.equal(configDir(all, "   "), "/srv/from-config-dir");
        assert.equal(configDir({ ...all, JIG_CONFIG_DIR: " " }), "/srv/from-home");
        assert.equal(configDir({ XDG_CONFIG_HOME: "/srv/xdg" }), "/srv/xdg/jig");
        assert.equal(configDir({}), path.join(homedir(), ".config", "jig"));
    });

    test("a relative XDG_CONFIG_HOME is ignored; a relative folder named otherwise is resolved", () => {
        assert.equal(configDir({ XDG_CONFIG_HOME: "relative" }), path.join(homedir(), ".config", "jig"));
        assert.equal(configDir({ JIG_HOME: "here" }), path.resolve("here"));
    });

    test("the file is jig.json inside it", () => {
        assert.equal(CONFIG_FILE_NAME, "jig.json");
        assert.equal(configFile("/srv/jig"), "/srv/jig/jig.json");
    });

    test("a fallback folder is used only when the canonical file is absent and the fallback has one", () => {
        const canonical = path.join(root, "canonical");
        const empty = path.join(root, "empty");
        const old = path.join(root, "old");
        for (const folder of [canonical, empty, old]) mkdirSync(folder);
        const options = { env: { JIG_CONFIG_DIR: canonical }, fallbackDirs: ["", empty, old] };

        assert.deepEqual(resolveConfigFile(options), {
            dir: canonical,
            file: configFile(canonical),
            source: "env",
            exists: false,
        });
        writeFileSync(configFile(old), "{}");
        assert.deepEqual(resolveConfigFile(options), {
            dir: old,
            file: configFile(old),
            source: "fallback",
            exists: true,
        });
        writeFileSync(configFile(canonical), "{}");
        assert.equal(resolveConfigFile(options).dir, canonical);
        assert.equal(resolveConfigFile({ ...options, explicitDir: canonical }).source, "explicit");
        assert.equal(resolveConfigFile({ env: { XDG_CONFIG_HOME: root } }).source, "xdg");
    });
});

describe("the state folder", () => {
    test("comes from the environment that is given: JIG_STATE_DIR, else XDG_STATE_HOME, else ~/.local/state", () => {
        assert.equal(stateDir({ JIG_STATE_DIR: "/srv/state", XDG_STATE_HOME: "/srv/xdg" }), "/srv/state");
        assert.equal(stateDir({ XDG_STATE_HOME: "/srv/xdg" }), "/srv/xdg/jig");
        assert.equal(stateDir({ XDG_STATE_HOME: "relative" }), path.join(homedir(), ".local", "state", "jig"));
    });

    test("folders are private at every level, and so are files", () => {
        const state = path.join(root, "state");
        const dir = privateDir({ JIG_STATE_DIR: state }, "a", "b");
        assert.equal(dir, path.join(state, "a", "b"));
        for (const folder of [state, path.join(state, "a"), dir]) assert.equal(mode(folder), 0o700);
        assert.equal(privateDirIn(state, "a", "b"), dir);

        const file = path.join(dir, "one");
        createPrivateFile(file, "first");
        assert.throws(() => createPrivateFile(file, "again"), { code: "EEXIST" });
        appendPrivateLine(file, " and more");
        assert.equal(readFileSync(file, "utf8"), "first and more");
        replacePrivateFile(file, "replaced");
        assert.equal(readFileSync(file, "utf8"), "replaced");
        assert.equal(mode(file), 0o600);
        assert.deepEqual(readdirSync(dir), ["one"], "no temporary file is left");

        assert.equal(removeOldFiles(dir, 1), 0);
        assert.equal(removeOldFiles(dir, 1, Date.now() + 3 * 86_400_000), 1);
        removeIfEmpty(dir);
        assert.deepEqual(readdirSync(path.join(state, "a")), []);
    });
});

describe("the secret state folders made before a sandbox", () => {
    test("are the daemon's, the watches' and the run streams', each a secret of the state folder, and none for an empty or relative one", () => {
        const state = path.join(root, "early-state");
        const folders = earlyStateSecretFolders(state);
        assert.deepEqual(folders, [
            path.join(state, "daemon"),
            path.join(state, "watches"),
            path.join(state, "run-streams"),
        ]);
        const secrets = stateFolderPaths({ stateDir: state, home: homedir() })
            .filter((entry) => entry.kind === "secret")
            .map((entry) => entry.path);
        for (const folder of folders) assert.ok(secrets.includes(folder), folder);
        assert.deepEqual(earlyStateSecretFolders(""), []);
        assert.deepEqual(earlyStateSecretFolders("relative/state"), []);
    });
});
