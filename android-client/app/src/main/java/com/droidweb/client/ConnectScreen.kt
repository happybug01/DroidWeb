package com.droidweb.client

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.QrCode
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Smartphone
import androidx.compose.material.icons.filled.Update
import androidx.compose.material.icons.filled.Wifi
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket

private const val PORT = 8000
private const val PORTAL_PORT = 8001

private val Q_PRESETS = listOf("auto" to "🤖 Auto", "haute" to "✨ Haute", "latence" to "⚡ Latence")

private fun localIpv4(): String? {
    try {
        val ifs = NetworkInterface.getNetworkInterfaces()
        while (ifs.hasMoreElements()) {
            val nif = ifs.nextElement()
            if (!nif.isUp || nif.isLoopback) continue
            val addrs = nif.inetAddresses
            while (addrs.hasMoreElements()) {
                val a = addrs.nextElement()
                if (!a.isLoopbackAddress && a.hostAddress.contains('.')) return a.hostAddress
            }
        }
    } catch (_: Exception) {}
    return null
}

private fun scanNetwork(onProgress: (Int) -> Unit): List<String> = run {
    val ip = localIpv4() ?: return emptyList()
    val prefix = ip.substringBeforeLast('.')
    val found = mutableListOf<String>()
    val jobs = (1..254).flatMap { i ->
        listOf(PORT, PORTAL_PORT).map { port ->
            Thread {
                try {
                    val s = Socket()
                    s.connect(InetSocketAddress("$prefix.$i", port), 120)
                    s.close()
                    synchronized(found) { found.add("$prefix.$i:$port") }
                } catch (_: Exception) {}
            }
        }
    }
    var started = 0
    jobs.chunked(48).forEach { chunk ->
        chunk.forEach { it.start() }
        chunk.forEach { it.join() }
        started += chunk.size
        onProgress(started * 100 / 254)
    }
    found.sorted()
}

@Composable
fun ConnectScreen(
    onConnect: (String) -> Unit,
    onBench: () -> Unit,
    onScanQr: () -> Unit = {},
    onConnectNative: () -> Unit = {},
    connMsg: androidx.compose.runtime.MutableState<String> = androidx.compose.runtime.mutableStateOf(""),
) {
    val ctx = LocalContext.current
    val prefs = remember { ctx.getSharedPreferences("droidweb", Context.MODE_PRIVATE) }
    var server by remember { mutableStateOf(prefs.getString("server", "") ?: "") }
    var token by remember { mutableStateOf(prefs.getString("token", "") ?: "") }
    var qpreset by remember { mutableStateOf(prefs.getString("qpreset", "auto") ?: "auto") }
    var updState by remember { mutableStateOf("Vérification de la version…") }
    val scope0 = rememberCoroutineScope()
    LaunchedEffect(Unit) {
        updState = Updater.statusText(ctx, BuildConfig.VERSION_NAME)
    }
    var scanning by remember { mutableStateOf(false) }
    var scanProgress by remember { mutableStateOf(0) }
    var found by remember { mutableStateOf<List<String>>(emptyList()) }
    val scope = rememberCoroutineScope()

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .padding(24.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(top = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Top
        ) {
            Icon(
                imageVector = Icons.Default.Smartphone,
                contentDescription = null,
                modifier = Modifier.size(72.dp),
                tint = MaterialTheme.colorScheme.primary
            )
            Text(
                text = "DroidWeb Client",
                fontSize = 30.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onBackground
            )
            Text(
                text = "Connectez-vous au vrai Android qui tourne sur votre ordinateur",
                color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.65f),
                fontSize = 14.sp,
                modifier = Modifier.padding(top = 6.dp, bottom = 28.dp)
            )

            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface.copy(alpha = 0.85f)),
                shape = RoundedCornerShape(20.dp)
            ) {
                Column(modifier = Modifier.padding(20.dp)) {
                    OutlinedTextField(
                        value = server,
                        onValueChange = { server = it; prefs.edit().putString("server", it).apply() },
                        label = { Text("Adresse du serveur (IP:port)") },
                        placeholder = { Text("ex. 192.168.1.20:8000") },
                        singleLine = false,
                        maxLines = 3,
                        modifier = Modifier.fillMaxWidth(),
                        leadingIcon = { Icon(Icons.Default.Wifi, null) }
                    )
                    Spacer(Modifier.height(14.dp))
                    Button(
                        onClick = {
                            val s = server.trim().removePrefix("http://").removePrefix("https://").removeSuffix("/")
                            if (s.isNotBlank()) {
                                prefs.edit().putString("server", s).putString("token", token).putString("qpreset", qpreset).apply()
                                // Appairé (token présent) → lecteur NATIF embarqué (vidéo H.264 décodée dans l'app)
                                if (token.isNotBlank()) onConnectNative()
                                else {
                                    // Pas de token → secours : portail web dans la WebView intégrée
                                    val portal = if (s.endsWith(":$PORT")) s.replace(":$PORT", ":$PORTAL_PORT") else s
                                    val t = if (token.isNotBlank()) "&token=$token" else ""
                                    onConnect("https://$portal/?q=$qpreset$t")
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth().padding(vertical = 14.dp),
                        enabled = server.isNotBlank()
                    ) {
                        Icon(Icons.Default.QrCode, null)
                        Spacer(Modifier.width(8.dp))
                        Text(if (token.isNotBlank()) "▶ LANCER L'ANDROID (natif)" else "SE CONNECTER", fontWeight = FontWeight.Bold)
                    }
                    if (token.isNotBlank()) {
                        OutlinedButton(
                            onClick = {
                                val s = server.trim().removePrefix("http://").removePrefix("https://").removeSuffix("/")
                                val portal = if (s.endsWith(":$PORT")) s.replace(":$PORT", ":$PORTAL_PORT") else s
                                onConnect("https://$portal/?q=$qpreset&token=$token")
                            },
                            modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp)
                        ) {
                            Text("🌐 Ouvrir dans le navigateur intégré (secours)", fontSize = 12.sp)
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    OutlinedButton(
                        onClick = onScanQr,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 10.dp)
                    ) {
                        Text("📷 Scanner le QR code affiché sur l'ordinateur (appairage sécurisé)")
                    }
                    if (token.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text("🔐 Appairé (token présent) — connexion chiffrée HTTPS + certificat épinglé.", fontSize = 12.sp, color = MaterialTheme.colorScheme.primary)
                    }
                    if (connMsg.value.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text(connMsg.value, fontSize = 12.sp, color = MaterialTheme.colorScheme.secondary, softWrap = true)
                    }
                    Spacer(Modifier.height(12.dp))
                    Text("Qualité vidéo (mémorisée) :", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(6.dp))
                    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Q_PRESETS.forEach { (key, label) ->
                            OutlinedButton(
                                onClick = { qpreset = key; prefs.edit().putString("qpreset", key).apply() },
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(999.dp)
                            ) {
                                Text(label, fontSize = 12.sp, softWrap = true, maxLines = 2,
                                    color = if (qpreset == key) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f))
                            }
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(
                            onClick = {
                                scanning = true
                                found = emptyList()
                                scope.launch {
                                    val res = withContext(Dispatchers.Default) {
                                        scanNetwork { p -> scanProgress = p }
                                    }
                                    found = res
                                    scanning = false
                                }
                            },
                            modifier = Modifier.weight(1f).padding(vertical = 10.dp),
                            enabled = !scanning
                        ) {
                            if (scanning) {
                                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                                Spacer(Modifier.width(8.dp))
                                Text("Scan $scanProgress%")
                            } else {
                                Icon(Icons.Default.Search, null)
                                Spacer(Modifier.width(6.dp))
                                Text("Scanner mon réseau")
                            }
                        }
                        OutlinedButton(
                            onClick = onBench,
                            modifier = Modifier.weight(1f).padding(vertical = 10.dp)
                        ) { Text("⚡ Tester cet appareil") }
                    }
                    Spacer(Modifier.height(10.dp))
                    OutlinedButton(
                        onClick = {
                            Updater.checkAndOffer(ctx, BuildConfig.VERSION_NAME)
                            scope0.launch { updState = Updater.statusText(ctx, BuildConfig.VERSION_NAME) }
                        },
                        modifier = Modifier.fillMaxWidth().padding(vertical = 10.dp)
                    ) {
                        Icon(Icons.Default.Update, null)
                        Spacer(Modifier.width(6.dp))
                        Text("🔄 Vérifier les mises à jour")
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(updState, fontSize = 12.sp, color = MaterialTheme.colorScheme.secondary)
                    Spacer(Modifier.height(6.dp))
                    androidx.compose.foundation.layout.Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                val v = !Updater.isAuto(ctx)
                                Updater.setAuto(ctx, v)
                            }
                            .padding(vertical = 8.dp)
                    ) {
                        val auto = remember { mutableStateOf(Updater.isAuto(ctx)) }
                        androidx.compose.material3.Checkbox(
                            checked = auto.value,
                            onCheckedChange = { auto.value = it; Updater.setAuto(ctx, it) }
                        )
                        Text(
                            "Mise à jour automatique (télécharge et installe tout seul)",
                            fontSize = 13.sp,
                            softWrap = true,
                            modifier = Modifier.weight(1f),
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.8f)
                        )
                    }
                    if (found.isNotEmpty()) {
                        Spacer(Modifier.height(14.dp))
                        Text("Serveurs trouvés :", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                        LazyColumn(modifier = Modifier.heightIn(max = 160.dp)) {
                            items(found) { f ->
                                Text(
                                    "🖥 $f",
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { server = f; prefs.edit().putString("server", f).apply() }
                                        .padding(vertical = 8.dp),
                                    color = MaterialTheme.colorScheme.secondary,
                                    fontSize = 14.sp
                                )
                            }
                        }
                    }
                    if (scanning && found.isEmpty()) {
                        Spacer(Modifier.height(10.dp))
                        Text("Scan du réseau local en cours…", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f))
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            Text(
                "L'ordinateur et ce téléphone doivent être sur le même Wi-Fi.",
                fontSize = 12.sp,
                softWrap = true,
                color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.5f)
            )
            Spacer(Modifier.height(6.dp))
            Text(
                "DroidWeb Client v${BuildConfig.VERSION_NAME}",
                fontSize = 11.sp,
                color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.35f)
            )
        }
    }
}
