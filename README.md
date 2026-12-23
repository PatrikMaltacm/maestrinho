# maestrinho

**English** | [Português (BR)](README.pt-BR.md)

[![CI](https://github.com/PatrikMaltacm/maestrinho/actions/workflows/ci.yml/badge.svg)](https://github.com/PatrikMaltacm/maestrinho/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Rust](https://img.shields.io/badge/Rust-2021-orange?logo=rust&logoColor=white)](https://www.rust-lang.org/)

An open-source spatial desktop orchestrator for AI coding agents and local terminals. Built with **Tauri v2**, **React 19**, **TypeScript**, and **Rust**, with a Windows-first ConPTY workflow.

Arrange multiple CLI agents side by side on a 2D canvas, connect them with visual cables to define who can talk to whom, isolate work across Git worktree Floors, and coordinate them through a local A2A message broker (`maestrinho-cli` + stdio MCP server).

---

## Features

- **2D Spatial Canvas** — Smooth pan/zoom, interactive minimap, viewport culling, **Lift** focus mode, and lateral **Dock** without killing running terminal sessions.
- **Multi-Provider Terminals** — Launch **Antigravity CLI (`agy`)**, **Claude Code**, **Codex**, **Gemini CLI**, **OpenCode**, or a local **Shell** via `portable-pty` (Windows ConPTY) and `xterm.js` v6 with truecolor support and unscaled cell sizing.
- **Visual Cable ACL & A2A Message Broker** — Wire cards together to authorize communication over a local Named Pipe/IPC broker with optional manual approval gates, hop limits, rate limits, and pause controls.
- **`maestrinho-cli`, MCP Server & Auto-Installed Skill** — Agents communicate by human-readable card name using `maestrinho-cli` (automatically added to `PATH`) or the `maestrinho-mcp` stdio server ([setup guide](docs/mcp-setup.md)). On startup, the app automatically syncs the `maestrinho` `SKILL.md` into standard agent skill folders (`~/.gemini/config/skills/`, `~/.claude/skills/`, `~/.agents/skills/`).
- **Multi-Project Sidebar & Git Worktree Floors** — Switch between saved projects from the left sidebar and manage isolated Git worktree **Floors** from the collapsible right drawer.
- **Bidirectional Markdown Notes & Portable Roles** — Edit local Markdown notes synced with filesystem watchers and define reusable agent roles in `.maestrinho/roles/` alongside `AGENTS.md` / `CLAUDE.md` discovery.
- **All-in-One Windows Installers** — Tauri v2 bundles `maestrinho.exe`, `maestrinho-cli.exe`, and `maestrinho-mcp.exe` together in both NSIS (`.exe`) and MSI installers.

## Architecture

| Path | Description |
| --- | --- |
| `src/` | React 19 + TypeScript + Tailwind v4 + Zustand UI, spatial canvas, `xterm.js` session manager, notes editor, and roles modal |
| `src-tauri/src/` | Rust backend: PTY manager (`portable-pty`), A2A message broker & wakeup dispatcher, Git worktree Floors, provider registry, filesystem note watcher, portable roles, and automatic skill installer |
| `src-tauri/src/bin/` | Companion CLI binaries bundled with the app: `maestrinho-cli` and `maestrinho-mcp` |
| `docs/mcp-setup.md` | Local stdio MCP configuration guide for `agy`, Claude Code, and Codex |
| `.maestrinho/` | Per-project workspace state, notes, and role definitions (gitignored in this repository) |

## Prerequisites

- **Node.js** 20+ (22 recommended) and `npm`
- **Rust** stable toolchain (`rustup` / `cargo`)
- **Tauri v2 system prerequisites** — see the [official Tauri prerequisites guide](https://tauri.app/start/prerequisites/)
  - On **Windows**: Microsoft C++ Build Tools (MSVC) and WebView2 Runtime (preinstalled on Windows 11).

## Quick Start

```bash
git clone https://github.com/PatrikMaltacm/maestrinho.git
cd maestrinho
npm install

# Run in development mode (launches the Tauri desktop app)
npx tauri dev

# Build production desktop installers (NSIS + MSI on Windows)
npx tauri build
```

> **Note (Windows):** If you build behind a corporate proxy that blocks CRL/OCSP certificate checks, set `$env:CARGO_HTTP_CHECK_REVOKE="false"` in PowerShell before running `cargo` or `npx tauri build`.

## Verification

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

## Roadmap

Open features and planned milestones are tracked in [GitHub Issues](https://github.com/PatrikMaltacm/maestrinho/issues):

- File Tree panel synchronized with filesystem watching
- Canvas Bands for grouping agents visually and logically
- Floor Landing (visual diff, assisted merge, and 1-click PR creation)
- Persistent per-agent conversation resume & terminal scrollback restoration
- Maestro Mode, embedded browser portals, and remote backends (WSL/SSH/Docker)

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.

## Security

Please report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md) — do not open public issues for security disclosures.

## License

Licensed under the [MIT License](LICENSE).
