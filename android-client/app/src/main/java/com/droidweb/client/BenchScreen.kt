package com.droidweb.client

import android.app.ActivityManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Environment
import android.os.StatFs
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

data class BenchResult(val label: String, val value: String, val ok: Boolean)

private fun benchCpuInt(): Pair<Long, Long> {
    val t0 = System.nanoTime()
    var x = 0L
    for (i in 0 until 30_000_000L) { x += (i * 3) % 7; x = x xor (x shl 1) }
    return (System.nanoTime() - t0) / 1_000_000 to x
}

private fun benchCpuFloat(): Pair<Long, Double> {
    val t0 = System.nanoTime()
    var x = 0.0
    var i = 0
    while (i < 10_000_000) { x += Math.sqrt(i.toDouble()) * 1.0001; i++ }
    return (System.nanoTime() - t0) / 1_000_000 to x
}

private fun bench2d(): Double {
    val bmp = Bitmap.createBitmap(480, 800, Bitmap.Config.ARGB_8888)
    val c = Canvas(bmp)
    val p = Paint()
    val t0 = System.nanoTime()
    var frames = 0
    while (System.nanoTime() - t0 < 5_000_000_000L) {
        c.drawColor(Color.rgb((frames * 7) % 255, 20, 40))
        for (j in 0 until 60) {
            p.color = Color.rgb((j * 37 + frames) % 255, (j * 53) % 255, (j * 91) % 255)
            c.drawRect((j * 13f) % 480, (j * 29f + frames) % 800, ((j * 13f) % 480) + 40, ((j * 29f + frames) % 800) + 40, p)
        }
        frames++
    }
    return frames / 5.0
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BenchScreen(onBack: () -> Unit) {
    val ctx = LocalContext.current
    var running by remember { mutableStateOf(true) }
    var results by remember { mutableStateOf<List<BenchResult>>(emptyList()) }
    var verdict by remember { mutableStateOf("") }

    LaunchedEffect(Unit) {
        val out = withContext(Dispatchers.Default) {
            val list = mutableListOf<BenchResult>()
            val (intMs, _) = benchCpuInt()
            list.add(BenchResult("Calcul entier (30 M ops)", "$intMs ms", intMs < 4000))
            val (flMs, _) = benchCpuFloat()
            list.add(BenchResult("Calcul flottant (10 M ops)", "$flMs ms", flMs < 4000))
            val rt = Runtime.getRuntime()
            val usedMb = (rt.totalMemory() - rt.freeMemory()) / (1024 * 1024)
            val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val mi = ActivityManager.MemoryInfo()
            am.getMemoryInfo(mi)
            val totalGb = mi.totalMem / (1024.0 * 1024 * 1024)
            list.add(BenchResult("Mémoire vive totale", String.format("%.1f Go", totalGb), totalGb >= 3))
            list.add(BenchResult("Mémoire utilisée par l'app", "$usedMb Mo", usedMb < 512))
            val stat = StatFs(Environment.getDataDirectory().path)
            val freeGb = stat.availableBytes / (1024.0 * 1024 * 1024)
            list.add(BenchResult("Stockage interne libre", String.format("%.1f Go", freeGb), freeGb >= 2))
            val fps = bench2d()
            list.add(BenchResult("Rendu 2D (canvas)", String.format("%.0f images/s", fps), fps >= 30))
            val score = list.count { it.ok }
            val v = when {
                score >= 6 -> "Verdict : appareil puissant — le flux Android sera parfaitement fluide."
                score >= 4 -> "Verdict : appareil correct — le flux Android sera fluide (décodage vidéo matériel)."
                else -> "Verdict : appareil ancien — le flux Android reste utilisable car le décodage vidéo est matériel, mais l'interface peut manquer de réactivité."
            }
            list to v
        }
        results = out.first
        verdict = out.second
        running = false
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Tests de puissance") },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Retour") }
                }
            )
        }
    ) { pad ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(pad)
                .padding(20.dp)
                .verticalScroll(rememberScrollState()),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            if (running) {
                CircularProgressIndicator(modifier = Modifier.size(48.dp))
                Spacer(Modifier.height(16.dp))
                Text("Mesure en cours…", color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.7f))
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth().padding(top = 16.dp))
            } else {
                Text("Résultats", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(12.dp))
                results.forEach { r ->
                    Card(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp),
                        colors = CardDefaults.cardColors(
                            containerColor = if (r.ok) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.5f)
                            else MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.5f)
                        )
                    ) {
                        Row(
                            modifier = Modifier.padding(14.dp).fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(r.label)
                            Text(if (r.ok) "✔ ${r.value}" else "✘ ${r.value}", fontWeight = FontWeight.Bold)
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
                Text(verdict, fontSize = 15.sp, lineHeight = 22.sp)
                Spacer(Modifier.height(20.dp))
                Button(onClick = onBack, modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
                    Text("RETOUR")
                }
            }
        }
    }
}
