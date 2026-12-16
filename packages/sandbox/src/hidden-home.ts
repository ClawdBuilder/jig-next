// Additional sensitive paths hidden inside the OS sandbox (outside `protected-defaults.ts`, which stays untouched).
// Prefer owning directories where possible so host atomic-rename refreshes cannot detach a file-level bind.
export const SANDBOX_HIDDEN_HOME: readonly string[] = Object.freeze([
    // Keyrings & desktop/browser credential stores
    ".local/share/keyrings",
    ".mozilla",
    ".config/google-chrome",
    ".config/chromium",
    ".config/BraveSoftware",
    ".config/microsoft-edge",
    "snap/firefox",
    ".config/Code/User/globalStorage",
    ".vscode-server/data/User/globalStorage",
    // macOS browser/editor/cookie stores
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/Firefox",
    "Library/Application Support/Code",
    "Library/Cookies",
    // The person's keychain files (encrypted, but no command needs them: tools reach the keychain through securityd)
    "Library/Keychains",
    // Shell history (holds pasted tokens) & Atuin DB
    ".bash_history",
    ".zsh_history",
    ".local/share/fish/fish_history",
    ".local/share/atuin",
    // Other coding agents' credentials
    ".claude/.credentials.json",
    ".codex/auth.json",
    ".gemini/oauth_creds.json",
    // Package, cloud, secret-manager & API CLI credentials
    ".cargo/credentials.toml",
    ".terraform.d/credentials.tfrc.json",
    ".vault-token",
    ".config/rclone",
    ".s3cfg",
    ".boto",
    ".oci",
    ".config/doctl",
    ".config/op",
    ".config/sops",
    ".m2/settings.xml",
    ".gradle/gradle.properties",
    ".yarnrc.yml",
    ".config/Postman",
    ".wrangler",
    ".netlify",
    ".config/hub",
    // Owning directory for `.docker/config.json` (avoids lazy detach on `docker login` atomic rename)
    ".docker",
]);
