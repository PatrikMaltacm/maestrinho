# Changelog

All notable changes to **maestrinho** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-31

### Added

- **Settings Modal (`SettingsModal`):** Dedicated application settings window accessible from the sidebar footer (**Configurações** button alongside the installed version label, with an update indicator dot when a new release is available).

### Changed

- Moved manual update checking, release notes preview, download progress, and install controls into the **Atualizações** section of the Settings modal while keeping the current version label in the sidebar footer.

## [0.2.0] - 2026-12-31

### Added

- **In-App Auto-Updater (`tauri-plugin-updater` + `tauri-plugin-process`):** Silent background check on startup, manual check button and current version indicator in the sidebar footer, dismissible floating update banner, update modal with release notes and download progress bar, automatic workspace save flush before installing, and one-click restart into the new version.
- **Signed Updater Releases:** Added `src-tauri/tauri.release.conf.json` to keep local contributor builds working without a private key while CI generates Ed25519 `.sig` signatures and `latest.json` (`windows-x86_64`, `windows-x86_64-nsis`, `windows-x86_64-msi`) for GitHub Releases.

### Security

- Configured Ed25519 public key verification for in-app updates via `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.
- Restricted capabilities to `updater:default` and `process:allow-restart`.

## [0.1.0] - 2026-12-31

Initial open-source release of **maestrinho**.

### Added

- **2D Spatial Canvas & Bands (#42):** Pan/zoom canvas with interactive minimap, viewport culling, **Lift** focus mode, lateral **Dock**, and **Canvas Bands** for visual and logical grouping (auto-capture on create, move-as-a-group, fit-to-nodes, collapse/expand with member summary, camera focus framing, 6 color presets, inline rename, and safe delete preserving nodes).
- **Multi-Provider Terminals:** ConPTY (`portable-pty`) and `xterm.js` v6 terminals with truecolor support and unscaled cell sizing for **Antigravity CLI (`agy`)**, **Claude Code**, **Codex**, **Gemini CLI**, **OpenCode**, and local **Shell**.
- **Visual Cable ACL, A2A Message Broker & Companion Tools:** Cable-authorized local IPC/Named Pipe broker with optional manual approval gates, hop limits, rate limits, and pause controls, bundled with `maestrinho-cli`, the stdio `maestrinho-mcp` server, and automatic `SKILL.md` installation into standard agent skill folders.
- **Multi-Project Sidebar, Git Worktree Floors & Floor Landing (#43):** Switch between saved projects from the left sidebar, manage isolated Git worktree **Floors** from the right drawer, and land changes with file-by-file visual diffs, assisted merges (`--no-ff`, `squash`, `rebase`), 1-click GitHub PR creation via `gh`, and safe worktree/scrollback cleanup.
- **Synchronized File Tree Drawer (#41):** Real-time Floor file explorer backed by a Rust `notify` watcher with directory filtering, hidden-file toggle, inline file preview, and path copy.
- **Persistent Sessions, Scrollback & Auto-Configured Hooks (#56, #62, #63):** Per-node scrollback persistence and restoration in `.maestrinho/sessions/`, agent conversation resume via `providerSessionId`, deterministic binding via `maestrinho-cli bind-session` / `hook-session` and the local Broker, and idempotent startup configuration of session-capture hooks/plugins for detected providers (`agy`, Claude Code, Gemini CLI, Codex, OpenCode).
- **Bidirectional Markdown Notes & Portable Roles:** Local Markdown notes synced via filesystem watcher, reusable roles in `.maestrinho/roles/`, and `AGENTS.md` / `CLAUDE.md` discovery.
- **Windows Installers & Open-Source Governance:** All-in-one NSIS (`.exe`) and MSI installers bundling `maestrinho.exe`, `maestrinho-cli.exe`, and `maestrinho-mcp.exe`, MIT license, CI workflow, issue/PR templates, Code of Conduct, Contributing guide, and Security Policy.

### Security

- Ephemeral per-session `MAESTRINHO_TOKEN` generation, environment sanitization (`sanitize_broker_env`), and revocation on session exit without writing tokens to config files or logs.
- Terminal scrollback redaction of `MAESTRINHO_TOKEN=` values to `[REDACTED]`, strict node ID validation, and `256 KiB` file size cap.
- Path traversal and symlink/NTFS junction escape checks across workspace persistence, notes, roles, broker Blackboard, File Tree, and Floor Landing, plus strict Git ref validation and separate `argv` execution for `git`/`gh` and provider CLIs.
- Idempotent, non-destructive hook/plugin auto-configuration that skips undetected/unconfigured providers to avoid polluting `HOME`.
- Strict WebView CSP permitting only local Tauri IPC protocols and required `xterm.js` inline styles.
