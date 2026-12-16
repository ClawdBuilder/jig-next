// The protocol package is the bottom of the stack: it depends on nothing, imports only its own files, and holds types plus a few
// constants and one guard. The tests check what runs; `tsc` (`npm run check`) checks the type contracts, among them each
// `@ts-expect-error`, which fails the check when the line below it starts to type-check.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import * as protocol from "@clawdbuilder/jig-protocol";
import type {
    AgentAdapter,
    ConnectorModule,
    DecisionRecord,
    EngineTool,
    ErrorKind,
    JigApi,
    Operation,
    OperationKind,
    RecordLine,
    SetupChange,
    SetupManifest,
    StartWatch,
    WatchEvent,
    WatchInfo,
    WatchKind,
    WatchRecord,
    WatchStartRequest,
} from "@clawdbuilder/jig-protocol";
import { importsOf } from "../../../scripts/imports.mjs";

const PACKAGE = path.resolve(import.meta.dirname, "..");
const SRC = path.join(PACKAGE, "src");

function json(file: string): Record<string, unknown> {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
}

function sources(): Array<{ file: string; text: string }> {
    return readdirSync(SRC, { recursive: true })
        .map(String)
        .filter((file) => file.endsWith(".ts"))
        .map((file) => ({ file, text: readFileSync(path.join(SRC, file), "utf8") }));
}

describe("the package", () => {
    test("has no dependency of any kind, and one entry point", () => {
        const manifest = json(path.join(PACKAGE, "package.json"));
        assert.equal(manifest.name, "@clawdbuilder/jig-protocol");
        for (const field of [
            "dependencies",
            "devDependencies",
            "peerDependencies",
            "optionalDependencies",
            "bundledDependencies",
        ]) {
            assert.equal(manifest[field], undefined, field);
        }
        assert.deepEqual(manifest.exports, { ".": "./src/index.ts" });
    });

    test("is a workspace at the root package version", () => {
        const manifest = json(path.join(PACKAGE, "package.json"));
        const root = json(path.resolve(PACKAGE, "../../package.json")) as {
            workspaces?: string[];
            version?: string;
        };
        assert.ok(root.workspaces?.includes("packages/*"));
        assert.equal(manifest.version, root.version);
    });

    test("imports only its own files: nothing external, so no node:http and nothing of Pi or MCP", () => {
        const files = sources();
        assert.ok(files.some(({ file }) => file === "index.ts"));
        for (const { file, text } of files) {
            for (const { specifier } of importsOf(text)) {
                assert.match(specifier, /^\.\/[\w-]+\.ts$/, `${file} imports ${specifier}`);
            }
        }
    });

    test("names everything it exports: the barrel has no export *", () => {
        assert.doesNotMatch(readFileSync(path.join(SRC, "index.ts"), "utf8"), /^export\s+\*/m);
    });
});

describe("what exists at run time", () => {
    test("is six constants, four guards and two ticket helpers", () => {
        assert.deepEqual(Object.keys(protocol).sort(), [
            "DETECTS",
            "JIG_EVENTS",
            "MAX_WATCH_LINE_BYTES",
            "WATCH_LIMITS",
            "WATCH_PROTOCOL",
            "WORKBENCH_APPROVALS",
            "canonicalTicketKey",
            "isRefusal",
            "isRunId",
            "isTicketKey",
            "isWatchId",
            "ticketLockId",
        ]);
        assert.equal(Object.isFrozen(protocol.WORKBENCH_APPROVALS), true);
        assert.equal(protocol.WORKBENCH_APPROVALS.dir, "approvals");
        assert.deepEqual(
            { ...protocol.JIG_EVENTS },
            {
                decision: "jig:decision",
                watchDone: "jig:watch-done",
                stageDone: "jig:stage-done",
                reviewApproved: "jig:review-approved",
            },
        );
        assert.deepEqual([...protocol.DETECTS], ["user", "git-email", "gh-account", "aws-profile"]);
    });

    test("isRefusal tells a refusal by the error's name, whichever copy of the class threw it", () => {
        const refused = new Error("no");
        refused.name = "RefusedError";
        assert.equal(protocol.isRefusal(refused), true);
        assert.equal(protocol.isRefusal(new Error("no")), false);
        assert.equal(protocol.isRefusal({ name: "RefusedError" }), false, "not an Error");
        assert.equal(protocol.isRefusal(undefined), false);
    });
});

describe("tickets and runs", () => {
    test("a ticket key is a tracker key or a plain name, never a path", () => {
        for (const key of ["ABC-12", "abc-12", "orders-api-7", "fix_login", "v1.2", "A"]) {
            assert.equal(protocol.isTicketKey(key), true, key);
        }
        const bad = ["", "..", "a..b", "../x", "a/b", "-x", ".x", "a b", "a\nb", "x".repeat(129), 12, undefined];
        for (const key of bad) assert.equal(protocol.isTicketKey(key), false, String(key));
    });

    test("a tracker-shaped key is upper case, any other key stays as typed", () => {
        assert.equal(protocol.canonicalTicketKey("abc-12"), "ABC-12");
        assert.equal(protocol.canonicalTicketKey("Ab1-3"), "AB1-3");
        assert.equal(protocol.canonicalTicketKey("ABC-12"), "ABC-12");
        assert.equal(protocol.canonicalTicketKey("orders-api"), "orders-api");
        assert.equal(protocol.canonicalTicketKey("Fix_Login"), "Fix_Login");
        assert.equal(protocol.canonicalTicketKey("a..b"), undefined);
        assert.equal(protocol.canonicalTicketKey(7), undefined);
    });

    test("two tickets that differ only in case share one lock, and a tracker keeps them apart", () => {
        assert.equal(protocol.ticketLockId({ key: "fix-login" }), protocol.ticketLockId({ key: "FIX-LOGIN" }));
        assert.notEqual(
            protocol.ticketLockId({ key: "ABC-1", tracker: "jira" }),
            protocol.ticketLockId({ key: "ABC-1", tracker: "github" }),
        );
        assert.equal(protocol.ticketLockId({ key: "ABC-1", tracker: "a:b" }), "a%3Ab:ABC-1");
    });

    test("a run id is a lower-case UUID", () => {
        assert.equal(protocol.isRunId("0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e"), true);
        for (const id of ["0C4F3B8E-5F8A-4C1E-9D6B-1F0A2B3C4D5E", "x", "", "0c4f3b8e5f8a4c1e9d6b1f0a2b3c4d5e", 1]) {
            assert.equal(protocol.isRunId(id), false, String(id));
        }
    });
});

describe("watches", () => {
    test("a watch id is a lower-case UUID, and nothing that could be a path", () => {
        assert.equal(protocol.isWatchId("0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e"), true);
        for (const id of ["../runs", "0C4F3B8E-5F8A-4C1E-9D6B-1F0A2B3C4D5E", "0c4f3b8e", "", undefined, 1]) {
            assert.equal(protocol.isWatchId(id), false, String(id));
        }
    });

    test("the limits of what is saved cannot be changed", () => {
        assert.deepEqual({ ...protocol.WATCH_LIMITS }, { specBytes: 4096, stateBytes: 1_048_576 });
        assert.equal(Object.isFrozen(protocol.WATCH_LIMITS), true);
    });

    test("a kind says what it is judged as and how its spec is checked, and a start cannot say who it belongs to", () => {
        const kind: WatchKind<{ id: number }, { polls: number }> = {
            kind: "orders-import",
            plugin: "orders",
            intervalMs: 10_000,
            tool: "orders",
            parseSpec: () => ({ id: 1 }),
            environment: () => "staging",
            describe: (spec) => `import ${spec.id}`,
            poll: async () => ({ state: { polls: 1 } }),
        };
        const { parseSpec, ...rest } = kind;
        // @ts-expect-error a kind that does not check its spec is not a kind
        const trusting: WatchKind<{ id: number }, { polls: number }> = rest;
        // @ts-expect-error the ticket is the runtime's to say
        const labelled: StartWatch<unknown> = { kind: "orders-import", spec: {}, ticket: "ABC-1" };
        // @ts-expect-error there is no origin to ask for
        const person: WatchStartRequest = { kind: "orders-import", spec: {}, labels: {}, origin: "person" };
        assert.equal([parseSpec, trusting, labelled, person].length, 4);
    });

    test("a record is what is told about a watch, and what polling it again needs", () => {
        const info: WatchInfo = {
            id: "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e",
            kind: "orders-import",
            plugin: "orders",
            tool: "orders",
            environment: "staging",
            title: "import 1",
            status: "open",
            startedAt: new Date(0).toISOString(),
            updatedAt: new Date(0).toISOString(),
            timeoutAt: new Date(3_600_000).toISOString(),
            polls: 0,
            errors: 0,
        };
        const record: WatchRecord = { ...info, version: 1, spec: { id: 1 }, intervalMs: 10_000 };
        const events: WatchEvent[] = [
            { at: info.startedAt, type: "started" },
            { at: info.startedAt, type: "paused", code: "locked", reason: "unlock your store" },
        ];
        assert.equal(record.version, 1);
        assert.equal(events.length, 2);
        // @ts-expect-error a paused line says why
        const silent: WatchEvent = { at: info.startedAt, type: "paused" };
        assert.equal(silent.type, "paused");
    });
});

describe("the type contracts", () => {
    test("Operation has five kinds, each with the fields of its own", () => {
        const operations: Operation[] = [
            { kind: "file.read", rawTool: "read", path: "orders.txt" },
            { kind: "file.write", rawTool: "write", path: "orders.txt", cwd: "/work" },
            { kind: "file.search", rawTool: "grep" },
            { kind: "shell.exec", rawTool: "bash", command: "ls", unsandboxed: true },
            { kind: "tool.call", rawTool: "orders", input: { action: "list" } },
        ];
        const kinds: Record<OperationKind, true> = {
            "file.read": true,
            "file.write": true,
            "file.search": true,
            "shell.exec": true,
            "tool.call": true,
        };
        assert.deepEqual(operations.map((operation) => operation.kind).sort(), Object.keys(kinds).sort());
        // @ts-expect-error a shell operation needs its command
        const noCommand: Operation = { kind: "shell.exec", rawTool: "bash" };
        // @ts-expect-error a tool call needs its input
        const noInput: Operation = { kind: "tool.call", rawTool: "orders" };
        // @ts-expect-error there is no other kind
        const unknownKind: Operation = { kind: "network.open", rawTool: "fetch" };
        assert.equal([noCommand, noInput, unknownKind].length, 3);
    });

    test("ConnectorModule brings engine tools and sections, and may register more through the API", async () => {
        const tool: EngineTool = {
            tool: "orders",
            plugin: "jig-example",
            label: "Orders",
            description: "Lists orders.",
            input: { type: "object" },
            classify: () => ({ environment: "staging", effect: "read" }),
            execute: async () => ({ text: "no orders" }),
        };
        const connector: ConnectorModule = {
            name: "orders",
            version: "1.0.0",
            tools: [tool],
            sections: [{ name: "orders", validate: () => [], replace: ["auth"], oneOf: [["auth", "transport"]] }],
            skillsDir: "skills",
            register: (api) => api.declareTool(tool),
        };
        const declared: string[] = [];
        const api = { declareTool: (declaration: { tool: string }) => declared.push(declaration.tool) };
        connector.register?.(api as unknown as JigApi);
        assert.deepEqual(declared, ["orders"]);
        assert.deepEqual(connector.sections?.[0]?.validate({}), []);
        // @ts-expect-error a connector names its version and its tools
        const incomplete: ConnectorModule = { name: "orders" };
        assert.equal(incomplete.name, "orders");
    });

    test("AgentAdapter plans setup, applies the plan and removes what a manifest says it applied", async () => {
        const applied: SetupChange[] = [];
        const adapter: AgentAdapter = {
            name: "example",
            detect: async (env) => (env.EXAMPLE_HOME === undefined ? undefined : { agent: "example" }),
            doctor: async (ctx) => [{ status: "ok", label: "settings", detail: ctx.configDir }],
            planSetup: async (ctx) => [{ kind: "write", target: ctx.configDir, summary: "write the settings" }],
            applySetup: async (changes) => {
                applied.push(...changes);
            },
            removeSetup: async (manifest) => {
                applied.splice(0, manifest.changes.length);
            },
            syncSkills: async () => {},
        };
        const ctx = { env: {}, cwd: "/work", configDir: "/work/config", stateDir: "/work/state" };
        assert.equal(await adapter.detect(ctx.env), undefined);
        const changes = await adapter.planSetup({ ...ctx, dryRun: true });
        assert.equal(applied.length, 0, "a plan changes nothing");
        await adapter.applySetup(changes);
        assert.deepEqual(applied, changes);
        const manifest: SetupManifest = {
            agent: "example",
            version: "1",
            appliedAt: new Date(0).toISOString(),
            changes,
        };
        await adapter.removeSetup(manifest);
        assert.deepEqual(applied, []);
    });

    test("DecisionRecord is a record line of its own kind", () => {
        const header = { id: "d1", time: new Date(0).toISOString(), session: "s", agentRole: "main" };
        const record: DecisionRecord = {
            ...header,
            kind: "decision",
            tool: "orders",
            opKind: "tool.call",
            effect: "write",
            decision: "deny",
            decisionSource: "floor",
            enforcedBy: "hook",
            agent: "example",
            reason: "production is read-only",
        };
        const lines: RecordLine[] = [record];
        assert.deepEqual(
            lines.flatMap((line) => (line.kind === "decision" ? [line.decision] : [])),
            ["deny"],
        );
        const expired: ErrorKind = "expired";
        // @ts-expect-error a decision record says what was decided
        const undecided: DecisionRecord = { ...header, kind: "decision", tool: "orders" };
        // @ts-expect-error enforcement is by Pi, an MCP server or a hook
        const elsewhere: DecisionRecord = { ...record, enforcedBy: "proxy" };
        assert.equal([expired, undecided, elsewhere].length, 3);
    });
});
