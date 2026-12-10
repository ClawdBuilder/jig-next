// "The artifact is ready": the rules in `ops.artifacts`, tested when a watch has passed. A rule says where to look: the
// log of a named job, a comment by a bot, or a new tag or release. What it finds is added to the watch's result, and
// the watch does nothing more: whether to deploy is not its decision. (No event is published: nothing in Jig listens for
// one yet.)
//
// Every rule is tied to the commit that was watched. A version read from a log or a comment that does not contain the
// commit's short id belongs to some other build and is ignored.
import type { WatchResult } from "@clawdbuilder/jig-protocol";
import { outsideName } from "../framing.ts";
import { cleanLog } from "./logs.ts";
import type { Check } from "./model.ts";
import type { ArtifactRule } from "./settings.ts";

/** An artifact a rule found. */
export interface ArtifactReady {
    repo: string;
    pr?: number;
    sha: string;
    kind: "image" | "tag" | "release";
    /** The version, image reference, tag or release tag. */
    ref: string;
    /** Where it was found. */
    source: "check" | "log" | "comment" | "tag" | "release";
}

export interface Comment {
    login: string;
    bot: boolean;
    body: string;
    createdAt: string;
    url: string;
}

export interface Tag {
    name: string;
    sha: string;
}

export interface Release {
    tag: string;
    name: string;
    url: string;
}

/** Where the rules look. Each is read when a rule needs it, and at most once. */
export interface ArtifactSources {
    checks(): Promise<readonly Check[]>;
    log(jobId: number): Promise<string>;
    comments(): Promise<readonly Comment[]>;
    tags(): Promise<readonly Tag[]>;
    releases(): Promise<readonly Release[]>;
}

export interface ArtifactTest {
    repo: string;
    pr?: number;
    /** The commit that was watched. */
    sha: string;
    rules: readonly ArtifactRule[];
    sources: ArtifactSources;
}

/**
 * The longest line a rule's pattern is tried on. The text is a CI log or a comment, which anyone who can push or comment
 * writes, and a pattern the catalog trusts can still be slow on a line of megabytes. A longer line is cut before the
 * pattern sees it.
 */
export const MAX_TESTED_LINE = 2000;

/** The versions a rule's pattern finds in a text, line by line: its first group, else the whole match. */
function versionsIn(text: string, pattern: string): string[] {
    const expression = new RegExp(pattern, "g");
    return text
        .split("\n")
        .flatMap((line) => [...line.slice(0, MAX_TESTED_LINE).matchAll(expression)])
        .map((match) => match[1] ?? match[0]);
}

function once<T>(read: () => Promise<T>): () => Promise<T> {
    let held: Promise<T> | undefined;
    return () => (held ??= read());
}

/** What the rules of one test share: the sources, the watched commit and the list of what was found. */
interface Search {
    test: ArtifactTest;
    sources: ArtifactSources;
    short: string;
    carriesSha(version: string): boolean;
    add(rule: ArtifactRule, ref: string, source: ArtifactReady["source"]): void;
}

/** A rule that names a job: the artifact is the commit itself, or a version in the job's log. */
async function fromCheck(rule: ArtifactRule, search: Search): Promise<void> {
    const check = (await search.sources.checks()).find((candidate) => candidate.name === rule.check);
    if (check?.bucket !== "pass") return;
    if (rule.log === undefined) {
        search.add(rule, search.short, "check");
        return;
    }
    if (check.id === undefined) return;
    const version = versionsIn(cleanLog(await search.sources.log(check.id)), rule.log).find(search.carriesSha);
    if (version !== undefined) search.add(rule, version, "log");
}

/** A rule that reads the comments of the pull request: the first comment of the right author with a version in it. */
async function fromComment(rule: ArtifactRule, pattern: string, search: Search): Promise<void> {
    if (search.test.pr === undefined) return;
    for (const comment of await search.sources.comments()) {
        if (rule.bot === undefined ? !comment.bot : comment.login !== rule.bot) continue;
        const version = versionsIn(comment.body, pattern).find(search.carriesSha);
        if (version !== undefined) {
            search.add(rule, version, "comment");
            return;
        }
    }
}

/** A rule that names tags or releases: a name that matches and is on the watched commit or carries its id. */
async function fromTag(rule: ArtifactRule, source: string, search: Search): Promise<void> {
    const pattern = new RegExp(source);
    const tags = await search.sources.tags();
    const matches = (name: string) => pattern.test(name.slice(0, MAX_TESTED_LINE));
    const onCommit = (name: string) => tags.some((tag) => tag.name === name && tag.sha === search.test.sha);
    const names =
        rule.kind === "release"
            ? (await search.sources.releases()).map((release) => release.tag)
            : tags.map((tag) => tag.name);
    const name = names.find((candidate) => matches(candidate) && (search.carriesSha(candidate) || onCommit(candidate)));
    if (name !== undefined) search.add(rule, name, rule.kind === "release" ? "release" : "tag");
}

/** Tests every rule against the watched commit, and returns the artifacts found. */
export async function testArtifacts(test: ArtifactTest): Promise<ArtifactReady[]> {
    const { sha, rules } = test;
    const short = sha.slice(0, 7);
    const found: ArtifactReady[] = [];
    const search: Search = {
        test,
        short,
        carriesSha: (version) => version.includes(short),
        sources: {
            checks: once(test.sources.checks),
            log: test.sources.log,
            comments: once(test.sources.comments),
            tags: once(test.sources.tags),
            releases: once(test.sources.releases),
        },
        add(rule, ref, source) {
            if (found.some((artifact) => artifact.kind === rule.kind && artifact.ref === ref)) return;
            found.push({
                repo: test.repo,
                ...(test.pr === undefined ? {} : { pr: test.pr }),
                sha,
                kind: rule.kind,
                ref,
                source,
            });
        },
    };
    for (const rule of rules) {
        if (rule.check !== undefined) await fromCheck(rule, search);
        else if (rule.comment !== undefined) await fromComment(rule, rule.comment, search);
        else if (rule.tag !== undefined) await fromTag(rule, rule.tag, search);
    }
    return found;
}

/**
 * Tests the artifact rules when a watch has passed, and adds what they found to the result. A rule that cannot be
 * tested (the log has expired, say) does not lose the watch's result: the message says so.
 */
export async function addArtifacts(result: WatchResult, test: ArtifactTest): Promise<WatchResult> {
    if (test.rules.length === 0) return result;
    try {
        const found = await testArtifacts(test);
        if (found.length === 0) return result;
        // A version is read from outside text, so it is shown as plain lines of its own.
        const line = `Ready: ${found.map((artifact) => `${artifact.kind} ${outsideName(artifact.ref)}`).join(", ")}`;
        return {
            ...result,
            details: [result.details, line].filter(Boolean).join("\n"),
            facts: { ...(result.facts ?? {}), artifacts: found.length },
        };
    } catch (error) {
        return {
            ...result,
            details: [result.details, `The artifact rules could not be tested: ${(error as Error).message}`]
                .filter(Boolean)
                .join("\n"),
        };
    }
}
