// The reads of `release`: tags, which are git's, and the releases on GitHub.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned } from "./call.ts";
import { readOnly } from "./call.ts";
import { ghJson, ghOptions, ghTarget } from "./github.ts";
import { checkCount, checkRev, checkTag } from "./names.ts";
import { resolveRepo } from "./repo.ts";
import { gitOut } from "./run.ts";
import { firstLines, plural } from "./text.ts";

// The newest tag first. Tags made in the same second are put in version order, newest first.
const TAG_FORMAT =
    "%(refname:short)%09%(if)%(*objectname)%(then)%(*objectname:short)%(else)%(objectname:short)%(end)%09%(creatordate:short)%09%(contents:subject)";

export function planTags(
    params: { repo?: string; pattern?: string; contains?: string; n?: number },
    call: Call,
): Planned {
    const { pattern } = params;
    if (pattern !== undefined && !/^(?!-)[A-Za-z0-9._*?/[\]-]{1,100}$/.test(pattern)) {
        throw new InputError("release tags: pattern must be a glob such as v1.*");
    }
    const contains = params.contains === undefined ? undefined : checkRev(params.contains, "contains");
    const n = checkCount(params.n, 100);
    return readOnly(`release tags in ${params.repo ?? "here"}`, async () => {
        const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
        const args = [
            "tag",
            "--list",
            ...(pattern ? [pattern] : []),
            "--sort=-version:refname",
            "--sort=-creatordate",
            `--format=${TAG_FORMAT}`,
            ...(contains ? ["--contains", contains] : []),
        ];
        const out = await gitOut(call.jig, repo.root, args, { signal: call.signal });
        const rows = out.split("\n").filter(Boolean);
        if (rows.length === 0) {
            const which = `${pattern ? ` match ${pattern}` : ""}${contains ? ` that contain ${contains}` : ""}`;
            return { text: `No tags${which} in ${repo.name}.` };
        }
        const shown = rows.slice(0, n).map((row) => row.split("\t").join("  "));
        const more = rows.length > n ? `\n... ${rows.length - n} more` : "";
        return {
            text: `${repo.name}: ${plural(rows.length, "tag")}, newest first\n${shown.join("\n")}${more}`,
            data: { latest: rows[0]?.split("\t")[0] },
        };
    });
}

interface ReleaseRow {
    name: string;
    tagName: string;
    isDraft: boolean;
    isPrerelease: boolean;
    isLatest?: boolean;
    publishedAt: string | null;
}

interface ReleaseDetail extends ReleaseRow {
    body: string | null;
    url: string;
    targetCommitish: string;
    assets: { name: string }[];
}

const titleOf = (release: ReleaseRow): string | undefined =>
    release.name && release.name !== release.tagName ? release.name : undefined;

function formatRelease(r: ReleaseDetail): string {
    const flags = [r.isDraft ? "draft" : "", r.isPrerelease ? "pre-release" : ""].filter(Boolean).join(", ");
    const title = titleOf(r);
    const assets = r.assets.length > 0 ? `assets: ${r.assets.map((asset) => asset.name).join(", ")}` : "no assets";
    return [
        `Release ${r.tagName}${title ? ` "${title}"` : ""}${flags ? ` [${flags}]` : ""}, published ${r.publishedAt?.slice(0, 10) ?? "not yet"}, target ${r.targetCommitish}`,
        r.url,
        assets,
        "",
        firstLines(r.body ?? "", 120),
    ].join("\n");
}

function releaseRow(r: ReleaseRow): string {
    const title = titleOf(r);
    return `${r.tagName}  ${r.publishedAt?.slice(0, 10) ?? "unpublished"}${r.isLatest ? "  latest" : ""}${r.isDraft ? "  draft" : ""}${r.isPrerelease ? "  pre-release" : ""}${title ? `  ${title}` : ""}`;
}

export function planReleases(params: { repo?: string; tag?: string; n?: number }, call: Call): Planned {
    const tag = params.tag === undefined ? undefined : checkTag(params.tag);
    const n = checkCount(params.n, 100);
    return readOnly(`release releases in ${params.repo ?? "here"}`, async () => {
        const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
        const target = await ghTarget(repo, call);
        if (tag !== undefined) {
            const fields = "name,tagName,isDraft,isPrerelease,publishedAt,url,targetCommitish,body,assets";
            const args = ["release", "view", tag, "--json", fields, ...target.flags];
            const release = await ghJson<ReleaseDetail>(call, "gh release view", args, ghOptions(target, call));
            return { text: formatRelease(release) };
        }
        const fields = "name,tagName,isDraft,isPrerelease,isLatest,publishedAt";
        const args = ["release", "list", "--limit", String(n), "--json", fields, ...target.flags];
        const rows = await ghJson<ReleaseRow[]>(call, "gh release list", args, ghOptions(target, call));
        if (rows.length === 0) return { text: `No releases in ${repo.name}.` };
        return { text: `${repo.name}: ${plural(rows.length, "release")}\n${rows.map(releaseRow).join("\n")}` };
    });
}
