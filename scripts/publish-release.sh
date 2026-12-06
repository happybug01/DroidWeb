#!/bin/bash
# Publie une release GitHub de DroidWeb.
# Usage :
#   ./scripts/publish-release.sh vX.Y.Z                 → toutes les plateformes
#   ./scripts/publish-release.sh vX.Y.Z mac-arm64,apk   → seulement macOS Silicon + APK Android
#     (les autres plateformes sont recopiées depuis la release précédente pour que
#      les liens latest/download/<fichier> continuent de fonctionner)
# Prérequis : binaires construits (npm run dist:*) avec la version correspondante dans package.json
# Token : variable GH_TOKEN ou fichier ~/.droidweb_gh_token (chmod 600).
set -euo pipefail
VERSION="${1:-v1.4.1}"
V="${VERSION#v}"
ONLY="${2:-}"
cd "$(dirname "$0")/.."
if ! bash scripts/check-a11y.sh; then
  echo "❌ Contrôle accessibilité échoué : aucune opération de publication n'a été tentée." >&2
  exit 1
fi
REPO="happybug01/DroidWeb"
API="https://api.github.com/repos/$REPO"
UP="https://uploads.github.com/repos/$REPO"

want() { # want <clé> → vrai si mode complet ou clé demandée
  [ -z "$ONLY" ] && return 0
  case ",$ONLY," in *",$1,"*) return 0;; *) return 1;; esac
}

if [ -n "$ONLY" ]; then
  IFS=',' read -r -a SELECTED_KEYS <<< "$ONLY"
  for key in "${SELECTED_KEYS[@]}"; do
    case "$key" in mac-arm64|mac-x64|win-x64|win-arm64|linux-x64|linux-arm64|apk) ;; *) echo "❌ Plateforme inconnue : $key" >&2; exit 1;; esac
  done
fi

TOKEN="${GH_TOKEN:-}"
[ -z "$TOKEN" ] && [ -f "$HOME/.droidweb_gh_token" ] && TOKEN="$(cat "$HOME/.droidweb_gh_token")"
[ -z "$TOKEN" ] && { echo "❌ Token manquant : définis GH_TOKEN ou crée ~/.droidweb_gh_token" >&2; exit 1; }
AUTH="Authorization: Bearer $TOKEN"

curl -sf --retry 3 -H "$AUTH" https://api.github.com/user >/dev/null || { echo "❌ Token invalide ou expiré" >&2; exit 1; }
echo "✔ Token valide"

# paires "fichier local|nom de l'asset publié|clé de plateforme"
ASSETS=(
  "dist/DroidWeb-$V-arm64.dmg|DroidWeb-$V-mac-arm64.dmg|mac-arm64"
  "dist/DroidWeb-$V-arm64-mac.zip|DroidWeb-$V-mac-arm64.zip|mac-arm64"
  "dist/DroidWeb-$V.dmg|DroidWeb-$V-mac-x64.dmg|mac-x64"
  "dist/DroidWeb-$V-mac.zip|DroidWeb-$V-mac-x64.zip|mac-x64"
  "dist/DroidWeb $V.exe|DroidWeb-$V-win-x64.exe|win-x64"
  "dist/DroidWeb-$V-win.zip|DroidWeb-$V-win-x64.zip|win-x64"
  "dist/DroidWeb-$V-arm64-win.zip|DroidWeb-$V-win-arm64.zip|win-arm64"
  "dist/DroidWeb-$V.AppImage|DroidWeb-$V-linux-x64.AppImage|linux-x64"
  "dist/DroidWeb-$V-arm64.AppImage|DroidWeb-$V-linux-arm64.AppImage|linux-arm64"
  "assets/client/DroidWeb-Client.apk|DroidWeb-Client.apk|apk"
)
# vérifie que les fichiers demandés existent
for pair in "${ASSETS[@]}"; do
  IFS='|' read -r f name key <<< "$pair"
  want "$key" || continue
  case "$f" in "?"*) [ -f "${f#?}" ] || continue; f="${f#?}";; *) [ -f "$f" ] || { echo "❌ Manquant : $f" >&2; exit 1; };; esac
done

# noms d'assets "stables" (liens latest/download/<nom>) à préserver même en mode partiel
STABLE_NAMES=(
  "DroidWeb-mac-arm64.dmg" "DroidWeb-mac-arm64.zip"
  "DroidWeb-mac-x64.dmg" "DroidWeb-mac-x64.zip"
  "DroidWeb-win-x64.exe" "DroidWeb-win-x64.zip"
  "DroidWeb-win-arm64.zip"
  "DroidWeb-linux-x64.AppImage" "DroidWeb-linux-arm64.AppImage"
  "DroidWeb-Client.apk"
)

# release "latest" précédente (avant création de la nouvelle) pour recopier les assets manquants
PREV_ID=""; PREV_TAG=""
if [ -n "$ONLY" ]; then
  PREV=$(curl -sf --retry 3 -H "$AUTH" "$API/releases/latest" 2>/dev/null || true)
  if [ -n "$PREV" ]; then
    PREV_ID=$(echo "$PREV" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])" 2>/dev/null || true)
    PREV_TAG=$(echo "$PREV" | python3 -c "import json,sys; print(json.load(sys.stdin)['tag_name'])" 2>/dev/null || true)
    echo "ℹ Release précédente (latest) : $PREV_TAG (id=$PREV_ID) — les autres plateformes y seront recopiées."
  fi
fi

# En mode partiel, vérifier et télécharger les assets hérités AVANT de créer la release.
PREV_DIR=""
cleanup_prev_assets() { [ -z "$PREV_DIR" ] || rm -rf "$PREV_DIR"; }
trap cleanup_prev_assets EXIT
if [ -n "$ONLY" ]; then
  [ -n "$PREV_ID" ] && [ -n "$PREV_TAG" ] || { echo "❌ Release précédente indisponible : mode partiel annulé avant toute mutation." >&2; exit 1; }
  PREV_ASSETS=$(curl -sf --retry 3 -H "$AUTH" "$API/releases/$PREV_ID/assets?per_page=100") || { echo "❌ Liste des assets précédents inaccessible : mode partiel annulé." >&2; exit 1; }
  PREV_DIR=$(mktemp -d "${TMPDIR:-/tmp}/droidweb-prev-assets.XXXXXX")
  for name in "${STABLE_NAMES[@]}"; do
    AID=$(python3 -c 'import json,sys; print(next((str(a["id"]) for a in json.load(sys.stdin) if a["name"] == sys.argv[1]), ""))' "$name" <<< "$PREV_ASSETS")
    [ -n "$AID" ] || { echo "❌ Asset précédent manquant : $name — mode partiel annulé." >&2; exit 1; }
    TMPF="$PREV_DIR/$name"
    curl -sfL --retry 3 -H "$AUTH" -H "Accept: application/octet-stream" -o "$TMPF" "$API/releases/assets/$AID" || { echo "❌ Téléchargement préalable impossible : $name — mode partiel annulé." >&2; exit 1; }
    [ -s "$TMPF" ] || { echo "❌ Asset précédent vide : $name — mode partiel annulé." >&2; exit 1; }
  done
fi

MODE_TXT="toutes les plateformes"
[ -n "$ONLY" ] && MODE_TXT="partielle : $ONLY uniquement (les autres restent à la version précédente)"

BODY=$(VERSION="$VERSION" MODE_TXT="$MODE_TXT" python3 - <<'PYEOF'
import json, os
v = os.environ["VERSION"]
mode = os.environ["MODE_TXT"]
body = f"""## 🤖 DroidWeb {v}

Le vrai Android sur votre ordinateur, piloté depuis téléphone, tablette ou navigateur.

**Cette release ({mode}).**

| Plateforme | Fichier (lien stable) |
|---|---|
| macOS Apple Silicon (M1–M4) | `releases/latest/download/DroidWeb-mac-arm64.dmg` |
| Android (app client) | `releases/latest/download/DroidWeb-Client.apk` |
| autres plateformes | `releases/latest/download/…` (version précédente, remise à jour à la prochaine release complète) |

**Mise à jour intégrée** : les versions ≥ 1.1.0 se mettent à jour toutes seules depuis cette release (bouton 🔄 dans l'app).

**Premier lancement** : onglet « Installer » (~4 Go téléchargés), puis « Émulateur » → Démarrer.
Android 11 → 16 supportés (API 30+, images ARM64 vérifiées)."""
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

upload_asset() { # upload_asset <fichier> <nom>
  local f="$1" name="$2"
  local enc; enc=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$name")
  echo "⬆ ${name} ($(du -h "$f" | cut -f1)) ..."
  local RESP CODE
  RESP=$(curl -sS --retry 3 --retry-all-errors --retry-delay 10 --connect-timeout 30 -w '\n%{http_code}' -X POST \
    -H "$AUTH" -H "Content-Type: application/octet-stream" --data-binary @"$f" \
    "$UP/releases/$ID/assets?name=$enc")
  CODE=$(echo "$RESP" | tail -1)
  if [ "$CODE" != "201" ]; then
    if [ "$CODE" = "422" ] && echo "$RESP" | grep -q "already_exists"; then
      echo "  = ${name} déjà présent, ignoré"
      return 0
    fi
    echo "  ✘ ${name} a échoué (HTTP $CODE) : $(echo "$RESP" | head -1 | head -c 200)" >&2
    exit 1
  fi
  echo "  ✔ ${name}"
}

for pair in "${ASSETS[@]}"; do
  IFS='|' read -r f name key <<< "$pair"
  want "$key" || continue
  case "$f" in "?"*) [ -f "${f#?}" ] || continue; f="${f#?}";; *) [ -f "$f" ] || continue;; esac
  upload_asset "$f" "$name"
done

echo ""
# Alias SANS version → liens stables « latest/download/<nom> »
ALIAS=(
  "dist/DroidWeb-$V-arm64.dmg|DroidWeb-mac-arm64.dmg|mac-arm64"
  "dist/DroidWeb-$V-arm64-mac.zip|DroidWeb-mac-arm64.zip|mac-arm64"
  "dist/DroidWeb-$V.dmg|DroidWeb-mac-x64.dmg|mac-x64"
  "dist/DroidWeb-$V-mac.zip|DroidWeb-mac-x64.zip|mac-x64"
  "dist/DroidWeb $V.exe|DroidWeb-win-x64.exe|win-x64"
  "dist/DroidWeb-$V-win.zip|DroidWeb-win-x64.zip|win-x64"
  "dist/DroidWeb-$V-arm64-win.zip|DroidWeb-win-arm64.zip|win-arm64"
  "dist/DroidWeb-$V.AppImage|DroidWeb-linux-x64.AppImage|linux-x64"
  "dist/DroidWeb-$V-arm64.AppImage|DroidWeb-linux-arm64.AppImage|linux-arm64"
)
for pair in "${ALIAS[@]}"; do
  IFS='|' read -r f name key <<< "$pair"
  want "$key" || continue
  [ -f "$f" ] || continue
  EXIST=$(curl -s -H "$AUTH" "$API/releases/$ID/assets?per_page=100" | python3 -c "import json,sys; d=json.load(sys.stdin); print(1 if any(a['name']=='$name' for a in d) else 0)" 2>/dev/null || echo 0)
  [ "$EXIST" = "1" ] && { echo "  = $name déjà présent"; continue; }
  upload_asset "$f" "$name"
done

# Mode partiel : recopier depuis la release précédente les noms stables manquants
if [ -n "$ONLY" ] && [ -n "$PREV_ID" ]; then
  echo ""
  echo "🔁 Recopie des autres plateformes depuis $PREV_TAG ..."
  for name in "${STABLE_NAMES[@]}"; do
    EXIST=$(curl -s -H "$AUTH" "$API/releases/$ID/assets?per_page=100" | python3 -c "import json,sys; d=json.load(sys.stdin); print(1 if any(a['name']=='$name' for a in d) else 0)" 2>/dev/null || echo 0)
    [ "$EXIST" = "1" ] && continue
    TMPF="$PREV_DIR/$name"
    [ -s "$TMPF" ] || { echo "  ✘ asset pré-téléchargé manquant : $name" >&2; exit 1; }
    echo "  ⬆ $name depuis $PREV_TAG ..."
    upload_asset "$TMPF" "$name"
  done
fi

echo "✅ Publié : https://github.com/$REPO/releases/tag/$VERSION"
if [ -n "$ONLY" ]; then
  echo "🧹 Nettoyage de dist/ (garde uniquement la v$V) ..."
  find dist -maxdepth 1 -type f ! -name "*${V}*" -delete 2>/dev/null || true
  echo "   dist/ : $(du -sh dist 2>/dev/null | cut -f1) restante(s)"
else
  echo "🧹 Nettoyage de dist/ (garde uniquement la v$V) ..."
  find dist -maxdepth 1 -type f ! -name "*${V}*" -delete 2>/dev/null || true
  echo "   dist/ : $(du -sh dist 2>/dev/null | cut -f1) restante(s)"
fi
