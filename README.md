# 🤖 DroidWeb

[![Dernière version](https://img.shields.io/github/v/release/happybug01/DroidWeb?label=derni%C3%A8re%20version)](https://github.com/happybug01/DroidWeb/releases/latest)

**Le vrai Android sur votre ordinateur, piloté depuis votre téléphone, tablette ou navigateur — en toute sécurité.**

DroidWeb installe l'émulateur Android officiel de Google (le vrai système Android, virtualisé — pas une simulation), le diffuse en vidéo sur votre réseau local, et vous permet de le piloter à distance depuis n'importe quel appareil du même Wi-Fi.

```
┌────────────────────────────┐   flux vidéo + tactile   ┌──────────────────────────┐
│  VOTRE ORDINATEUR          │ ───────────────────────▶ │  Navigateur / app client │
│  Émulateur Android (vrai)  │ ◀─────────────────────── │  (téléphone, tablette…)  │
│  + portail sécurisé :8001  │   (HTTPS + token + QR)   │                          │
└────────────────────────────┘                          └──────────────────────────┘
```

## 📖 Documentation interne (archives, non publiées ici)

Les notes de debug détaillées (problèmes rencontrés, causes racines, solutions) vivent **uniquement sur Google Drive** (pas dans ce dépôt public) :
👉 https://drive.google.com/drive/folders/1VvaOL6Kl1XHosvNI3Xj1xLOXjRs0xZGw — voir `README-PROJET.md`.


## ⬇️ Télécharger (toujours la dernière version)

| Plateforme | Lien direct |
|---|---|
| **macOS Apple Silicon (M1–M4)** | [DroidWeb-mac-arm64.dmg](https://github.com/happybug01/DroidWeb/releases/latest/download/DroidWeb-mac-arm64.dmg) |
| macOS Intel | [DroidWeb-mac-x64.dmg](https://github.com/happybug01/DroidWeb/releases/latest/download/DroidWeb-mac-x64.dmg) |
| **Windows x64** | [DroidWeb-win-x64.exe](https://github.com/happybug01/DroidWeb/releases/latest/download/DroidWeb-win-x64.exe) |
| Linux x64 | [DroidWeb-linux-x64.AppImage](https://github.com/happybug01/DroidWeb/releases/latest/download/DroidWeb-linux-x64.AppImage) |
| **Android (app client)** | [DroidWeb-Client.apk](https://github.com/happybug01/DroidWeb/releases/latest/download/DroidWeb-Client.apk) |

Tous les fichiers : https://github.com/happybug01/DroidWeb/releases/latest — l'empreinte **SHA-256 de l'APK** est dans les notes de chaque release (vérifiez avec `shasum -a 256 DroidWeb-Client.apk`).

## ✨ Fonctionnalités (v1.4.x)

- **📊 Diagnostic de la machine** : CPU, RAM, disque, virtualisation (VT-x/AMD-V, KVM, Hypervisor.framework) → **recommandation par version d'Android** ✅ recommandé / ⚠️ possible / ❌ trop gourmand, avec les raisons.
- **🗓️ Android 11 (API 30) → Android 16 (API 36) — Android 9/10 indisponibles : encodeur H.264 de leurs images émulateur cassé (écran blanc, vérifié par tests)**, avec ou sans Google (AOSP) + alternatives préinstallables (F-Droid, Aurora Store). **Sélecteur de version** dans l'app : plusieurs versions installées, vous choisissez laquelle lancer.
- **⬇️ Installation automatique** (~4 Go au premier lancement) : JDK 17, Node, outils Android, image système, appareil virtuel, interface web.
- **📦 Gestionnaire d'APK** : glissez-déposez des `.apk` → installés dans Android, lancement/désinstallation en un clic.
- **🔐 Sécurité entre l'ordinateur et les clients** : portail en **HTTPS** (certificat auto-signé DroidWeb) + **token d'appairage** (refus 403 sans token, sur le portail **et** sur ws-scrcpy) + **QR d'appairage** {url, token, empreinte SHA-256} affiché dans l'app PC + **certificat épinglé (pinning)** dans l'app Android — un faux serveur est refusé.
- **🌐 Portail navigateur** (`:8001`) : liste des Android actifs, ouverture en un clic, QR code, téléchargement de l'APK client, **réglages qualité/latence** (🤖 auto / ✨ haute qualité / ⚡ faible latence / 🛠 manuel : débit, fps, résolution, image-clé), reprise de la dernière session — mémorisés sur chaque appareil.
- **🔊 Audio sur l'appareil qui regarde** (pas sur l'ordinateur) : pont audio via BlackHole (Mac) → WebSocket → navigateur/téléphone, volume + décalage image/son réglables ; **micro du téléphone → Android** (bouton 🎤). Le casque Bluetooth du téléphone est utilisé automatiquement.
- **📱 App Android « DroidWeb Client »** : écrans natifs (connexion, réglages, tests de puissance), **scan du QR d'appairage**, connexion chiffrée épinglée, **mise à jour automatique** (télécharge + ouvre l'installateur tout seul), texte clair « ✔ Dernière version installée ».
- **💾 Persistance** : quitter l'app affiche « Fermeture de DroidWeb… » pendant la sauvegarde disque ; au prochain lancement tout est restauré (dernier onglet, réglages, « reprendre Android automatiquement » en option). L'Android émulé conserve toujours ses données.
- **🔄 Mises à jour intégrées** (jamais forcées) sur PC et Android : l'app se remplace toute seule depuis la dernière release GitHub.

## 🖥️ Compiler depuis les sources

```bash
npm install
npx electron-builder --mac            # .dmg + .zip
npx electron-builder --win            # .exe + .zip
npx electron-builder --linux          # AppImage + .zip
```

APK client (depuis `android-client/`) : `gradle :app:assembleRelease` → `app/build/outputs/apk/release/app-release.apk` (signé avec la clé du projet).

## 🚀 Publier une nouvelle version

**Version actuelle : v1.11.9** (voir [releases](https://github.com/happybug01/DroidWeb/releases)).

```bash
# Mode complet (toutes plateformes) :
./scripts/publish-release.sh v1.11.10
# Mode partiel (ex. uniquement macOS Apple Silicon + APK Android ; les autres
# plateformes sont automatiquement recopiées depuis la release précédente) :
./scripts/publish-release.sh v1.11.10 mac-arm64,apk
# → https://github.com/happybug01/DroidWeb/releases/tag/v1.11.10
```

### 🤖 Une IA (agent cloud) peut publier directement

Le token GitHub n'est **jamais** dans le dépôt : il est lu depuis `~/.droidweb_gh_token` (chmod 600, scope `repo`). Une IA ayant accès à la machine lance donc directement, sans rien demander :

```bash
cd /Users/vicmac/DroidWeb
# 1) bump : package.json (version) + android-client/app/build.gradle (versionCode, versionName)
# 2) build SÉQUENTIEL (jamais gradle + electron-builder en même temps) :
cd android-client && JAVA_HOME=../tools/jdk ../tools/gradle/bin/gradle :app:assembleRelease
cp app/build/outputs/apk/release/app-release.apk ../assets/client/DroidWeb-Client.apk
cd .. && PATH=tools/node/bin:tools/pybin:$PATH CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --publish never
# (x64 ensuite si besoin : npx electron-builder --mac --win --linux --x64 --publish never)
# 3) publication (token lu automatiquement depuis ~/.droidweb_gh_token) :
./scripts/publish-release.sh v1.11.10 mac-arm64,apk    # partiel
./scripts/publish-release.sh v1.11.10                 # complet
# 4) push des sources : git -C /tmp/droidweb-src add -A && git -C /tmp/droidweb-src commit -m '...' && git -C /tmp/droidweb-src push
```

⚠️ Ne JAMAIS publier : `~/.droidweb_gh_token`, `state.json`, `assets/certs/key.pem`, `droidweb.keystore`, `local.properties`.

## 🧪 Test rapide sans interface

```bash
tools/node/bin/node src/main/cli.js --benchmark
```

## ⚠️ Limites honnêtes

- Premier lancement : ~4 Go, 10–30 min. Ensuite ~30 s.
- Latence vidéo : 30–80 ms en local.
- Pas de SIM (ni SMS ni appels).
- APK hors Play Store = avertissement Play Protect inévitable (vérifiez le SHA-256 des notes de release) → « Installer quand même ».
- Le son sort sur l'appareil client via le pont audio (BlackHole requis sur Mac, déjà présent sur la plupart des Mac modernes).

*Android est une marque de Google LLC. Projet personnel, fourni tel quel.*

## ♿ Accessibilité — règle obligatoire pour TOUTES les futures versions

DroidWeb doit rester lisible avec les **grandes polices système** (accessibilité). Cette règle est **vérifiée automatiquement** avant chaque publication : `scripts/check-a11y.sh` est appelé par `scripts/publish-release.sh` et **bloque la release** en cas de régression.

Règles à respecter dans tout nouveau code :

1. **App Android (Compose)** : jamais de `Modifier.height(N.dp)` sur un composant (bouton, champ…) → utiliser `padding(vertical = …)`. Les `Spacer(height)` sont autorisés. Les textes longs : `softWrap = true`.
2. **WebView Android** : toujours appliquer `settings.textZoom = fontScale × 100` (voir `PlayerScreen.kt`) pour que le portail suive la police système.
3. **App PC (renderer)** : tous les `font-size` en `rem` (base `html{font-size:16px}`), jamais en `px`. Le zoom d'interface (⚙️ Réglages, 80–200 %) est persisté.
4. **Portail web** : CSS en `rem`, `meta viewport` obligatoire, `flex-wrap`, `overflow-wrap:anywhere` sur les adresses/URL.

Test manuel : régler la police système au maximum (Android : Réglages → Accessibilité → Taille de police ; macOS : Préférences → Accessibilité → Affichage) et vérifier que tout reste lisible dans l'app PC, l'APK et le portail.
