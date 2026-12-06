package com.droidweb.client

// FIX v1.11.2 : la SurfaceView est TOUJOURS créée (sinon player.start() n'est jamais
// appelé car videoW/videoH ne sont connus qu'après la première frame décodée →
// blocage à « Connexion… 5 % »). Ratio 9:19.5 par défaut tant que la taille est inconnue.
// Voir le bloc « Écran vidéo » plus bas pour le détail du changement.

import android.Manifest
import android.content.pm.PackageManager
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MicOff
import androidx.compose.material.icons.filled.PowerSettingsNew
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Apps
import androidx.compose.material.icons.filled.VolumeUp

@Composable
fun NativePlayerScreen(
    host: String,
    portalPort: Int,
    streamPort: Int,
    udid: String,
    token: String,
    fp: String,
    qpreset: String = "auto",
    viaPortal: Boolean = false,
    deviceId: String = "",
    deviceKey: String = "",
    onExit: () -> Unit,
) {
    val ctx = LocalContext.current
    val player = remember { NativePlayer(host, streamPort, portalPort, udid, token, fp, qpreset, viaPortal, deviceId, deviceKey) }
    val ui by player.ui.collectAsState()
    var started by remember { mutableStateOf(false) }
    var micOn by remember { mutableStateOf(false) }
    var showVol by remember { mutableStateOf(false) }
    var volume by remember { mutableStateOf(1f) }

    val micPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) { micOn = true; player.startMic() } else micOn = false
    }

    DisposableEffect(Unit) {
        onDispose { player.stop() }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .padding(12.dp)
    ) {
        // Barre du haut
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            IconButton(onClick = onExit) { Icon(Icons.Default.Close, "Quitter", tint = MaterialTheme.colorScheme.onBackground) }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    "DroidWeb — ${ui.device.ifBlank { udid }}",
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.sp,
                    color = MaterialTheme.colorScheme.onBackground,
                    maxLines = 1
                )
                Text(
                    when (ui.conn) {
                        NativePlayer.ConnState.CONNECTED -> "🟢 Connecté ${if (ui.audio) "· 🔊 audio" else ""}${if (ui.videoW > 0) " · ${ui.videoW}×${ui.videoH}" else ""}"
                        NativePlayer.ConnState.CONNECTING -> "🟡 Connexion…"
                        NativePlayer.ConnState.RECONNECTING -> "🟡 Reconnexion…"
                        NativePlayer.ConnState.ERROR -> "🔴 ${ui.error ?: "erreur"}"
                    },
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.65f),
                    maxLines = 2
                )
            }
            IconButton(onClick = {
                if (micOn) { micOn = false; player.stopMic() }
                else if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    micOn = true; player.startMic()
                } else micPerm.launch(Manifest.permission.RECORD_AUDIO)
            }) {
                Icon(if (micOn) Icons.Default.Mic else Icons.Default.MicOff, "Micro", tint = if (micOn) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onBackground)
            }
            IconButton(onClick = { showVol = !showVol }) {
                Icon(Icons.Default.VolumeUp, "Volume", tint = MaterialTheme.colorScheme.onBackground)
            }
        }
        if (showVol) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
                Text("🔊", fontSize = 14.sp)
                Slider(
                    value = volume,
                    onValueChange = { volume = it; player.setVolume(it) },
                    modifier = Modifier.weight(1f).padding(horizontal = 8.dp)
                )
                Text("${(volume * 100).toInt()}%", fontSize = 12.sp, color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.7f))
            }
        }

        // Écran vidéo
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentAlignment = Alignment.Center
        ) {
            AndroidView(
                factory = { c ->
                    SurfaceView(c).apply {
                        holder.addCallback(object : SurfaceHolder.Callback {
                            override fun surfaceCreated(h: SurfaceHolder) {
                                player.attachSurface(h.surface)
                                if (!started) { started = true; player.start() }
                            }
                            override fun surfaceChanged(h: SurfaceHolder, f: Int, w: Int, hh: Int) {}
                            override fun surfaceDestroyed(h: SurfaceHolder) { player.detachSurface(h.surface) }
                        })
                        setOnTouchListener { v, ev ->
                            val vw = ui.videoW; val vh = ui.videoH
                            if (vw > 0 && vh > 0 && v.width > 0 && v.height > 0) {
                                val scale = minOf(v.width.toFloat() / vw, v.height.toFloat() / vh)
                                val ox = (v.width - vw * scale) / 2f
                                val oy = (v.height - vh * scale) / 2f
                                val x = ((ev.x - ox) / scale).toInt().coerceIn(0, vw - 1)
                                val y = ((ev.y - oy) / scale).toInt().coerceIn(0, vh - 1)
                                when (ev.actionMasked) {
                                    MotionEvent.ACTION_DOWN -> player.sendTouch(ScrcpyProto.ACTION_DOWN, x, y, ScrcpyProto.BUTTON_PRIMARY)
                                    MotionEvent.ACTION_MOVE -> player.sendTouch(ScrcpyProto.ACTION_MOVE, x, y, ScrcpyProto.BUTTON_PRIMARY)
                                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> player.sendTouch(ScrcpyProto.ACTION_UP, x, y, 0)
                                    MotionEvent.ACTION_SCROLL -> player.sendScroll(x, y, 0, (-ev.getAxisValue(MotionEvent.AXIS_VSCROLL) * 100).toInt())
                                }
                            }
                            true
                        }
                    }
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(if (ui.videoW > 0 && ui.videoH > 0) ui.videoW.toFloat() / ui.videoH.toFloat() else 9f / 19.5f)
                    .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(12.dp))
            )
            if (ui.videoW == 0 || ui.videoH == 0) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.size(12.dp))
                    Text(ui.step.ifBlank { "Connexion à l'Android de l'ordinateur…" }, fontSize = 14.sp, color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.7f))
                    Spacer(Modifier.size(8.dp))
                    androidx.compose.material3.LinearProgressIndicator(
                        progress = { (ui.progress.coerceIn(0, 100)) / 100f },
                        modifier = Modifier.fillMaxWidth(0.7f)
                    )
                    Text("${ui.progress} %", fontSize = 12.sp, color = MaterialTheme.colorScheme.secondary)
                    if (ui.dbg.isNotBlank()) Text(ui.dbg, fontSize = 10.sp, color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.5f))
                    if (ui.noVideo) {
                        Spacer(Modifier.size(8.dp))
                        Text(
                            "⚠ Connecté mais aucune image reçue : l'encodeur vidéo de l'émulateur a peut-être échoué. Redémarrez l'Android dans l'app PC.",
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.error
                        )
                    }
                }
            }
            if (ui.conn != NativePlayer.ConnState.CONNECTED) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(MaterialTheme.colorScheme.background.copy(alpha = 0.55f)),
                    contentAlignment = Alignment.Center
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
                        Spacer(Modifier.size(10.dp))
                        Text(
                            if (ui.conn == NativePlayer.ConnState.ERROR) "🔴 ${ui.error ?: "Connexion perdue"}" else "${ui.step} — ${ui.progress} %",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onBackground,
                            softWrap = true
                        )
                    }
                }
            }
        }

        // Barre de touches Android
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(top = 8.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedButton(onClick = { player.sendKey(ScrcpyProto.KEY_BACK) }, shape = RoundedCornerShape(999.dp)) {
                Icon(Icons.Default.ArrowBack, null); Spacer(Modifier.width(4.dp)); Text("Retour", fontSize = 12.sp)
            }
            OutlinedButton(onClick = { player.sendKey(ScrcpyProto.KEY_HOME) }, shape = RoundedCornerShape(999.dp)) {
                Icon(Icons.Default.Home, null); Spacer(Modifier.width(4.dp)); Text("Accueil", fontSize = 12.sp)
            }
            OutlinedButton(onClick = { player.sendKey(ScrcpyProto.KEY_APP_SWITCH) }, shape = RoundedCornerShape(999.dp)) {
                Icon(Icons.Default.Apps, null); Spacer(Modifier.width(4.dp)); Text("Récentes", fontSize = 12.sp)
            }
            OutlinedButton(onClick = { player.sendKey(ScrcpyProto.KEY_POWER) }, shape = RoundedCornerShape(999.dp)) {
                Icon(Icons.Default.PowerSettingsNew, null); Spacer(Modifier.width(4.dp)); Text("Veille", fontSize = 12.sp)
            }
        }
        Spacer(Modifier.size(6.dp))
        Button(onClick = onExit, modifier = Modifier.fillMaxWidth()) { Text("✕ Quitter l'Android", fontSize = 13.sp) }
    }
}
