// Reading workflow files. A folder holds one `<name>.json` per workflow; the folders are read in order and a later file
// of the same name replaces an earlier one. A file that does not pass is reported with its path and the key at fault, and
// the rest still load. Files are read again for each call, so an edit counts at once.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseWorkflow } from "./definition.ts";
import type { Workflow } from "./definition.ts";

export interface LoadedWorkflow {
    workflow: Workflow;
    file: string;
    /** What is wrong with the file, though it loaded. */
    warnings: string[];
}

export interface Failure {
    file: string;
    /** The key at fault and why: the first problem, with how many more there are. */
    reason: string;
}

export interface Warning {
    file: string;
    /** What is wrong with the file, though it loaded. */
    reason: string;
}

export interface Loaded {
    workflows: Map<string, LoadedWorkflow>;
    failures: Failure[];
    warnings: Warning[];
    /** The names `workflow.disabled` lists, each with the file it left out, if one had that name. */
    disabled: Array<{ name: string; file?: string }>;
}

/** A workflow file is a few lines of JSON; anything larger is not one. */
const MAX_FILE_BYTES = 64 * 1024;

function readOne(file: string, stem: string): { workflow: Workflow; warnings: string[] } | { reason: string } {
    let text: string;
    try {
        const stat = statSync(file);
        if (!stat.isFile()) return { reason: "not a file" };
        if (stat.size > MAX_FILE_BYTES) return { reason: `larger than ${MAX_FILE_BYTES / 1024} KiB` };
        text = readFileSync(file, "utf8");
    } catch (error) {
        return { reason: `cannot be read (${(error as Error).message.split("\n")[0]})` };
    }
    const parsed = parseWorkflow(text, stem);
    if ("workflow" in parsed) return { workflow: parsed.workflow, warnings: parsed.warnings };
    const [first, ...more] = parsed.errors;
    return { reason: `${first ?? "not a workflow"}${more.length > 0 ? ` (and ${more.length} more)` : ""}` };
}

/** Reads the folders in order, then leaves out the workflows `disabled` names. A missing folder holds none. */
export function loadWorkflows(folders: readonly string[], disabled: readonly string[] = []): Loaded {
    const workflows = new Map<string, LoadedWorkflow>();
    const failures: Failure[] = [];
    for (const folder of folders) {
        let names: string[];
        try {
            names = readdirSync(folder)
                .filter((name) => name.endsWith(".json"))
                .sort();
        } catch {
            continue;
        }
        for (const name of names) {
            const file = path.join(folder, name);
            const read = readOne(file, name.slice(0, -".json".length));
            if ("reason" in read) failures.push({ file, reason: read.reason });
            else workflows.set(read.workflow.name, { workflow: read.workflow, file, warnings: read.warnings });
        }
    }
    const warnings = [...workflows.values()].flatMap(({ file, warnings: messages }) =>
        messages.map((reason) => ({ file, reason })),
    );
    const left = disabled.map((name) => {
        const found = workflows.get(name);
        workflows.delete(name);
        return found === undefined ? { name } : { name, file: found.file };
    });
    return { workflows, failures, warnings, disabled: left };
}

/** The workflows whose `match.ticket` matches a ticket key, by name. */
export function matching(loaded: Loaded, ticket: string): string[] {
    const names: string[] = [];
    for (const [name, { workflow }] of loaded.workflows) {
        if (workflow.match !== undefined && new RegExp(workflow.match).test(ticket)) names.push(name);
    }
    return names.sort();
}

/** Why a ticket's workflow is not available: turned off, or not loaded. */
export function missingWorkflow(loaded: Loaded, name: string): string {
    return loaded.disabled.some((entry) => entry.name === name)
        ? `the workflow ${name} is turned off by workflow.disabled in jig.json`
        : `the workflow ${name} is not loaded: workflow list shows the files and those that failed`;
}
