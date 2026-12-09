// The diagnosis of a plan: what is wrong with it, in lines with no value in them, and the index that could serve the query,
// worked out from the caller's own filter and sort in equality, sort, range order.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { esrLine, esrOf } from "../src/esr.ts";
import { diagnose, diagnosisFacts, diagnosisLines } from "../src/explain.ts";

const all = () => true;
const SCAN = { queryPlanner: { winningPlan: { stage: "COLLSCAN" } } };
const SORTED_SCAN = { queryPlanner: { winningPlan: { stage: "SORT", inputStage: { stage: "COLLSCAN" } } } };
const INDEXED = {
    queryPlanner: { winningPlan: { stage: "FETCH", inputStage: { stage: "IXSCAN", indexName: "status_1" } } },
};

describe("ESR", () => {
    test("equality, then sort, then range, each in the order written", () => {
        const esr = esrOf(
            { filter: { status: "open", total: { $gt: 5 }, region: { $eq: "eu" } }, sort: { createdAt: -1 } },
            all,
        );
        assert.deepEqual(esr, { equality: ["status", "region"], sort: [["createdAt", -1]], range: ["total"] });
        assert.equal(
            esrLine(esr as NonNullable<typeof esr>),
            "consider an index with keys in equality, sort, range order: status 1, region 1, createdAt -1, total 1 (check mongo indexes first; create it only in a test environment)",
        );
    });

    test("$in is an equality without a sort and a range with one; Extended JSON values and embedded documents are equalities", () => {
        assert.deepEqual(esrOf({ filter: { s: { $in: ["a", "b"] } } }, all)?.equality, ["s"]);
        assert.deepEqual(esrOf({ filter: { s: { $in: ["a"] } }, sort: { t: 1 } }, all)?.range, ["s"]);
        assert.deepEqual(esrOf({ filter: { _id: { $oid: "65f1f1f1f1f1f1f1f1f1f1f1" }, a: { b: 1 } } }, all)?.equality, [
            "_id",
            "a",
        ]);
        assert.deepEqual(
            esrOf({ filter: { name: { $regularExpression: { pattern: "^a", options: "" } } } }, all)?.range,
            ["name"],
        );
        for (const operator of ["$gt", "$gte", "$lt", "$lte", "$ne", "$nin", "$regex", "$exists", "$type"]) {
            assert.deepEqual(esrOf({ filter: { f: { [operator]: 1 } } }, all)?.range, ["f"], operator);
        }
    });

    test("members of a top-level $and count; $or, $nor, $expr, $text and $where give no hint at all", () => {
        assert.deepEqual(esrOf({ filter: { $and: [{ a: 1 }, { b: { $gt: 2 } }] } }, all), {
            equality: ["a"],
            sort: [],
            range: ["b"],
        });
        for (const operator of ["$or", "$nor", "$expr", "$text", "$where"]) {
            assert.equal(esrOf({ filter: { a: 1, [operator]: [] } }, all), undefined, operator);
        }
    });

    test("a field is placed once: an equality stays an equality, a sorted range is placed by the sort", () => {
        const esr = esrOf({ filter: { a: 1, b: { $gt: 1 } }, sort: { a: 1, b: -1 } }, all);
        assert.deepEqual(esr, { equality: ["a"], sort: [["b", -1]], range: [] });
    });

    test("at most six keys, and never a field the caller may not see", () => {
        const filter = Object.fromEntries(["a", "b", "c", "d", "e", "f", "g", "h"].map((name) => [name, 1]));
        assert.equal(esrOf({ filter }, all)?.equality.length, 6);
        assert.deepEqual(esrOf({ filter: { secretish: 1, status: 1 } }, (field) => field !== "secretish")?.equality, [
            "status",
        ]);
        assert.equal(
            esrOf({ filter: { hidden: 1 } }, () => false),
            undefined,
        );
    });

    test("a pipeline's leading $match and the $sort right after it", () => {
        const esr = esrOf(
            { pipeline: [{ $match: { status: "open" } }, { $sort: { createdAt: -1 } }, { $limit: 5 }] },
            all,
        );
        assert.deepEqual(esr, { equality: ["status"], sort: [["createdAt", -1]], range: [] });
        assert.equal(esrOf({ pipeline: [{ $group: { _id: "$a" } }] }, all), undefined);
    });
});

describe("the diagnosis", () => {
    test("a scan with a sort in memory and many documents examined: every warning, and the hint", () => {
        const explain = {
            ...SORTED_SCAN,
            executionStats: { nReturned: 20, totalDocsExamined: 48210, totalKeysExamined: 0, executionTimeMillis: 312 },
        };
        const diagnosis = diagnose(
            explain,
            { filter: { status: "open", total: { $gt: 5 } }, sort: { createdAt: -1 } },
            all,
        );
        assert.deepEqual(diagnosisLines(diagnosis), [
            "plan: SORT > COLLSCAN",
            "warning: COLLSCAN reads the whole collection. Filter on an indexed field, or add an index (indexes lists them)",
            "warning: the sort runs in memory (no index gives this order)",
            "warning: 48210 documents examined for 20 returned (2411 per document returned)",
            "consider an index with keys in equality, sort, range order: status 1, createdAt -1, total 1 (check mongo indexes first; create it only in a test environment)",
            "executed: returned 20 documents, 0 index keys examined, 48210 documents examined, 312 ms",
        ]);
        assert.deepEqual(diagnosisFacts(diagnosis), { collscan: true, inMemorySort: true, scanRatio: 2411 });
    });

    test("a plan an index serves says nothing more, and gives no hint", () => {
        const diagnosis = diagnose(
            { ...INDEXED, executionStats: { nReturned: 5, totalDocsExamined: 5, totalKeysExamined: 5 } },
            { filter: { status: "open" } },
            all,
        );
        assert.equal(diagnosis.esr, undefined);
        assert.deepEqual(diagnosisLines(diagnosis).slice(0, 2), [
            "plan: FETCH > IXSCAN(status_1)",
            "executed: returned 5 documents, 5 index keys examined, 5 documents examined",
        ]);
    });

    test("a small collection stays quiet: the ratio warning needs more than 100 documents examined and more than 10 each", () => {
        const small = diagnose({ ...INDEXED, executionStats: { nReturned: 1, totalDocsExamined: 90 } });
        assert.ok(!diagnosisLines(small).some((line) => line.includes("documents examined for")));
        const tight = diagnose({ ...INDEXED, executionStats: { nReturned: 50, totalDocsExamined: 400 } });
        assert.ok(!diagnosisLines(tight).some((line) => line.includes("documents examined for")));
    });

    test("no line has a brace or a value from the filter in it", () => {
        const diagnosis = diagnose(SCAN, { filter: { email: "ada@example.com", note: { $regex: "{secret}" } } }, all);
        for (const line of diagnosisLines(diagnosis)) {
            assert.doesNotMatch(line, /[{}]/, line);
            assert.doesNotMatch(line, /ada@example\.com|secret/, line);
        }
    });

    test("a sort that spilled to disk says so", () => {
        const explain = { ...SORTED_SCAN, executionStats: { executionStages: { stage: "SORT", usedDisk: true } } };
        assert.ok(diagnosisLines(diagnose(explain)).includes("warning: the sort spilled to disk"));
    });
});
