# maestrinho

[English](README.md) | **Português (BR)**

[![CI](https://github.com/PatrikMaltacm/maestrinho/actions/workflows/ci.yml/badge.svg)](https://github.com/PatrikMaltacm/maestrinho/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/PatrikMaltacm/maestrinho?display_name=tag)](https://github.com/PatrikMaltacm/maestrinho/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Rust](https://img.shields.io/badge/Rust-2021-orange?logo=rust&logoColor=white)](https://www.rust-lang.org/)

Orquestrador desktop espacial e open source para agentes de código com IA e terminais locais. Construído com **Tauri v2**, **React 19**, **TypeScript** e **Rust**, com foco inicial em Windows (ConPTY).

Organize múltiplos agentes CLI lado a lado em um canvas 2D, conecte cards com cabos visuais para controlar quem pode conversar com quem, isole tarefas em **Floors** (Git worktrees) e coordene tudo por um Message Broker A2A local (`maestrinho-cli` + servidor MCP stdio).

---

## Funcionalidades

- **Canvas Espacial 2D & Bands** — Pan/zoom suave, minimapa interativo, culling de viewport, modo foco (**Lift**), **Dock** lateral e **Bands** para agrupamento visual e lógico (captura automática ao criar, mover em bloco, ajustar aos nós, colapsar/expandir com resumo de membros, focar grupo na câmera, 6 cores predefinidas, renomeação inline e exclusão segura que preserva os nós) sem encerrar sessões de terminal em execução.
- **Terminais Multi-Provider** — Inicie **Antigravity CLI (`agy`)**, **Claude Code**, **Codex**, **Gemini CLI**, **OpenCode** ou um **Shell** local via `portable-pty` (ConPTY no Windows) e `xterm.js` v6 com suporte a truecolor e cálculo de células imune ao zoom.
- **Sessões Persistentes, Scrollback e Hooks Auto-Configurados** — Persiste o scrollback de cada terminal em `.maestrinho/sessions/` (limite de 256 KiB com redação automática de `MAESTRINHO_TOKEN`) e retoma conversas dos agentes entre reinicializações via `providerSessionId`. A vinculação determinística acontece via `maestrinho-cli bind-session` / `hook-session` e o Broker local, e a inicialização configura de forma idempotente hooks/plugins de captura de sessão para os providers detectados (`agy`, Claude Code, Gemini CLI, Codex, OpenCode).
- **ACL Visual por Cabos & Message Broker A2A** — Conecte cards para autorizar comunicação via IPC/Named Pipe local, com gate de aprovação manual opcional, limite de hops, rate limit e pausa.
- **`maestrinho-cli`, Servidor MCP e Skill Automática** — Os agentes se comunicam pelo nome legível do card via `maestrinho-cli` (adicionado automaticamente ao `PATH`) ou pelo servidor stdio `maestrinho-mcp` ([guia de configuração](docs/mcp-setup.md)). Ao abrir, o app instala/atualiza automaticamente a skill `maestrinho` em `~/.gemini/config/skills/`, `~/.claude/skills/` e `~/.agents/skills/`.
- **Sidebar de Projetos, Floors (Git Worktrees) & Floor Landing** — Alterne entre projetos salvos no menu lateral esquerdo, gerencie **Floors** isolados no drawer direito e integre mudanças com **Floor Landing** (diff visual arquivo a arquivo, merge assistido com `--no-ff`, `squash` ou `rebase`, abertura de PR no GitHub em 1 clique via `gh` e limpeza segura de worktree/scrollback).
- **File Tree Sincronizada** — Explorador de arquivos do Floor em tempo real apoiado em file watcher Rust (`notify`), com filtro de diretórios, alternância de arquivos ocultos, pré-visualização inline, cópia de caminho e contenção contra symlinks/NTFS junctions.
- **Notas Markdown Bidirecionais e Roles Portáteis** — Edite notas locais sincronizadas por file watcher e defina roles reutilizáveis em `.maestrinho/roles/`, além de leitura de `AGENTS.md` / `CLAUDE.md`.
- **Instaladores Windows Tudo-em-Um & Atualização no App** — O Tauri v2 empacota `maestrinho.exe`, `maestrinho-cli.exe` e `maestrinho-mcp.exe` juntos nos instaladores NSIS (`.exe`) e MSI, com verificação e instalação de atualizações assinadas (Ed25519) direto pelo app via GitHub Releases (`latest.json`).

## Arquitetura

| Caminho | Descrição |
| --- | --- |
| `src/` | Interface React 19 + TypeScript + Tailwind v4 + Zustand, canvas espacial & Bands, gerenciador de sessões e scrollback `xterm.js`, drawer File Tree sincronizada, modal de Floor Landing, notas e modal de roles |
| `src-tauri/src/` | Backend Rust: gerenciador PTY (`portable-pty`), broker A2A e wakeup dispatcher, Floors Git worktree & Landing, File Tree sincronizada (`notify`), persistência de sessões/scrollback, registro de providers, auto-configuração de hooks/plugins, watcher de notas, roles portáteis e instalador automático da skill |
| `src-tauri/src/bin/` | Binários auxiliares empacotados com o app: `maestrinho-cli` e `maestrinho-mcp` |
| `docs/mcp-setup.md` | Guia de configuração do MCP stdio local para `agy`, Claude Code e Codex |
| `.maestrinho/` | Estado local de workspace (incluindo Bands), scrollbacks de terminais (`sessions/`), notas e roles de cada projeto do usuário (ignorado neste repositório) |

## Download

Baixe o instalador Windows x64 mais recente pela **[página de download](https://patrikmaltacm.github.io/maestrinho/)** ou diretamente em [GitHub Releases](https://github.com/PatrikMaltacm/maestrinho/releases/latest):

- **NSIS (`*-setup.exe`)** — Instalador recomendado tudo-em-um com `maestrinho.exe`, `maestrinho-cli.exe` e `maestrinho-mcp.exe`.
- **MSI (`*.msi`)** — Pacote alternativo Windows Installer.
- **Integridade** — Confira os downloads usando `SHA256SUMS.txt` e as *Build Provenance Attestations* anexadas em cada release.

> **Nota (Windows SmartScreen):** Como os instaladores open source ainda não possuem assinatura digital (*code signing*), o SmartScreen pode exibir o aviso de *Editor desconhecido* na primeira execução (**Mais informações** → **Executar assim mesmo**).

## Pré-requisitos

- **Node.js** 20+ (22 recomendado) e `npm`
- **Rust** stable (`rustup` / `cargo`)
- **Pré-requisitos do Tauri v2** — veja o [guia oficial do Tauri](https://tauri.app/start/prerequisites/)
  - No **Windows**: Microsoft C++ Build Tools (MSVC) e WebView2 Runtime (já incluído no Windows 11).

## Como rodar

```bash
git clone https://github.com/PatrikMaltacm/maestrinho.git
cd maestrinho
npm install

# Rodar em modo desenvolvimento (abre o app desktop Tauri)
npx tauri dev

# Gerar instaladores de produção (NSIS + MSI no Windows)
npx tauri build
```

> **Nota (Windows):** em redes corporativas que bloqueiam verificação CRL/OCSP, defina `$env:CARGO_HTTP_CHECK_REVOKE="false"` no PowerShell antes de rodar `cargo` ou `npx tauri build`.

## Verificações

```bash
# Frontend
npm run lint
npm run typecheck
npm test
npm run build

# Backend Rust e binários auxiliares
cargo check --bins --lib --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

## Roadmap

As próximas funcionalidades e marcos planejados estão registrados nas [GitHub Issues](https://github.com/PatrikMaltacm/maestrinho/issues):

- **Maestro Mode** — Orquestração de alto nível e fluxos multi-agente automatizados
- **Portais Web embutidos** — Child webviews dentro do canvas espacial
- **Backends Remotos** — Alvos de execução em WSL, SSH e Docker
- **Controle Remoto** e empacotamento multiplataforma (macOS / Linux)

## Changelog

Veja [CHANGELOG.md](CHANGELOG.md) para o resumo das mudanças em cada versão.

## Como contribuir

Contribuições são bem-vindas! Leia [CONTRIBUTING.md](CONTRIBUTING.md) e nosso [Código de Conduta](CODE_OF_CONDUCT.md) antes de abrir um pull request.

## Segurança

Reporte vulnerabilidades de segurança de forma privada seguindo [SECURITY.md](SECURITY.md) — não abra issues públicas para relatos de segurança.

## Licença

Distribuído sob a [Licença MIT](LICENSE).
