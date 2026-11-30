#!/bin/bash
# Débloque l'app DroidWeb si macOS affiche « Apple n'a pas pu confirmer… »
# Double-cliquez sur ce fichier (ou : clic droit > Ouvrir).
cd "$(dirname "$0")"
for app in mac-arm64/DroidWeb.app mac/DroidWeb.app DroidWeb.app; do
  [ -d "$app" ] && xattr -dr com.apple.quarantine "$app" && echo "✔ $app débloqué"
done
# Pour un .app téléchargé ailleurs, adaptez le chemin ci-dessus.
echo "Vous pouvez maintenant lancer DroidWeb."
read -rp "Entrée pour fermer…"
