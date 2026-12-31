# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.3.x` | Yes |
| `0.2.x` | Yes |
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately using **GitHub Security Advisories** on this repository:

1. Go to the repository **Security** tab on GitHub.
2. Click **Report a vulnerability** (Private Vulnerability Reporting).
3. Include a clear description, reproduction steps, affected version/OS, and potential impact.

We will acknowledge your report as soon as possible and coordinate a fix before any public disclosure.

## Security Architecture Highlights

maestrinho is designed around local-first execution and strict isolation boundaries:

- **Ephemeral Broker Authentication:** `MAESTRINHO_TOKEN` is generated per session, injected only into the spawned PTY environment, stripped from caller-supplied env maps (`sanitize_broker_env`), revoked when the session exits, and never written to MCP config files or logs.
- **Cable ACL Enforcement:** Agents can only communicate with peers explicitly authorized by canvas cables (respecting directionality, manual approval gates, hop limits, rate limits, and pause state).
- **Strict Content Security Policy (CSP):** WebView asset loading is restricted via `app.security.csp` in `src-tauri/tauri.conf.json`, explicitly permitting only local Tauri IPC protocols (`ipc:`, `http://ipc.localhost`, `https://ipc.localhost`) and styles required by `xterm.js`.
- **Safe Process Execution:** External CLI providers and `.cmd`/`.bat` shims validate arguments and reject shell metacharacters and control newlines.
- **Filesystem Containment:** Project state, notes, roles, and broker Blackboard files under `.maestrinho/` validate against path traversal and NTFS junctions/symlinks escaping the project root.
- **Scrollback Redaction & Bounds:** Terminal scrollback persistence (`.maestrinho/sessions/`) redacts `MAESTRINHO_TOKEN=` values to `[REDACTED]` before writing to disk, validates strict node IDs, and caps files at `256 KiB`.
- **File Tree & Floor Landing Containment:** Directory browsing, file previews, and Git worktree landing validate paths against traversal and symlink/NTFS junction escapes, validate Git refs, and execute `git`/`gh` using separate `argv` arguments.
- **Non-Destructive Hook Auto-Configuration:** Startup hook/plugin synchronization (`src-tauri/src/hooks/mod.rs`) is idempotent, skips providers that are neither installed nor configured (avoiding `HOME` pollution), and never writes tokens to provider config files.
- **Signed In-App Updates:** `tauri-plugin-updater` validates every downloaded installer against the embedded Ed25519 public key (`plugins.updater.pubkey`) before installation, using the `TAURI_SIGNING_PRIVATE_KEY` CI secret only at release time.
