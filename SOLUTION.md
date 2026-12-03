# SOLUTION — Téléphone bloqué à « Connexion… 5 % »

(Problème ouvert §4 de `PROBLÈMES.md` — résolu par la PR #1)

## Symptôme

Après appairage (QR scanné), l'application Android ouvre le lecteur natif et reste indéfiniment sur :

```
Connexion au serveur… — 5 %
```

Aucune progression (10 → 60 → 85 → 100 %), aucune erreur affichée, aucune requête du téléphone visible côté PC.

## Cause racine (code)

Fichier : `android-client/app/src/main/java/com/droidweb/client/NativePlayerScreen.kt`

Avant le fix, la `SurfaceView` n'était rendue que sous condition :

```kotlin
if (ui.videoW > 0 && ui.videoH > 0) {
    AndroidView(factory = { SurfaceView ... })   // seul endroit où player.start() est appelé
} else {
    // écran de progression « Connexion… 5 % »
}
```

Or `ui.videoW` / `ui.videoH` ne sont renseignés que lors du décodage de la **première frame vidéo**
(`NativePlayer.kt:432-433` et `:479-481`), ce qui exige que :

1. `player.start()` ait été appelé (seul appel : `surfaceCreated` de la `SurfaceView`),
2. la boucle `videoLoop()` ouvre le WebSocket `wss://…:8000`,
3. le serveur renvoie des données H.264.

**Deadlock** : `videoW == 0` → pas de `SurfaceView` → pas de `player.start()` → pas de flux → `videoW` reste 0.
Le lecteur ne démarre jamais, l'UI reste à l'état initial `UiState(progress = 5)`.

## Solution appliquée

Dans `NativePlayerScreen.kt`, la `SurfaceView` est désormais **toujours** créée et le lecteur démarre dans `surfaceCreated` sans condition :

```kotlin
AndroidView(
    factory = { c ->
        SurfaceView(c).apply {
            holder.addCallback(object : SurfaceHolder.Callback {
                override fun surfaceCreated(h: SurfaceHolder) {
                    player.attachSurface(h.surface)
                    if (!started) { started = true; player.start() }  // démarre toujours
                }
                ...
            })
        }
    },
    modifier = Modifier
        .fillMaxWidth()
        .aspectRatio(
            if (ui.videoW > 0 && ui.videoH > 0) ui.videoW.toFloat() / ui.videoH.toFloat()
            else 9f / 19.5f   // ratio par défaut tant que les dimensions sont inconnues
        )
        ...
)
if (ui.videoW == 0 || ui.videoH == 0) {
    // overlay de progression (étape + %) toujours visible avant la première image
}
```

## Flux corrigé

`connectNative()` → `Screen.NativePlayer` → `NativePlayerScreen` → `surfaceCreated` → `player.start()` → `videoLoop()` met à jour la progression : **10 %** (ouverture du flux) → **60 %** → **85 %** (flux ouvert, attente 1ʳᵉ image) → **100 %** (image reçue), ou erreur explicite avec timeout 45 s.

## Vérification

- Revue du code : plus aucune dépendance circulaire entre `videoW > 0` et `player.start()`.
- Build à valider côté mainteneur : `cd android-client && gradle :app:assembleRelease`.
