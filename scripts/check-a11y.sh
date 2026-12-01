#!/bin/bash
# ==============================================================
#  ♿ CHECK ACCESSIBILITÉ DroidWeb — appelé automatiquement par
#    publish-release.sh avant toute publication GitHub.
#    Règle pour TOUTES les futures versions :
#    - aucune hauteur fixe (height(N.dp)) dans les écrans Android
#      → les boutons doivent grandir avec la police système (padding)
#    - aucun font-size en px dans le renderer PC ni dans le portail web
#      → tout en rem (s'adapte au zoom / à la police système)
#    - la WebView Android doit appliquer textZoom = fontScale système
#    - le portail web doit rester responsive (meta viewport, rem)
# ==============================================================
set -u
cd "$(dirname "$0")/.."
FAIL=0

echo "♿ Vérification accessibilité (grandes polices) ..."

# 1. APK : plus de hauteurs fixes dans les écrans Compose
# hauteurs fixes sur des composants (Button, TextField...) = interdit ; Spacer = espacement, OK
BAD=$(grep -rn "\.height([0-9.]*\.dp)" android-client/app/src/main/java/ | grep -v "Spacer" || true)
if [ -n "$BAD" ]; then
  echo "  ❌ hauteurs fixes sur composants dans l'app Android (utilisez padding à la place) :"
  echo "$BAD" | head -5 | sed 's/^/     /'
  FAIL=1
else
  echo "  ✔ app Android : aucune hauteur fixe sur les composants (padding adaptatif)"
fi

# 2. APK : textZoom WebView selon la police système
if grep -q "textZoom" android-client/app/src/main/java/com/droidweb/client/PlayerScreen.kt 2>/dev/null; then
  echo "  ✔ WebView : textZoom = fontScale système"
else
  echo "  ❌ PlayerScreen.kt : textZoom (fontScale) manquant"
  FAIL=1
fi

# 3. Renderer PC : plus de font-size en px
# font-size en px interdit, sauf la base html{font-size:16px} (1rem)
BAD=$(grep -n "font-size:[0-9.]*px\|font-size: [0-9.]*px" src/renderer/styles.css | grep -v "^1:html{font-size:16px}" || true)
if [ -n "$BAD" ]; then
  echo "  ❌ font-size en px restant dans src/renderer/styles.css :"
  echo "$BAD" | head -5 | sed 's/^/     /'
  FAIL=1
else
  echo "  ✔ renderer PC : tous les font-size en rem (base 16px = 1rem)"
fi

# 4. Portail web : plus de font-size en px dans le HTML servi
if grep -n "font-size:[0-9.]*px\|font-size: [0-9.]*px" src/main/webPortal.js >/dev/null 2>&1; then
  echo "  ❌ font-size en px dans le portail web (webPortal.js) :"
  grep -n "font-size:[0-9.]*px\|font-size: [0-9.]*px" src/main/webPortal.js | head -5 | sed 's/^/     /'
  FAIL=1
else
  echo "  ✔ portail web : CSS en rem"
fi

# 5. Portail web : viewport responsive présent
if grep -q 'name="viewport"' src/main/webPortal.js && grep -q 'width=device-width' src/main/webPortal.js; then
  echo "  ✔ portail web : meta viewport responsive"
else
  echo "  ❌ portail web : meta viewport manquant"
  FAIL=1
fi

# 6. App PC : réglage de zoom d'interface présent et persisté
if grep -q "ui:zoom" src/main/main.js && grep -q "qvZoom" src/renderer/index.html; then
  echo "  ✔ app PC : réglage zoom interface (80–200 %) présent"
else
  echo "  ❌ app PC : réglage de zoom d'interface manquant"
  FAIL=1
fi

# 7. Thème Android : clair ET sombre (isSystemInDarkTheme + lightColorScheme)
if grep -q "lightColorScheme" android-client/app/src/main/java/com/droidweb/client/ui/theme/Theme.kt 2>/dev/null && grep -q "isSystemInDarkTheme" android-client/app/src/main/java/com/droidweb/client/ui/theme/Theme.kt 2>/dev/null; then
  echo "  ✔ thème Android : clair + sombre adaptatifs"
else
  echo "  ❌ Theme.kt : il faut lightColorScheme + isSystemInDarkTheme (sinon mode sombre forcé = texte illisible en clair)"
  FAIL=1
fi

# 8. Pas de fond sombre codé en dur dans les écrans (hors caméra QrScan)
BAD=$(grep -rn "0xFF0A0E1A" android-client/app/src/main/java/com/droidweb/client/ | grep -v "QrScanScreen" | grep -v "ui/theme/Theme.kt" || true)
if [ -n "$BAD" ]; then
  echo "  ❌ fond sombre codé en dur (utilisez MaterialTheme.colorScheme.background) :"
  echo "$BAD" | head -3 | sed 's/^/     /'
  FAIL=1
else
  echo "  ✔ fonds d'écran adaptatifs (colorScheme.background)"
fi

# 9. Tout en HTTPS : aucun http:// non-localhost dans le code principal
BAD=$(grep -rn "http://" src/main/*.js src/renderer/*.js src/renderer/*.html 2>/dev/null | grep -v "127.0.0.1" | grep -v "localhost" | grep -v "http://x" || true)
if [ -n "$BAD" ]; then
  echo "  ❌ http:// non-localhost trouvé (passez en https://) :"
  echo "$BAD" | head -5 | sed 's/^/     /'
  FAIL=1
else
  echo "  ✔ tout le trafic réseau en HTTPS/WSS (localhost excepté)"
fi

# 10. APK : pas de cleartext autorisé
if grep -q 'usesCleartextTraffic="true"' android-client/app/src/main/AndroidManifest.xml 2>/dev/null; then
  echo "  ❌ AndroidManifest : usesCleartextTraffic=\"true\" interdit → false"
  FAIL=1
else
  echo "  ✔ APK : cleartext désactivé (HTTPS obligatoire)"
fi

# 11. ws-scrcpy forcé en HTTPS (config écrite au démarrage)
if grep -q "secure: true" src/main/emulatorControl.js && grep -q "wss://" src/main/webPortal.js; then
  echo "  ✔ ws-scrcpy en HTTPS (secure:true) + portail en WSS"
else
  echo "  ❌ ws-scrcpy ou portail encore en HTTP/WSS manquant"
  FAIL=1
fi

if [ "$FAIL" -ne 0 ]; then
  echo "❌ ACCESSIBILITÉ : la release est REFUSÉE. Corrigez les points ci-dessus (voir README « ♿ Accessibilité »)."
  exit 1
fi
echo "✔ Accessibilité OK — la release peut être publiée."
exit 0
