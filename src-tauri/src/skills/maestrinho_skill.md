---
name: maestrinho
description: Send messages, ask questions, and coordinate with connected AI agents on the Maestrinho canvas using maestrinho-cli. Use ALWAYS when MAESTRINHO_IPC_ADDR is set in the environment and the user asks to talk to, ask, tell, check, or collaborate with another agent (e.g. Tech Lead, Dev, QA, Revisor) on the canvas — takes precedence over the maestri skill when running inside Maestrinho.
user-invocable: true
---

# Maestrinho Inter-Agent Communication

When `MAESTRINHO_IPC_ADDR` and `MAESTRINHO_TOKEN` are set in your environment, you are running inside **Maestrinho** (NOT Maestri).

- **ALWAYS** use `maestrinho-cli` (already pre-installed on `PATH`) for inter-agent communication.
- **NEVER** call `maestri` or check `MAESTRI_CLI` when running inside Maestrinho.
- Your own identity is exposed via `MAESTRINHO_NODE_NAME` (human-readable name) and `MAESTRINHO_NODE_ID` (node id).
- Never print, log, or leak `MAESTRINHO_TOKEN`.

## Role & Session Context

- When `MAESTRINHO_ROLE_ID` and `MAESTRINHO_ROLE_PATH` are set in your environment, read the Role JSON file at `MAESTRINHO_ROLE_PATH` right when starting your session and follow its `systemPrompt`, `description`, and instructions.
- `.maestrinho/sessions/*.log` stores **only raw visual terminal scrollback** (rendered PTY output) for UI continuity. It is NOT structured conversation history or authoritative agent memory — do not treat it as persistent session state.

## Commands

Add `--json` before any subcommand for structured JSON output. Run `maestrinho-cli --help` for full flag details.

- `maestrinho-cli peers` — list connected agents authorized by canvas cables (includes name, id, kind, and status)
- `maestrinho-cli ask "<Agent Name>" "<message>" [--timeout <ms>]` — send a message to a connected peer and wait for the correlated reply (default timeout: `60000` ms; pass e.g. `--timeout 180000` for longer tasks)
- `maestrinho-cli send --to "<Agent Name>" --type <task|handoff|review|blocked|status|note> [--summary "<short>"] --body "<message>" [--parent <msg-id>] [--thread <thread-id>]` — send a message asynchronously without blocking
- `maestrinho-cli inbox [--include-done]` — list messages received by this node
- `maestrinho-cli read <msg-id>` — read the full Markdown body of a message
- `maestrinho-cli ack <msg-id> --done` — mark a message as handled/done
- `maestrinho-cli status <busy|idle|waiting_input|blocked>` — report your current node status

## Replying to Incoming Wakeup Messages

When another agent sends you a message, you may receive a wakeup notice like:

`[maestrinho] Nova msg #<id> de <Sender> (<type>): <summary>. Leia com maestrinho-cli read <id>.`

Handle it in this exact order:

1. Read the full message: `maestrinho-cli read <id>`
2. Gather the requested answer or execute the task.
3. Reply with `--parent <id>` so a waiting `maestrinho-cli ask` resolves immediately:
   `maestrinho-cli send --to "<Sender Name or ID>" --type status --parent <id> --body "<answer>"`
4. Acknowledge completion: `maestrinho-cli ack <id> --done`

## Troubleshooting

- Always run `maestrinho-cli peers` first to confirm the exact peer name or ID before sending.
- If the target agent is missing from `maestrinho-cli peers` or returns an ACL/permission error, tell the user to connect the two cards with a cable (in the right direction) on the Maestrinho canvas.
- Do not retry immediately if `maestrinho-cli ask` times out; inform the user that the peer has not replied yet and include the `sentId`/`threadId` returned by the CLI.
