#!/usr/bin/env bash
# Gera o site e publica na branch gh-pages (GitHub Pages).
# Requer SITE_SECRET no ambiente. NOTION_TOKEN é opcional (sem ele, usa o retrato em data/).
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/build.mjs
# Endereços (pedido da Marina, 30/11/2026): a PRODUÇÃO fica na raiz, sem nada no caminho; o homolog (banco de teste) fica
# em /homolog, com a faixa "HOMOLOG" na tela, para ninguém confundir. /prd só redireciona para a raiz (links antigos).
if [ -f src/config.prd.js ]; then
  mkdir -p dist/homolog && (cd dist && find . -maxdepth 1 -mindepth 1 ! -name homolog -exec cp -r {} homolog/ \;)
  cp src/config.prd.js dist/config.js
  mkdir -p dist/prd
  for pag in index.html seja-parceira.html seja-artista.html; do
    alvo=$([ "$pag" = index.html ] && echo "" || echo "$pag")
    printf '<!doctype html><meta charset="utf-8"><title>Rede Tranquilo</title><meta name="robots" content="noindex"><script>location.replace("../%s"+location.search+location.hash)</script><a href="../%s">Abrir a Rede Tranquilo</a>\n' "$alvo" "$alvo" > "dist/prd/$pag"
  done
fi
# Domínio próprio: com SITE_DOMINIO (variável do repositório, ex. rede.tranquilomusica.com.br), o GitHub Pages serve
# o portal nesse endereço (DNS: CNAME rede → tranquilomusica.github.io). Sem esta linha, cada publicação desliga o domínio.
if [ -n "${SITE_DOMINIO:-}" ]; then echo "$SITE_DOMINIO" > dist/CNAME; fi
REMOTO=$(git remote get-url origin)
TMP=$(mktemp -d)
cp -r dist/. "$TMP"
cd "$TMP"
git init -q -b gh-pages
git add -A
git -c user.name="Rede Tranquilo (robô)" -c user.email="robo@tranquilo.invalid" commit -q -m "Atualização do site $(date -u +%Y-%m-%dT%H:%MZ)"
for espera in 0 2 4 8 16; do
  sleep "$espera"
  if git push -q -f "$REMOTO" gh-pages; then echo "Publicado em gh-pages."; exit 0; fi
done
echo "Falha ao publicar." >&2; exit 1
