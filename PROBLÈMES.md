# DroidWeb — Document long : problèmes, causes, solutions, état actuel

Dernière mise à jour : v1.8.3 (voir `git log` pour l'historique complet, chaque commit = un problème corrigé).

---

## 1. À quoi sert DroidWeb (résumé)

- **Application desktop** (macOS / Windows / Linux, Electron) qui installe et lance un **vrai Android** (émulateur Google officiel, AVD `droidweb30`…`droidweb36`, Android 11 → 16).
- Un **portail web HTTPS** sur le PC (port **8001**, certificat auto-signé embarqué) + le **flux vidéo ws-scrcpy** (port **8000**, WSS, même certificat).
- Une **application Android native** (APK `DroidWeb-Client.apk`) qui pilote l'Android du PC : vidéo H.264 décodée nativement (MediaCodec), touch/souris, audio (sort sur le téléphone), micro (celui du téléphone), qualités vidéo (auto/haute/latence).
- **Connexion** : QR code d'appairage (token + empreinte du certificat), **scan du réseau local** (« Scanner mon réseau »), saisie manuelle IP:port, ou **Internet** via relais publics gratuits (Cloudflare / SSH localhost.run / Pinggy).
- **Mises à jour automatiques** dans l'app (desktop + APK) depuis les releases GitHub.
- **Console PC** (onglet 🖥 Console) : qui tente de se connecter, en cours / réussi / échoué (+ raison) / déconnecté, + handshakes TLS.

Téléchargements stables (toujours la dernière version) :
`https://github.com/happybug01/DroidWeb/releases/latest/download/DroidWeb-mac-arm64.dmg`
(… `DroidWeb-mac-x64.dmg`, `DroidWeb-win-x64.exe`, `DroidWeb-win-x64.zip`, `DroidWeb-win-arm64.zip`, `DroidWeb-linux-x64.AppImage`, `DroidWeb-linux-arm64.AppImage`, `DroidWeb-Client.apk`)

---

## 2. Architecture réseau (pour comprendre les problèmes)

```
Téléphone (APK) ──wss──► PC:8000 (ws-scrcpy, flux vidéo H.264)   [mode Wi-Fi direct]
     │  └─https──► PC:8001 (portail : /api/devices, /audio, /mic, /api/discover, /api/pairinfo, /api/clients)
     │              PC:8002 = loopback HTTP (origine des tunnels Internet uniquement)
     └─Internet──► relais public (Cloudflare trycloudflare / localhost.run / pinggy) ──► PC:8002
                    le flux vidéo passe alors par wss://<relais>/stream (proxy WS interne vers 127.0.0.1:8000)
```

- Tout est **protégé par token** d'appairage (dans le QR). Sans token → 403.
- En mode Wi-Fi : certificat auto-signé **épinglé** côté client (pinning SHA-256 de la **clé publique SPKI**, format OkHttp).
- En mode Internet : vrai certificat TLS du relais (Cloudflare/Let's Encrypt), TLS standard, pas de pinning, token toujours requis.
- `/api/pairinfo` (qui contient le token) ne répond **que depuis le LAN** ; via Internet il renvoie 403 (le token ne passe que par le QR « Accès Internet »).

---

## 3. Problèmes rencontrés et CORRIGÉS (avec la cause racine)

| # | Symptôme | Cause racine | Fix (version) |
|---|---|---|---|
| 1 | `API null` / « image inconnue » dans la liste des AVD | regex `image.sysdir.1=` sans tolérer les espaces autour de `=` | parsing `\s*=\s*` (v1.6.0) |
| 2 | Android 9/10 écran blanc | encodeur H.264 de l'émulateur cassé sur API 28/29 (`MediaCodec 0x80000000`, `Encoder failed err=-38`) | min = Android 11 (API 30), purge auto des AVD < 30 (v1.6.0) |
| 3 | « Android 12L introuvable » | nom calculé `api - 19` → API 32 affichée « Android 13 » | table API→nom (32 = 12L) (v1.6.2) |
| 4 | Tout s'installe « avec Google » même en choisissant « sans Google » | liste des canaux `['google_apis', …]` : google_apis toujours en premier | canal demandé d'abord + recréation AVD si canal différent (v1.6.4) |
| 5 | Scan réseau trouvait mais ne connectait pas | le scan ne récupérait pas le token | `/api/discover` + `/api/pairinfo` publics (LAN), connexion auto au clic (v1.6.3) |
| 6 | `Certificate pinning failure!` | empreinte = hash du **certificat entier**, OkHttp exige le hash de la **clé publique (SPKI)** | `certFingerprint()` en SPKI via `crypto.X509Certificate` (v1.6.5), auto-réparation côté client (v1.6.6/1.6.7) |
| 7 | Émulateur « ne démarre plus » | attente de boot limitée à 6 min + machine saturée en RAM (~65 Mo libres) | timeout 20 min + alerte RAM + cleanup qemu zombies (v1.6.8) |
| 8 | Boot lent (1–3 min) | `-no-snapshot` empêchait le quick-boot | quick-boot activé + `-no-boot-anim` etc. → **13 s à froid, 7 s ensuite** (v1.6.9, mesuré) |
| 9 | Crash `EADDRINUSE` port 8002 | `listen(8002)` sans gestionnaire `error` | handler ajouté (v1.7.6) |
| 10 | Flux Internet bloqué | proxy `/stream` en `ws://` au lieu de `wss://` (ws-scrcpy est en TLS) | `wss://` + agent `rejectUnauthorized:false` (v1.7.2) |
| 11 | Toujours bloqué côté Internet | le proxy forwardait le path `/stream` à ws-scrcpy qui n'accepte que `/` | path remplacé par `/` + query conservée (v1.7.3) — **validé : 637 Ko H.264 reçus via tunnel** |
| 12 | Téléchargement cloudflared en 404 | URL `releases/download/latest/…` invalide chez GitHub | résolution du vrai tag via l'API `releases/latest` (v1.7.9) |
| 13 | Tunnel Cloudflare qui ne se crée plus | QUIC (UDP 2053) bloqué par beaucoup de box | `--protocol http2` (TCP 443) + retry + re-téléchargement (v1.7.7/1.7.8) |
| 14 | Cloudflare toujours KO chez certains | relais unique | **3 relais** : Cloudflare → SSH localhost.run → Pinggy (SSH port 443), sélection manuelle ou auto (v1.8.1/1.8.2) |
| 15 | « Connexion… » en boucle sans info | pas d'étapes/% ni de timeout côté client | étapes 10→60→85→100 %, timeout 45 s, essai N (v1.8.0) |

Tests faits en local sur la machine (Mac M2) : audit complet LAN (discover ✅, pairinfo fp == SPKI réel ✅, devices ✅/403 ✅, WS ✅, `scrcpy_initial` ✅, **H.264 175 Ko/16 NAL en 15 s** ✅), tunnel Cloudflare public (WS `/stream` ✅, flux ✅), relais SSH/pinggy créés ✅.

---

## 4. PROBLÈME OUVERT (en cours d'investigation) : le téléphone reste bloqué à « Connexion… 5 % »

**Ce qu'on sait (console PC v1.8.2)** : seules des requêtes venant de `127.0.0.1` apparaissent (page portail locale OU téléphone via un relais, indiscernable à ce stade). **Aucune requête HTTP du téléphone n'est sûrement identifiée.**

**Ce qui a été écarté sur la machine** : `lanIP()` = `192.168.1.60` (en0, pas une IP de VPN malgré 7 interfaces utun) ; pare-feu macOS : `DroidWeb.app` autorisé (« Incoming connection … is permitted », block-all off) ; `https://192.168.1.60:8001` répond 200 depuis la machine ; serveur ws-scrcpy 8000 OK ; certificats OK (fp SPKI vérifié) ; flux vidéo OK en LAN et via tunnel.

**Ce que v1.8.3 apporte pour trouver la cause exacte** :
- Côté **téléphone**, avant connexion, diagnostic affiché : `✅/❌ DNS <host>`, `✅/❌ TCP <host:port> (raison)`, `✅/❌ HTTPS (DroidWeb vX détecté / raison)`.
- Côté **PC (onglet 🖥 Console)**, log de **chaque handshake TLS reçu** avec IP source (`🔌 handshake TLS reçu depuis …`) — on verra si le téléphone arrive jusqu'au Mac même sans requête HTTP.

**Pistes à vérifier avec ces infos** :
1. Le téléphone est-il bien sur le **même Wi-Fi** que le Mac (192.168.1.x) ? (réseau invité isolé, 5G, autre box…)
2. En mode Internet : le relais est-il actif au moment du scan du QR ? (l'URL du QR expire si le tunnel est coupé)
3. Le QR scanné est-il le bon (onglet Émulateur → Wi-Fi ou Internet) ?
4. La box bloque-t-elle les ports 8000/8001 entrants depuis d'autres appareils (test : depuis un autre appareil du Wi-Fi, ouvrir `https://192.168.1.60:8001/healthz` dans un navigateur — doit répondre `ok`) ?

**Comment signaler** : copier (a) les 3 lignes du diagnostic téléphone, (b) les dernières lignes de l'onglet 🖥 Console du Mac au moment de la tentative.

---

## 5. Sécurité

- Token d'appairage aléatoire (10 caractères) dans le QR ; toutes les routes/WS vérifient le token (403 sinon).
- Certificat auto-signé embarqué (`assets/certs/`) ; pinning **SPKI** côté client natif (anti-MITM) en mode Wi-Fi.
- `/api/pairinfo` (contient le token) : **LAN uniquement** (403 via Internet, détecté via `CF-Connecting-IP`).
- Mode Internet : vrai TLS du relais + token ; le flux passe par le proxy `/stream` interne.
- Note : la paire cert/clé embarquée dans le dépôt est **volontairement publique** (certificat auto-signé local, identique sur toutes les installations) ; la sécurité repose sur le token + le pinning, pas sur le secret de cette clé.

---

## 6. Build / release (pour mainteneur)

- Source : ce dépôt. Build desktop 6 cibles : `npx electron-builder --mac --win --linux --publish never` puis variante `--x64`.
- APK : `cd android-client && gradle :app:assembleRelease` → copier dans `assets/client/DroidWeb-Client.apk`.
- Release GitHub : `./scripts/publish-release.sh vX.Y.Z` (token dans `~/.droidweb_gh_token`, chmod 600 — **jamais** dans le dépôt).
- Ne jamais lancer gradle et electron-builder en même temps (cache javawriter).
- Stockage : `scripts/publish-release.sh` nettoie `dist/` après chaque release (garde seulement la version publiée).
