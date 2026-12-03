# DroidWeb — SOLUTIONS (quoi faire, étape par étape)

Voir [PROBLÈMES.md](PROBLÈMES.md) pour les causes racines détaillées. Ici : **les solutions concrètes**.
Dernière version : v1.8.3 — toujours télécharger via `releases/latest/download/…`.

---

## 0. Mise à jour (à faire en premier, toujours)

- **PC** : ouvre DroidWeb → onglet ⚙️ Réglages → « Vérifier les mises à jour » (ou laisse l'auto-update faire). La v1.8.3 se télécharge et s'installe seule.
- **Téléphone** : ouvre l'app client → « 🔄 Vérifier les mises à jour » → laisse télécharger (avec % + vitesse + ETA) et valide « Installer ». Ou télécharge `https://github.com/happybug01/DroidWeb/releases/latest/download/DroidWeb-Client.apk` et installe-le.

---

## 1. « Android ne démarre plus » / boot très lent

1. Ferme d'autres applications lourdes (la machine doit avoir de la RAM libre — l'app affiche un avertissement si moins que la RAM demandée est dispo).
2. Onglet **⬇️ Installer** : réduis la mémoire de l'appareil à **2 Go** si la machine est chargée.
3. Relance depuis l'onglet **▶️ Émulateur**. Depuis la v1.6.9 : **~13 s à froid, ~7 s ensuite** (quick-boot). Si vraiment bloqué : l'erreur affiche les dernières lignes du log ; les logs complets sont dans `~/DroidWeb/logs/emulator.err.log`.

## 2. Certificat / « Certificate pinning failure » / écran blanc HTTPS

1. Mets à jour **les deux côtés** en v1.8.3 (le Mac sert la bonne empreinte SPKI depuis la v1.6.5).
2. Sur le téléphone : **re-fais l'appairage** — « 🔍 Scanner mon réseau » et clique sur l'ordinateur trouvé, OU re-scanne le QR. (La v1.6.7+ répare tout seul : « 🔄 Empreinte obsolète — re-appairage automatique… ✅ »).
3. Le certificat est épinglé (SPKI) en Wi-Fi ; en Internet c'est le vrai certificat du relais — dans les deux cas plus d'erreur de certificat en v1.8.3.

## 3. Connexion téléphone ↔ ordinateur (Wi-Fi local)

1. Téléphone et ordinateur sur le **même Wi-Fi** (vérifie l'IP du téléphone : doit être 192.168.1.x comme le Mac).
2. Sur le Mac : onglet **▶️ Émulateur**, démarre Android (état 🟢), la carte QR s'affiche.
3. Sur le téléphone : « 🔍 Scanner mon réseau » → l'ordinateur apparaît (`192.168.1.60 — DroidWeb v1.8.3 🔐`) → **touche-le** → connexion directe. Ou « 📷 Scanner le QR code ».
4. L'écran affiche la progression : 10 % → 30 % → 50 % → 60 % → 85 % → **100 % image reçue**. Si bloqué : lis le message d'erreur (timeout 45 s avec la raison).
5. Test rapide depuis un autre appareil du Wi-Fi : ouvrir `https://192.168.1.60:8001/healthz` dans un navigateur → doit répondre `ok`. Si non : pare-feu de la box/routeur (voir §6).

## 4. Connexion par Internet (4G/5G, n'importe où)

1. Mac à jour, Android démarré. Onglet **▶️ Émulateur → 🌐 Comment joindre cet ordinateur** → coche **🌍 Internet**.
2. Choisis le relais dans le sélecteur : **Auto** (essaie Cloudflare → SSH localhost.run → Pinggy), ou un relais précis.
3. Attends « 🟢 actif via … » + l'**URL publique** + le **QR « Accès Internet »** qui s'affichent.
4. Téléphone (peut être en 4G) : « 📷 Scanner le QR code » → scanne **ce QR Internet** → connexion.
5. Le flux vidéo passe par le relais via le proxy `/stream` (validé : 637 Ko H.264 reçus via tunnel en test).
6. Si un relais ne marche pas : change le sélecteur (Auto essaie les 3 tout seul).

## 5. Voir qui se connecte (console PC)

Onglet **🖥 Console** : connectés actuellement (IP, via LAN/Internet, heure) + historique horodaté avec statut : 🟡 en cours, 🟢 réussi, ❌ échoué (+ raison : token invalide, HTTP xxx, erreur ws-scrcpy…), ⚫ déconnecté, 🔌 handshakes TLS reçus. Rafraîchi automatiquement.

## 6. Téléphone bloqué à « Connexion… 5 % » — diagnostic (v1.8.3) — RÉSULTAT DU TEST SERVEUR : tout est VERT côté Mac

Test exécuté en conditions réelles sur le Mac (v1.8.3) : LAN via 192.168.1.x ✅, relais Internet auto (Cloudflare) ✅, puis client simulé **depuis l'extérieur** via l'URL publique : `/api/discover` ✅, `/api/devices` avec token ✅, 403 sans token ✅, `/api/pairinfo` 403 (LAN-only) ✅, **WS `/stream` ouvert et 175 Ko de H.264 reçus en 20 s** ✅. La console PC voit la vraie IP publique du client et loggue les tentatives échouées avec la raison.

→ **Conclusion : le serveur (LAN + Internet) fonctionne parfaitement.** Si le téléphone bloque à 5 %, le problème est entre le téléphone et le Mac (réseau), pas dans l'app PC. Checklist :

1. **Sur le téléphone**, lance la connexion → lis le diagnostic affiché : `✅/❌ DNS <host>`, `✅/❌ TCP <host:port> (raison)`, `✅/❌ HTTPS (DroidWeb détecté / raison)`.
   - ❌ DNS → mauvais QR scanné, ou relais éteint au moment du scan.
   - ❌ TCP → téléphone pas sur le même Wi-Fi (vérifier IP 192.168.1.x des deux côtés), pare-feu/routeur, ou relais down. Test : depuis un autre appareil du Wi-Fi, ouvrir `https://<IP-du-Mac>:8001/healthz` → doit répondre `ok`.
   - ❌ HTTPS → refaire l'appairage (scan réseau / QR) pour avoir le bon token + empreinte.
2. **Sur le Mac**, onglet **🖥 Console** pendant la tentative : vois-tu `🔌 handshake TLS reçu` depuis une IP **autre que 127.0.0.1** ? Si oui → le téléphone arrive, le blocage est token/cert (refaire l'appairage). Si non → le téléphone n'atteint pas le Mac (Wi-Fi/box) → teste en mode **Internet** (§4).
3. En mode Internet : le relais doit être « 🟢 actif via … » **au moment du scan du QR** (l'URL expire si le tunnel est coupé).

## 6-bis. (archive) Checklist d'origine

Fais ça et envoie le résultat :

1. **Sur le téléphone**, lance la connexion → lis le diagnostic affiché : `✅/❌ DNS <host>`, `✅/❌ TCP <host:port> (raison)`, `✅/❌ HTTPS (DroidWeb détecté / raison)`.
   - ❌ DNS → le nom scanné est mauvais (mauvais QR, ou relais éteint au scan).
   - ❌ TCP → le téléphone n'atteint pas le Mac : mauvais Wi-Fi, pare-feu/routeur, ou relais down. Teste `https://<IP-du-Mac>:8001/healthz` depuis un autre appareil du même Wi-Fi.
   - ❌ HTTPS → certificat/token refusé côté client (voir §2).
2. **Sur le Mac**, onglet **🖥 Console**, au moment de la tentative : vois-tu `🔌 handshake TLS reçu` depuis une IP **autre que 127.0.0.1** ? Si oui → le téléphone arrive au Mac, le blocage est après le TLS (token/cert). Si non → le téléphone n'atteint jamais le Mac (réseau/box/pare-feu).
3. Vérifie que le **relais Internet est actif** au moment du scan (sinon le QR contient une vieille URL morte) : état « 🟢 actif via … » dans l'onglet Émulateur.
4. Vérifie que le **téléphone et le Mac sont sur le même réseau** en mode Wi-Fi (IPs 192.168.1.x des deux côtés).

## 7. Pare-feu / box qui bloque

- macOS : Réglages → Pare-feu → autoriser « DroidWeb » pour les connexions entrantes (l'app non signée peut être bloquée sinon).
- Box/routeur : si d'autres appareils du Wi-Fi ne joignent pas `http://<IP-Mac>:8001/healthz`, c'est la box (AP isolation / pare-feu). Solution : utiliser le mode **Internet** (§4), qui passe par un relais public et ne dépend pas de la box.

## 8. Stockage plein / anciennes versions

- Chaque release nettoie automatiquement `dist/` (garde uniquement la version publiée) et l'app mobile supprime les anciens APK téléchargés.
- Les AVD invalides (API < 30, image supprimée) sont purgés automatiquement au démarrage.

## 9. Rebuild / publier (mainteneur)

`./scripts/publish-release.sh vX.Y.Z` (token dans `~/.droidweb_gh_token`, jamais dans le dépôt). Build desktop 6 cibles via electron-builder (arm64 puis x64), APK via gradle. Ne pas lancer gradle et electron-builder en même temps.

## 10. Appairage persistant par clé (v1.10.0) — plus besoin de re-scanner le QR

Depuis la v1.10.0, le QR code (Wi-Fi **et** Internet) contient une **clé d'appairage persistante** (`deviceId` + `deviceKey`, QR v2). Au premier scan, le téléphone reçoit la clé ; ensuite, chaque requête est signée par **HMAC-SHA256(deviceKey, "droidweb-v1:"+deviceId+":"+ts)** (fenêtre 120 s) via les headers `x-droidweb-device` / `x-droidweb-ts` / `x-droidweb-auth`. Le serveur reconnaît l'appareil appairé **sans token ni re-scan** : la console PC affiche « appareil reconnu: <nom> » et la liste des appareils appairés (onglet Console, bouton « Oublier » pour révoquer).
- Si le token global expire ou est refusé, le client retombe automatiquement sur sa clé persistante.
- Test : `node logs/test-pairage.js` (pairinfo v2 → HMAC valide = 200, HMAC faux = 403).

## 11. Appairage par Bluetooth LE (v1.11.0) — le premier scan sans QR code

Le Mac peut s'annoncer en **Bluetooth LE** : bouton « 🔵 Annoncer ce Mac en Bluetooth » (onglet Console). Un mini-app Swift embarqué (`assets/tools/DroidWebBLE.app`, copié à un chemin fixe `~/DroidWeb/tools-bin` pour garder l'autorisation macOS) annonce le service **0xFE44** avec un paquet binaire : `DW` + version(3) + IP(4) + port(2) + flag Internet(1) + nom du Mac.
- Côté téléphone : « 🔵 Appairer par Bluetooth » scanne (15 s), trouve le Mac, puis récupère la **clé persistante** en HTTPS (`/api/pairinfo`, TLS + empreinte SPKI réelle) → appairé, plus besoin de QR.
- macOS demande d'autoriser Bluetooth **une seule fois** (popup système au premier lancement du mini-app).
- Le paquet est validé : `44 57 03 c0 a8 01 3c 1f 41 01 …` = 192.168.1.60:8001. Parseur testé en unitaire (5/5 tests OK, `BleParseTest`).
- Limites BLE : 31 octets max → on ne passe que IP/port/nom en BLE ; la clé (32 octets) passe toujours par HTTPS chiffré. Le Bluetooth sert à découvrir le Mac à portée, le Wi-Fi local reste nécessaire pour le transfert de clé (ou le relais Internet via le QR Internet).
