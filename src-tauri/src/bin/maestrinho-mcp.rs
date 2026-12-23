use std::io::{self, BufReader, BufWriter};

use maestrinho_lib::broker::mcp::{IpcBrokerClient, McpServer};

fn main() {
    let client = match IpcBrokerClient::from_env() {
        Ok(client) => client,
        Err(msg) => {
            eprintln!("{msg}");
            std::process::exit(2);
        }
    };

    let server = McpServer::new(client);
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = BufWriter::new(stdout.lock());

    if let Err(err) = server.serve_stdio(&mut reader, &mut writer) {
        eprintln!("erro MCP stdio: {err}");
        std::process::exit(1);
    }
}
