// Merge request writes on GitLab that make or change the request itself: create, edit and ready. They follow the GitHub
// writes step for step; a request is the REST call itself with a JSON body, so the preview is exactly what is sent.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned, Reply } from "./call.ts";
import { afterwards, digest, reviewPreview } from "./call.ts";
import type { GitlabHome } from "./forge.ts";
import { answerOf, mrUrl, withQuery } from "./gitlab.ts";
import { asDraft, getGlobal, getMr, glOf, isDraft, openMrFor, placeOf, plainTitle, send } from "./gitlab-mr.ts";
import type { Gl, GlUser, Mr } from "./gitlab-mr.ts";
import { checkBody, checkBranch, checkNumber, checkWords } from "./names.ts";
import { newRequest, ruledTitle } from "./pr-template.ts";
import type { CreateParams, EditParams, NewRequest } from "./pr-template.ts";
import { afterLostReply } from "./sent.ts";
import { lines } from "./text.ts";

/** Where GitLab keeps merge request templates. `Default.md` is the one GitLab fills in. */
const TEMPLATE_FILES = [
    ".gitlab/merge_request_templates/Default.md",
    ".gitlab/merge_request_templates/default.md",
    ".gitlab/merge_request_templates/DEFAULT.md",
];

const created = (number: number, base: string, project: string, text: string): Reply => ({
    text,
    facts: { pr: number },
    data: { number, created: true, base, project },
});

async function sendCreate(gl: Gl, request: NewRequest, title: string): Promise<Reply> {
    const { repo, body, branch, base } = request;
    const what = "glab api (create merge request)";
    const sent = await send(gl, {
        what,
        method: "POST",
        endpoint: "merge_requests",
        body: { source_branch: branch, target_branch: base, title, description: body },
    });
    const said = (mr: Mr) =>
        `Created merge request !${mr.iid} ${branch} -> ${base} in ${repo.name}: ${mr.web_url ?? mrUrl(gl.home, mr.iid)}`;
    if (sent.kind === "sent") {
        const mr = answerOf<Mr>(sent);
        if (typeof mr?.iid !== "number") {
            throw new Error(`${what} gave no merge request; run pr list for ${branch} before trying again`);
        }
        return created(mr.iid, base, gl.home.path, said(mr));
    }
    // The reply was lost. One look at GitLab says whether the merge request exists.
    let number = 0;
    const found = await afterLostReply(
        what,
        sent.why,
        async () => {
            const row = await openMrFor({ ...gl, call: afterwards(gl.call) }, branch);
            if (!row) return undefined;
            number = row.iid;
            return said(row);
        },
        "GitLab",
    );
    return created(number, base, gl.home.path, found.text);
}

export async function planCreate(params: CreateParams, call: Call, home: GitlabHome): Promise<Planned> {
    const request = await newRequest(params, call, "merge request", TEMPLATE_FILES);
    const { repo, body, branch, base, head, draft } = request;
    const gl: Gl = { home, repo, call };
    const existing = await openMrFor(gl, branch);
    const title = draft ? asDraft(request.title) : request.title;
    const summary = existing
        ? `merge request ${existing.iid} is already open for ${branch}; nothing will be created`
        : `create a merge request ${branch} -> ${base}${draft ? " (draft)" : ""} at ${head.slice(0, 7)} in ${placeOf(gl)}`;
    const seen = [home.host, home.path, branch, base, head, title, body, existing?.iid ?? null];
    return {
        preview: reviewPreview(summary, `# ${title}\n\n${body}`, digest("mr create", ...seen)),
        run: async () => {
            if (!existing) return sendCreate(gl, request, title);
            return {
                text: `Merge request !${existing.iid} is already open for ${branch} (target ${existing.target_branch}): ${existing.web_url ?? mrUrl(home, existing.iid)}. No new one was created.`,
                facts: { pr: existing.iid },
                data: { number: existing.iid, created: false },
            };
        },
    };
}

/** The ids GitLab wants for people named by username. */
async function idsOf(gl: Gl, names: readonly string[]): Promise<number[]> {
    const ids: number[] = [];
    for (const name of names) {
        const login = name.replace(/^@/, "");
        const rows = await getGlobal<GlUser[]>(gl, "glab api (users)", withQuery("users", { username: login }));
        const found = rows.find((user) => (user.username ?? "").toLowerCase() === login.toLowerCase());
        if (found?.id === undefined) throw new InputError(`GitLab has no user "${login}" to request a review from`);
        ids.push(found.id);
    }
    return ids;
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

/** Whether the merge request now holds everything the request asked for. */
function editLanded(now: Mr, edit: Edit, reviewerIds: readonly number[] | undefined): boolean {
    const labels = now.labels ?? [];
    const asked = (now.reviewers ?? []).flatMap((user) => user.id ?? []);
    return (
        (edit.title === undefined || now.title === edit.title) &&
        (edit.body === undefined || (now.description ?? "").trim() === edit.body.trim()) &&
        (edit.base === undefined || now.target_branch === edit.base) &&
        (edit.labels ?? []).every((label) => labels.includes(label)) &&
        (reviewerIds ?? []).every((id) => asked.includes(id))
    );
}

export async function planEdit(params: EditParams, call: Call, home: GitlabHome): Promise<Planned> {
    const number = checkNumber(params.number);
    const wanted = checkEdit(params, call);
    const gl = await glOf(params, call, home);
    const mr = await getMr(gl, number);
    // A draft is a title with a prefix: a new title without it would make the merge request ready for review.
    const title = wanted.title !== undefined && isDraft(mr) ? asDraft(wanted.title) : wanted.title;
    const edit: Edit = { ...wanted, title };
    const added = edit.reviewers === undefined ? undefined : await idsOf(gl, edit.reviewers);
    const reviewerIds =
        added === undefined
            ? undefined
            : [...new Set([...(mr.reviewers ?? []).flatMap((user) => user.id ?? []), ...added])];
    const shown = lines(
        title !== undefined && `Title: ${title}`,
        edit.base !== undefined && `Target branch: ${edit.base}`,
        edit.labels !== undefined &&
            `Add labels: ${edit.labels.join(", ")} (a label GitLab does not have yet is created)`,
        edit.reviewers !== undefined && `Request review from: ${edit.reviewers.join(", ")}`,
        edit.body !== undefined && `\nNew description (replaces the whole old one):\n\n${edit.body}`,
    );
    const changing = Object.entries(edit)
        .filter(([, value]) => value !== undefined)
        .map(([name]) => name);
    return {
        preview: reviewPreview(
            `edit the ${changing.join(", ")} of merge request ${number} in ${placeOf(gl)}`,
            shown,
            digest("mr edit", home.host, home.path, number, { ...edit, reviewerIds }),
        ),
        run: async () => {
            const body = {
                ...(title === undefined ? {} : { title }),
                ...(edit.body === undefined ? {} : { description: edit.body }),
                ...(edit.base === undefined ? {} : { target_branch: edit.base }),
                ...(edit.labels === undefined ? {} : { add_labels: edit.labels.join(",") }),
                ...(reviewerIds === undefined ? {} : { reviewer_ids: reviewerIds }),
            };
            const what = "glab api (edit merge request)";
            const done = `Edited the ${changing.join(", ")} of merge request !${number} in ${gl.repo.name}.`;
            const sent = await send(gl, { what, method: "PUT", endpoint: `merge_requests/${number}`, body });
            if (sent.kind === "sent") return { text: done, facts: { pr: number }, data: { number, changed: changing } };
            const look = async () => {
                const now = await getMr({ ...gl, call: afterwards(call) }, number);
                return editLanded(now, edit, reviewerIds) ? done : undefined;
            };
            return afterLostReply(what, sent.why, look, "GitLab");
        },
    };
}

export async function planReady(
    params: { repo?: string; number?: number },
    call: Call,
    home: GitlabHome,
): Promise<Planned> {
    const number = checkNumber(params.number);
    const gl = await glOf(params, call, home);
    const mr = await getMr(gl, number);
    if (mr.state !== "opened") throw new InputError(`merge request ${number} is ${mr.state}, not open`);
    const draft = isDraft(mr);
    const title = plainTitle(mr.title);
    if (draft && title.trim() === "") {
        throw new InputError(`merge request ${number} has no title besides Draft:; edit its title first`);
    }
    return {
        preview: {
            summary: draft
                ? `mark merge request ${number} in ${placeOf(gl)} ready for review`
                : `merge request ${number} in ${placeOf(gl)} is already ready for review; nothing will be changed`,
            fingerprint: digest("mr ready", home.host, home.path, number, mr.title, draft),
        },
        run: async () => {
            if (!draft) return { text: `Merge request !${number} in ${gl.repo.name} was already ready for review.` };
            const what = "glab api (ready)";
            const done = `Merge request !${number} in ${gl.repo.name} is ready for review.`;
            const sent = await send(gl, { what, method: "PUT", endpoint: `merge_requests/${number}`, body: { title } });
            if (sent.kind === "sent") return { text: done, facts: { pr: number } };
            const look = async () =>
                isDraft(await getMr({ ...gl, call: afterwards(call) }, number)) ? undefined : done;
            return afterLostReply(what, sent.why, look, "GitLab");
        },
    };
}
