#!/bin/bash
# DroidWeb — mise à jour manuelle (si la mise à jour auto ne marche pas).
# Télécharge la DERNIÈRE release publiée depuis les liens stables GitHub.
# Usage : ./scripts/maj.sh            → télécharge l'app pour CETTE machine
#         ./scripts/maj.sh apk        → affiche juste le lien de l'APK Android
set -e
REPO="happybug01/DroidWeb"
BASE="https://github.com/$REPO/releases/latest/download"
DEST="${DROIDWEB_DL_DIR:-$HOME/Downloads}"
mkdir -p "$DEST"

if [ "${1:-}" = "apk" ]; then
  echo "📱 APK Android (dernière version) :"
  echo "   $BASE/DroidWeb-Client.apk"
  echo "   (installez-le sur le téléphone : autorisez « Installer depuis cette source » si demandé)"
  exit 0
fi

OS=$(uname -s); ARCH=$(uname -m)
case "$OS" in
  Darwin)  [ "$ARCH" = "arm64" ] && F="DroidWeb-mac-arm64.dmg" || F="DroidWeb-mac-x64.dmg" ;;
  Linux)   [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ] && F="DroidWeb-linux-arm64.AppImage" || F="DroidWeb-linux-x64.AppImage" ;;
  MINGW*|MSYS*|CYGWIN*) F="DroidWeb-win-x64.exe" ;;
  *) echo "Plateforme non reconnue ($OS $ARCH)"; exit 1 ;;
esac

echo "⬇️  Téléchargement de $F (dernière release) ..."
curl -fL --retry 3 -o "$DEST/$F" "$BASE/$F"
echo "✅ Téléchargé : $DEST/$F"

case "$OS" in
  Darwin) echo "👉 Ouvrez le .dmg et glissez DroidWeb dans Applications (remplace l'ancienne version)."; open "$DEST/$F" ;;
  Linux)  chmod +x "$DEST/$F"; echo "👉 Rendez exécutable (fait) puis lancez : $DEST/$F" ;;
  MINGW*|MSYS*|CYGWIN*) echo "👉 Lancez : $DEST/$F" ;;
esac
echo "📱 Pour le téléphone : ./scripts/maj.sh apk"
