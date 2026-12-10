// What a release publishes from its tag: the dist-tag of each kind of version, and every reason to stop.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { distTagOf, isReachable, ReleaseError, releaseMeta, summarize, versionOfTag } from "../release-meta.mjs";
import { put, temporary } from "./support.ts";

const stated =
    (version: string, problems: string[] = []) =>
    () => ({ version, problems });

describe("the dist-tag", () => {
    test("is latest for a plain version, beta for -beta.N and next for -rc.N", () => {
        assert.equal(distTagOf("1.2.3"), "latest");
        assert.equal(distTagOf("0.2.0-beta.1"), "beta");
        assert.equal(distTagOf("0.2.0-beta.0"), "beta");
        assert.equal(distTagOf("1.0.0-rc.12"), "next");
    });

    test("never makes a prerelease latest: any other prerelease is refused", () => {
        for (const version of [
            "1.0.0-alpha.1",
            "1.0.0-beta",
            "1.0.0-beta.01",
            "1.0.0-rc.1.2",
            "1.0.0-next.1",
            "1.0.0-0",
        ]) {
            assert.throws(() => distTagOf(version), ReleaseError, version);
        }
    });

    test("refuses what is not an exact version", () => {
        for (const version of ["^1.2.3", "1.2", "v1.2.3", "1.2.3+build.1", ""]) {
            assert.throws(() => distTagOf(version), /is not an exact version/, version);
        }
    });
});

describe("the release", () => {
    test("takes the version from a tag that starts with v", () => {
        assert.equal(versionOfTag("v0.2.0-beta.1"), "0.2.0-beta.1");
        assert.equal(versionOfTag("refs/tags/v1.0.0"), "1.0.0");
        assert.throws(() => versionOfTag("0.2.0"), /does not start with v/);
    });

    test("publishes the three packages in order, under the tag's dist-tag", () => {
        assert.deepEqual(releaseMeta({ tag: "v0.2.0-beta.1", versions: stated("0.2.0-beta.1") }), {
            version: "0.2.0-beta.1",
            distTag: "beta",
            prerelease: true,
            packages: ["@clawdbuilder/jig-pi", "@clawdbuilder/jig-claude-code", "@clawdbuilder/jig-cli"],
        });
        assert.equal(releaseMeta({ tag: "v1.0.0", versions: stated("1.0.0") }).prerelease, false);
    });

    test("stops when the tag and the repository disagree, or the repository disagrees with itself", () => {
        assert.throws(
            () => releaseMeta({ tag: "v0.2.0-beta.2", versions: stated("0.2.0-beta.1") }),
            /the tag says 0\.2\.0-beta\.2, and package\.json says 0\.2\.0-beta\.1/,
        );
        assert.throws(
            () =>
                releaseMeta({
                    tag: "v0.2.0-beta.1",
                    versions: stated("0.2.0-beta.1", ["adapters/pi/package.json is 0.1.2"]),
                }),
            /not the same everywhere:\n {2}adapters\/pi\/package\.json is 0\.1\.2/,
        );
    });

    test("stops when the tagged commit is not on the branch", () => {
        const root = temporary();
        const git = (...args: string[]) => {
            const result = spawnSync("git", args, {
                cwd: root,
                encoding: "utf8",
                env: {
                    ...process.env,
                    GIT_AUTHOR_NAME: "t",
                    GIT_AUTHOR_EMAIL: "t@example.com",
                    GIT_COMMITTER_NAME: "t",
                    GIT_COMMITTER_EMAIL: "t@example.com",
                },
            });
            assert.equal(result.status, 0, result.stderr);
            return result.stdout.trim();
        };
        git("init", "-q", "-b", "main");
        put(root, "a.txt", "a\n");
        git("add", ".");
        git("commit", "-q", "-m", "a");
        const merged = git("rev-parse", "HEAD");
        git("checkout", "-q", "-b", "side");
        put(root, "b.txt", "b\n");
        git("add", ".");
        git("commit", "-q", "-m", "b");
        const side = git("rev-parse", "HEAD");
        assert.equal(isReachable(merged, "main", root), true);
        assert.equal(isReachable(side, "main", root), false);
        const meta = { tag: "v1.0.0", branch: "main", root, versions: stated("1.0.0") };
        assert.equal(releaseMeta({ ...meta, commit: merged }).version, "1.0.0");
        assert.throws(
            () => releaseMeta({ ...meta, commit: side }),
            /is not on main: tag a commit that was merged there/,
        );
        assert.throws(() => isReachable("0".repeat(40), "main", root), /git merge-base failed/);
    });
});

describe("the tarballs of a release", () => {
    const packed = (name: string, version: string) => [
        { name, version, entryCount: 3, size: 2048, unpackedSize: 4096, files: [] },
    ];
    const folder = (versions: Record<string, string>) => {
        const dir = temporary();
        const sums: string[] = [];
        for (const [name, version] of Object.entries(versions)) {
            const tarball = `${name.slice(1).replace("/", "-")}-${version}.tgz`;
            put(dir, tarball, "x");
            put(dir, `${tarball}.json`, JSON.stringify(packed(name, version)));
            sums.push(`${"a".repeat(64)}  ${tarball}`);
        }
        put(dir, "SHA256SUMS", `${sums.join("\n")}\n`);
        return dir;
    };
    const three = {
        "@clawdbuilder/jig-pi": "0.2.0-beta.1",
        "@clawdbuilder/jig-claude-code": "0.2.0-beta.1",
        "@clawdbuilder/jig-cli": "0.2.0-beta.1",
    };

    test("are the three packages at the version, summed up in a table", () => {
        const table = summarize(folder(three), "0.2.0-beta.1");
        assert.match(table, /^### Tarballs for 0\.2\.0-beta\.1\n/);
        for (const name of Object.keys(three))
            assert.match(table, new RegExp(`\\| \`${name}\` \\| 3 \\| 2\\.0 KiB \\| 4\\.0 KiB \\| \`a{64}\` \\|`));
    });

    test("stop at a missing package, another version, or a tarball with no sum", () => {
        const { "@clawdbuilder/jig-cli": _cli, ...two } = three;
        assert.throws(() => summarize(folder(two), "0.2.0-beta.1"), /the tarballs are .*, not /);
        assert.throws(
            () => summarize(folder({ ...three, "@clawdbuilder/jig-pi": "0.1.2" }), "0.2.0-beta.1"),
            /not at 0\.2\.0-beta\.1: @clawdbuilder\/jig-pi@0\.1\.2/,
        );
        const dir = folder(three);
        put(dir, "SHA256SUMS", "");
        assert.throws(() => summarize(dir, "0.2.0-beta.1"), /SHA256SUMS has no line for/);
    });
});
