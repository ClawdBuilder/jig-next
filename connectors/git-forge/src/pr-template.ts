// What opening a pull request and a merge request share: the title's rule, the body template, and the checks made before
// anyone is asked (the branch exists, it is pushed at its tip, and it is not the base).
import { ruleAllows, ruleRefusal } from "@clawdbuilder/jig-policy";
import { InputError } from "@clawdbuilder/jig-runtime";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { baseBranch } from "./branches.ts";
import type { Call } from "./call.ts";
import type { GitSettings } from "./config.ts";
import { checkBody, checkBranch, checkTitle } from "./names.ts";
import { resolveRepo } from "./repo.ts";
import type { Repo } from "./repo.ts";
import { currentBranch, revParse } from "./run.ts";

/**
 * The text of a template file. A candidate in the repository must really be in it: the agent's shell can write there,
 * and a link planted as a template would put another file of the person's into the result.
 */
function readInside(root: string, file: string): string | undefined {
    try {
        const real = fs.realpathSync(file);
        if (!real.startsWith(`${fs.realpathSync(root)}${path.sep}`) || !fs.statSync(real).isFile()) return undefined;
        return fs.readFileSync(real, "utf8");
    } catch {
        return undefined;
    }
}

/** The body template: the file `git.prTemplate` names, else the repository's own, found among `candidates`. */
function readTemplate(
    repo: Repo,
    prTemplate: string | undefined,
    candidates: readonly string[],
): { file: string; text: string } | undefined {
    if (prTemplate !== undefined) {
        // The person's own setting may point anywhere, such as a file in their home.
        try {
            const file = path.resolve(repo.root, prTemplate.replace(/^~(?=\/|$)/, os.homedir()));
            return { file: prTemplate, text: fs.readFileSync(file, "utf8") };
        } catch {
            return undefined;
        }
    }
    for (const file of candidates) {
        const text = readInside(repo.root, path.join(repo.root, file));
        if (text !== undefined) return { file, text };
    }
    return undefined;
}

/** A title that is one line, and that follows `git.prTitle` when the configuration sets one; the refusal says the rule in words. */
export function ruledTitle(value: unknown, settings: GitSettings): string {
    const title = checkTitle(value);
    const rule = settings.prTitle;
    if (rule !== undefined && !ruleAllows(rule, title)) {
        throw new InputError(ruleRefusal(rule, title, "this pull request title"));
    }
    return title;
}

export interface CreateParams {
    repo?: string;
    title?: string;
    body?: string;
    branch?: string;
    base?: string;
    draft?: boolean;
}

export interface NewRequest {
    repo: Repo;
    title: string;
    body: string;
    branch: string;
    base: string;
    /** The commit the branch is at, here and on origin. */
    head: string;
    draft: boolean;
}

/** Checks a `create` call. `noun` is what the forge calls it; `templates` are where its body template may be. */
export async function newRequest(
    params: CreateParams,
    call: Call,
    noun: string,
    templates: readonly string[],
): Promise<NewRequest> {
    const { jig, signal, settings } = call;
    const repo = await resolveRepo(params.repo, call.cwd, jig, signal);
    const title = ruledTitle(params.title, settings);
    if (params.body === undefined || params.body.trim() === "") {
        const template = readTemplate(repo, settings.prTemplate, templates);
        // The file is named first: a message this long may be cut, and the file can be read.
        const fill =
            template === undefined
                ? ""
                : `, filling in the template ${template.file}.\n---\n${template.text.trimEnd()}\n---`;
        throw new InputError(`pr create needs body: write the description${fill}`);
    }
    const body = checkBody(params.body);
    const branch =
        params.branch === undefined ? await currentBranch(jig, repo.root, signal) : checkBranch(params.branch);
    if (!branch) throw new InputError(`HEAD is detached in ${repo.name}; pass branch`);
    const base = params.base === undefined ? await baseBranch(repo, call) : checkBranch(params.base, "base");
    if (base === branch) {
        throw new InputError(`head and base are both ${branch}; open the ${noun} from another branch`);
    }
    const head = await revParse(jig, repo.root, `refs/heads/${branch}`, signal);
    if (!head) throw new InputError(`branch ${branch} does not exist locally`);
    if ((await revParse(jig, repo.root, `refs/remotes/origin/${branch}`, signal)) !== head) {
        throw new InputError(
            `${branch} is not pushed to origin at its local tip; push the branch first with the git tool (action "push")`,
        );
    }
    return { repo, title, body, branch, base, head, draft: params.draft === true };
}

export interface EditParams {
    repo?: string;
    number?: number;
    title?: string;
    body?: string;
    base?: string;
    labels?: string[];
    reviewers?: string[];
}
