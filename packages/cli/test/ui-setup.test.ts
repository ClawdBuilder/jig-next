// Setting up and removing an agent from the workbench, end to end in the CLI: a reviewed plan writes nothing, its
// single-use token applies the adapter's own setup and saves agents.<agent>.configDir through the settings save path,
// and edits since the review are refused. Every folder is temporary; no real agent folder is touched.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { createContext } from "../src/context.ts";
import type { CliContext } from "../src/context.ts";
import { createAgentSetupController, TOKEN_LIFETIME_MS } from "../src/ui-setup.ts";
import { machine, NOW, readJson } from "./support.ts";
import type { Machine } from "./support.ts";

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const modeOf = (file: string): string => (lstatSync(file).mode & 0o777).toString(8);

interface Made {
    m: Machine;
    ctx: CliContext;
    setup: ReturnType<typeof createAgentSetupController>;
    advance(ms: number): void;
    history(): string[];
    records(): Array<Record<string, unknown>>;
    jig(): string;
}

function made(own: string | null = null, homeOwn: string | null = null): Made {
    const m = machine();
    if (own !== null) m.put(m.files.jig, own);
    if (homeOwn !== null) m.put(path.join(m.configDir, "company.json"), homeOwn);
    let clock = NOW;
    const adapters = m.adapters("2.1.300", "1.7.2", "2.0.27");
    const ctx = createContext({ env: m.env, cwd: m.cwd, adapters, now: () => clock }, m.configDir);
    const setup = createAgentSetupController(ctx);
    return {
        m,
        ctx,
        setup,
        advance: (ms) => {
            clock = new Date(clock.getTime() + ms);
        },
        history: () => {
            const folder = path.join(m.stateDir, "settings-history");
            return existsSync(folder) ? readdirSync(folder).map((name) => path.join(folder, name)) : [];
        },
        records: () => {
            const folder = path.join(m.stateDir, "records");
            return existsSync(folder)
                ? readdirSync(folder).flatMap((name) =>
                      readFileSync(path.join(folder, name), "utf8")
                          .split("\n")
                          .filter(Boolean)
                          .map((line) => JSON.parse(line) as Record<string, unknown>),
                  )
                : [];
        },
        jig: () => (existsSync(m.files.jig) ? readFileSync(m.files.jig, "utf8") : ""),
    };
}

describe("previewing agent setup", () => {
    test("a separate Claude Code profile plans the jig.json change and the adapter's changes, and writes nothing", async () => {
        const { m, setup } = made();
        const preview = await setup.preview({ agent: "claude-code", profile: "separate" });
        const target = path.join(m.home, ".claude-jig");
        assert.deepEqual(preview.problems, []);
        assert.equal(preview.action, "install");
        assert.equal(preview.profileDir, target);
        assert.equal("targetDir" in preview, false);
        assert.equal("configDir" in preview, false);
        assert.equal(preview.envVar, "CLAUDE_CONFIG_DIR");
        assert.equal(preview.changes[0]?.target, m.files.jig);
        assert.equal(preview.changes[0]?.kind, "write");
        assert.match(preview.changes[0]?.summary ?? "", /Create jig\.json with the defaults/);
        assert.ok(preview.changes.some((one) => one.target === path.join(target, "settings.json")));
        assert.equal(preview.jigConfigChange?.kind, "write");
        assert.equal(preview.jigConfigChange?.summary, "Remember claude-code profile (~/.claude-jig) in jig.json");
        assert.equal(preview.jigConfigChange?.key, "agents.claude-code.configDir");
        assert.equal(preview.jigConfigChange?.file, m.files.jig);
        assert.equal(preview.jigConfigChange?.value, "~/.claude-jig");
        assert.match(preview.jigConfigChange?.diff ?? "", /\+.*"agents"/);
        assert.match(preview.jigConfigChange?.diff ?? "", /"configDir": "~\/\.claude-jig"/);
        assert.equal("jigConfigDiff" in preview, false);
        assert.equal("plan" in preview, false);
        assert.match(preview.token ?? "", /^[A-Za-z0-9_-]{32}$/);
        assert.equal(preview.nextSteps?.signInCommand, "CLAUDE_CONFIG_DIR=~/.claude-jig claude");
        assert.equal(preview.nextSteps?.launchCommand, "CLAUDE_CONFIG_DIR=~/.claude-jig claude");
        assert.match(preview.nextSteps?.signInThen ?? "", /\/login/);
        assert.ok(
            preview.nextSteps?.commands?.some((command) =>
                command.startsWith("npm install -g @clawdbuilder/jig-claude-code@"),
            ),
        );
        assert.ok(
            preview.nextSteps?.commands?.some((command) =>
                command.startsWith("CLAUDE_CONFIG_DIR=~/.claude-jig claude plugin "),
            ),
        );
        assert.deepEqual(m.tree(), []);
    });

    test("the usual profile uses the detected folder and saves it in jig.json", async () => {
        const { m, setup } = made();
        const preview = await setup.preview({ agent: "claude-code", profile: "usual" });
        assert.deepEqual(preview.problems, []);
        assert.equal(preview.profileDir, m.claudeDir);
        assert.equal(
            preview.jigConfigChange?.value,
            path.join(m.claudeDir).replace(m.home, "~").split(path.sep).join("/"),
        );
        assert.equal(preview.nextSteps?.signInCommand, undefined, "the usual profile needs no separate sign-in");
    });

    test("Pi and OpenCode get their default separate folders and exact sign-in and launch commands", async () => {
        const { m, setup } = made();
        const pi = await setup.preview({ agent: "pi", profile: "separate" });
        assert.equal(pi.profileDir, path.join(m.home, ".pi", "jig-next-agent"));
        assert.equal(pi.nextSteps?.signInCommand, "PI_CODING_AGENT_DIR=~/.pi/jig-next-agent pi");
        assert.equal(pi.nextSteps?.launchCommand, "PI_CODING_AGENT_DIR=~/.pi/jig-next-agent pi");
        assert.match(pi.nextSteps?.signInThen ?? "", /\/login/);
        const oc = await setup.preview({ agent: "opencode", profile: "separate" });
        assert.equal(oc.profileDir, path.join(m.home, ".config", "opencode-jig"));
        assert.equal(oc.nextSteps?.signInCommand, "OPENCODE_CONFIG_DIR=~/.config/opencode-jig opencode auth login");
        assert.equal(oc.nextSteps?.launchCommand, "OPENCODE_CONFIG_DIR=~/.config/opencode-jig opencode");
    });

    test("a folder can be edited, must be absolute or ~/, and is refused inside config or state or as a link", async () => {
        const { m, setup } = made();
        const custom = path.join(m.home, "my-claude");
        const edited = await setup.preview({ agent: "claude-code", profile: "separate", dir: custom });
        assert.deepEqual(edited.problems, []);
        assert.equal(edited.profileDir, custom);
        assert.equal(edited.jigConfigChange?.value, "~/my-claude");

        const outside = path.join(m.root, "outside-profile");
        const absolute = await setup.preview({ agent: "claude-code", profile: "separate", dir: outside });
        assert.equal(absolute.jigConfigChange?.value, outside);

        const link = path.join(m.root, "a-link");
        mkdirSync(path.join(m.root, "real-dir"));
        symlinkSync(path.join(m.root, "real-dir"), link);
        for (const dir of [
            "relative/profile",
            path.join(m.configDir, "profile"),
            path.join(m.stateDir, "profile"),
            link,
        ]) {
            const bad = await setup.preview({ agent: "claude-code", profile: "separate", dir });
            assert.ok(bad.problems.length > 0, dir);
            assert.equal(bad.token, undefined, dir);
            assert.deepEqual(bad.changes, [], dir);
        }
        const noDirForUsual = await setup.preview({ agent: "pi", profile: "usual", dir: custom });
        assert.ok(noDirForUsual.problems.some((one) => /only be given for a separate profile/.test(one)));
    });

    test("a company lock on agents.<agent>.configDir gives problems and no token", async () => {
        const { m, setup } = made(null, JSON.stringify({ locks: ["agents.pi.configDir"] }));
        m.settings({ extends: "./company.json" });
        const preview = await setup.preview({ agent: "pi", profile: "separate" });
        assert.ok(
            preview.problems.some((one) => /agents\.pi\.configDir/.test(one)),
            preview.problems.join(" "),
        );
        assert.equal(preview.token, undefined);
    });

    test("an unknown agent is a problem and nothing is planned", async () => {
        const { setup } = made();
        const preview = await setup.preview({ agent: "other", profile: "separate" });
        assert.match(preview.problems.join(" "), /Unknown agent "other"/);
        assert.equal(preview.token, undefined);
    });
});

describe("applying a reviewed setup", () => {
    test("applies the adapter setup in the separate folder, saves jig.json with history and a settings record, and the token works once", async () => {
        const { m, setup, jig, history, records } = made('{ "theme": "dark" }\n');
        const preview = await setup.preview({ agent: "pi", profile: "separate" });
        assert.ok(preview.token);
        const target = path.join(m.home, ".pi", "jig-next-agent");
        assert.equal(existsSync(target), false, "preview made nothing");
        const applied = await setup.apply(preview.token);
        assert.ok(applied.ok, JSON.stringify(applied));
        assert.equal(applied.action, "install");
        assert.equal(applied.profileDir, target);
        assert.equal("targetDir" in applied, false);
        assert.equal("configDir" in applied, false);
        assert.equal(applied.nextSteps?.signInCommand, "PI_CODING_AGENT_DIR=~/.pi/jig-next-agent pi");
        assert.match(applied.message, /Setup applied for pi in ~\/\.pi\/jig-next-agent\./);
        assert.equal(modeOf(target), "700");
        assert.ok(existsSync(path.join(target, "settings.json")));
        const written = readJson(m.files.jig);
        assert.equal(written.theme, "dark");
        assert.equal(written.agents.pi.configDir, "~/.pi/jig-next-agent");
        assert.equal(existsSync(m.files.piSettings), false);
        assert.equal(history().length, 1);
        assert.equal(applied.history, history()[0]);
        assert.equal(readFileSync(history()[0] as string, "utf8"), '{ "theme": "dark" }\n');
        const settings = records().filter((one) => one.kind === "settings");
        assert.equal(settings.length, 1);
        assert.equal(settings[0]?.file, m.files.jig);
        assert.deepEqual(settings[0]?.sections, ["agents"]);
        assert.equal(settings[0]?.proof, "session");
        assert.equal(settings[0]?.agent, "jig-ui");
        assert.equal(settings[0]?.action, "add");
        assert.equal(settings[0]?.before, sha('{ "theme": "dark" }\n'));
        assert.equal(settings[0]?.after, sha(jig()));
        assert.equal(JSON.stringify(settings[0]).includes("jig-next-agent"), false, "the record holds no value");

        const again = await setup.apply(preview.token);
        assert.equal(again.ok, false);
        assert.equal(again.status, 410);
        assert.match(again.message, /expired or was already used/);
    });

    test("two reviews applied one after the other do not duplicate entries", async () => {
        const { m, setup, jig } = made('{ "theme": "dark" }\n');
        const first = await setup.preview({ agent: "pi", profile: "separate" });
        const second = await setup.preview({ agent: "pi", profile: "separate" });
        assert.ok(first.token && second.token);
        assert.ok((await setup.apply(first.token)).ok);
        const stale = await setup.apply(second.token);
        assert.equal(stale.ok, false);
        assert.equal(stale.status, 409);
        const again = await setup.preview({ agent: "pi", profile: "separate" });
        assert.deepEqual(again.changes, []);
        assert.equal(again.token, undefined);
        assert.deepEqual(readJson(m.files.jig), {
            theme: "dark",
            agents: { pi: { configDir: "~/.pi/jig-next-agent" } },
        });
        assert.equal(readJson(path.join(m.home, ".pi", "jig-next-agent", "settings.json")).packages.length, 1);
        assert.equal(jig().match(/jig-next-agent/g)?.length, 1);
    });

    test("a second review of the same setup has nothing to change and no token", async () => {
        const { setup } = made();
        const first = await setup.preview({ agent: "claude-code", profile: "separate" });
        assert.ok(first.token);
        assert.ok((await setup.apply(first.token)).ok);
        const second = await setup.preview({ agent: "claude-code", profile: "separate" });
        assert.deepEqual(second.problems, []);
        assert.deepEqual(second.changes, []);
        assert.equal(second.token, undefined);
        assert.equal(second.nextSteps?.signInCommand, "CLAUDE_CONFIG_DIR=~/.claude-jig claude");
    });

    test("refuses when jig.json changed since the review, changing nothing", async () => {
        const { m, setup, jig } = made('{ "theme": "dark" }\n');
        const preview = await setup.preview({ agent: "pi", profile: "separate" });
        const changed = '{ "theme": "light" }\n';
        writeFileSync(m.files.jig, changed);
        const refused = await setup.apply(preview.token as string);
        assert.equal(refused.ok, false);
        assert.equal(refused.status, 409);
        assert.match(refused.message, /jig\.json changed since you reviewed/);
        assert.equal(jig(), changed);
        assert.equal(existsSync(path.join(m.home, ".pi", "jig-next-agent")), false);
    });

    test("refuses when a file setup would change was edited since the review", async () => {
        const { m, setup } = made();
        m.put(m.files.piSettings, '{ "packages": ["npm:other"] }\n');
        const preview = await setup.preview({ agent: "pi", profile: "usual" });
        assert.equal(preview.problems.length, 0);
        writeFileSync(m.files.piSettings, '{ "packages": ["npm:other", "npm:later"] }\n');
        const refused = await setup.apply(preview.token as string);
        assert.equal(refused.ok, false);
        assert.equal(refused.status, 409);
        assert.match(refused.message, /file this setup changes was edited/);
        assert.equal(existsSync(m.files.jig), false);
    });

    test("a token ends after five minutes", async () => {
        const { setup, advance } = made();
        const first = await setup.preview({ agent: "pi", profile: "separate" });
        advance(TOKEN_LIFETIME_MS - 1000);
        const second = await setup.preview({ agent: "pi", profile: "separate" });
        advance(2000);
        const late = await setup.apply(first.token as string);
        assert.equal(late.ok, false);
        assert.equal(late.status, 410);
        assert.ok((await setup.apply(second.token as string)).ok);
        assert.equal(TOKEN_LIFETIME_MS, 5 * 60_000);
    });

    test("a failed adapter setup leaves jig.json unchanged", async () => {
        const m = machine();
        const adapters = m.adapters("2.1.300", "1.7.2", "2.0.27").map((one) =>
            one.adapter.name === "pi"
                ? {
                      ...one,
                      adapter: {
                          ...one.adapter,
                          applySetup: async () => {
                              throw new Error("setup broke");
                          },
                      },
                  }
                : one,
        );
        const ctx = createContext({ env: m.env, cwd: m.cwd, adapters, now: () => NOW }, m.configDir);
        const setup = createAgentSetupController(ctx);
        const before = '{ "theme": "dark" }\n';
        m.put(m.files.jig, before);
        const preview = await setup.preview({ agent: "pi", profile: "separate" });
        assert.ok(preview.token);
        const failed = await setup.apply(preview.token as string);
        assert.equal(failed.ok, false);
        assert.equal(failed.status, 500);
        assert.match(failed.message, /jig\.json was not changed/);
        assert.equal(readFileSync(m.files.jig, "utf8"), before);
        assert.equal(existsSync(m.files.piSettings), false);
    });

    test("a failed adapter removal leaves jig.json unchanged", async () => {
        const base = made('{ "theme": "dark" }\n');
        const installed = await base.setup.preview({ agent: "pi", profile: "separate" });
        assert.ok((await base.setup.apply(installed.token as string)).ok);
        const before = base.jig();
        const m = base.m;
        const adapters = m.adapters("2.1.300", "1.7.2", "2.0.27").map((one) =>
            one.adapter.name === "pi"
                ? {
                      ...one,
                      adapter: {
                          ...one.adapter,
                          removeSetup: async () => {
                              throw new Error("remove broke");
                          },
                      },
                  }
                : one,
        );
        const ctx = createContext({ env: m.env, cwd: m.cwd, adapters, now: () => NOW }, m.configDir);
        const setup = createAgentSetupController(ctx);
        const preview = await setup.preview({ agent: "pi", profile: "usual", action: "remove" });
        assert.ok(preview.token);
        const failed = await setup.apply(preview.token as string);
        assert.equal(failed.ok, false);
        assert.equal(failed.status, 500);
        assert.match(failed.message, /jig\.json was not changed/);
        assert.equal(base.jig(), before);
    });

    test("a failed jig.json save after setup says so and gives the command to finish", async () => {
        const { m, setup, records } = made('{ "theme": "dark" }\n');
        const preview = await setup.preview({ agent: "pi", profile: "separate" });
        assert.ok(preview.token);
        const mode = lstatSync(m.configDir).mode & 0o777;
        chmodSync(m.configDir, 0o500);
        try {
            const result = await setup.apply(preview.token as string);
            assert.equal(result.ok, false);
            assert.equal(result.status, 500);
            assert.match(
                result.message,
                /Setup applied in ~\/\.pi\/jig-next-agent, but jig\.json was not changed\. Finish with `jig setup pi --profile ~\/\.pi\/jig-next-agent`\./,
            );
            assert.ok(existsSync(path.join(m.home, ".pi", "jig-next-agent", "settings.json")));
            assert.equal(readFileSync(m.files.jig, "utf8"), '{ "theme": "dark" }\n');
            assert.deepEqual(
                records().filter((one) => one.kind === "settings"),
                [],
            );
        } finally {
            chmodSync(m.configDir, mode);
        }
    });

    test("a failed jig.json save after removal says setup was removed but jig.json was not changed", async () => {
        const { m, setup } = made('{ "theme": "dark" }\n');
        const installed = await setup.preview({ agent: "pi", profile: "separate" });
        assert.ok((await setup.apply(installed.token as string)).ok);
        const before = readFileSync(m.files.jig, "utf8");
        const target = path.join(m.home, ".pi", "jig-next-agent");
        const preview = await setup.preview({ agent: "pi", profile: "usual", action: "remove" });
        assert.ok(preview.token);
        const mode = lstatSync(m.configDir).mode & 0o777;
        chmodSync(m.configDir, 0o500);
        try {
            const result = await setup.apply(preview.token as string);
            assert.equal(result.ok, false);
            assert.equal(result.status, 500);
            assert.match(result.message, /Setup removed in ~\/\.pi\/jig-next-agent, but jig\.json was not changed/);
            assert.equal(existsSync(path.join(target, "settings.json")), false);
            assert.equal(readFileSync(m.files.jig, "utf8"), before);
        } finally {
            chmodSync(m.configDir, mode);
        }
    });

    test("a link in jig.json's place is refused and nothing changes", async () => {
        const { m, setup } = made();
        const real = path.join(m.root, "real-jig.json");
        writeFileSync(real, "{}\n");
        const preview = await setup.preview({ agent: "pi", profile: "separate" });
        writeFileSync(real, "{}\n");
        m.put(m.files.jig, "{}\n");
        // A link that points at another file is not one the page writes through.
        const around = `${m.files.jig}.moved`;
        const fs = await import("node:fs");
        fs.renameSync(m.files.jig, around);
        symlinkSync(around, m.files.jig);
        const refused = await setup.apply(preview.token as string);
        assert.equal(refused.ok, false);
        assert.equal(refused.status, 403);
        assert.match(refused.message, /is a link/);
        assert.equal(readFileSync(around, "utf8"), "{}\n");
        assert.ok(real);
    });
});

describe("removing setup from the workbench", () => {
    test("plans the manifest changes and the jig.json removal, then removes both and keeps the profile folder", async () => {
        const { m, setup, records, history, jig } = made('{ "theme": "dark" }\n');
        const installed = await setup.preview({ agent: "pi", profile: "separate" });
        assert.ok((await setup.apply(installed.token as string)).ok);
        const target = path.join(m.home, ".pi", "jig-next-agent");
        const preview = await setup.preview({ agent: "pi", profile: "usual", action: "remove" });
        assert.deepEqual(preview.problems, []);
        assert.equal(preview.action, "remove");
        assert.ok(preview.changes.some((one) => one.target === path.join(target, "settings.json")));
        assert.equal(preview.jigConfigChange?.file, m.files.jig);
        assert.match(preview.jigConfigChange?.summary ?? "", /Forget pi profile/);
        assert.ok(preview.token);
        const beforeHistory = history().length;
        const removed = await setup.apply(preview.token);
        assert.ok(removed.ok, JSON.stringify(removed));
        assert.equal(removed.action, "remove");
        assert.match(removed.message, /Setup removed for pi/);
        assert.equal(existsSync(path.join(target, "settings.json")), false);
        assert.ok(existsSync(target), "the profile folder is kept");
        assert.deepEqual(readJson(m.files.jig), { theme: "dark" });
        assert.equal(jig().includes("agents"), false);
        assert.equal(existsSync(m.files.list), false);
        assert.equal(history().length, beforeHistory + 1);
        assert.equal(
            records()
                .filter((one) => one.kind === "settings")
                .at(-1)?.action,
            "remove",
        );
        assert.equal(removed.nextSteps, undefined);
    });

    test("remove with no recorded setup is a warning and nothing to apply", async () => {
        const { setup } = made();
        const preview = await setup.preview({ agent: "pi", profile: "usual", action: "remove" });
        assert.deepEqual(preview.changes, []);
        assert.equal(preview.token, undefined);
        assert.ok(preview.warnings.some((one) => /Nothing to remove/.test(one)));
    });
});
