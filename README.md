# 🤖 DroidWeb

**Le vrai Android sur votre ordinateur, piloté depuis votre téléphone, tablette ou navigateur.**

DroidWeb installe l'émulateur Android officiel de Google (le vrai système Android, virtualisé — pas une simulation), le diffuse en vidéo sur votre réseau local via **ws-scrcpy**, et vous permet de le piloter à distance.

```
┌────────────────────────────┐   flux vidéo + tactile   ┌──────────────────────────┐
│  VOTRE ORDINATEUR          │ ───────────────────────▶ │  Navigateur / app client │
│  Émulateur Android (vrai)  │ ◀─────────────────────── │  (téléphone, tablette…)  │
│  + interface web :8000     │      clics / clavier     │                          │
└────────────────────────────┘                          └──────────────────────────┘
```

## ✨ Fonctionnalités

- **📊 Diagnostic de la machine** : calcul CPU, RAM, disque, virtualisation matérielle (VT-x/AMD-V, KVM, Hypervisor.framework), puis **recommandation par version d'Android** : ✅ recommandé / ⚠️ possible mais lent / ❌ trop gourmand / 🚫 indisponible, avec les raisons.
- **🗓️ Plage supportée : Android 9 (API 28) → Android 16 (API 36)**, sur toutes les plateformes (Mac Apple Silicon en arm64-v8a, Intel/AMD en x86_64), avec ou sans services Google. Vérifié contre le dépôt Google : images arm64-v8a de l'API 21 à 36, `google_apis_playstore` de l'API 28 à 36. L'installateur replie automatiquement le canal d'image si besoin.
- **⬇️ Installation en un clic** : JDK 17, Node.js, outils Android Google, image système, appareil virtuel, interface web — tout est téléchargé automatiquement (~4 Go au premier lancement).
- **🔒 Services Google optionnels** : image « Google APIs + Play Store », « Google APIs seules », ou **AOSP sans Google** (plus léger et privé), avec préinstallation facultative de **F-Droid** et **Aurora Store**.
- **📦 Gestionnaire d'APK** : glissez-déposez des `.apk`, ils s'installent dans Android (`adb install`), avec liste des applis installées, lancement et désinstallation en un clic.
- **▶️ Pilotage à distance** : QR code + adresse LAN, page d'accueil, ouverture dans le navigateur.
- **📱 App Android « DroidWeb Client »** (dans `android-client/`) : connexion en un appui, **scan automatique du réseau**, lecteur plein écran, et **tests de puissance** de l'appareil.

## 🖥️ Exécutables

Compiler depuis les sources (Node 20 requis) :

```bash
npm install
npm run dist:mac      # .dmg + .zip (macOS)
npm run dist:win      # .zip + portable (Windows)
npm run dist:linux    # AppImage + .zip (Linux)
```

L'APK client embarquée dans l'app est compilée depuis `android-client/` :

```bash
python3 tools/generate_icons.py     # régénère les icônes PNG (au premier clone)
cd android-client
gradle :app:assembleRelease   # → app/build/outputs/apk/release/app-release.apk
```

## 🚀 Publier une version sur GitHub

Les binaires (~2,9 Go) vont dans une **Release GitHub** (téléchargeable sur n'importe quel appareil) :

```bash
brew install gh && gh auth login
./scripts/publier.sh v1.0.0
# → https://github.com/happybug01/DroidWeb/releases/tag/v1.0.0
```

## 🧪 Test rapide du diagnostic sans interface

```bash
npm run benchmark     # imprime le benchmark + les recommandations en JSON
```

## 📁 Arborescence

```
DroidWeb/
├── package.json            # app Electron + config electron-builder
├── src/main/               # processus principal (Node)
│   ├── benchmark.js        #   diagnostic machine (CPU/RAM/disque/virtualisation)
│   ├── recommend.js        #   moteur de recommandation Android 7.1 → 14
│   ├── installer.js        #   téléchargement + installation SDK/AVD/ws-scrcpy
│   ├── emulatorControl.js  #   start/stop émulateur + serveur web + QR
│   ├── apkManager.js       #   dépôt, installation, lancement des APK
│   ├── main.js / preload.js / cli.js
├── src/renderer/           # interface graphique (HTML/CSS/JS, français)
├── android-client/         # app Android Kotlin/Compose (DroidWeb Client)
└── assets/                 # icônes
```

Tout ce qui tourne ensuite vit **sur votre machine** (`~/DroidWeb/`) : images Android, AVD, APK déposés, journaux (`~/DroidWeb/logs/`).

## 🔄 Mises à jour (optionnelles, jamais forcées)

- **App bureau (v1.1.0+)** : bouton 🔄 dans la barre latérale + vérification auto 20 s après le lancement. L'app télécharge uniquement le binaire de sa plateforme depuis la dernière release GitHub, se remplace à la fermeture et se relance.
- **Android (APK)** : bouton « 🔄 Vérifier les mises à jour » → télécharge le nouvel APK et ouvre l'installateur.
- **iOS (IPA)** : bouton « 🔄 Vérifier les mises à jour » → ouvre la page de la release (iOS interdit l'auto-installation d'un .ipa ; réinstallez via Xcode/Finder).
- **macOS non signé** : l'app est signée « ad-hoc » à la compilation. Si Gatekeeper bloque quand même (fichier téléchargé avec l'attribut de quarantaine), lancez `scripts/debloquer.command` (ou `xattr -dr com.apple.quarantine DroidWeb.app`).

## 📱 Client iOS

Projet Swift dans `ios-client/` (même fonctions que l'APK : connexion, scan réseau, WebView).
Build du `.ipa` (compte Apple **gratuit** OK — signature development, 7 jours / 3 appareils) :

```bash
# 1. une fois : ouvrir Xcode > Settings > Accounts, ajouter l'Apple ID (voituretrains@icloud.com)
# 2. une fois : sudo xcodebuild -license accept
cd ios-client && ./build-ipa.sh   # → ../DroidWeb-Client.ipa
```

## ⚠️ Limites honnêtes

- Premier lancement : ~4 Go téléchargés, 10–30 min. Ensuite, démarrage en ~30 s.
- Latence vidéo : 30–80 ms en local (bien pour les apps, limite pour les jeux compétitifs).
- Pas de SIM : ni SMS ni appels.
- Mac Apple Silicon : seules les images ARM64 (Android 9+) sont disponibles — le diagnostic le signale.
- Linux sans KVM : l'émulateur refusera de démarrer — le diagnostic le détecte avant installation.

*Android est une marque de Google LLC. Projet personnel, fourni tel quel.*
