// The `UiSource` that `jig ui` gives the workbench, made of the CLI's own readers: the settings, the records, the pins,
// the workflow holds and states, the ticket folders, and each agent's doctor. Nothing here writes, starts an upstream or
// loads a connector; the one test of a connection runs in Jig's gateway program (ui-connection-test.ts). The workbench
// module is passed in, because the CLI loads it only for `jig ui`.
import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
    configuredAgentConfigDir,
    describeProblem,
    loadPolicyConfig,
    readWorkflowHolds,
    recordsFile,
    WORKFLOW_HOLDS_FILE,
    workflowFolders,
    workflowTicketsDir,
} from "@clawdbuilder/jig-policy";
import type { ActiveWorkflowHold, LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { WorkflowStateFile } from "@clawdbuilder/jig-protocol";
import type {
    UiCommand,
    UiConnector,
    UiHold,
    UiOverview,
    UiRepoStatus,
    UiRevision,
    UiSource,
    UiStatus,
    UiTicket,
    UiTickets,
} from "@clawdbuilder/jig-ui";
import { daemonPaths } from "@clawdbuilder/jig-daemon/files";
import { RUN_STREAMS_DIR, RUNS_DIR } from "@clawdbuilder/jig-daemon/runs-files";
import { detectAll } from "./adapters.ts";
import type { Detection } from "./adapters.ts";
import { collectDoctor } from "./commands/doctor.ts";
import { readRecords, summarizeRecords } from "./commands/records-read.ts";
import { priceTableOf, usageReport } from "./commands/usage.ts";
import { BUILT_INS } from "./built-ins.ts";
import { skillsInEffect } from "./commands/skills.ts";
import type { CliContext } from "./context.ts";
import { messageOf } from "./errors.ts";
import { connectorReport, mergedSection, sectionParts, upstreamReport } from "./settings.ts";
import type { UpstreamReport } from "./settings.ts";
import { shellWord } from "./shell-word.ts";
import { resolveAgentProfileInfo } from "./agent-profiles.ts";
import { createConnectionEditor } from "./ui-connection-save.ts";
import { explainRequest } from "./ui-connection-git.ts";
import { testConnection } from "./ui-connection-test.ts";
import { connectionsOf } from "./ui-connections.ts";
import { createRunsController } from "./ui-runs.ts";
import { createAgentSetupController } from "./ui-setup.ts";
import { readTrace } from "./ui-trace.ts";
import { readWorkflowState, workflowStages, workflowStateFile, workflowTickets } from "./workflow-read.ts";

/** What the source needs of the workbench module. */
export interface UiReaders {
    readConfinedTextFile: typeof import("@clawdbuilder/jig-ui").readConfinedTextFile;
    listTicketFiles: typeof import("@clawdbuilder/jig-ui").listTicketFiles;
    isTicketKey: typeof import("@clawdbuilder/jig-ui").isTicketKey;
}

/** The connectors the gateway ships with (adapters/claude-code/src/gateway-main.ts; a test holds the two together). */
export const BUILT_IN_CONNECTORS: readonly UiConnector[] = BUILT_INS.map(({ name, description }) => ({
    name,
    origin: "built-in",
    description,
}));

/** At most this many ticket folders are looked at, so a crowded tickets folder cannot slow the page down. */
const MAX_TICKETS = 200;
export { shellWord };

function fingerprint(parts: readonly unknown[]): string {
    return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

/** Size and time of a file or folder, or a marker that it is not there: what a revision is made of. */
function stamp(file: string): string {
    try {
        const stat = statSync(file);
        return `${stat.size}:${stat.mtimeMs}:${stat.ino}`;
    } catch {
        return "-";
    }
}

function names(folder: string): string[] {
    try {
        return readdirSync(folder).sort();
    } catch {
        return [];
    }
}

/** The most files of one folder a revision stamps: a revision runs on every poll, so it stays cheap. */
const MAX_FOLDER_STAMPS = 500;

/** Each file in a folder by name and stamp: a change in place changes its stamp, which the folder's own time may not. */
function folderStamps(folder: string): [string, string][] {
    return names(folder)
        .slice(0, MAX_FOLDER_STAMPS)
        .map((name) => [name, stamp(path.join(folder, name))]);
}

function holdOf(hold: ActiveWorkflowHold): UiHold {
    return {
        ticket: hold.ticket,
        workflow: hold.workflow,
        stage: hold.stage,
        until: hold.until,
        calls: [...hold.calls],
        repos: [...hold.repos],
    };
}

function reposOf(state: WorkflowStateFile): UiRepoStatus[] {
    return state.repos.map((root) => {
        const tests = state.tests[root];
        const review = state.reviews[root];
        const reading = state.pullRequests[root];
        return {
            root,
            name: path.basename(root),
            ...(tests === undefined
                ? {}
                : {
                      tests: {
                          passed: tests.passed,
                          head: tests.head,
                          ranAt: tests.ranAt,
                          summary: tests.summary,
                          ...(tests.outputLines === undefined ? {} : { outputLines: tests.outputLines }),
                      },
                  }),
            ...(review === undefined ? {} : { review: { head: review.head, at: review.at } }),
            ...(reading === undefined
                ? {}
                : {
                      pullRequest: {
                          ...(reading.pr === undefined
                              ? {}
                              : {
                                    number: reading.pr.number,
                                    state: reading.pr.state,
                                    isDraft: reading.pr.isDraft,
                                    url: reading.pr.url,
                                }),
                          ...(reading.checks === undefined ? {} : { checks: reading.checks }),
                          ...(reading.error === undefined ? {} : { error: reading.error }),
                      },
                  }),
        };
    });
}

/**
 * The Jira site to link tickets to, from the merged `jira` section: a plain https address with no user, query or
 * fragment, as the Jira connector takes it, with no "/" at the end. Anything else gives no links.
 */
export function jiraSiteOf(section: unknown): string | undefined {
    const site =
        typeof section === "object" && section !== null ? (section as Record<string, unknown>).site : undefined;
    if (typeof site !== "string") return undefined;
    let url: URL;
    try {
        url = new URL(site);
    } catch {
        return undefined;
    }
    if (
        url.protocol !== "https:" ||
        url.username !== "" ||
        url.password !== "" ||
        url.search !== "" ||
        url.hash !== ""
    ) {
        return undefined;
    }
    return url.href.replace(/\/+$/, "");
}

export function createUiSource(ctx: CliContext, readers: UiReaders): UiSource {
    let detections: Detection[] | undefined;
    let status: { revision: string; value: UiStatus } | undefined;
    let configFiles: string[] = [ctx.configFile.file];
    // The pass entries and `file:` secrets the last status looked at: the page shows whether each is there.
    let secretFiles: string[] = [];
    // Changes to connections wait for a preview here, so the tokens live as long as the workbench does.
    const editor = createConnectionEditor(ctx);
    // What starts, stops and continues the agents the daemon runs; the page's runs routes go through it.
    const runs = createRunsController(ctx, {
        ...(ctx.configFile.source === "explicit" ? { configFlag: `--config-dir ${shellWord(ctx.configDir)}` } : {}),
    });
    // Setting up or removing an agent from the Plugins page: a reviewed plan applied through the adapter.
    const agentSetup = createAgentSetupController(ctx, {
        onApplied: () => {
            detections = undefined;
            status = undefined;
        },
    });

    const config = (): LoadedPolicyConfig => {
        const jig = loadPolicyConfig({ file: ctx.configFile.file });
        configFiles = [...new Set([ctx.configFile.file, ...jig.files])];
        return jig;
    };
    const workflowSections = (jig: LoadedPolicyConfig): unknown[] => {
        const { defaults, own } = sectionParts(jig, "workflow");
        return [defaults, own];
    };
    const ticketsDir = (jig: LoadedPolicyConfig): string | undefined =>
        workflowTicketsDir(workflowSections(jig), ctx.configDir, ctx.home, ctx.env);
    const detect = async (refresh: boolean): Promise<Detection[]> => {
        if (detections === undefined || refresh) detections = await detectAll(ctx.adapters, ctx.env);
        return detections;
    };
    const holds = (): { holds: UiHold[]; problem?: string } => {
        try {
            return { holds: (readWorkflowHolds(ctx.stateDir)?.holds ?? []).map(holdOf) };
        } catch (error) {
            return { holds: [], problem: messageOf(error) };
        }
    };
    /** The ticket folders under the tickets folder: plain folders with a key for a name. */
    const ticketFolders = (dir: string | undefined): string[] =>
        dir === undefined
            ? []
            : names(dir)
                  .filter((name) => readers.isTicketKey(name))
                  .slice(0, MAX_TICKETS);

    const tickets = (): UiTickets => {
        const jig = config();
        const dir = ticketsDir(jig);
        const folders = workflowFolders(workflowSections(jig), ctx.configDir, ctx.home);
        const held = holds();
        const keys = new Set([
            ...workflowTickets(ctx.stateDir).filter((key) => readers.isTicketKey(key)),
            ...ticketFolders(dir),
            ...held.holds.map((hold) => hold.ticket).filter((key) => readers.isTicketKey(key)),
        ]);
        const list = [...keys].slice(0, MAX_TICKETS).map((key): UiTicket & { activity: string } => {
            const reading = readWorkflowState(ctx.stateDir, key);
            const listed = dir === undefined ? { files: [], more: false } : readers.listTicketFiles(dir, key);
            const state = reading !== undefined && "state" in reading ? reading.state : undefined;
            const latest =
                listed.files
                    .map((one) => one.updatedAt)
                    .sort()
                    .at(-1) ?? "";
            return {
                key,
                ...(state === undefined
                    ? {}
                    : {
                          workflow: {
                              name: state.workflow,
                              stage: state.stage,
                              stageSince: state.stageSince,
                              startedAt: state.startedAt,
                              stages: workflowStages(folders, state.workflow),
                              ...(state.planApproved === undefined
                                  ? {}
                                  : {
                                        planApproved: {
                                            at: state.planApproved.at,
                                            scenarios: state.planApproved.scenarios,
                                        },
                                    }),
                              history: state.history.map((move) => ({ ...move })),
                          },
                      }),
                ...(reading !== undefined && "problem" in reading ? { problem: reading.problem } : {}),
                ...(state?.ticketStatus === undefined ? {} : { ticketStatus: { ...state.ticketStatus } }),
                holds: held.holds.filter((hold) => hold.ticket === key),
                repos: state === undefined ? [] : reposOf(state),
                scenarios: Object.entries(state?.scenarios ?? {})
                    .map(([id, result]) => ({
                        id,
                        status: result.status,
                        at: result.at,
                        ...(result.source === undefined ? {} : { source: result.source }),
                        ...(result.heads === undefined ? {} : { heads: { ...result.heads } }),
                        ...(result.evidence === undefined ? {} : { evidence: result.evidence }),
                        ...(result.reason === undefined ? {} : { reason: result.reason }),
                    }))
                    .sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id)),
                files: listed.files,
                ...(listed.more ? { moreFiles: true } : {}),
                activity: [state?.stageSince ?? "", latest].sort().at(-1) ?? "",
            };
        });
        list.sort((a, b) => b.activity.localeCompare(a.activity) || a.key.localeCompare(b.key));
        const jiraSite = jiraSiteOf(mergedSection(jig, "jira"));
        return {
            ticketsDir: dir ?? null,
            ...(jiraSite === undefined ? {} : { jiraSite }),
            tickets: list.map(({ activity: _activity, ...ticket }) => ticket),
            holds: held.holds.filter((hold) => !readers.isTicketKey(hold.ticket)),
            ...(held.problem === undefined ? {} : { holdsProblem: held.problem }),
        };
    };

    const commandsFor = (command: string): string =>
        ctx.configFile.source === "explicit" ? `${command} --config-dir ${shellWord(ctx.configDir)}` : command;

    const upstreamCommands = ({ name }: UpstreamReport): UiCommand[] =>
        /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)
            ? [
                  { label: "Check for drift", command: commandsFor(`jig pin ${name} --check`) },
                  { label: "Accept its tools", command: commandsFor(`jig pin ${name} --accept`) },
              ]
            : [];

    const buildStatus = async (refresh: boolean): Promise<UiStatus> => {
        const all = await detect(refresh);
        const found = all.filter((one) => one.installation !== undefined || one.problem !== undefined);
        const { jig, lines } = await collectDoctor(ctx, found);
        configFiles = [...new Set([ctx.configFile.file, ...jig.files])];
        const upstreams = upstreamReport(jig, ctx.stateDir);
        const connectors = connectorReport(jig);
        const skills = skillsInEffect(ctx, jig);
        const looked: string[] = [];
        const connections = connectionsOf(jig, ctx.env, ctx.home, looked);
        secretFiles = [...new Set(looked)];
        return {
            generatedAt: ctx.now().toISOString(),
            configFile: { path: jig.configFile, exists: jig.exists, source: ctx.configFile.source },
            extendsFiles: jig.files.filter((one) => one !== jig.configFile),
            problems: jig.problems.map(describeProblem),
            stateDir: ctx.stateDir,
            ticketsDir: ticketsDir(jig) ?? null,
            secretBackends: [...jig.secrets.backends],
            agents: all.map(({ registered, installation, problem }) => {
                const name = registered.adapter.name;
                const profile = resolveAgentProfileInfo(ctx, jig, name);
                const configDir = configuredAgentConfigDir(jig, name, ctx.home) ?? installation?.configDir;
                return {
                    agent: name,
                    detected: installation !== undefined,
                    ...(installation?.version === undefined ? {} : { version: installation.version }),
                    ...(configDir === undefined ? {} : { configDir }),
                    ...(installation?.detail === undefined ? {} : { detail: installation.detail }),
                    ...(problem === undefined ? {} : { problem }),
                    setUp: registered.readManifest?.(ctx.stateDir) !== undefined,
                    ...(profile === undefined ? {} : { profile }),
                };
            }),
            doctor: lines,
            connectors: [
                ...BUILT_IN_CONNECTORS,
                ...connectors.entries.map(({ name, module }): UiConnector => ({ name, origin: "configured", module })),
            ],
            connectorProblems: connectors.problems,
            upstreams: upstreams.entries.map((entry) => ({
                name: entry.name,
                ...(entry.environment === undefined ? {} : { environment: entry.environment }),
                pinMode: entry.pinMode,
                pin:
                    entry.pin.state === "pinned"
                        ? {
                              state: "pinned",
                              hash: entry.pin.hash,
                              tools: entry.pin.tools.length,
                              ...(entry.pin.pinnedAt === undefined ? {} : { pinnedAt: entry.pin.pinnedAt }),
                          }
                        : { state: entry.pin.state },
                commands: upstreamCommands(entry),
            })),
            upstreamProblems: upstreams.problems,
            skills: {
                sources: skills.sources.map(({ name, path: where, origin }) => ({ name, path: where, origin })),
                overlays: skills.overlays.map(({ skill, displayName, path: where }) => ({
                    skill,
                    displayName,
                    path: where,
                })),
                problems: skills.problems,
            },
            commands: [
                { label: "Check everything", command: commandsFor("jig doctor") },
                { label: "Sync skills", command: commandsFor("jig skills sync") },
                { label: "List pins", command: commandsFor("jig pin") },
                { label: "Blocked this week", command: commandsFor("jig lens --days 7 --only-blocked") },
                ...ctx.adapters.map(({ adapter }) => ({
                    label: `Set up ${adapter.name}`,
                    command: commandsFor(`jig setup ${adapter.name}`),
                })),
            ],
            connections,
        };
    };

    const statusRevision = (): string =>
        fingerprint([
            configFiles.map(stamp),
            secretFiles.map(stamp),
            stamp(path.join(ctx.stateDir, "setup-list.json")),
            names(path.join(ctx.stateDir, "connector-pins")).map((name) =>
                stamp(path.join(ctx.stateDir, "connector-pins", name)),
            ),
        ]);

    const revision = (): UiRevision => {
        const now = ctx.now();
        const dir = ticketsDir(loadPolicyConfig({ file: ctx.configFile.file }));
        const ticketParts = [
            stamp(path.join(ctx.stateDir, WORKFLOW_HOLDS_FILE)),
            workflowTickets(ctx.stateDir).map((key) => [key, stamp(workflowStateFile(ctx.stateDir, key))]),
            ticketFolders(dir).map((key) => [
                key,
                stamp(path.join(dir as string, key)),
                readers.listTicketFiles(dir as string, key).files.map((one) => [one.name, one.size, one.updatedAt]),
            ]),
        ];
        const today = recordsFile(now, {}, ctx.stateDir);
        return {
            tickets: fingerprint(ticketParts),
            trace: fingerprint([today, stamp(today)]),
            status: statusRevision(),
            // Records and summaries can be rewritten in place, so their files are stamped too. A daemon coming or
            // going changes what the page may do about them.
            runs: fingerprint([
                stamp(path.join(ctx.stateDir, RUNS_DIR)),
                folderStamps(path.join(ctx.stateDir, RUNS_DIR)),
                stamp(path.join(ctx.stateDir, RUN_STREAMS_DIR)),
                folderStamps(path.join(ctx.stateDir, RUN_STREAMS_DIR)),
                stamp(daemonPaths(ctx.stateDir).state),
                stamp(daemonPaths(ctx.stateDir).socket),
            ]),
        };
    };

    return {
        overview: async (): Promise<UiOverview> => {
            const jig = config();
            const all = await detect(false);
            const now = ctx.now();
            const today = summarizeRecords(readRecords(ctx.stateDir, { days: 1, now }).records);
            const list = tickets();
            const held = holds();
            const detected = all.filter((one) => one.installation !== undefined);
            return {
                generatedAt: now.toISOString(),
                configFile: jig.configFile,
                configProblems: jig.problems.length,
                stateDir: ctx.stateDir,
                ticketsDir: ticketsDir(jig) ?? null,
                tickets: {
                    active: list.tickets.length,
                    withWorkflow: list.tickets.filter((one) => one.workflow !== undefined).length,
                },
                holds: held.holds.length,
                ...(held.problem === undefined ? {} : { holdsProblem: held.problem }),
                agents: { detected: detected.length, names: detected.map((one) => one.registered.adapter.name) },
                today: {
                    date: now.toISOString().slice(0, 10),
                    calls: today.calls,
                    decisions: today.decisions,
                    blocked: today.blocked,
                    errors: today.errors,
                    turns: today.turns,
                },
            };
        },
        tickets,
        ticketFile: (key, name) => {
            const dir = ticketsDir(config());
            if (dir === undefined) throw new Error("there is no tickets folder");
            return readers.readConfinedTextFile(dir, key, name);
        },
        trace: (query) => readTrace(ctx.stateDir, ctx.now(), query),
        // The same report `jig usage --format json` prints. A price entry that is wrong is said by `jig usage` and `jig doctor`.
        usage: (month) => usageReport(ctx, month, {}, priceTableOf(ctx).table),
        status: async (options = {}) => {
            const now = statusRevision();
            if (options.refresh === true || status === undefined || status.revision !== now) {
                status = { revision: now, value: await buildStatus(options.refresh === true) };
            }
            return status.value;
        },
        revision,
        testConnection: (id) => testConnection(ctx, id),
        connectionForm: (query) => editor.form(query),
        previewConnection: (draft) => editor.preview(draft),
        saveConnection: (token) => editor.save(token),
        testConnectionDraft: (draft) => editor.testDraft(draft),
        explainGitRule: (request) => explainRequest(request),
        runs,
        agentSetup,
    };
}
