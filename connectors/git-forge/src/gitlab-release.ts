// Releases on GitLab: `releases` lists them or shows one in full, and `release_create` makes one, through `glab api`.
// GitLab has no draft release, no pre-release flag and no generated notes, so a call that asks for one of them is refused
// in a line that names the GitLab way. Tags themselves are git and are not here.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned, Reply } from "./call.ts";
import { afterwards, digest, readOnly, reviewPreview } from "./call.ts";
import type { GitlabHome } from "./forge.ts";
import { answerOf, apiArgs, glab, glabFailure, projectBase, statusOf, withQuery } from "./gitlab.ts";
import { get, glOf, send } from "./gitlab-mr.ts";
import type { Gl } from "./gitlab-mr.ts";
import { checkCount, checkTag } from "./names.ts";
import { releaseText, tagPoint } from "./release-create.ts";
import type { CreateReleaseParams } from "./release-create.ts";
import { afterLostReply } from "./sent.ts";
import { firstLines, plural } from "./text.ts";

interface GlRelease {
    tag_name: string;
    name?: string | null;
    description?: string | null;
    created_at?: string;
    released_at?: string | null;
    /** A release dated in the future. */
    upcoming_release?: boolean;
    commit?: { id?: string } | null;
    assets?: { links?: Array<{ name?: string }> } | null;
    _links?: { self?: string };
}

const day = (release: GlRelease): string => (release.released_at ?? release.created_at ?? "").slice(0, 10);
const titleOf = (release: GlRelease): string | undefined =>
    release.name && release.name !== release.tag_name ? release.name : undefined;

function formatRelease(r: GlRelease): string {
    const title = titleOf(r);
    const links = (r.assets?.links ?? []).map((link) => link.name ?? "").filter(Boolean);
    return [
        `Release ${r.tag_name}${title ? ` "${title}"` : ""}${r.upcoming_release ? " [upcoming]" : ""}, published ${day(r) || "not yet"}, target ${(r.commit?.id ?? "").slice(0, 7) || "unknown"}`,
        r._links?.self ?? "",
        links.length > 0 ? `assets: ${links.join(", ")}` : "no assets",
        "",
        firstLines(r.description ?? "", 120),
    ].join("\n");
}

function releaseRow(r: GlRelease): string {
    const title = titleOf(r);
    return `${r.tag_name}  ${day(r) || "unpublished"}${r.upcoming_release ? "  upcoming" : ""}${title ? `  ${title}` : ""}`;
}

export function planReleases(
    params: { repo?: string; tag?: string; n?: number },
    call: Call,
    home: GitlabHome,
): Planned {
    const tag = params.tag === undefined ? undefined : checkTag(params.tag);
    const n = checkCount(params.n, 100);
    return readOnly(`release releases in ${params.repo ?? "here"}`, async () => {
        const gl = await glOf(params, call, home);
        if (tag !== undefined) {
            const one = await get<GlRelease>(gl, "glab api (release)", `releases/${encodeURIComponent(tag)}`);
            return { text: formatRelease(one) };
        }
        const query = { per_page: n, order_by: "released_at", sort: "desc" };
        const rows = await get<GlRelease[]>(gl, "glab api (releases)", withQuery("releases", query));
        if (rows.length === 0) return { text: `No releases in ${gl.repo.name}.` };
        return { text: `${gl.repo.name}: ${plural(rows.length, "release")}\n${rows.map(releaseRow).join("\n")}` };
    });
}

/** GitLab has none of these; the call is refused before a repository is read or anyone is asked. */
function refuseWhatGitlabLacks(params: CreateReleaseParams): void {
    if (params.draft === true) {
        throw new InputError(
            "release_create: GitLab has no draft releases; create the release when it is ready (a release dated in the future shows as upcoming)",
        );
    }
    if (params.prerelease === true) {
        throw new InputError("release_create: GitLab has no pre-release flag; say it in the title or the notes");
    }
    if (params.generate_notes === true) {
        throw new InputError(
            "release_create: GitLab does not write release notes; write them in notes, or use its changelog API to generate them",
        );
    }
}

/** The read of one release by its tag. */
function readRelease(gl: Gl, tag: string, call: Call) {
    const where = `${projectBase(gl.home)}/releases/${encodeURIComponent(tag)}`;
    return glab(call, apiArgs(gl.home, where), { cwd: gl.repo.root, signal: call.signal });
}

function selfOf(json: string): string {
    try {
        return (JSON.parse(json) as GlRelease)._links?.self ?? "";
    } catch {
        // The release is there; its address is not worth failing for.
        return "";
    }
}

async function sendRelease(gl: Gl, tag: string, body: Record<string, string>): Promise<Reply> {
    const what = "glab api (create release)";
    const done = (url: string) => `Created the release ${tag} in ${gl.home.path}${url ? `: ${url}` : "."}`;
    const sent = await send(gl, { what, method: "POST", endpoint: "releases", body });
    if (sent.kind === "sent") return { text: done(answerOf<GlRelease>(sent)?._links?.self ?? ""), data: { tag } };
    const look = async () => {
        const now = await readRelease(gl, tag, afterwards(gl.call));
        return now.code === 0 ? done(selfOf(now.stdout)) : undefined;
    };
    return afterLostReply(what, sent.why, look, "GitLab");
}

export async function planReleaseCreate(params: CreateReleaseParams, call: Call, home: GitlabHome): Promise<Planned> {
    const { tag, title, notes, target } = releaseText(params);
    refuseWhatGitlabLacks(params);
    const gl = await glOf(params, call, home);
    const exists = await readRelease(gl, tag, call);
    if (exists.code === 0) throw new InputError(`a release for ${tag} already exists in ${home.path}`);
    if (statusOf(exists) !== 404) throw glabFailure("glab api (release)", exists, home.host);
    const point = await tagPoint(gl.repo, tag, target, call);
    const seen = [home.host, home.path, tag, title, notes, target ?? "", point.there, point.tip];
    return {
        preview: reviewPreview(
            `create the release ${tag} on ${point.where} in ${home.host}/${home.path}`,
            `# ${title}\n\n${notes}`.trimEnd(),
            digest("release_create", ...seen),
        ),
        run: () =>
            sendRelease(gl, tag, {
                tag_name: tag,
                name: title,
                ...(notes === "" ? {} : { description: notes }),
                // A tag that is not there yet is made from this ref; one that is there keeps the commit it has.
                ...(point.there === "" ? { ref: point.ref } : {}),
            }),
    };
}
