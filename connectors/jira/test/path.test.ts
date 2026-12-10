// `transition` by status (`to`, with the statuses it may pass through in `via`) and `update` by operations (`add` and
// `remove` one value of a list), against a made-up Jira whose issue moves along the transitions it is given.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { HttpRequest, HttpResponse } from "@clawdbuilder/jig-protocol";
import { DATA_CENTER, fakeJira, harness, reply, served, settingsWith } from "./support.ts";
import type { FakeJira } from "./support.ts";

interface Edge {
    id: string;
    name: string;
    to: string;
}

interface Machine {
    status: string;
    /** The transitions each status offers. */
    edges: Record<string, Edge[]>;
    /** Statuses the issue was in and left before the test began, oldest first. */
    left: string[];
    /** The transition ids that were posted, in order. */
    posted: string[];
    /** Answers the changelog with only part of its history. */
    cut?: boolean;
}

const edge = (id: string, to: string, name = `go ${to}`): Edge => ({ id, name, to });

/** A Jira with the one issue `PROJ-1`, whose status follows `machine`. Everything else is the usual made-up Jira. */
function network(machine: Machine) {
    return (request: HttpRequest, jira: FakeJira): HttpResponse | Promise<HttpResponse> => {
        const url = new URL(request.url);
        const at = url.pathname.slice(url.pathname.indexOf("/rest/api/2") + "/rest/api/2".length);
        if (request.method === "GET" && at === "/issue/PROJ-1" && url.searchParams.get("fields") === "summary,status") {
            return reply(200, { key: "PROJ-1", fields: { summary: "Totals", status: { name: machine.status } } });
        }
        if (request.method === "GET" && at === "/issue/PROJ-1" && url.searchParams.get("expand") === "changelog") {
            const histories = machine.left.map((name) => ({ items: [{ field: "status", fromString: name }] }));
            const total = machine.cut === true ? histories.length + 1 : histories.length;
            return reply(200, {
                key: "PROJ-1",
                fields: { status: { name: machine.status } },
                changelog: { total, histories },
            });
        }
        if (at === "/issue/PROJ-1/transitions") {
            const here = machine.edges[machine.status] ?? [];
            if (request.method === "GET")
                return reply(200, { transitions: here.map((e) => ({ id: e.id, name: e.name, to: { name: e.to } })) });
            const id = (JSON.parse(String(request.body)) as { transition: { id: string } }).transition.id;
            const taken = here.find((candidate) => candidate.id === id);
            if (taken === undefined) return reply(400, { errorMessages: ["not available"] });
            machine.posted.push(id);
            machine.left.push(machine.status);
            machine.status = taken.to;
            jira.writes.push(`POST ${at}`);
            return reply(204);
        }
        return served(jira, request.method, request.url, request.body);
    };
}

function world(machine: Machine) {
    const jira = fakeJira();
    return { h: harness({ jira, network: network(machine), settings: settingsWith(DATA_CENTER) }), jira };
}

const move = (input: Record<string, unknown>) => ({ action: "transition", key: "PROJ-1", ...input });

describe("transition with to and via", () => {
    test("is checked: exactly one of transition and to, via only with to, and a short list of other statuses", async () => {
        const { h } = world({ status: "Open", edges: {}, left: [], posted: [] });
        const bad = async (input: Record<string, unknown>) => {
            const result = await h.call(move(input));
            assert.equal(result.isError, true);
            assert.equal(result.errorKind, "invalid");
            return result.text;
        };
        assert.match(await bad({}), /jira transition: needs transition, or to/);
        assert.match(await bad({ transition: "Go", to: "Done" }), /give transition or to, not both/);
        assert.match(await bad({ transition: "Go", via: ["Open"] }), /via goes with to/);
        assert.match(await bad({ to: "Done", via: ["Done"] }), /via must not name the status to reach/);
        assert.match(await bad({ to: "Done", via: ["Open", "open"] }), /via names a status twice/);
        assert.match(await bad({ to: "Done", via: "Open" }), /via must be a list of at most 5 status names/);
        assert.match(await bad({ to: "Done", via: ["a", "b", "c", "d", "e", "f"] }), /at most 5/);
        assert.match(await bad({ to: "" }), /to must be a status name/);
        assert.equal(h.asked.length, 0);
    });

    test("is a no-op that succeeds and says so when the issue is already in the status", async () => {
        const machine: Machine = {
            status: "In Progress",
            edges: { "In Progress": [edge("5", "Done")] },
            left: ["Open"],
            posted: [],
        };
        const { h, jira } = world(machine);
        const result = await h.call(move({ to: "in progress", via: ["Open"] }));
        assert.equal(result.isError, false, result.text);
        assert.equal(result.text, "PROJ-1 is already in In Progress; nothing was changed.");
        assert.deepEqual(jira.writes, []);
        assert.deepEqual(machine.posted, []);
        assert.equal(h.asked.length, 1, "it is a write, so it asks like any other");
        assert.match(h.asked[0]?.preview.summary ?? "", /is already in In Progress: nothing to change/);
    });

    test("takes the transition to the status when there is one", async () => {
        const machine: Machine = {
            status: "Open",
            edges: { Open: [edge("11", "Blocked"), edge("12", "In Progress", "Start")], "In Progress": [] },
            left: [],
            posted: [],
        };
        const { h } = world(machine);
        const result = await h.call(move({ to: "In Progress", via: ["Open"] }));
        assert.equal(result.isError, false, result.text);
        assert.equal(result.text, 'PROJ-1 moved from Open to In Progress (transition "Start").');
        assert.deepEqual(machine.posted, ["12"]);
        assert.match(
            h.asked[0]?.preview.summary ?? "",
            /Move PROJ-1 "Totals" from Open to In Progress \(transition "Start"\)/,
        );
    });

    test("goes by way of a via status when the target is not within reach, and then on", async () => {
        const machine: Machine = {
            status: "Backlog",
            edges: {
                Backlog: [edge("1", "Open", "Triage"), edge("2", "Closed")],
                Open: [edge("3", "In Progress", "Start"), edge("4", "Backlog")],
            },
            left: [],
            posted: [],
        };
        const { h, jira } = world(machine);
        const result = await h.call(move({ to: "In Progress", via: ["Open"] }));
        assert.equal(result.isError, false, result.text);
        assert.deepEqual(machine.posted, ["1", "3"], "one hop to Open, then to the target");
        assert.equal(machine.status, "In Progress");
        assert.equal(
            result.text,
            'PROJ-1 moved from Backlog to Open (transition "Triage").\nPROJ-1 moved from Open to In Progress (transition "Start").',
        );
        assert.equal(jira.writes.length, 2);
        assert.equal(h.asked.length, 1, "the person is asked once, about the path");
        const shown = h.asked[0]?.preview;
        assert.match(shown?.summary ?? "", /from Backlog to In Progress, by way of Open/);
        assert.match(shown?.body ?? "", /May pass through: Open/);
    });

    test("tries the via statuses in order and takes the first one that is available", async () => {
        const machine: Machine = {
            status: "Backlog",
            edges: {
                Backlog: [edge("1", "Triage"), edge("2", "Open")],
                Open: [edge("3", "Ready")],
                Triage: [edge("4", "Open")],
                Ready: [edge("5", "In Progress")],
            },
            left: [],
            posted: [],
        };
        const { h } = world(machine);
        const result = await h.call(move({ to: "In Progress", via: ["Open", "Triage", "Ready"] }));
        assert.equal(result.isError, false, result.text);
        assert.deepEqual(machine.posted, ["2", "3", "5"], "Open first, then Ready: three hops, at most via.length + 1");
    });

    test("never goes back to a via status the issue has been in, and never to any status that is not named", async () => {
        const machine: Machine = {
            status: "In Review",
            edges: { "In Review": [edge("9", "Open", "Reopen"), edge("8", "Done")] },
            left: ["Open", "In Progress"],
            posted: [],
        };
        const { h, jira } = world(machine);
        const result = await h.call(move({ to: "In Progress", via: ["Open"] }));
        assert.equal(result.isError, true);
        assert.match(result.text, /PROJ-1 cannot reach "In Progress" from In Review; it can go to: Open, Done/);
        assert.match(result.text, /not going back to Open, where it has been/);
        assert.deepEqual(jira.writes, []);
        assert.deepEqual(machine.posted, []);
        // The same issue, with the target one step away, goes straight there and ignores Open.
        machine.edges["In Review"] = [edge("9", "Open", "Reopen"), edge("7", "In Progress", "Back to work")];
        const direct = await h.call(move({ to: "In Progress", via: ["Open"] }));
        assert.equal(direct.isError, false, direct.text);
        assert.deepEqual(machine.posted, ["7"]);
    });

    test("does not enter a via status when its history is too long to say the issue was not there", async () => {
        const machine: Machine = {
            status: "Backlog",
            edges: { Backlog: [edge("1", "Open")], Open: [edge("2", "In Progress")] },
            left: [],
            posted: [],
            cut: true,
        };
        const { h } = world(machine);
        const result = await h.call(move({ to: "In Progress", via: ["Open"] }));
        assert.equal(result.isError, true);
        assert.match(result.text, /its history is too long to check where it has been/);
        assert.deepEqual(machine.posted, []);
    });

    test("stops where it cannot go on, says what it did, and does not go round in circles", async () => {
        const machine: Machine = {
            status: "Backlog",
            edges: {
                Backlog: [edge("1", "Open", "Triage")],
                Open: [edge("2", "Backlog", "Defer"), edge("3", "Closed")],
            },
            left: [],
            posted: [],
        };
        const { h } = world(machine);
        const result = await h.call(move({ to: "In Progress", via: ["Open", "Backlog"] }));
        assert.equal(result.isError, true);
        assert.deepEqual(machine.posted, ["1"], "Backlog was entered once: it was where the issue began");
        assert.match(result.text, /^PROJ-1 moved from Backlog to Open \(transition "Triage"\)\./);
        assert.match(result.text, /It then stopped: jira transition: PROJ-1 cannot reach "In Progress" from Open/);
    });

    test("names one transition when several lead to the same status, and still takes a transition by name", async () => {
        const machine: Machine = {
            status: "Open",
            edges: {
                Open: [edge("1", "Done", "Finish"), edge("2", "Done", "Cancel"), edge("3", "In Progress", "Start")],
            },
            left: [],
            posted: [],
        };
        const { h } = world(machine);
        const ambiguous = await h.call(move({ to: "Done" }));
        assert.equal(ambiguous.isError, true);
        assert.match(ambiguous.text, /several transitions lead to "Done" on PROJ-1/);
        const named = await h.call(move({ transition: "Start" }));
        assert.equal(named.isError, false, named.text);
        assert.deepEqual(machine.posted, ["3"]);
    });

    test("is voided when the issue moved after the person was shown the first step", async () => {
        const machine: Machine = {
            status: "Backlog",
            edges: { Backlog: [edge("1", "Open")], Open: [edge("2", "In Progress")], Triage: [edge("1", "Open")] },
            left: [],
            posted: [],
        };
        const { h } = world(machine);
        h.answer = () => {
            machine.status = "Triage";
            return "allow";
        };
        const result = await h.call(move({ to: "In Progress", via: ["Open"] }));
        assert.equal(result.isError, true);
        assert.match(result.text, /changed since the preview/);
        assert.deepEqual(machine.posted, []);
    });
});

/** A Jira whose `PUT /issue/PROJ-1` applies `update` the way Jira does: an add of a value that is there changes nothing. */
function updating() {
    const jira = fakeJira();
    const h = harness({
        jira,
        network(request, fake) {
            const url = new URL(request.url);
            if (request.method === "PUT" && url.pathname.endsWith("/issue/PROJ-1")) {
                const body = JSON.parse(String(request.body)) as {
                    update?: Record<string, Array<Record<string, string>>>;
                };
                for (const [id, ops] of Object.entries(body.update ?? {})) {
                    const list = new Set(fake.fields[id] as string[]);
                    for (const op of ops) {
                        if (op.add !== undefined) list.add(op.add);
                        if (op.remove !== undefined) list.delete(op.remove);
                    }
                    fake.fields[id] = [...list];
                }
            }
            return served(fake, request.method, request.url, request.body);
        },
        settings: settingsWith({ ...DATA_CENTER, updateFields: ["summary", "labels", "priority", "components"] }),
    });
    return { h, jira };
}

describe("update with add and remove", () => {
    test("adds a label and leaves the others, sending only the operation", async () => {
        const { h, jira } = updating();
        const result = await h.call({
            action: "update",
            key: "PROJ-1",
            update: { labels: [{ add: "acme-release-1" }] },
        });
        assert.equal(result.isError, false, result.text);
        assert.equal(result.text, "Updated PROJ-1: labels.");
        assert.deepEqual(jira.bodies, [{ update: { labels: [{ add: "acme-release-1" }] } }]);
        assert.deepEqual(jira.fields.labels, ["billing", "acme-release-1"]);
        assert.match(h.asked[0]?.preview.body ?? "", /labels: billing → add acme-release-1/);
    });

    test("is safe to repeat: adding a label that is there changes no label", async () => {
        const { h, jira } = updating();
        const call = { action: "update", key: "PROJ-1", update: { labels: [{ add: "billing" }] } };
        assert.equal((await h.call(call)).isError, false);
        assert.equal((await h.call(call)).isError, false);
        assert.deepEqual(jira.fields.labels, ["billing"]);
    });

    test("removes one value, and sets other fields in the same call", async () => {
        const { h, jira } = updating();
        const result = await h.call({
            action: "update",
            key: "PROJ-1",
            fields: { priority: "Low" },
            update: { labels: [{ add: "a" }, { remove: "billing" }], components: [{ add: "web" }] },
        });
        assert.equal(result.isError, false, result.text);
        assert.deepEqual(jira.bodies, [
            {
                fields: { priority: { name: "Low" } },
                update: { labels: [{ add: "a" }, { remove: "billing" }], components: [{ add: { name: "web" } }] },
            },
        ]);
        assert.deepEqual(jira.fields.labels, ["a"]);
    });

    test("is checked: a field once, a value that fits it, a field the person lets update touch, and only add and remove", async () => {
        const { h, jira } = updating();
        const bad = async (input: Record<string, unknown>) => {
            const result = await h.call({ action: "update", key: "PROJ-1", ...input });
            assert.equal(result.isError, true, result.text);
            assert.equal(result.errorKind, "invalid", result.text);
            return result.text;
        };
        assert.match(await bad({}), /needs fields, update or both/);
        assert.match(await bad({ update: {} }), /update must name 1 to 10 fields/);
        assert.match(await bad({ update: [] }), /update must be an object/);
        assert.match(await bad({ update: { labels: [] } }), /update\.labels must be a list of 1 to 20 operations/);
        assert.match(await bad({ update: { labels: [{ set: "a" }] } }), /each operation has one key, add or remove/);
        assert.match(await bad({ update: { labels: [{ add: "a", remove: "b" }] } }), /each operation/);
        assert.match(await bad({ update: { labels: ["a"] } }), /each operation/);
        assert.match(
            await bad({ fields: { labels: ["a"] }, update: { labels: [{ add: "b" }] } }),
            /labels is given twice/,
        );
        assert.match(
            await bad({ update: { labels: [{ add: "two words" }] } }),
            /labels: each is a label of 1 to 255 characters with no space/,
        );
        assert.match(
            await bad({ update: { summary: [{ add: "x" }] } }),
            /summary holds one value, so set it in fields/,
        );
        assert.match(
            await bad({ update: { fixVersions: [{ add: "1.0" }] } }),
            /"fixVersions" is not a field that update may set/,
        );
        assert.deepEqual(jira.writes, []);
        assert.equal(h.asked.length, 0);
    });

    test("still sets a whole list with fields, as before", async () => {
        const { h, jira } = updating();
        const result = await h.call({ action: "update", key: "PROJ-1", fields: { labels: ["only"] } });
        assert.equal(result.isError, false, result.text);
        assert.deepEqual(jira.bodies, [{ fields: { labels: ["only"] } }]);
    });
});
