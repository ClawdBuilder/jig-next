// `release release_create` on GitHub, and what it shares with the GitLab one: where the release's tag is, or will be.
import { InputError } from "@clawdbuilder/jig-runtime";
import { baseBranch } from "./branches.ts";
import type { Call, Planned, Reply } from "./call.ts";
import { afterwards, digest, reviewPreview } from "./call.ts";
import { gh, ghFailure, ghOptions, ghTarget, ghWrite, lastLine } from "./github.ts";
import type { GhTarget } from "./github.ts";
import { checkBody, checkRev, checkTag, checkTitle } from "./names.ts";
import { resolveRepo } from "./repo.ts";
import type { Repo } from "./repo.ts";
import { gitOut, revParse, T_NETWORK } from "./run.ts";
import { afterLostReply } from "./sent.ts";

export interface CreateReleaseParams {
    repo?: string;
    tag?: string;
    title?: string;
    notes?: string;
    target?: string;
    draft?: boolean;
    prerelease?: boolean;
    generate_notes?: boolean;
}

/** The texts of a release, checked. */
export function releaseText(params: CreateReleaseParams) {
    const tag = checkTag(params.tag);
    return {
        tag,
        title: params.title === undefined ? tag : checkTitle(params.title),
        notes: params.notes === undefined ? "" : checkBody(params.notes, "notes"),
        target: params.target === undefined ? undefined : checkRev(params.target, "target"),
    };
}

/** Where the release's tag is on origin, or from what a new one is made. */
export async function tagPoint(repo: Repo, tag: string, target: string | undefined, call: Call) {
    const { jig, signal } = call;
    const listed = await gitOut(jig, repo.root, ["ls-remote", "origin", `refs/tags/${tag}`], {
        signal,
        timeoutMs: T_NETWORK,
    });
    const there = listed.trim().split("\t")[0] ?? "";
    const base = await baseBranch(repo, call);
    const ref = target ?? base;
    const where =
        there !== ""
            ? `the existing tag ${tag} (${there.slice(0, 7)})`
            : `a new tag ${tag} at ${target ?? `the head of ${base}`}`;
    // What a new tag would point at, as far as the last fetch knows: when it moves, the approval no longer holds.
    const tip = there !== "" ? "" : ((await revParse(jig, repo.root, `refs/remotes/origin/${ref}`, signal)) ?? "");
    return { there, ref, where, tip };
}

interface NewRelease {
    target: GhTarget;
    slug: string;
    tag: string;
    notes: string;
    args: string[];
}

async function sendRelease({ target, slug, tag, notes, args }: NewRelease, call: Call): Promise<Reply> {
    const done = (url: string) => `Created the release ${tag} in ${slug}${url ? `: ${url}` : "."}`;
    const sent = await ghWrite(call, "gh release create", args, { ...ghOptions(target, call), input: notes });
    if (sent.kind === "sent") return { text: done(lastLine(sent.result.stdout)), data: { tag } };
    return afterLostReply("gh release create", sent.why, async () => {
        const later = afterwards(call);
        const view = ["release", "view", tag, "--json", "url", ...target.flags];
        const now = await gh(later, view, ghOptions(target, later));
        return now.code === 0 ? done((JSON.parse(now.stdout) as { url?: string }).url ?? "") : undefined;
    });
}

export async function planReleaseCreate(params: CreateReleaseParams, call: Call): Promise<Planned> {
    const { tag, title, notes, target: from } = releaseText(params);
    const generate = params.generate_notes === true;
    const draft = params.draft === true;
    const prerelease = params.prerelease === true;
    const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
    const target = await ghTarget(repo, call);
    if (target.remote === undefined) {
        throw new InputError(`origin of ${repo.name} is not a GitHub repository, so GitHub cannot be asked about it`);
    }
    const { slug } = target.remote;
    const view = ["release", "view", tag, "--json", "url", ...target.flags];
    const exists = await gh(call, view, ghOptions(target, call));
    if (exists.code === 0) throw new InputError(`a release for ${tag} already exists in ${slug}`);
    if (!/not found/i.test(exists.stderr)) throw ghFailure("gh release view", exists, ghOptions(target, call));
    const point = await tagPoint(repo, tag, from, call);
    const flags = [draft ? "draft" : "", prerelease ? "pre-release" : ""].filter(Boolean).join(", ");
    const body = `# ${title}\n\n${generate ? "(GitHub writes the notes.)\n\n" : ""}${notes}`.trimEnd();
    const seen = [target.id, tag, title, notes, from ?? "", generate, draft, prerelease, point.there, point.tip];
    return {
        preview: reviewPreview(
            `create the release ${tag}${flags ? ` (${flags})` : ""} on ${point.where} in ${slug}`,
            body,
            digest("release_create", ...seen),
        ),
        run: () => {
            const args = [
                ...["release", "create", tag, `--title=${title}`, "--notes-file", "-"],
                ...(generate ? ["--generate-notes"] : []),
                ...(from && point.there === "" ? ["--target", from] : []),
                ...(draft ? ["--draft"] : []),
                ...(prerelease ? ["--prerelease"] : []),
                ...target.flags,
            ];
            return sendRelease({ target, slug, tag, notes, args }, call);
        },
    };
}
