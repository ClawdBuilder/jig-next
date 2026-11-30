// Pull request writes on GitHub that make or change the request itself: create, edit and ready. Each plan reads what
// could have moved and builds the text the person would see, with a digest of it. Each run sends the request once.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned, Reply } from "./call.ts";
import { afterwards, digest, reviewPreview } from "./call.ts";
import { gh, ghJson, ghOptions, ghTarget, ghWrite, lastLine, prNumberFromUrl } from "./github.ts";
import type { GhTarget } from "./github.ts";
import { checkBody, checkBranch, checkNumber, checkWords } from "./names.ts";
import { viewPr } from "./pr-read.ts";
import { newRequest, ruledTitle } from "./pr-template.ts";
import type { CreateParams, EditParams, NewRequest } from "./pr-template.ts";
import { resolveRepo } from "./repo.ts";
import { afterLostReply } from "./sent.ts";
import { lines } from "./text.ts";

const TEMPLATE_FILES = [
    ".github/pull_request_template.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    "pull_request_template.md",
    "PULL_REQUEST_TEMPLATE.md",
    "docs/pull_request_template.md",
    "docs/PULL_REQUEST_TEMPLATE.md",
];

/** Where a write goes, as a person reads it: the folder, and the repository on GitHub when origin names one. */
export function placeOf(target: GhTarget): string {
    const { remote, repo } = target;
    return remote === undefined ? repo.name : `${repo.name} (${target.id})`;
}

interface OpenPr {
    number: number;
    url: string;
    baseRefName: string;
    headRefName: string;
}

async function openPrFor(target: GhTarget, branch: string, call: Call): Promise<OpenPr | undefined> {
    const args = [
        ...["pr", "list", "--head", branch, "--state", "open", "--limit", "5"],
        ...["--json", "number,url,baseRefName,headRefName"],
        ...target.flags,
    ];
    const rows = await ghJson<OpenPr[]>(call, "gh pr list", args, ghOptions(target, call));
    return rows.find((row) => row.headRefName === branch);
}

const created = (number: number, base: string, text: string): Reply => ({
    text,
    facts: { pr: number },
    data: { number, created: true, base },
});

async function sendCreate(target: GhTarget, request: NewRequest, call: Call): Promise<Reply> {
    const { repo, title, body, branch, base, draft } = request;
    const args = [
        ...["pr", "create", "--base", base, "--head", branch, `--title=${title}`, "--body-file", "-"],
        ...(draft ? ["--draft"] : []),
        ...target.flags,
    ];
    const sent = await ghWrite(call, "gh pr create", args, { ...ghOptions(target, call), input: body });
    const said = (number: number, url: string) =>
        `Created pull request #${number} ${branch} -> ${base} in ${repo.name}: ${url}`;
    if (sent.kind === "sent") {
        const url = lastLine(sent.result.stdout);
        const number = prNumberFromUrl(url);
        if (number === undefined) {
            throw new Error(`gh pr create printed no pull request URL; run pr list for ${branch} before trying again`);
        }
        return created(number, base, said(number, url));
    }
    // The reply was lost. One look at GitHub says whether the pull request exists.
    let number = 0;
    const found = await afterLostReply("gh pr create", sent.why, async () => {
        const row = await openPrFor(target, branch, afterwards(call));
        if (!row) return undefined;
        number = row.number;
        return said(row.number, row.url);
    });
    return created(number, base, found.text);
}

export async function planCreate(params: CreateParams, call: Call): Promise<Planned> {
    const request = await newRequest(params, call, "pull request", TEMPLATE_FILES);
    const { repo, title, body, branch, base, head, draft } = request;
    const target = await ghTarget(repo, call);
    const existing = await openPrFor(target, branch, call);
    if (target.remote !== undefined) {
        const args = ["repo", "view", target.id, "--json", "name"];
        const seen = await gh(call, args, ghOptions(target, call));
        if (seen.code !== 0) {
            throw new InputError(
                `pr create: the gh account cannot see ${target.remote.slug}; set git.accounts for this remote, or ask the person to sign in to that account with gh auth login`,
            );
        }
    }
    const summary = existing
        ? `pull request ${existing.number} is already open for ${branch}; nothing will be created`
        : `create a pull request ${branch} -> ${base}${draft ? " (draft)" : ""} at ${head.slice(0, 7)} in ${placeOf(target)}`;
    return {
        preview: reviewPreview(
            summary,
            `# ${title}\n\n${body}`,
            digest("pr create", target.id, branch, base, head, title, body, draft, existing?.number ?? null),
        ),
        run: async () => {
            if (!existing) return sendCreate(target, request, call);
            return {
                text: `Pull request #${existing.number} is already open for ${branch} (base ${existing.baseRefName}): ${existing.url}. No new one was created.`,
                facts: { pr: existing.number },
                data: { number: existing.number, created: false },
            };
        },
    };
}

type Edit = Omit<EditParams, "repo" | "number">;

function checkEdit(params: EditParams, call: Call): Edit {
    const edit: Edit = {
        title: params.title === undefined ? undefined : ruledTitle(params.title, call.settings),
        body: params.body === undefined ? undefined : checkBody(params.body),
        base: params.base === undefined ? undefined : checkBranch(params.base, "base"),
        labels: params.labels === undefined ? undefined : checkWords(params.labels, "labels"),
        reviewers: params.reviewers === undefined ? undefined : checkWords(params.reviewers, "reviewers"),
    };
    if (Object.values(edit).every((value) => value === undefined)) {
        throw new InputError(
            "pr edit needs title, body, base, labels or reviewers. Usage: pr edit {number, title?, body?, base?, labels?, reviewers?, repo?}",
        );
    }
    return edit;
}

/** Whether the pull request now holds everything the edit asked for. */
async function editLanded(target: GhTarget, number: number, edit: Edit, call: Call): Promise<boolean> {
    const fields = "title,body,baseRefName,labels,reviewRequests";
    const now = await viewPr(target, String(number), afterwards(call), fields);
    const labels = (now.labels ?? []).map((label) => label.name);
    const asked = (now.reviewRequests ?? []).map((request) => request.login ?? request.name ?? request.slug ?? "");
    return (
        (edit.title === undefined || now.title === edit.title) &&
        (edit.body === undefined || (now.body ?? "").trim() === edit.body.trim()) &&
        (edit.base === undefined || now.baseRefName === edit.base) &&
        (edit.labels ?? []).every((label) => labels.includes(label)) &&
        (edit.reviewers ?? []).every((reviewer) => asked.includes(reviewer))
    );
}

export async function planEdit(params: EditParams, call: Call): Promise<Planned> {
    const number = checkNumber(params.number);
    const edit = checkEdit(params, call);
    const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
    const target = await ghTarget(repo, call);
    const shown = lines(
        edit.title !== undefined && `Title: ${edit.title}`,
        edit.base !== undefined && `Base: ${edit.base}`,
        edit.labels !== undefined && `Add labels: ${edit.labels.join(", ")}`,
        edit.reviewers !== undefined && `Request review from: ${edit.reviewers.join(", ")}`,
        edit.body !== undefined && `\nNew description (replaces the whole old one):\n\n${edit.body}`,
    );
    const changing = Object.entries(edit)
        .filter(([, value]) => value !== undefined)
        .map(([name]) => name);
    return {
        preview: reviewPreview(
            `edit the ${changing.join(", ")} of pull request ${number} in ${placeOf(target)}`,
            shown,
            digest("pr edit", target.id, number, edit),
        ),
        run: async () => {
            const args = [
                ...["pr", "edit", String(number)],
                ...(edit.title === undefined ? [] : [`--title=${edit.title}`]),
                ...(edit.base === undefined ? [] : ["--base", edit.base]),
                ...(edit.labels === undefined ? [] : [`--add-label=${edit.labels.join(",")}`]),
                ...(edit.reviewers === undefined ? [] : [`--add-reviewer=${edit.reviewers.join(",")}`]),
                ...(edit.body === undefined ? [] : ["--body-file", "-"]),
                ...target.flags,
            ];
            const done = `Edited the ${changing.join(", ")} of pull request #${number} in ${repo.name}.`;
            const sent = await ghWrite(call, "gh pr edit", args, { ...ghOptions(target, call), input: edit.body });
            if (sent.kind === "sent") return { text: done, facts: { pr: number }, data: { number, changed: changing } };
            return afterLostReply("gh pr edit", sent.why, async () =>
                (await editLanded(target, number, edit, call)) ? done : undefined,
            );
        },
    };
}

export async function planReady(params: { repo?: string; number?: number }, call: Call): Promise<Planned> {
    const number = checkNumber(params.number);
    const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
    const target = await ghTarget(repo, call);
    return {
        preview: {
            summary: `mark pull request ${number} in ${placeOf(target)} ready for review`,
            fingerprint: digest("pr ready", target.id, number),
        },
        run: async () => {
            const done = `Pull request #${number} in ${repo.name} is ready for review.`;
            const args = ["pr", "ready", String(number), ...target.flags];
            const sent = await ghWrite(call, "gh pr ready", args, ghOptions(target, call));
            if (sent.kind === "sent") return { text: done, facts: { pr: number } };
            return afterLostReply("gh pr ready", sent.why, async () =>
                (await viewPr(target, String(number), afterwards(call), "isDraft")).isDraft ? undefined : done,
            );
        },
    };
}
