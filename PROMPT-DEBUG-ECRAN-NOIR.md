# PROMPT À COPIER-COLLER POUR UNE AUTRE IA — DroidWeb : écran noir côté téléphone

Tu reprendras le debug d'un projet existant. Ne repars pas de zéro, lis d'abord tout ce qui suit.

## 1. Le projet

**DroidWeb** : un vrai Android (émulateur Google AVD) tourne sur un Mac, piloté depuis un téléphone Android via l'app « DroidWeb Client » (APK natif Kotlin) ou un navigateur. Le flux vidéo passe par ws-scrcpy (port 8000) relayé par un portail HTTPS (port 8001, proxy WS `/stream`), le tout en local (~/DroidWeb).

- Dépôt GitHub : https://github.com/happybug01/DroidWeb (branche `main`)
- Sources complètes sur Google Drive : https://drive.google.com/drive/folders/1VvaOL6Kl1XHosvNI3Xj1xLOXjRs0xZGw (dossier « DroidWeb v1.11.1 (complet) », doc dans `README-PROJET.md`)
- Releases (liens stables) : `https://github.com/happybug01/DroidWeb/releases/latest/download/DroidWeb-mac-arm64.dmg` et `.../DroidWeb-Client.apk`
- Machine : Mac Apple Silicon (M2). Projet local : `/Users/vicmac/DroidWeb/` (clone git propre : `/tmp/droidweb-src`)
- Versions actuelles : desktop v1.11.8, APK v1.11.8 (versionCode 57)

Architecture rapide : téléphone (APK) → wss portail `:8001/stream?action=proxy-adb&remote=tcp:8886&udid=...&token=...` → proxy WS vers `ws://127.0.0.1:<port-forward>/` → serveur scrcpy **dans l'émulateur** (port 8886, jar `/data/local/tmp/scrcpy-server.jar`, pid `/data/local/tmp/ws_scrcpy.pid`) → flux H.264 AnnexB → décodage MediaCodec côté APK → SurfaceView.

## 2. Symptôme exact (à ce jour)

- Côté téléphone : l'app se connecte (le chargement ne bloque plus à 5 % depuis la v1.11.2), mais **l'écran reste NOIR**.
- Côté Mac, console de l'app : connexion « RÉUSSIE », mais le débit affiché par l'option développeur Android du téléphone est **16 K/s à 45 K/s** (trop faible pour de la vidéo ; il faut ~250–750 K/s quand l'image bouge).
- La fibre est bonne — ce n'est PAS un problème de débit Internet/Wi-Fi.

## 3. Ce qui a déjà été trouvé, testé et corrigé (ne pas refaire)

1. **Blocage à « Connexion… 5 % »** : corrigé en v1.11.2 (SurfaceView toujours créée, `player.start()` appelé dès `surfaceCreated`). OK.
2. **Cause racine de l'écran noir trouvée en local** : le serveur scrcpy dans l'émulateur (port 8886) ne démarrait pas → `~/DroidWeb/logs/ws.err.log` remplissait `Failed to start service: Failure: ''` → ws-scrcpy renvoyait `scrcpy_initial` en boucle sans jamais envoyer de vidéo (mesuré : **0 octet vidéo** via `/stream`). Quand on lance le serveur à la main (`CLASSPATH=/data/local/tmp/scrcpy-server.jar nohup app_process / com.genymobile.scrcpy.Server 1.19-ws8 web ERROR 8886 false`), le flux passe : mesuré **624 Ko en 15 s (~325 Kbit/s, 2614 messages)** via `/stream`.
3. **Fix v1.11.8 (publié)** : `ensureScrcpyServer()` dans `src/main/emulatorControl.js` — après le boot de l'émulateur et au démarrage du serveur web, vérifie pid/port 8886 et relance le serveur scrcpy via adb si absent. Testé en local : tué à la main → relancé auto en ~3 s → flux OK.
4. **Instrumentation v1.11.7** : console PC loggue `📊 débit flux vidéo ↓… Kbit/s` toutes les 5 s (proxy `/stream` dans `src/main/webPortal.js`) ; le lecteur Android affiche une ligne debug `rx:…Kbit/s NAL:… SPS:✓/✗ PPS:✓/✗ in:… out:…` (`NativePlayer.kt`).
5. Appairage : clé persistante HMAC (v1.10), Bluetooth LE (v1.11+), QR v2 — tout ça marche, ne pas y toucher.

## 4. Logs et commandes de diagnostic (à lancer sur le Mac, dans /Users/vicmac/DroidWeb)

```bash
export PATH=/Users/vicmac/DroidWeb/tools/node/bin:$PATH
ADB=~/DroidWeb/android-sdk/platform-tools/adb
$ADB devices                                   # l'émulateur doit apparaître (emulator-5554)
$ADB -s emulator-5554 shell "cat /data/local/tmp/ws_scrcpy.pid; ps -A | grep app_process; ss -ltn | grep 8886"
tail -20 ~/DroidWeb/logs/ws.err.log            # "Failed to start service" = serveur scrcpy mort
tail -20 ~/DroidWeb/logs/ws.log
$ADB -s emulator-5554 shell "tail -10 /data/local/tmp/scrcpy-out.log"
# Test du flux via le portail (comme le téléphone) :
node logs/test-stream3.js                      # envoie les paramètres vidéo (101) et mesure le débit
node logs/test-nal.js                          # compte les NAL H.264 reçus (SPS/PPS/IDR)
```

`logs/test-stream3.js` et `logs/test-nal.js` existent dans le projet (créés pendant le debug).

## 5. Ce qu'il faut trouver maintenant

Malgré la v1.11.8, le téléphone a toujours un écran noir. Questions précises :

1. Quand le serveur scrcpy tourne bien (port 8886 ouvert), **le téléphone reçoit-il quand même peu de données** ? Comparer : `📊 débit flux vidéo ↓` dans la console Mac vs `rx:…Kbit/s` sur le téléphone. Si le Mac envoie 300+ Kbit/s et le téléphone reçoit 16–45 K/s → le perte est entre le portail et le téléphone (proxy, tunnel, TLS, fragmentation WS).
2. Si le téléphone reçoit beaucoup (`rx` élevé) mais reste noir → regarder la ligne debug : `NAL:`, `SPS:✓/✗`, `in:`, `out:`. `out:0` = MediaCodec ne rend rien (surface, csd, format). `SPS:✗` = flux mal parsé (vérifier si ws-scrcpy envoie AnnexB ou AVCC — un test local a montré 624 Ko reçus mais 0 NAL détectés en AnnexB 3 octets, à creuser : start codes 4 octets ou AVCC length-prefixed ?).
3. Le parsing côté APK est dans `feedAnnexB()` / `handleNal()` / `maybeConfigure()` / `feedDecoder()` de `android-client/.../NativePlayer.kt`. Le paquet vidéo envoyé par le client est le type 101 (`sendVideoSettings()` : bitrate 8 Mbit/s, 60 fps).

## 6. Contraintes

- Ne JAMAIS publier de secrets : `~/.droidweb_gh_token`, `state.json`, `assets/certs/key.pem`, keystore. Token GitHub lu depuis `~/.droidweb_gh_token` (chmod 600).
- Publication : `./scripts/publish-release.sh vX.Y.Z mac-arm64,apk` (mode partiel) ou complet sans 2e arg. Ne builder gradle et electron-builder en même temps. Bump : `package.json` + `android-client/app/build.gradle`.
- Toujours builder APK (gradle `:app:assembleRelease`) + DMG arm64, puis publier, puis mettre à jour le dossier Drive (voir `README-PROJET.md` § Drive) et pousser le clone `/tmp/droidweb-src`.
- Répondre en français à l'utilisateur.

## 7. Objectif final

Avoir l'image de l'Android sur le téléphone (pas d'écran noir), avec un débit vidéo réel (centaines de Kbit/s), en Wi-Fi local et via Internet.
