package com.droidweb.client

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Smartphone
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.droidweb.client.ui.theme.DroidWebTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            DroidWebTheme {
                App()
            }
        }
    }
}

sealed class Screen {
    object Connect : Screen()
    data class Player(val url: String) : Screen()
    data class NativePlayer(val host: String, val portalPort: Int, val streamPort: Int, val udid: String, val token: String, val fp: String, val qpreset: String = "auto", val viaPortal: Boolean = false, val deviceId: String = "", val deviceKey: String = "") : Screen()
    object Bench : Screen()
    object QrScan : Screen()
}

@Composable
fun App() {
    var screen by remember { mutableStateOf<Screen>(Screen.Connect) }
    var closing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    val activity = ctx as ComponentActivity

    // Mise à jour automatique au démarrage (télécharge + installe tout seul si une nouvelle version existe)
    androidx.compose.runtime.LaunchedEffect(Unit) {
        Updater.checkAuto(ctx, BuildConfig.VERSION_NAME)
        // 🧹 Nettoyage : supprime les anciens APK de mise à jour téléchargés (place libérée)
        Updater.cleanupDownloadedApks(ctx)
    }

    // Écran de fermeture « Fermeture de DroidWeb… » + sauvegarde (préférences déjà persistées)
    BackHandler(enabled = !closing) {
        closing = true
        scope.launch {
            delay(1200)
            activity.finish()
        }
    }

    // Connexion NATIVE (lecteur embarqué, pas une WebView) : lit le QR/prefs, découvre l'Android via le portail
    val connMsg = mutableStateOf("")
    fun connectNative() {
        scope.launch {
            connMsg.value = "🔓 (30 %) Connexion au portail de l'ordinateur…"
            val prefs = ctx.getSharedPreferences("droidweb", android.content.Context.MODE_PRIVATE)
            val server = prefs.getString("server", "") ?: ""
            val token = prefs.getString("token", "") ?: ""
            val deviceId0 = prefs.getString("deviceId", "") ?: ""
            val deviceKey0 = prefs.getString("deviceKey", "") ?: ""
            if (server.isBlank() || (token.isBlank() && (deviceId0.isBlank() || deviceKey0.isBlank()))) { connMsg.value = "❌ Pas appairé : scannez d'abord le QR code affiché sur l'ordinateur."; return@launch }
            val mode = prefs.getString("mode", "lan") ?: "lan"
            // FIX v1.11.10 : stratégie unique = tout passe par le portail, mais avec le BON port :
            // LAN (Wi-Fi) = portail HTTPS 8001 + pinning SPKI ; Internet (tunnel) = 443, vrai certificat TLS, pas de pinning.
            // Avant, viaPortal=true forçait le port 443 même en LAN → discover/WS sur le mauvais port → écran noir en Wi-Fi.
            val internet = mode == "internet"
            val host = server.substringBefore(":")
            val viaPortal = true
            val portalPort = if (internet) 443 else (server.substringAfter(":", "8001").toIntOrNull() ?: 8001)
            var fp = if (internet) "" else (prefs.getString("fp", "") ?: "")
            val qpreset = prefs.getString("qpreset", "auto") ?: "auto"
            var d = NativePlayer.discover(host, portalPort, token, fp, deviceId0, deviceKey0)
            // Auto-réparation : si le pinning échoue (empreinte obsolète, ex. vieux appairage
            // ou PC pas encore à jour), on prouve d'abord qu'on parle bien au serveur DroidWeb
            // via /api/pairinfo, puis on épingle l'empreinte SPKI RÉELLE du certificat présenté.
            if (!d.ok && d.error.contains("pinning", ignoreCase = true)) {
                connMsg.value = "🔄 Empreinte du certificat obsolète — re-appairage automatique…"
                try {
                    val fresh = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        LanScan.pairInfo(host, portalPort)
                    }
                    val realSpki = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        LanScan.spkiOf(host, portalPort)
                    }
                    if (fresh != null && realSpki != null) {
                        fp = realSpki
                        prefs.edit().putString("fp", fp).apply()
                        if (fresh.token.isNotBlank()) prefs.edit().putString("token", fresh.token).apply()
                        if (fresh.deviceId.isNotBlank()) prefs.edit().putString("deviceId", fresh.deviceId).putString("deviceKey", fresh.deviceKey).apply()
                        connMsg.value = "✅ Certificat ré-épinglé automatiquement — nouvel essai…"
                        d = NativePlayer.discover(host, portalPort, prefs.getString("token", token) ?: token, fp, prefs.getString("deviceId", "") ?: "", prefs.getString("deviceKey", "") ?: "")
                    }
                } catch (_: Exception) {}
            }
            // Diagnostic réseau pas à pas : DNS -> TCP -> HTTPS, affiché dans la console de connexion
            connMsg.value = "🔬 Diagnostic réseau…\n" + run {
                val sb = StringBuilder()
                try { java.net.InetAddress.getByName(host); sb.append("✅ DNS $host OK\n") }
                catch (e: Exception) { sb.append("❌ DNS $host ÉCHOUÉ (${e.message})\n") }
                try { java.net.Socket(host, portalPort).use {}; sb.append("✅ TCP $host:$portalPort OK\n") }
                catch (e: Exception) { sb.append("❌ TCP $host:$portalPort ÉCHOUÉ (${e.message})\n") }
                try {
                    val pi = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { LanScan.pairInfo(host, portalPort) }
                    if (pi != null) sb.append("✅ HTTPS OK — serveur DroidWeb v${pi.version} détecté\n")
                    else sb.append("⚠ HTTPS répond mais ce n'est pas un serveur DroidWeb\n")
                } catch (e: Exception) { sb.append("❌ HTTPS ÉCHOUÉ (${e.message})\n") }
                sb.toString()
            }
            if (!d.ok) { connMsg.value = "❌ ${d.error}"; return@launch }
            connMsg.value = "✅ (50 %) Appareil trouvé : ${d.serial} (${d.model}) — ouverture du lecteur natif…"
            val deviceId = prefs.getString("deviceId", "") ?: ""
            val deviceKey = prefs.getString("deviceKey", "") ?: ""
            screen = Screen.NativePlayer(host, portalPort, d.streamPort, d.serial, token, fp, qpreset, viaPortal, deviceId, deviceKey)
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        // Progression de la mise à jour (téléchargement : % + vitesse + ETA, puis installation : %)
        val updProg by Updater.progress.collectAsState()
        UpdateProgressDialog(updProg)
        when (val s = screen) {
            is Screen.Connect -> ConnectScreen(
                onConnect = { url -> screen = Screen.Player(url) },
                onConnectNative = { connectNative() },
                connMsg = connMsg,
                onBench = { screen = Screen.Bench },
                onScanQr = { screen = Screen.QrScan },
                onBleFound = { ble ->
                    // Appairage Bluetooth : le Mac a été détecté en BLE (ip:port) → on récupère
                    // la clé persistante en HTTPS (TLS + empreinte SPKI réelle) puis on connecte.
                    scope.launch {
                        connMsg.value = "🔵 Mac « ${ble.name} » détecté en Bluetooth (${ble.host}:${ble.port}) — appairage sécurisé…"
                        try {
                            val prefs = ctx.getSharedPreferences("droidweb", android.content.Context.MODE_PRIVATE)
                            val pi = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                                LanScan.pairInfo(ble.host, ble.port)
                            }
                            val spki = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                                LanScan.spkiOf(ble.host, ble.port)
                            }
                            if (pi != null) {
                                prefs.edit()
                                    .putString("server", "${ble.host}:${ble.port}")
                                    .putString("mode", "lan")
                                    .putString("token", pi.token)
                                    .putString("fp", spki ?: pi.fp)
                                    .putString("deviceId", pi.deviceId)
                                    .putString("deviceKey", pi.deviceKey)
                                    .apply()
                                connMsg.value = "✅ Appairé par Bluetooth avec « ${ble.name} » — connexion…"
                                connectNative()
                            } else {
                                connMsg.value = "❌ Mac détecté en Bluetooth mais portail injoignable (même Wi-Fi requis pour la clé)."
                            }
                        } catch (e: Exception) {
                            connMsg.value = "❌ Appairage Bluetooth échoué : ${e.message}"
                        }
                    }
                }
            )
            is Screen.Player -> PlayerScreen(url = s.url, onExit = { screen = Screen.Connect })
            is Screen.NativePlayer -> NativePlayerScreen(
                host = s.host, portalPort = s.portalPort, streamPort = s.streamPort,
                udid = s.udid, token = s.token, fp = s.fp, qpreset = s.qpreset, viaPortal = s.viaPortal,
                deviceId = s.deviceId, deviceKey = s.deviceKey,
                onExit = { screen = Screen.Connect }
            )
            is Screen.Bench -> BenchScreen(onBack = { screen = Screen.Connect })
            is Screen.QrScan -> QrScanScreen(
                onResult = { raw ->
                    // QR d'appairage : JSON {url, token, fp} — ou une URL simple https://ip:8001/?token=…
                    val prefs = ctx.getSharedPreferences("droidweb", android.content.Context.MODE_PRIVATE)
                    try {
                        if (raw.trimStart().startsWith("{")) {
                            val obj = org.json.JSONObject(raw)
                            val url = obj.getString("url")
                            val u = java.net.URL(url)
                            val internet = obj.optString("mode", "") == "internet"
                            val srv = if (internet || u.port == 443 || u.port == -1) u.host else u.host + ":" + u.port
                            prefs.edit()
                                .putString("server", srv)
                                .putString("token", obj.optString("token", ""))
                                .putString("fp", if (internet) "" else obj.optString("fp", ""))
                                .putString("mode", if (internet) "internet" else "lan")
                                .putString("deviceId", obj.optString("deviceId", ""))
                                .putString("deviceKey", obj.optString("deviceKey", ""))
                                .apply()
                        } else {
                            val u = java.net.URL(raw)
                            val token = u.query?.split("&")?.firstOrNull { it.startsWith("token=") }?.removePrefix("token=") ?: ""
                            prefs.edit().putString("server", u.host + ":" + u.port).putString("token", token).apply()
                        }
                    } catch (_: Exception) {}
                    screen = Screen.Connect
                    // Appairage réussi → ouverture directe du lecteur natif
                    if ((prefs.getString("token", "") ?: "").isNotBlank()) connectNative()
                },
                onBack = { screen = Screen.Connect }
            )
        }
        if (closing) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.background),
                contentAlignment = Alignment.Center
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Default.Smartphone, null, tint = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.height(14.dp))
                    Text("Fermeture de DroidWeb…", fontSize = 24.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onBackground)
                    Spacer(Modifier.height(6.dp))
                    Text("Sauvegarde de votre session…", fontSize = 13.sp, color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.6f))
                    Spacer(Modifier.height(22.dp))
                    CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
                }
            }
        }
    }
}

@Composable
fun UpdateProgressDialog(p: Updater.Progress?) {
    if (p == null) return
    val fini = p.phase == Updater.Phase.DONE || p.phase == Updater.Phase.ERROR
    AlertDialog(
        onDismissRequest = { if (fini) Updater.progress.value = null },
        title = {
            Text(
                when (p.phase) {
                    Updater.Phase.DOWNLOAD -> "⬇ Téléchargement de la mise à jour…"
                    Updater.Phase.INSTALL -> "📦 Installation de la mise à jour…"
                    Updater.Phase.DONE -> "✔ Mise à jour terminée"
                    Updater.Phase.ERROR -> "❌ Mise à jour"
                },
                fontWeight = FontWeight.Bold
            )
        },
        text = {
            Column {
                if (!fini) {
                    LinearProgressIndicator(
                        progress = { (p.percent.coerceIn(0, 100)) / 100f },
                        modifier = Modifier.fillMaxWidth()
                    )
                    Spacer(Modifier.height(10.dp))
                    Text("${p.percent} %", fontSize = 20.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                    Text(
                        buildString {
                            append(Updater.fmtBytes(p.downloaded))
                            if (p.total > 0) append(" / ${Updater.fmtBytes(p.total)}")
                        },
                        fontSize = 14.sp
                    )
                    if (p.phase == Updater.Phase.DOWNLOAD) {
                        Text("Vitesse : ${Updater.fmtSpeed(p.speedBps)}", fontSize = 14.sp)
                        Text("Temps restant estimé : ~${Updater.fmtEta(p.etaSec)}", fontSize = 14.sp)
                    }
                    if (p.phase == Updater.Phase.INSTALL) {
                        Text("Android finalise ensuite l'installation (validez « Installer »).", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f))
                    }
                    Spacer(Modifier.height(8.dp))
                }
                Text(p.message, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.85f))
            }
        },
        confirmButton = {
            TextButton(onClick = {
                if (fini) Updater.progress.value = null else Updater.cancelUpdate()
            }) { Text(if (fini) "Fermer" else "Annuler") }
        }
    )
}
