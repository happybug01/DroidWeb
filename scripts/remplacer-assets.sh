#!/bin/bash
# Remplace tous les assets d'une release EXISTANTE par les binaires courants de dist/.
# Usage : ./scripts/remplacer-assets.sh v1.1.0
set -euo pipefail
VERSION="${1:-v1.0.0}"
V="${VERSION#v}"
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

ASSETS=(
  "dist/DroidWeb-$V-arm64.dmg|DroidWeb-$V-mac-arm64.dmg"
  "dist/DroidWeb-$V-arm64-mac.zip|DroidWeb-$V-mac-arm64.zip"
  "dist/DroidWeb-$V.dmg|DroidWeb-$V-mac-x64.dmg"
  "dist/DroidWeb-$V-mac.zip|DroidWeb-$V-mac-x64.zip"
  "dist/DroidWeb $V.exe|DroidWeb-$V-win-x64.exe"
  "dist/DroidWeb-$V-win.zip|DroidWeb-$V-win-x64.zip"
  "dist/DroidWeb-$V-arm64-win.zip|DroidWeb-$V-win-arm64.zip"
  "dist/DroidWeb-$V.AppImage|DroidWeb-$V-linux-x64.AppImage"
  "dist/DroidWeb-$V-arm64.AppImage|DroidWeb-$V-linux-arm64.AppImage"
  "assets/client/DroidWeb-Client.apk|DroidWeb-Client.apk"
  "?ios-client/DroidWeb-Client.ipa|DroidWeb-Client.ipa"
)

ASSETS_JSON=$(curl -sf --retry 5 --retry-all-errors --retry-delay 5 -H "$AUTH" "$API/releases/$ID/assets?per_page=100")

for pair in "${ASSETS[@]}"; do
  f="${pair%%|*}"; name="${pair##*|}"
  case "$f" in "?"*) [ -f "${f#?}" ] || continue; f="${f#?}";; *) [ -f "$f" ] || { echo "❌ Manquant : $f" >&2; exit 1; };; esac
  enc=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$name")
  lsize=$(stat -f %z "$f" 2>/dev/null || stat -c %s "$f")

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

  echo "⬆ ${name} ($(du -h "$f" | cut -f1)) ..."
  RESP=$(curl -sS --retry 3 --retry-all-errors --retry-delay 10 --connect-timeout 30 -w '\n%{http_code}' -X POST \
    -H "$AUTH" -H "Content-Type: application/octet-stream" --data-binary @"$f" \
    "$UP/releases/$ID/assets?name=$enc")
  CODE=$(echo "$RESP" | tail -1)
  if [ "$CODE" != "201" ]; then
    echo "  ✘ upload « ${name} » a échoué (HTTP $CODE) : $(echo "$RESP" | head -1 | head -c 200)" >&2
    exit 1
  fi
  echo "  ✔ ${name} (HTTP 201)"
done

echo ""
echo "✅ Assets remplacés : https://github.com/$REPO/releases/tag/$VERSION"
