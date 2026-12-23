# Configuração do Servidor MCP Local (`maestrinho-mcp`)

O `maestrinho-mcp` expõe o Message Broker A2A via **stdio JSON-RPC 2.0**, permitindo que agentes compatíveis com MCP (`agy`, Claude Code, Codex) utilizem tools nativas em vez de comandos manuais de shell.

## Build

```powershell
cargo build --manifest-path src-tauri/Cargo.toml --bin maestrinho-mcp
```

O binário gerado fica em `src-tauri/target/debug/maestrinho-mcp.exe` (ou `target/release/maestrinho-mcp.exe` em build release).

## Segurança (sem tokens estáticos)

**Nunca** grave `MAESTRINHO_TOKEN` em arquivos de configuração (`mcp_config.json`, `config.toml`, etc.).  
Quando um terminal é aberto dentro do Maestrinho, as variáveis abaixo são injetadas automaticamente no ambiente do PTY e revogadas no encerramento da sessão:

- `MAESTRINHO_NODE_ID`
- `MAESTRINHO_NODE_NAME`
- `MAESTRINHO_IPC_ADDR`
- `MAESTRINHO_TOKEN`

O processo `maestrinho-mcp` herda essas variáveis do processo pai (o agente no PTY) e nunca grava ou registra o token em logs/saídas.

## Antigravity CLI (`agy`)

Via CLI (`build_agy_mcp_add_args` gera argumentos separados para suportar caminhos com espaços/acentos no Windows):

```powershell
agy mcp add maestrinho "C:\caminho\para\maestrinho-mcp.exe"
```

Ou diretamente em `~/.gemini/config/mcp_config.json` (gerado por `build_mcp_config_snippet`):

```json
{
  "mcpServers": {
    "maestrinho": {
      "command": "C:\\caminho\\para\\maestrinho-mcp.exe",
      "args": []
    }
  }
}
```

## Claude Code

```powershell
claude mcp add maestrinho "C:\caminho\para\maestrinho-mcp.exe"
```

## Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.maestrinho]
command = 'C:\caminho\para\maestrinho-mcp.exe'
args = []
```

## Tools expostas

| Tool | Parâmetros | Descrição |
| --- | --- | --- |
| `list_peers` | `{}` | Lista os peers autorizados pela ACL de cabos do Floor ativo, incluindo `title`, `kind`, `status`, `nodeId`, `cableId`, `bidirectional` e `manualGate`. |
| `send_message` | `to`, `type`, `summary?`, `body?`, `threadId?`, `parentMessageId?` | Envia mensagem ao Broker aceitando nome legível (`title`) ou `nodeId` de um peer autorizado (corpo no Blackboard MD, máx. `512 KiB`). |
| `ask_peer` | `to`, `body`, `summary?`, `type?`, `timeoutMs?`, `pollMs?` | Envia mensagem a um peer autorizado (nome legível ou `nodeId`), aguarda resposta correlacionada (`parentMessageId` ou mesma `threadId`), lê o conteúdo Markdown e envia `ack done`. |
| `read_inbox` | `includeDone?` | Lista mensagens destinadas ao nó atual. |
| `read_message` | `id` | Lê envelope e conteúdo Markdown do Blackboard. |
| `ack_message` | `id`, `done?` | Confirma recebimento (`acked`) ou conclusão (`done`). |
| `update_status` | `status` (`busy \| idle \| waiting_input \| blocked`) | Atualiza o status explícito do nó no Broker. |
| `handoff_task` | `to`, `summary`, `body`, `threadId?`, `parentMessageId?` | Atalho estruturado para `send_message` com `type = "handoff"` (aceita nome legível ou `nodeId`). |
