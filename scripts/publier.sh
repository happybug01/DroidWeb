#!/bin/bash
# Publie une version de DroidWeb sur GitHub (release + binaires).
# Prérequis :  brew install gh  &&  gh auth login
# Usage :    ./scripts/publier.sh v1.0.0
set -euo pipefail

VERSION="${1:-v1.0.0}"
REPO="voiture2307/DroidWeb"
cd "$(dirname "$0")/.."

ASSETS=(
  dist/DroidWeb-1.0.0-arm64.dmg
  dist/DroidWeb-1.0.0-arm64-mac.zip
  dist/DroidWeb-1.0.0.dmg
  dist/DroidWeb-1.0.0-mac.zip
  "dist/DroidWeb 1.0.0.exe"
  dist/DroidWeb-1.0.0-win.zip
  dist/DroidWeb-1.0.0-arm64-win.zip
  dist/DroidWeb-1.0.0.AppImage
  dist/DroidWeb-1.0.0-arm64.AppImage
  assets/client/DroidWeb-Client.apk
)

for f in "${ASSETS[@]}"; do
  [ -f "$f" ] || { echo "Manquant : $f (lancez d'abord npm run dist:mac/win/linux)" >&2; exit 1; }
done

gh release create "$VERSION" "${ASSETS[@]}" \
  --repo "$REPO" \
  --title "DroidWeb $VERSION" \
  --notes "## DroidWeb $VERSION

Le vrai Android sur votre ordinateur, piloté depuis téléphone/tablette/navigateur.

- **macOS Apple Silicon** : \`DroidWeb-1.0.0-arm64.dmg\`
- **macOS Intel** : \`DroidWeb-1.0.0.dmg\`
- **Windows x64** : \`DroidWeb 1.0.0.exe\` (portable) ou \`DroidWeb-1.0.0-win.zip\`
- **Linux x64** : \`DroidWeb-1.0.0.AppImage\` (chmod +x puis lancer)
- **Android (app client)** : \`DroidWeb-Client.apk\` — installation « sources inconnues » à autoriser

Premier lancement de l'app bureau : onglet « Installer » (~4 Go), puis « Émulateur » → Démarrer."

echo "✅ Publié : https://github.com/$REPO/releases/tag/$VERSION"
