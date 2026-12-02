// The credential variables an agent's shell is started without: the list, and the check by name.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isSecretEnvVar, SECRET_ENV_VARS } from "@clawdbuilder/jig-policy";

describe("SECRET_ENV_VARS", () => {
    test("holds the ambient cloud, forge and model provider credentials, each once", () => {
        for (const name of [
            "AWS_ACCESS_KEY_ID",
            "AWS_SECRET_ACCESS_KEY",
            "AWS_SESSION_TOKEN",
            "AWS_SECURITY_TOKEN",
            "GOOGLE_APPLICATION_CREDENTIALS",
            "AZURE_CLIENT_SECRET",
            "GH_TOKEN",
            "GITHUB_TOKEN",
            "GITLAB_TOKEN",
            "GL_TOKEN",
            "NPM_TOKEN",
            "NODE_AUTH_TOKEN",
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "GEMINI_API_KEY",
            "GOOGLE_API_KEY",
            "OPENROUTER_API_KEY",
        ]) {
            assert.ok(SECRET_ENV_VARS.includes(name), name);
        }
        assert.equal(new Set(SECRET_ENV_VARS).size, SECRET_ENV_VARS.length);
        assert.ok(Object.isFrozen(SECRET_ENV_VARS));
    });

    test("is matched by exact name, without regard to case, and leaves everyday variables alone", () => {
        assert.equal(isSecretEnvVar("GITHUB_TOKEN"), true);
        assert.equal(isSecretEnvVar("github_token"), true);
        for (const name of ["PATH", "HOME", "NODE_ENV", "BUILD_TOKEN", "AWS_REGION", "AWS_PROFILE", "GITHUB_TOKEN_X"]) {
            assert.equal(isSecretEnvVar(name), false, name);
        }
    });
});
