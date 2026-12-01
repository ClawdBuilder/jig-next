// Where the connector keeps its files, all under `<stateDir>/review/`: one JSON file per review in `reviews/`, the page
// settings in `settings.json` and the passkeys in `passkeys.json`. Every file is written private (0600, folders 0700), and
// the connector guards the folder from the agent's file tools: a record that says "approved" was written by this
// connector, not by a command the agent ran.
import { privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import { isObject } from "@clawdbuilder/jig-runtime";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { ReviewRecord, ReviewSettings } from "./types.ts";

export const REVIEW_DIR = "review";
const REVIEWS_DIR = "reviews";
const SETTINGS_FILE = "settings.json";
export const PASSKEYS_FILE = "passkeys.json";
/** A review holds its diffs; past this the file is not read. */
const MAX_RECORD_BYTES = 64 * 1024 * 1024;
/** Review ids are made here, and a page asks for one by id: anything else is refused before it names a file. */
export const REVIEW_ID = /^[0-9A-Za-z][0-9A-Za-z-]{0,63}$/;

export const DEFAULT_SETTINGS: ReviewSettings = { diffView: "split", theme: "system" };

export function reviewDir(stateDir: string): string {
    return path.join(stateDir, REVIEW_DIR);
}

export function passkeysFile(stateDir: string): string {
    return path.join(reviewDir(stateDir), PASSKEYS_FILE);
}

/** Settings from a parsed file: a key that is missing, of the wrong type or unknown is ignored. */
export function parseSettings(value: unknown): ReviewSettings {
    if (!isObject(value)) return { ...DEFAULT_SETTINGS };
    return {
        diffView: value.diffView === "unified" ? "unified" : DEFAULT_SETTINGS.diffView,
        theme: value.theme === "light" || value.theme === "dark" ? value.theme : DEFAULT_SETTINGS.theme,
    };
}

/** The review records and the page settings of one runtime's state folder. */
export class ReviewStore {
    private readonly stateDir: string;

    public constructor(stateDir: string) {
        this.stateDir = stateDir;
    }

    public save(record: ReviewRecord): void {
        if (!REVIEW_ID.test(record.id)) throw new Error(`review: ${record.id} is not a review id`);
        const dir = privateDirIn(this.stateDir, REVIEW_DIR, REVIEWS_DIR);
        replacePrivateFile(path.join(dir, `${record.id}.json`), `${JSON.stringify(record)}\n`);
    }

    /** A saved review, or undefined when there is none by that id or it cannot be read. */
    public load(id: string): ReviewRecord | undefined {
        if (!REVIEW_ID.test(id)) return undefined;
        return readRecord(path.join(reviewDir(this.stateDir), REVIEWS_DIR, `${id}.json`));
    }

    /** The saved reviews, newest first. */
    public list(limit = 50): ReviewRecord[] {
        let names: string[];
        try {
            names = readdirSync(path.join(reviewDir(this.stateDir), REVIEWS_DIR));
        } catch {
            return [];
        }
        // Ids start with the time they were made, so the newest sort last.
        return names
            .filter((name) => name.endsWith(".json") && REVIEW_ID.test(name.slice(0, -5)))
            .sort()
            .reverse()
            .slice(0, limit)
            .flatMap((name) => readRecord(path.join(reviewDir(this.stateDir), REVIEWS_DIR, name)) ?? []);
    }

    public settings(): ReviewSettings {
        try {
            return parseSettings(JSON.parse(readFileSync(path.join(reviewDir(this.stateDir), SETTINGS_FILE), "utf8")));
        } catch {
            return { ...DEFAULT_SETTINGS };
        }
    }

    public saveSettings(settings: ReviewSettings): void {
        const dir = privateDirIn(this.stateDir, REVIEW_DIR);
        replacePrivateFile(path.join(dir, SETTINGS_FILE), `${JSON.stringify(settings, null, 2)}\n`);
    }
}

function readRecord(file: string): ReviewRecord | undefined {
    try {
        if (statSync(file).size > MAX_RECORD_BYTES) return undefined;
        const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
        const looksRight =
            isObject(raw) &&
            typeof raw.id === "string" &&
            typeof raw.status === "string" &&
            Array.isArray(raw.comments) &&
            Array.isArray(raw.resolutions) &&
            Array.isArray(raw.iterations) &&
            Array.isArray(raw.repos);
        return looksRight ? (raw as ReviewRecord) : undefined;
    } catch {
        return undefined;
    }
}
