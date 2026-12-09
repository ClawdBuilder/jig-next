// What a host name points at is checked before a request is sent: every address the resolver gives, by the same rules as
// an address that is written. (wire.test.ts shows the exchange refusing with these reasons, and sending nothing.)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { lookupProblem } from "../src/engine/dns.ts";
import type { Lookup } from "../src/engine/dns.ts";

const to =
    (...addresses: string[]): Lookup =>
    async () =>
        addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
const never: Lookup = async () => {
    throw new Error("an IP address is not looked up");
};

describe("what a name points at", () => {
    test("a name that points at public or private network addresses may be called", async () => {
        assert.equal(await lookupProblem("https://api.example.test/x", [], to("192.0.2.10")), undefined);
        assert.equal(await lookupProblem("https://api.example.test/x", [], to("10.1.2.3", "2001:db8::5")), undefined);
    });

    test("a name that points at a cloud metadata service or a link-local address is never called", async () => {
        for (const address of ["169.254.169.254", "169.254.1.1", "fe80::1", "fd00:ec2::254"]) {
            assert.match(
                (await lookupProblem("https://api.example.test/x", [443], to(address))) ?? "",
                /^api\.example\.test points at .+, which is never called$/,
                address,
            );
        }
    });

    test("one bad address among good ones is enough to refuse", async () => {
        assert.match(
            (await lookupProblem("https://api.example.test/", [], to("192.0.2.10", "169.254.169.254"))) ?? "",
            /which is never called/,
        );
    });

    test("this machine is reached by the name localhost only, on a listed port", async () => {
        assert.match(
            (await lookupProblem("https://api.example.test/", [443], to("127.0.0.1"))) ?? "",
            /^api\.example\.test points at this machine, which is called only as 127\.0\.0\.1 or localhost$/,
        );
        assert.match((await lookupProblem("https://api.example.test/", [], to("::1"))) ?? "", /points at this machine/);
        assert.equal(await lookupProblem("http://localhost:8080/", [8080], to("127.0.0.1", "::1")), undefined);
        assert.equal(
            await lookupProblem("http://localhost:9090/", [8080], to("127.0.0.1")),
            'is this machine, which needs its port 9090 in "allowPlainLocal" in the api section',
        );
    });

    test("an address written as an IP address is not looked up", async () => {
        assert.equal(await lookupProblem("https://192.0.2.10/", [], never), undefined);
        assert.equal(await lookupProblem("https://[2001:db8::1]/", [], never), undefined);
    });

    test("a name that cannot be looked up, or points nowhere, is not called", async () => {
        const failing: Lookup = async () => {
            throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
        };
        assert.equal(
            await lookupProblem("https://nowhere.example.test/", [], failing),
            "nowhere.example.test could not be looked up",
        );
        assert.equal(
            await lookupProblem("https://nowhere.example.test/", [], to()),
            "nowhere.example.test could not be looked up",
        );
        assert.equal(await lookupProblem("not a url", []), "is not a valid address");
    });

    test("a name is looked up as written, without a trailing dot and in lower case", async () => {
        const asked: string[] = [];
        const record: Lookup = async (name) => {
            asked.push(name);
            return [{ address: "192.0.2.10", family: 4 }];
        };
        await lookupProblem("https://API.Example.Test./x", [], record);
        assert.deepEqual(asked, ["api.example.test"]);
    });
});
