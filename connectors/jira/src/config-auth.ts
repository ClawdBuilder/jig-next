// The `auth` object of the `jira` section: exactly one way to sign in. It holds secret references only; a token written
// there is refused and never repeated.
import { isObject } from "@clawdbuilder/jig-runtime";
import { unknownField } from "./messages.ts";
import type { Auth } from "./settings.ts";

const AUTH_FIELDS: ReadonlySet<string> = new Set(["email", "token", "oauth", "cloudId", "signIn", "transport"]);
/** A secret reference has a scheme and a name (`pass:work/jira-token`, `env:JIRA_TOKEN`, `op://vault/item/field`). A
 *  token pasted here instead has neither, and is refused without being repeated. */
const SECRET_REFERENCE = /^[a-z][a-z0-9+.-]*:\S+$/;

const AUTH_CHOICES =
    'one of { "email", "token" } for Jira Cloud, { "token" } for Data Center, { "oauth" } (with "cloudId" on Cloud), { "signIn" } or { "transport" }';

export function checkAuth(value: unknown, errors: string[]): Auth | undefined {
    if (value === undefined || (isObject(value) && Object.keys(value).length === 0)) {
        errors.push(`jira.auth: required, ${AUTH_CHOICES}`);
        return undefined;
    }
    if (!isObject(value)) {
        errors.push("jira.auth: must be an object");
        return undefined;
    }
    const before = errors.length;
    for (const name of Object.keys(value))
        if (!AUTH_FIELDS.has(name)) errors.push(unknownField("jira.auth", name, [...AUTH_FIELDS]));
    const { email, token, oauth, cloudId, signIn, transport } = value;

    // A sign-in service and a transport each stand alone: they hold the session, so there is no token or email to give.
    if (oauth !== undefined) {
        if (email !== undefined || token !== undefined || signIn !== undefined || transport !== undefined) {
            errors.push("jira.auth: use exactly one of oauth, email/token, signIn or transport");
        }
        if (typeof oauth !== "string" || !SECRET_REFERENCE.test(oauth)) {
            errors.push(
                "jira.auth.oauth: must be a secret reference to the token command, such as cmd:jira-oauth, not the token itself",
            );
        }
        if (cloudId !== undefined && (typeof cloudId !== "string" || !/^[A-Za-z0-9-]{1,128}$/.test(cloudId))) {
            errors.push("jira.auth.cloudId: must be the Cloud site's id, letters, digits and hyphens");
        }
        if (errors.length > before) return undefined;
        return {
            kind: "oauth",
            token: String(oauth),
            ...(cloudId === undefined ? {} : { cloudId: String(cloudId) }),
        };
    }
    if (cloudId !== undefined) errors.push("jira.auth.cloudId: only for OAuth on Jira Cloud");

    if (signIn !== undefined || transport !== undefined) {
        if (email !== undefined || token !== undefined || (signIn !== undefined && transport !== undefined)) {
            errors.push("jira.auth: use exactly one of signIn, transport, or token (with an email for Jira Cloud)");
        }
        for (const [key, name] of [
            ["signIn", signIn],
            ["transport", transport],
        ] as const) {
            if (name !== undefined && (typeof name !== "string" || name.trim() === "" || name.length > 64)) {
                errors.push(
                    `jira.auth.${key}: must be the name of a ${key === "signIn" ? "sign-in service" : "transport"}`,
                );
            }
        }
        if (errors.length > before) return undefined;
        return signIn !== undefined
            ? { kind: "signIn", name: String(signIn) }
            : { kind: "transport", name: String(transport) };
    }
    if (token === undefined) {
        errors.push("jira.auth.token: required, a secret reference such as pass:work/jira-token");
    } else if (typeof token !== "string" || !SECRET_REFERENCE.test(token)) {
        // The value is not repeated: a mistaken reference may be the token itself.
        errors.push("jira.auth.token: must be a secret reference such as pass:work/jira-token, not the token itself");
    }
    if (email !== undefined && (typeof email !== "string" || !/^[^\s:@]+@[^\s:@]+$/.test(email))) {
        errors.push("jira.auth.email: must be an email address");
    }
    if (errors.length > before) return undefined;
    return email === undefined
        ? { kind: "bearer", token: String(token) }
        : { kind: "basic", email: String(email), token: String(token) };
}
