// Sign-in services' header values and the redactor: a value is hidden from every result from the moment it is returned,
// unless it is too short to be a credential, when hiding it would only blank a common word everywhere.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createRedactor, REDACTED } from "@clawdbuilder/jig-policy";
import type { SignInRequest } from "@clawdbuilder/jig-protocol";
import { createSignIn } from "@clawdbuilder/jig-runtime";

const REQUEST: SignInRequest = {
    system: "orders",
    url: "https://orders.example.test/v1/me",
    method: "GET",
    headers: {},
};

/** A redactor and a sign-in service that answers `headers`. */
async function signedIn(headers: Record<string, string>) {
    const redactor = createRedactor();
    const signIn = createSignIn({ redactor });
    signIn.register("company-sso", { headers: async () => headers });
    const given = await signIn.headers("company-sso", REQUEST);
    return { redactor, given };
}

describe("a sign-in service's header values", () => {
    test("a short one, such as X-Region: us, is returned but not hidden", async () => {
        const { redactor, given } = await signedIn({ "X-Region": "us", "X-Version": "1" });
        assert.deepEqual(given, { "X-Region": "us", "X-Version": "1" });
        assert.equal(redactor.count(), 0);
        assert.equal(redactor.text("us-east, version 1"), "us-east, version 1");
    });

    test("7 characters are left alone, 8 are hidden", async () => {
        const { redactor } = await signedIn({ "X-Seven": "abcdefg", "X-Eight": "abcdefgh" });
        assert.equal(redactor.count(), 1);
        assert.equal(redactor.text("abcdefg abcdefgh"), `abcdefg ${REDACTED}`);
    });

    test("the length is counted without the spaces around a value, and 8 spaces are never hidden", async () => {
        const { redactor } = await signedIn({ "X-Blank": "        ", "X-Padded": "  short  " });
        assert.equal(redactor.count(), 0);
        assert.equal(redactor.text("a        b short"), "a        b short");
    });

    test("Authorization: Bearer abc hides the whole value, not the three-letter token", async () => {
        const { redactor } = await signedIn({ Authorization: "Bearer abc" });
        assert.equal(redactor.count(), 1);
        assert.equal(redactor.text("Bearer abc"), REDACTED);
        assert.equal(redactor.text("abc"), "abc");
    });

    test("Authorization: Bearer with a 16-character token hides the value and the token on its own", async () => {
        const token = "tok-0123456789ab";
        const { redactor } = await signedIn({ Authorization: `Bearer ${token}` });
        assert.equal(redactor.count(), 2);
        assert.equal(redactor.text(`Bearer ${token}`), REDACTED);
        assert.equal(redactor.text(`echoed ${token}`), `echoed ${REDACTED}`);
    });

    test("Proxy-Authorization follows the same rule as Authorization", async () => {
        const token = "proxy-0123456789";
        const { redactor } = await signedIn({ "proxy-authorization": `Basic ${token}` });
        assert.equal(redactor.text(`said ${token}`), `said ${REDACTED}`);
    });
});
