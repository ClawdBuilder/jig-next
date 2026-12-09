// The plan of a query, in a few lines: which index, how many documents were examined, how long it took, what is wrong with it
// (a scan of the whole collection, a sort in memory, many documents examined for few returned) and the index that could
// serve it. The raw explain of a server is long and repeats the filter, so only the parts that answer "did it use an index"
// are kept, and no value from it is ever shown.
import { isObject } from "./values.ts";
import type { Doc } from "./values.ts";
import { esrLine, esrOf } from "./esr.ts";
import type { Esr, QueryShape } from "./esr.ts";
import { plural } from "./render.ts";

/** The first value under `key`, anywhere in the explain: its place differs for a find, an aggregation and a sharded query. */
function find(node: unknown, key: string, depth = 0): unknown {
    if (depth > 12) return undefined;
    if (Array.isArray(node)) {
        for (const item of node) {
            const found = find(item, key, depth + 1);
            if (found !== undefined) return found;
        }
    } else if (isObject(node)) {
        if (key in node) return node[key];
        for (const [name, value] of Object.entries(node)) {
            if (name === "rejectedPlans") continue;
            const found = find(value, key, depth + 1);
            if (found !== undefined) return found;
        }
    }
    return undefined;
}

/** `FETCH > IXSCAN(status_1)`, or `OR[IXSCAN(a), IXSCAN(b)]` where a stage has several inputs. */
function chain(plan: unknown, depth = 0): { text: string; stages: string[] } {
    if (!isObject(plan) || depth > 20) return { text: "?", stages: [] };
    const node = isObject(plan.queryPlan) ? plan.queryPlan : plan;
    const stage = typeof node.stage === "string" ? node.stage : "?";
    const label = typeof node.indexName === "string" ? `${stage}(${node.indexName})` : stage;
    const inputs = isObject(node.inputStage)
        ? [node.inputStage]
        : Array.isArray(node.inputStages)
          ? node.inputStages
          : [];
    if (inputs.length === 0) return { text: label, stages: [stage] };
    const inner = inputs.map((input) => chain(input, depth + 1));
    const stages = [stage, ...inner.flatMap((item) => item.stages)];
    if (inner.length === 1) return { text: `${label} > ${(inner[0] as { text: string }).text}`, stages };
    return { text: `${label}[${inner.map((item) => item.text).join(", ")}]`, stages };
}

const number = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

/** What a plan says about a query, as numbers and flags. No value of a document or of the filter is in it. */
export interface Diagnosis {
    /** `SORT > COLLSCAN`. */
    plan: string;
    collscan: boolean;
    /** A sort that no index gives: a SORT stage in the winning plan. */
    inMemorySort: boolean;
    /** The sort spilled to disk (executionStats only). */
    usedDisk?: boolean;
    /** Whether any stage reads an index. */
    indexed: boolean;
    returned?: number;
    docsExamined?: number;
    keysExamined?: number;
    ms?: number;
    /** Documents examined for each one returned, rounded (executionStats only). */
    examinedPerReturned?: number;
    rejectedPlans: number;
    esr?: Esr;
}

const INDEX_STAGES = (stage: string): boolean =>
    stage.includes("IXSCAN") || stage === "IDHACK" || stage === "COUNT_SCAN" || stage === "DISTINCT_SCAN";

/** A scan that examines many documents for each one it returns, on a collection big enough to matter. */
const scansTooMuch = (d: Diagnosis): boolean =>
    (d.docsExamined ?? 0) > 100 && d.examinedPerReturned !== undefined && d.examinedPerReturned > 10;

function executed(
    explain: Doc,
): Pick<Diagnosis, "returned" | "docsExamined" | "keysExamined" | "ms" | "examinedPerReturned"> {
    const stats = find(explain, "executionStats");
    if (!isObject(stats)) return {};
    const returned = number(stats.nReturned);
    const docsExamined = number(stats.totalDocsExamined);
    const keysExamined = number(stats.totalKeysExamined);
    const ms = number(stats.executionTimeMillis);
    return {
        ...(returned === undefined ? {} : { returned }),
        ...(docsExamined === undefined ? {} : { docsExamined }),
        ...(keysExamined === undefined ? {} : { keysExamined }),
        ...(ms === undefined ? {} : { ms }),
        ...(docsExamined === undefined
            ? {}
            : { examinedPerReturned: Math.round(docsExamined / Math.max(returned ?? 0, 1)) }),
    };
}

/**
 * Reads a server's explain. `query` is what the caller wrote, for the ESR hint; `visible` says which fields the caller may
 * see, so the hint names no other.
 */
export function diagnose(
    explain: Doc,
    query: QueryShape = {},
    visible: (field: string) => boolean = () => true,
): Diagnosis {
    const planner = find(explain, "queryPlanner");
    const winning = isObject(planner) ? planner.winningPlan : find(explain, "winningPlan");
    const { text, stages } = chain(winning);
    const diagnosis: Diagnosis = {
        plan: text,
        collscan: stages.includes("COLLSCAN"),
        inMemorySort: stages.includes("SORT") || stages.includes("sort"),
        indexed: stages.some(INDEX_STAGES),
        rejectedPlans: isObject(planner) && Array.isArray(planner.rejectedPlans) ? planner.rejectedPlans.length : 0,
        ...executed(explain),
    };
    if (find(explain, "usedDisk") === true) diagnosis.usedDisk = true;
    if (diagnosis.collscan || diagnosis.inMemorySort || scansTooMuch(diagnosis)) {
        const esr = esrOf(query, visible);
        if (esr !== undefined) diagnosis.esr = esr;
    }
    return diagnosis;
}

function executedLine(d: Diagnosis): string | undefined {
    const parts = [
        d.returned === undefined ? undefined : `returned ${plural(d.returned, "document")}`,
        d.keysExamined === undefined ? undefined : `${plural(d.keysExamined, "index key")} examined`,
        d.docsExamined === undefined ? undefined : `${plural(d.docsExamined, "document")} examined`,
        d.ms === undefined ? undefined : `${d.ms} ms`,
    ].filter((part) => part !== undefined);
    return parts.length === 0 ? undefined : `executed: ${parts.join(", ")}`;
}

/** Lines for the model: the plan's shape, what is wrong with it, what index could serve it, and the numbers. No braces. */
export function diagnosisLines(d: Diagnosis): string[] {
    const lines = [`plan: ${d.plan}`];
    if (d.collscan) {
        lines.push(
            "warning: COLLSCAN reads the whole collection. Filter on an indexed field, or add an index (indexes lists them)",
        );
    } else if (!d.indexed) {
        lines.push("note: no index scan in this plan");
    }
    if (d.inMemorySort) lines.push("warning: the sort runs in memory (no index gives this order)");
    if (d.usedDisk === true) lines.push("warning: the sort spilled to disk");
    if (scansTooMuch(d)) {
        lines.push(
            `warning: ${d.docsExamined} documents examined for ${d.returned ?? 0} returned (${d.examinedPerReturned} per document returned)`,
        );
    }
    if (d.esr !== undefined) lines.push(esrLine(d.esr));
    if (d.rejectedPlans > 0) lines.push(`rejected plans: ${d.rejectedPlans}`);
    const ran = executedLine(d);
    if (ran !== undefined) lines.push(ran);
    return lines;
}

/** The facts of an explain, for the record: flags and one number, no text. */
export function diagnosisFacts(d: Diagnosis): Record<string, number | boolean> {
    return {
        collscan: d.collscan,
        inMemorySort: d.inMemorySort,
        ...(d.examinedPerReturned === undefined ? {} : { scanRatio: d.examinedPerReturned }),
    };
}

/** Lines for the model from an explain alone, with no query to hint an index from. */
export function summarizeExplain(explain: Doc): string[] {
    return diagnosisLines(diagnose(explain));
}
