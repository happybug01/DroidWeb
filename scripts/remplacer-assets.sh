#!/bin/bash
# Remplace tous les assets d'une release existante par les binaires courants de dist/.
# Usage : ./scripts/remplacer-assets.sh v1.0.0
set -euo pipefail
VERSION="${1:-v1.0.0}"
cd "$(dirname "$0")/.."
REPO="happybug01/DroidWeb"
API="https://api.github.com/repos/$REPO"
UP="https://uploads.github.com/repos/$REPO"

TOKEN="${GH_TOKEN:-}"
[ -z "$TOKEN" ] && [ -f "$HOME/.droidweb_gh_token" ] && TOKEN="$(cat "$HOME/.droidweb_gh_token")"
[ -z "$TOKEN" ] && { echo "❌ Token manquant" >&2; exit 1; }
AUTH="Authorization: Bearer $TOKEN"

REL=$(curl -sf --retry 5 --retry-all-errors --retry-delay 5 -H "$AUTH" "$API/releases/tags/$VERSION")
ID=$(echo "$REL" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")
echo "Release $VERSION id=$ID"

FILES=(
  "dist/DroidWeb-1.0.0-arm64.dmg"
  "dist/DroidWeb-1.0.0-arm64-mac.zip"
  "dist/DroidWeb-1.0.0.dmg"
  "dist/DroidWeb-1.0.0-mac.zip"
  "dist/DroidWeb 1.0.0.exe"
  "dist/DroidWeb-1.0.0-win.zip"
  "dist/DroidWeb-1.0.0-arm64-win.zip"
  "dist/DroidWeb-1.0.0.AppImage"
  "dist/DroidWeb-1.0.0-arm64.AppImage"
  "assets/client/DroidWeb-Client.apk"
)

ASSETS_JSON=$(curl -sf --retry 5 --retry-all-errors --retry-delay 5 -H "$AUTH" "$API/releases/$ID/assets?per_page=100")

for f in "${FILES[@]}"; do
  [ -f "$f" ] || { echo "❌ Manquant : $f" >&2; exit 1; }
  name="$(basename "$f")"
  enc=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$name")
  lsize=$(stat -f %z "$f" 2>/dev/null || stat -c %s "$f")

  # 1. chercher l'ancien asset par nom (insensible à la ponctuation/espaces) ; ignorer si taille identique
  OLD=$(echo "$ASSETS_JSON" | python3 -c "
import json,sys,re
name=re.sub(r'[^a-z0-9]','',sys.argv[1].lower()); lsize=int(sys.argv[2])
for a in json.load(sys.stdin):
    if re.sub(r'[^a-z0-9]','',a['name'].lower())==name:
        print('SKIP' if a['size']==lsize else a['id']); break
else: print('')
" "$name" "$lsize")
  if [ "$OLD" = "SKIP" ]; then echo "  = ${name} déjà à jour"; continue; fi
  if [ -n "$OLD" ]; then
    curl -sf --retry 5 --retry-all-errors --retry-delay 5 -X DELETE -H "$AUTH" "$API/releases/assets/$OLD" >/dev/null
    echo "  🗑 ancien « ${name} » supprimé (id $OLD)"
  fi

  # 2. uploader le nouveau, avec vérification stricte
  echo "⬆ ${name} ($(du -h "$f" | cut -f1)) ..."
  RESP=$(curl -sS --retry 3 --retry-all-errors --retry-delay 10 --connect-timeout 30 -w '\n%{http_code}' -X POST -H "$AUTH" -H "Content-Type: application/octet-stream" \
    --data-binary @"$f" "$UP/releases/$ID/assets?name=$enc")
  CODE=$(echo "$RESP" | tail -1)
  if [ "$CODE" != "201" ]; then
    echo "  ✘ upload « ${name} » a échoué (HTTP $CODE) : $(echo "$RESP" | head -1 | head -c 200)" >&2
    exit 1
  fi
  echo "  ✔ ${name} (HTTP 201)"
done

echo ""
echo "✅ Assets remplacés : https://github.com/$REPO/releases/tag/$VERSION"
