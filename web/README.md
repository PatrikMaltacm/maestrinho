# maestrinho — Download Page (`web/`)

Página estática (zero-build, HTML + CSS + ES modules) que consulta diretamente a API pública das GitHub Releases (`https://api.github.com/repos/PatrikMaltacm/maestrinho/releases/latest`) para exibir a versão mais recente, os instaladores Windows (`NSIS` e `MSI`), `SHA256SUMS.txt`, notas da release e comando PowerShell de verificação.

## Preview local

```powershell
# Opção 1: Node (npx serve)
npx serve web

# Opção 2: Python
python -m http.server -d web 8080
```

Depois abra `http://localhost:8080` (ou a URL exibida pelo `serve`).

## Características

- **Zero dependências externas e sem build step:** apenas `index.html`, `styles.css`, `app.js` e `favicon.svg`.
- **Sempre atualizada:** busca automaticamente os assets `*-setup.exe`, `*.msi` e `SHA256SUMS.txt` da release mais recente, com cache de 5 minutos em `sessionStorage` para respeitar o rate limit público da API do GitHub.
- **Fallback seguro:** se a API do GitHub estiver indisponível ou em rate limit, os botões continuam apontando para `https://github.com/PatrikMaltacm/maestrinho/releases/latest`.
- **Segurança:** valida todas as URLs retornadas contra `https://github.com/PatrikMaltacm/maestrinho/` e renderiza notas e metadados exclusivamente via `textContent` / DOM nodes (sem `innerHTML`).
- **Bilíngue (PT-BR / EN):** detecta o idioma do navegador e permite alternar manualmente no topo.

## Deploy

Como a pasta `web/` é totalmente estática, pode ser publicada sem etapa de build em:

- **GitHub Pages** (via workflow `actions/upload-pages-artifact` apontando para `web`)
- **Cloudflare Pages** (Build output directory: `web`)
- **Netlify / Vercel** (Publish / Output directory: `web`)
