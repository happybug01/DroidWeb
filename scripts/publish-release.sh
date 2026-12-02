#!/bin/bash
# Publie une NOUVELLE release GitHub de DroidWeb avec tous les binaires.
# Usage : ./scripts/publish-release.sh v1.1.0
# Prérequis : binaires construits (npm run dist:*) avec la version correspondante dans package.json
# Token : variable GH_TOKEN ou fichier ~/.droidweb_gh_token (chmod 600).
set -euo pipefail
VERSION="${1:-v1.4.1}"
V="${VERSION#v}"
cd "$(dirname "$0")/.."
REPO="happybug01/DroidWeb"
API="https://api.github.com/repos/$REPO"
UP="https://uploads.github.com/repos/$REPO"

TOKEN="${GH_TOKEN:-}"
[ -z "$TOKEN" ] && [ -f "$HOME/.droidweb_gh_token" ] && TOKEN="$(cat "$HOME/.droidweb_gh_token")"
[ -z "$TOKEN" ] && { echo "❌ Token manquant : définis GH_TOKEN ou crée ~/.droidweb_gh_token" >&2; exit 1; }
AUTH="Authorization: Bearer $TOKEN"

curl -sf --retry 3 -H "$AUTH" https://api.github.com/user >/dev/null || { echo "❌ Token invalide ou expiré" >&2; exit 1; }
echo "✔ Token valide"

# paires "fichier local|nom de l'asset publié"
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

for pair in "${ASSETS[@]}"; do
  f="${pair%%|*}"
  case "$f" in "?"*) [ -f "${f#?}" ] || continue; f="${f#?}";; *) [ -f "$f" ] || { echo "❌ Manquant : $f" >&2; exit 1; };; esac
done

BODY=$(VERSION="$VERSION" python3 - <<'PYEOF'
import json, os
v = os.environ["VERSION"]
body = f"""## 🤖 DroidWeb {v}

Le vrai Android sur votre ordinateur, piloté depuis téléphone, tablette ou navigateur.

| Plateforme | Fichier |
|---|---|
| macOS Apple Silicon (M1–M4) | `DroidWeb-{v}-mac-arm64.dmg` |
| macOS Intel | `DroidWeb-{v}-mac-x64.dmg` |
| Windows x64 | `DroidWeb-{v}-win-x64.exe` (portable) ou `DroidWeb-{v}-win-x64.zip` |
| Windows ARM64 | `DroidWeb-{v}-win-arm64.zip` |
| Linux x64 | `DroidWeb-{v}-linux-x64.AppImage` (`chmod +x` puis lancer) |
| Linux ARM64 | `DroidWeb-{v}-linux-arm64.AppImage` |
| **Android (app client)** | **`DroidWeb-Client.apk`** |

**Mise à jour intégrée** : les versions ≥ 1.1.0 se mettent à jour toutes seules depuis cette release (bouton 🔄 dans l'app).

**Premier lancement** : onglet « Installer » (~4 Go téléchargés), puis « Émulateur » → Démarrer.
Android 9 → 16 supportés (images ARM64 vérifiées)."""
print(json.dumps({"tag_name": v, "name": f"DroidWeb {v}", "draft": False, "prerelease": False, "body": body}))
PYEOF
)

REL=$(curl -sS -w '\n__HTTP__%{http_code}' -X POST -H "$AUTH" -H "Accept: application/vnd.github+json" "$API/releases" -d "$BODY")
CODE="${REL##*$'\n'__HTTP__}"
BODY_JSON="${REL%$'\n'__HTTP__*}"
if [ "$CODE" != "201" ]; then
  if echo "$BODY_JSON" | grep -q "already_exists"; then
    echo "ℹ La release $VERSION existe déjà, je la réutilise."
    ID=$(curl -sf --retry 5 -H "$AUTH" "$API/releases/tags/$VERSION" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")
  else
    echo "❌ Création de la release a échoué (HTTP $CODE) : $(echo "$BODY_JSON" | head -c 200)" >&2
    exit 1
  fi
else
  ID=$(echo "$BODY_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")
fi
echo "✔ Release $VERSION créée (id=$ID)"

for pair in "${ASSETS[@]}"; do
  f="${pair%%|*}"; name="${pair##*|}"
  enc=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$name")
  echo "⬆ ${name} ($(du -h "$f" | cut -f1)) ..."
  RESP=$(curl -sS --retry 3 --retry-all-errors --retry-delay 10 --connect-timeout 30 -w '\n%{http_code}' -X POST \
    -H "$AUTH" -H "Content-Type: application/octet-stream" --data-binary @"$f" \
    "$UP/releases/$ID/assets?name=$enc")
  CODE=$(echo "$RESP" | tail -1)
  if [ "$CODE" != "201" ]; then
    echo "  ✘ ${name} a échoué (HTTP $CODE) : $(echo "$RESP" | head -1 | head -c 200)" >&2
    exit 1
  fi
  echo "  ✔ ${name}"
done

echo ""
# Alias SANS version → liens stables « latest/download/<nom> » qui suivent toujours la dernière release
ALIAS=(
  "dist/DroidWeb-$V-arm64.dmg|DroidWeb-mac-arm64.dmg"
  "dist/DroidWeb-$V-arm64-mac.zip|DroidWeb-mac-arm64.zip"
  "dist/DroidWeb-$V.dmg|DroidWeb-mac-x64.dmg"
  "dist/DroidWeb-$V-mac.zip|DroidWeb-mac-x64.zip"
  "dist/DroidWeb $V.exe|DroidWeb-win-x64.exe"
  "dist/DroidWeb-$V-win.zip|DroidWeb-win-x64.zip"
  "dist/DroidWeb-$V-arm64-win.zip|DroidWeb-win-arm64.zip"
  "dist/DroidWeb-$V.AppImage|DroidWeb-linux-x64.AppImage"
  "dist/DroidWeb-$V-arm64.AppImage|DroidWeb-linux-arm64.AppImage"
)
for pair in "${ALIAS[@]}"; do
  f="${pair%%|*}"; name="${pair#*|}"
  [ -f "$f" ] || continue
  # saute si un asset du même nom existe déjà
  EXIST=$(curl -s -H "$AUTH" "$API/releases/$ID/assets?per_page=100" | python3 -c "import json,sys; d=json.load(sys.stdin); print(1 if any(a['name']=='$name' for a in d) else 0)" 2>/dev/null || echo 0)
  [ "$EXIST" = "1" ] && { echo "  = $name déjà présent"; continue; }
  echo "⬆ $name (alias latest) ..."
  curl -sS -X POST -H "$AUTH" -H "Content-Type: application/octet-stream" --data-binary @"$f" "$UP/releases/$ID/assets?name=$name" | python3 -c "import json,sys; d=json.load(sys.stdin); print('  ✔' if d.get('state')=='uploaded' else '  ✘ '+str(d.get('message')))"
done

echo "✅ Publié : https://github.com/$REPO/releases/tag/$VERSION"

# 🧹 Nettoyage stockage : garde uniquement les binaires de la version courante dans dist/
# (les anciennes versions s'empilaient : ~1,5 Go par version). Les .yml latest-* et
# builder-debug.yml sont conservés (ils servent electron-builder), LISEZMOI aussi.
echo "🧹 Nettoyage de dist/ (garde uniquement la v$V) ..."
cd dist
find . -maxdepth 1 ! -name "*${V}*" ! -name "latest*.yml" ! -name "builder-debug.yml" ! -name "LISEZMOI.txt" ! -name "." -exec rm -rf {} + 2>/dev/null || true
cd ..
echo "   dist/ : $(du -sh dist 2>/dev/null | cut -f1) restante(s)"
