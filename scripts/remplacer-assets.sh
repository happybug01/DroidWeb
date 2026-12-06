#!/bin/bash
# Remplace tous les assets d'une release EXISTANTE par les binaires courants de dist/.
# Usage : ./scripts/remplacer-assets.sh v1.1.0
set -euo pipefail
VERSION="${1:-v1.4.1}"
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
)

# Valider toutes les sources locales avant toute suppression ou upload distant.
for pair in "${ASSETS[@]}"; do
  f="${pair%%|*}"
  case "$f" in "?"*) f="${f#?}";; esac
  [ -f "$f" ] && [ -r "$f" ] && [ -s "$f" ] || { echo "❌ Source locale manquante, illisible ou vide : $f" >&2; exit 1; }
done

BACKUP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/droidweb-asset-backups.XXXXXX")
trap 'rm -rf "$BACKUP_DIR"' EXIT
ASSETS_JSON=$(curl -sf --retry 5 --retry-all-errors --retry-delay 5 -H "$AUTH" "$API/releases/$ID/assets?per_page=100")

upload_asset() {
  local f="$1" name="$2" enc resp code
  enc=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$name")
  resp=$(curl -sS --retry 3 --retry-all-errors --retry-delay 10 --connect-timeout 30 -w '\n%{http_code}' -X POST \
    -H "$AUTH" -H "Content-Type: application/octet-stream" --data-binary @"$f" \
    "$UP/releases/$ID/assets?name=$enc" || true)
  code=$(echo "$resp" | tail -1)
  if [ "$code" != "201" ]; then
    echo "  ✘ upload « ${name} » a échoué (HTTP $code) : $(echo "$resp" | head -1 | head -c 200)" >&2
    return 1
  fi
  return 0
}

for pair in "${ASSETS[@]}"; do
  f="${pair%%|*}"; name="${pair##*|}"
  case "$f" in "?"*) f="${f#?}";; esac
  enc=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$name")
  lsize=$(stat -f %z "$f" 2>/dev/null || stat -c %s "$f")

OLD=$(echo "$ASSETS_JSON" | python3 -c '
import json,sys
name=sys.argv[1]; lsize=int(sys.argv[2])
for a in json.load(sys.stdin):
    if a["name"] == name:
        print("SKIP" if a["size"] == lsize else a["id"]); break
else: print("")
' "$name" "$lsize")
  if [ "$OLD" = "SKIP" ]; then echo "  = ${name} déjà à jour"; continue; fi

  BACKUP=""
  if [ -n "$OLD" ]; then
    BACKUP="$BACKUP_DIR/$name"
    curl -sfL --retry 5 --retry-all-errors --retry-delay 5 -H "$AUTH" -H "Accept: application/octet-stream" \
      -o "$BACKUP" "$API/releases/assets/$OLD" || { echo "❌ Impossible de sauvegarder l'ancien asset $name; aucun remplacement effectué." >&2; exit 1; }
    [ -s "$BACKUP" ] || { echo "❌ Sauvegarde vide pour $name; aucun remplacement effectué." >&2; exit 1; }
    curl -sf --retry 5 --retry-all-errors --retry-delay 5 -X DELETE -H "$AUTH" "$API/releases/assets/$OLD" >/dev/null || { echo "❌ Suppression de l'ancien asset $name refusée." >&2; exit 1; }
    echo "  🗑 ancien « ${name} » supprimé (id $OLD)"
  fi

  echo "⬆ ${name} ($(du -h "$f" | cut -f1)) ..."
  if ! upload_asset "$f" "$name"; then
    if [ -n "$BACKUP" ] && [ -s "$BACKUP" ]; then
      echo "  ↩ tentative de restauration de l'ancien asset $name ..." >&2
      if ! upload_asset "$BACKUP" "$name"; then
        echo "  ❌ ROLLBACK ÉCHOUÉ : l'ancien asset $name n'a pas pu être restauré." >&2
      fi
    fi
    exit 1
  fi
  echo "  ✔ ${name} (HTTP 201)"
done

echo ""
echo "✅ Assets remplacés : https://github.com/$REPO/releases/tag/$VERSION"
