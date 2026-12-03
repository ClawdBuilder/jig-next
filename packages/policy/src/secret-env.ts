// Environment variables that hold ambient credentials: cloud and forge tokens and model provider keys. An agent's shell
// has no need of them, and a command the model runs could print or send them, so an adapter that can change the
// environment of a shell takes them out. The list is exact names only: a pattern would also catch the person's own
// variables, such as a `*_TOKEN` a build needs.

/** The variables an agent's shell is started without. */
export const SECRET_ENV_VARS: readonly string[] = Object.freeze([
    // AWS
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_SECURITY_TOKEN",
    // Google Cloud and Azure
    "GOOGLE_APPLICATION_CREDENTIALS",
    "AZURE_CLIENT_SECRET",
    // GitHub, GitLab and npm
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GITLAB_TOKEN",
    "GL_TOKEN",
    "NPM_TOKEN",
    "NODE_AUTH_TOKEN",
    // Model providers
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "OPENROUTER_API_KEY",
]);

const NAMES = new Set(SECRET_ENV_VARS);

/** Whether a variable is one of `SECRET_ENV_VARS`. Case is ignored, as Windows ignores it in variable names. */
export function isSecretEnvVar(name: string): boolean {
    return NAMES.has(name.toUpperCase());
}
