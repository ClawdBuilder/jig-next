import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import { describe, expect, test } from "vitest";
import { assertionOf, base64UrlToBytes, bytesToBase64Url, challengeFor, describePasskeyError, isCancelled, requestOptions } from "./passkey.ts";

const question = (patch: Partial<WorkbenchQuestion> = {}): WorkbenchQuestion => ({
  version: 1,
  id: "6f1c1c8e-2a4d-4a39-9d62-5f4f7b1d9a10",
  gatewayPid: 4242,
  cwd: "/work/orders-api",
  tool: "git-forge",
  header: "Open a pull request in orders-api",
  summary: "",
  askedAt: "2026-03-04T05:06:07.000Z",
  expiresAt: "2026-03-04T05:16:07.000Z",
  choices: ["allow", "allow-session", "decline"],
  passkey: {
    rpId: "localhost",
    origin: "http://localhost:4321",
    credentialIds: ["BwgJ", "CgsM"],
    challenges: { allow: "BAUG", "allow-session": "AQID" },
  },
  ...patch,
});

describe("base64url", () => {
  test("round-trips every byte value, without padding or the + and / characters", () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    const text = bytesToBase64Url(bytes);
    expect(text).not.toMatch(/[+/=]/);
    expect([...base64UrlToBytes(text)]).toEqual([...bytes]);
  });

  test("matches the encoding the workbench's server checks", () => {
    expect(bytesToBase64Url(Uint8Array.from([251, 255]))).toBe("-_8");
    expect([...base64UrlToBytes("-_8")]).toEqual([251, 255]);
    expect(bytesToBase64Url(new ArrayBuffer(0))).toBe("");
    expect(bytesToBase64Url(Uint8Array.from([1, 2, 3]).buffer)).toBe("AQID");
  });
});

describe("the challenge of a yes", () => {
  test("is the one made for that choice, and a no has none", () => {
    expect(challengeFor(question(), "allow")).toBe("BAUG");
    expect(challengeFor(question(), "allow-session")).toBe("AQID");
    expect(challengeFor(question(), "decline")).toBeUndefined();
  });

  test("is none for a yes the question did not offer", () => {
    const narrow = question({ choices: ["allow", "decline"] });
    expect(challengeFor(narrow, "allow-session")).toBeUndefined();
  });
});

describe("the request for the passkey prompt", () => {
  test("decodes the challenge and the registered keys, asks for the localhost relying party and requires user verification", () => {
    const options = requestOptions(question(), "allow");
    expect([...new Uint8Array(options.challenge as ArrayBuffer)]).toEqual([4, 5, 6]);
    expect(options.allowCredentials?.map((key) => [key.type, [...new Uint8Array(key.id as ArrayBuffer)]])).toEqual([
      ["public-key", [7, 8, 9]],
      ["public-key", [10, 11, 12]],
    ]);
    expect(options.rpId).toBe("localhost");
    expect(options.userVerification).toBe("required");
    expect(options.timeout).toBe(120000);
  });

  test("uses the challenge of a session yes for a session yes", () => {
    expect([...new Uint8Array(requestOptions(question(), "allow-session").challenge as ArrayBuffer)]).toEqual([1, 2, 3]);
  });

  test("is not made for a no, or for a yes with no challenge", () => {
    expect(() => requestOptions(question(), "decline")).toThrow();
    expect(() => requestOptions(question({ choices: ["allow", "decline"] }), "allow-session")).toThrow();
  });
});

describe("the browser's answer", () => {
  const buffer = (...bytes: number[]) => Uint8Array.from(bytes).buffer;

  test("becomes the five fields the gateway checks, each in base64url", () => {
    const assertion = assertionOf({
      rawId: buffer(7, 8, 9),
      response: { clientDataJSON: buffer(1, 2, 3), authenticatorData: buffer(251, 255), signature: buffer(4, 5, 6), userHandle: buffer(9) },
    });
    expect(assertion).toEqual({ credentialId: "BwgJ", clientDataJSON: "AQID", authenticatorData: "-_8", signature: "BAUG", userHandle: "CQ" });
  });

  test("has no userHandle when the authenticator gave none", () => {
    for (const userHandle of [null, new ArrayBuffer(0)]) {
      const assertion = assertionOf({
        rawId: buffer(7),
        response: { clientDataJSON: buffer(1), authenticatorData: buffer(2), signature: buffer(3), userHandle },
      });
      expect(Object.keys(assertion).sort()).toEqual(["authenticatorData", "clientDataJSON", "credentialId", "signature"]);
    }
  });
});

describe("a prompt that did not finish", () => {
  test("is cancelled when the browser says NotAllowedError, which is what closing it or letting it time out looks like", () => {
    expect(isCancelled(new DOMException("The operation either timed out or was not allowed.", "NotAllowedError"))).toBe(true);
    expect(isCancelled({ name: "NotAllowedError" })).toBe(true);
    for (const other of [new DOMException("x", "SecurityError"), new Error("x"), "NotAllowedError", null, undefined]) {
      expect(isCancelled(other)).toBe(false);
    }
  });

  test("says in a line that nothing was sent", () => {
    expect(describePasskeyError(new DOMException("x", "SecurityError"))).toMatch(/would not use a passkey.*Nothing was sent\.$/);
    expect(describePasskeyError(new DOMException("x", "AbortError"))).toMatch(/stopped.*Nothing was sent\.$/);
    expect(describePasskeyError(new Error("The browser did not sign."))).toBe("The browser did not sign. Nothing was sent.");
    expect(describePasskeyError("odd")).toBe("The passkey prompt failed. Nothing was sent.");
  });
});
