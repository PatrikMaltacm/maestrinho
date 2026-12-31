# Contributing to maestrinho

Thank you for your interest in contributing to **maestrinho**! This guide covers local setup, workflow, required checks, and project conventions.

## Local Setup

1. Install the [Tauri v2 prerequisites](https://tauri.app/start/prerequisites/), Node.js 20+, and the stable Rust toolchain.
2. Fork and clone the repository:
   ```bash
   git clone https://github.com/<your-username>/maestrinho.git
   cd maestrinho
   npm install
   ```
3. Launch the desktop app in dev mode:
   ```bash
   npx tauri dev
   ```

## Branching & Pull Request Workflow

- Create a focused feature or fix branch from `main` (e.g., `feat/my-feature` or `fix/my-bug`).
- Keep changes minimal and include unit tests covering new behavior or bug fixes.
- Open a pull request against `main` using the PR template and link any related issue.
- All CI checks must pass before merging.

## Required Checks

Run the full verification suite locally before submitting a PR:

```bash
# Frontend
npm run lint
npm run typecheck
npm test
npm run build

# Rust backend & companion binaries
cargo check --bins --lib --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

On Windows PowerShell in environments that block CRL/OCSP checks, prefix Cargo commands with:

```powershell
$env:CARGO_HTTP_CHECK_REVOKE="false"
```

## Project Conventions

- **Windows paths with spaces and accents:** Never assume ASCII-only paths without spaces. Always pass arguments as separate argv entries (never shell string concatenation), and handle `.cmd`/`.bat` shims safely.
- **Security invariants:**
  - Never persist or log `MAESTRINHO_TOKEN` or other secrets.
  - Validate user-supplied paths against path traversal and NTFS junctions/symlinks escaping project roots.
  - Preserve CSP directives required by Tauri IPC (`connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost`) and `xterm.js` inline styles.
- **Workspace compatibility:** Keep backward compatibility with `WORKSPACE_SCHEMA_VERSION = 1` unless an explicit migration plan and issue approve a bump.
- **UI style:** Reuse existing minimalist components and icon tooltips (`src/components/Icons.tsx` and `src/components/IconTooltip.tsx`).
- **Companion skill:** If you change `maestrinho-cli` subcommands or flags, update `src-tauri/src/skills/maestrinho_skill.md` accordingly.

## Reporting Bugs & Requesting Features

- Check existing [GitHub Issues](https://github.com/PatrikMaltacm/maestrinho/issues) first to avoid duplicates.
- Use the structured Bug Report or Feature Request template when creating a new issue.
- For security issues, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Releases

Windows x64 installers are built and attached to a **Draft Release** automatically by `.github/workflows/release.yml`:

- Update the version consistently in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml` (under `[package]`).
- Push a matching `vX.Y.Z` tag (e.g., `v0.1.0`) or trigger the **Release** workflow manually via `workflow_dispatch`.
- The pipeline verifies all tests and manifest versions, builds `maestrinho.exe`, `maestrinho-cli.exe`, and `maestrinho-mcp.exe`, packages signed NSIS + MSI installers using `src-tauri/tauri.release.conf.json` (requiring the `TAURI_SIGNING_PRIVATE_KEY` repository secret; optional `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`), generates `SHA256SUMS.txt`, `latest.json`, and GitHub Build Provenance Attestations, and creates (or updates) a Draft Release for maintainer review.
- Regular local contributor builds (`npx tauri build`) do not require a signing key because `createUpdaterArtifacts` is isolated in `src-tauri/tauri.release.conf.json`.
