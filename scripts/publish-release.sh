#!/bin/bash
# Publie la release GitHub de DroidWeb avec tous les binaires (via API REST, token requis).
# Usage : ./scripts/publish-release.sh v1.0.0
# Token : variable d'env GH_TOKEN, ou fichier ~/.droidweb_gh_token (chmod 600).
set -euo pipefail
VERSION="${1:-v1.0.0}"
cd "$(dirname "$0")/.."
REPO="voiture2307/DroidWeb"
API="https://api.github.com/repos/$REPO"
UP="https://uploads.github.com/repos/$REPO"

TOKEN="${GH_TOKEN:-}"
[ -z "$TOKEN" ] && [ -f "$HOME/.droidweb_gh_token" ] && TOKEN="$(cat "$HOME/.droidweb_gh_token")"
[ -z "$TOKEN" ] && { echo "❌ Token manquant : définis GH_TOKEN ou crée ~/.droidweb_gh_token" >&2; exit 1; }
AUTH="Authorization: Bearer $TOKEN"

curl -sf -H "$AUTH" https://api.github.com/user >/dev/null || { echo "❌ Token invalide ou expiré" >&2; exit 1; }
echo "✔ Token valide"

BODY=$(VERSION="$VERSION" python3 - <<'PYEOF'
import json, os
v = os.environ["VERSION"]
body = f"""## 🤖 DroidWeb {v}

Le vrai Android sur votre ordinateur, piloté depuis téléphone, tablette ou navigateur.

| Plateforme | Fichier |
|---|---|
| macOS Apple Silicon (M1–M4) | `DroidWeb-1.0.0-arm64.dmg` |
| macOS Intel | `DroidWeb-1.0.0.dmg` |
| Windows x64 | `DroidWeb 1.0.0.exe` (portable) ou `DroidWeb-1.0.0-win.zip` |
| Windows ARM64 | `DroidWeb-1.0.0-arm64-win.zip` |
| Linux x64 | `DroidWeb-1.0.0.AppImage` (`chmod +x` puis lancer) |
| Linux ARM64 | `DroidWeb-1.0.0-arm64.AppImage` |
| **Android (app client)** | **`DroidWeb-Client.apk`** (autoriser « sources inconnues ») |

**Premier lancement** : onglet « Installer » (~4 Go téléchargés), puis « Émulateur » → Démarrer.
Le diagnostic de la machine recommande la version d'Android adaptée (7.1 → 14).

Sources : branche `main` de ce dépôt (`src/` app bureau Electron, `android-client/` app Kotlin/Compose)."""
print(json.dumps({"tag_name": v, "name": f"DroidWeb {v}", "draft": False, "prerelease": False, "body": body}))
PYEOF
)

REL=$(curl -s -X POST -H "$AUTH" -H "Accept: application/vnd.github+json" "$API/releases" -d "$BODY")
ID=$(echo "$REL" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('id',''))" 2>/dev/null || true)
if [ -z "$ID" ]; then
  echo "ℹ La release $VERSION existe déjà, je la réutilise."
  ID=$(curl -sf -H "$AUTH" "$API/releases/tags/$VERSION" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")
fi
echo "✔ Release id=$ID"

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

for f in "${FILES[@]}"; do
  [ -f "$f" ] || { echo "❌ Manquant : $f" >&2; exit 1; }
  name="$(basename "$f")"
  enc=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$name")
  echo "⬆ ${name} ($(du -h "$f" | cut -f1)) ..."
  if curl -sf --retry 3 --retry-all-errors -X POST -H "$AUTH" -H "Content-Type: application/octet-stream" \
       --data-binary @"$f" "$UP/releases/$ID/assets?name=$enc" >/dev/null; then
    echo "  ✔ ${name}"
  else
    echo "  ✘ ${name} a échoué" >&2; exit 1
  fi
done

echo ""
echo "✅ Publié : https://github.com/$REPO/releases/tag/$VERSION"
curl -s -H "$AUTH" "$API/releases/$ID/assets?per_page=100" | python3 -c "
import json,sys
for a in json.load(sys.stdin):
    print('  📥', a['browser_download_url'])
"
