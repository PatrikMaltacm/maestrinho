# maestrinho

## Desenvolvimento

```bash
npm install
npm run dev          # Frontend Vite (http://localhost:1420)
npm run tauri dev    # App desktop Tauri v2
```

## Verificações

```bash
npm run lint
npm run typecheck
npm run test
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```
