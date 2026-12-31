# maestrinho — Download Page (`web/`)

Página estática (HTML + CSS + JS, sem build step) que apresenta o **maestrinho** e baixa o instalador Windows mais recente direto das GitHub Releases (`https://api.github.com/repos/PatrikMaltacm/maestrinho/releases/latest`), com cache de 5 minutos em `sessionStorage`, fallback para `/releases/latest` e alternância **PT-BR / EN**.

## Preview local

```powershell
npx serve web
# ou
python -m http.server -d web 8080
```

## Deploy

Publicada automaticamente no GitHub Pages via `.github/workflows/pages.yml` sempre que há alterações em `web/`.
