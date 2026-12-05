# 📘 DroidWeb — Guide complet : où tout trouver, bugs connus, procédures (v1.11.12)

## 1. Où trouver quoi

| Quoi | Où |
|---|---|
| Code source (public) | ce dépôt (`main`) — clone local : `/tmp/droidweb-src` |
| Binaires dernière version | `https://github.com/happybug01/DroidWeb/releases/latest/download/…` : `DroidWeb-mac-arm64.dmg`, `DroidWeb-mac-x64.dmg`, `DroidWeb-win-x64.exe`, `DroidWeb-win-arm64.zip`, `DroidWeb-linux-x64.AppImage`, `DroidWeb-linux-arm64.AppImage`, `DroidWeb-Client.apk` |
| **Docs internes, bugs détaillés, prompts de debug, copie complète des sources** | **Google Drive** : https://drive.google.com/drive/folders/1VvaOL6Kl1XHosvNI3Xj1xLOXjRs0xZGw → `README-PROJET.md`, `PROMPT-DEBUG-VIDEO-v1.11.12.md`, `BUGS-TROUVES-1.11.11.md`, `VERSION-*.md`, `TEST-*` |
| Projet local (Mac M2) | `/Users/vicmac/DroidWeb/` (logs dans `logs/`, builds dans `dist/`, APK dans `assets/client/`) |
| Outils embarqués | `tools/node`, `tools/jdk`, `tools/gradle` dans le projet |
| SDK/adb/émulateur | `~/DroidWeb/android-sdk` (adb : `~/DroidWeb/android-sdk/platform-tools/adb`), AVD dans `~/.android/avd` (API 30+) |
| Token GitHub (secret, jamais publié) | `~/.droidweb_gh_token` (chmod 600), lu automatiquement par `scripts/publish-release.sh` |
| Logs clés | `~/DroidWeb/logs/ws.err.log`, `ws.log`, `emulator.err.log` ; sur l'appareil : `/data/local/tmp/scrcpy-out.log`, `ws_scrcpy.pid` |

## 2. Architecture (30 s)

Téléphone (APK Kotlin) → portail HTTPS `:8001` (proxy WS `/stream`) → ws-scrcpy `:8000` → **serveur scrcpy dans l'émulateur (port 8886)** → flux H.264 → MediaCodec → SurfaceView. Internet = tunnel (portail en 443). Appairage : QR v2 (clé HMAC persistante) ou Bluetooth LE (service 0xFE44, manufacturer data 0xFFFF).

## 3. Bugs connus et statut

| Bug | Statut |
|---|---|
| 🔴 Écran noir téléphone (connexion OK, ~16–45 K/s) — **prioritaire** | ouvert — piste : flux reçu mais 0 NAL en AnnexB 3 octets (probablement 4 octets ou AVCC) → `feedAnnexB()` dans `NativePlayer.kt`. Détails : `PROMPT-DEBUG-VIDEO-v1.11.12.md` sur Drive |
| Reconnexion auto (watchdog) | ✅ v1.11.12 |
| Blocage « Connexion… 5 % » | ✅ v1.11.2 |
| Serveur scrcpy (8886) ne démarrait pas | ✅ v1.11.8 (`ensureScrcpyServer`) |
| Annonce Bluetooth inactive | ✅ v1.11.4 |
| Certificat refusé / pinning / token 403 | ✅ v1.9–1.10 |
| cloudflared 404 | ✅ tag via API releases/latest |
| Android 9/10 écran blanc | ✅ min API 30 + purge AVD |
| AVD « API null » | ✅ parsing + purge auto |
| Mises à jour APK lentes | ✅ % + vitesse + ETA |
| Stockage saturé | ✅ dist auto-nettoyé |

## 4. Build + publish (règles absolues)

1. **Bump** : `package.json` + `android-client/app/build.gradle` (versionCode+1, versionName).
2. **APK d'abord** (jamais en même temps qu'electron-builder) :
   `cd android-client && JAVA_HOME=../tools/jdk ../tools/gradle/bin/gradle :app:assembleRelease && cp app/build/outputs/apk/release/app-release.apk ../assets/client/DroidWeb-Client.apk`
3. **Desktop ensuite** : `npx electron-builder --mac --win --linux --publish never` puis `--x64`.
4. **Publier** : `./scripts/publish-release.sh vX.Y.Z` (complet) ou `vX.Y.Z mac-arm64,apk` (partiel).
5. **Push** : copier les fichiers modifiés un par un dans `/tmp/droidweb-src`, commit, `git push origin main`.
6. **Drive** : maj des docs internes (jamais de secrets).
7. **Vérifier** : 7 liens `latest/download` → 200.

## 5. Secrets à NE JAMAIS publier

`~/.droidweb_gh_token`, `state.json`, `assets/certs/key.pem`, `droidweb.keystore`, `local.properties`.
