// From the raw `jira` section of jig.json to checked settings. The runtime checks the section with validateJiraSection
// when it reads the configuration; a call reads the section again each time, so nothing is kept between calls.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { isObject, NotConfiguredError } from "@clawdbuilder/jig-runtime";
import { checkAuth } from "./config-auth.ts";
import {
    checkCommentSearch,
    checkCreateDefaults,
    checkFields,
    checkList,
    checkMe,
    checkProjects,
    checkSeconds,
} from "./config-values.ts";
import { isFieldReference } from "./fields.ts";
import { notSetUpMessage, unknownField } from "./messages.ts";
import { DEFAULT_ENVIRONMENT, DEFAULT_UPDATE_FIELDS, httpsOnly } from "./settings.ts";
import type { JiraSettings } from "./settings.ts";

const SECTION_FIELDS: ReadonlySet<string> = new Set([
    "site",
    "auth",
    "projects",
    "updateFields",
    "fields",
    "createDefaults",
    "privateNames",
    "environment",
    "timeoutSeconds",
    "searchTimeoutSeconds",
    "me",
    "othersComments",
    "commentSearch",
]);
const ENVIRONMENT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

function checkSite(value: unknown, errors: string[]): string | undefined {
    if (value === undefined) {
        errors.push("jira.site: required, the https address of your Jira, such as https://example.atlassian.net");
        return undefined;
    }
    const url = httpsOnly(value);
    if (url === undefined) {
        errors.push(
            "jira.site: must be an https address (http is refused, so a token never crosses the network in the clear)",
        );
    } else if (url.username !== "" || url.password !== "") {
        errors.push("jira.site: must not contain a user name or password");
    } else if (url.search !== "" || url.hash !== "") {
        errors.push("jira.site: must not contain a query or a fragment");
    } else {
        return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    }
    return undefined;
}

/**
 * Checks a raw `jira` section and reads it. `errors` name their key; with any error there are no settings. A misspelt
 * field is an error and not a silent default: `updateField` would otherwise leave `update` on its default list.
 */
function readJira(raw: unknown): { settings?: JiraSettings; errors: string[] } {
    if (!isObject(raw)) return { errors: ["jira: must be an object"] };
    const errors: string[] = [];
    for (const name of Object.keys(raw))
        if (!SECTION_FIELDS.has(name)) errors.push(unknownField("jira", name, [...SECTION_FIELDS]));

    const site = checkSite(raw.site, errors);
    const auth = checkAuth(raw.auth, errors);
    const projects = checkProjects(raw.projects, errors);
    const fields = checkFields(raw.fields, errors) ?? {};
    const updateFields = checkList(raw.updateFields, "updateFields", errors, 60);
    for (const [index, name] of (updateFields ?? []).entries()) {
        if (!isFieldReference(name, fields)) {
            errors.push(
                `jira.updateFields[${index}]: "${name.slice(0, 40)}" is not a field the tool knows, ` +
                    "a name in jira.fields, or a field id",
            );
        }
    }
    const createDefaults = checkCreateDefaults(raw.createDefaults, errors) ?? {};
    const privateNames = checkList(raw.privateNames, "privateNames", errors, 100);
    const environment = raw.environment ?? DEFAULT_ENVIRONMENT;
    if (typeof environment !== "string" || !ENVIRONMENT_NAME.test(environment)) {
        errors.push("jira.environment: must be an environment name, such as external");
    } else if (environment === "local") {
        errors.push(
            "jira.environment: Jira is a remote system, so its environment cannot be local; use external or a name defined in jig.json",
        );
    }
    const timeoutSeconds = checkSeconds(raw.timeoutSeconds, "jira.timeoutSeconds", 30, errors);
    const searchTimeoutSeconds = checkSeconds(raw.searchTimeoutSeconds, "jira.searchTimeoutSeconds", 60, errors);
    const me = checkMe(raw.me, errors);
    const othersComments = raw.othersComments === undefined ? false : raw.othersComments;
    if (typeof othersComments !== "boolean") errors.push("jira.othersComments: must be true or false");
    const commentSearch = checkCommentSearch(raw.commentSearch, errors);

    if (errors.length > 0 || site === undefined || auth === undefined) return { errors };
    return {
        errors,
        settings: {
            site,
            auth,
            projects: projects ?? [],
            updateFields: updateFields ?? DEFAULT_UPDATE_FIELDS,
            fields,
            createDefaults,
            privateNames: privateNames ?? [],
            environment: String(environment),
            timeoutSeconds,
            searchTimeoutSeconds,
            me,
            othersComments: othersComments === true,
            commentSearch,
        },
    };
}

/** The error messages for a raw section, for `registerSection`. An empty list means the section is valid. */
export function validateJiraSection(raw: unknown): readonly string[] {
    return readJira(raw).errors;
}

/** The settings with every default filled in, or undefined when the section is absent or not valid. Pure. */
export function parseJiraConfig(raw: unknown): JiraSettings | undefined {
    return isObject(raw) ? readJira(raw).settings : undefined;
}

/** The settings as the runtime has them now. */
export function currentSettings(jig: JigApi): JiraSettings | undefined {
    return parseJiraConfig(jig.config.section("jira"));
}

/** The settings, or a refusal that says the tool is not configured: nothing can work until that is fixed. */
export function requireSettings(jig: JigApi): JiraSettings {
    const settings = currentSettings(jig);
    // There but failing its check: say what is wrong, not that it is missing.
    if (settings === undefined) throw new NotConfiguredError(notSetUpMessage(jig.config.problems("jira")[0]));
    return settings;
}
