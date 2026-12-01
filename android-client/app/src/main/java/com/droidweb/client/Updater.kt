package com.droidweb.client

import android.app.AlertDialog
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.Environment
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.content.IntentCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.util.ArrayDeque
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Mises à jour DroidWeb Client via la dernière release GitHub.
 *
 * Nouveau système de téléchargement :
 * - téléchargement HTTPS manuel (HttpURLConnection) au lieu de DownloadManager
 *   (DownloadManager échouait silencieusement sur certains appareils)
 * - reprise du téléchargement là où il s'est arrêté (en-tête Range)
 * - 3 tentatives avec backoff
 * - progression en temps réel exposée à l'UI : pourcentage, octets, vitesse (o/s), ETA
 * - barre de progression aussi dans une notification
 * - installation via PackageInstaller avec pourcentage réel (copie dans la session)
 * - suppression des anciennes APK téléchargées (fonctionne bien, conservée)
 * - comparaison sémver correcte (1.10.0 > 1.3.0)
 */
object Updater {
    private const val REPO_API = "https://api.github.com/repos/happybug01/DroidWeb/releases/latest"
    private const val PREFS = "droidweb"
    private const val KEY_AUTO = "autoUpdate"
    private const val KEY_DL = "lastDownloadedTag"
    private const val NOTIF_ID = 4242
    private const val ACTION_INSTALL_RESULT = "com.droidweb.client.INSTALL_RESULT"

    data class Release(val tag: String, val pageUrl: String, val apkUrl: String?, val notes: String)

    // ---------- Progression observable par l'UI ----------
    enum class Phase { DOWNLOAD, INSTALL, DONE, ERROR }
    data class Progress(
        val phase: Phase,
        val percent: Int,
        val downloaded: Long,
        val total: Long,      // -1 si inconnu
        val speedBps: Long,   // octets/s
        val etaSec: Long,     // -1 si inconnu
        val message: String
    )
    val progress = MutableStateFlow<Progress?>(null)
    private val cancelFlag = AtomicBoolean(false)

    /** Annule le téléchargement / l'installation en cours. */
    fun cancelUpdate() { cancelFlag.set(true) }

    // ---------- Mise en forme ----------
    fun fmtBytes(b: Long): String = when {
        b >= 1_000_000_000 -> "%.1f Go".format(b / 1e9)
        b >= 1_000_000 -> "%.1f Mo".format(b / 1e6)
        b >= 1_000 -> "%.1f Ko".format(b / 1e3)
        else -> "$b o"
    }
    fun fmtSpeed(s: Long): String = fmtBytes(s) + "/s"
    fun fmtEta(sec: Long): String = when {
        sec < 0 -> "calcul…"
        sec < 60 -> "${sec} s"
        else -> "${sec / 60} min ${sec % 60} s"
    }

    // ---------- API release ----------
    suspend fun latestRelease(): Release? = withContext(Dispatchers.IO) {
        try {
            val conn = URL(REPO_API).openConnection() as HttpURLConnection
            conn.setRequestProperty("User-Agent", "DroidWeb-Client")
            conn.connectTimeout = 10000
            conn.readTimeout = 10000
            val rel = JSONObject(conn.getInputStream().bufferedReader().readText())
            val tag = rel.getString("tag_name")
            val page = rel.getString("html_url")
            val notes = rel.optString("body", "")
            var apk: String? = null
            val assets = rel.getJSONArray("assets")
            for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                if (a.getString("name") == "DroidWeb-Client.apk") apk = a.getString("browser_download_url")
            }
            Release(tag, page, apk, notes)
        } catch (e: Exception) { null }
    }

    /** Comparaison sémver : v1.10.0 > v1.3.0 (pas une comparaison de chaînes). */
    fun isNewer(tag: String, current: String): Boolean {
        fun parts(v: String) = v.removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
        val a = parts(tag); val b = parts(current)
        for (i in 0 until maxOf(a.size, b.size)) {
            val x = a.getOrElse(i) { 0 }; val y = b.getOrElse(i) { 0 }
            if (x != y) return x > y
        }
        return false
    }

    fun isAuto(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_AUTO, true)
    fun setAuto(ctx: Context, v: Boolean) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_AUTO, v).apply()

    /** État clair pour l'affichage : "✔ Dernière version (vX.Y.Z)" ou "⬇ vX.Y.Z disponible". */
    suspend fun statusText(ctx: Context, currentVersion: String): String {
        val rel = latestRelease() ?: return "❓ vérification impossible (hors ligne)"
        return if (!isNewer(rel.tag, currentVersion))
            "✔ Dernière version installée : v${currentVersion.removePrefix("v")}"
        else "⬇ Nouvelle version disponible : ${rel.tag}"
    }

    /**
     * Mode AUTO : télécharge et installe tout seul, UNE SEULE fois par version
     * (mémorisé dans lastDownloadedTag). En cas d'échec, la marque est supprimée
     * pour réessayer au prochain démarrage.
     */
    fun checkAuto(ctx: Context, currentVersion: String): kotlinx.coroutines.Job {
        return MainScope().launch {
            val rel = latestRelease() ?: return@launch
            val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (!isNewer(rel.tag, currentVersion)) {
                prefs.edit().remove(KEY_DL).apply()
                return@launch
            }
            if (prefs.getString(KEY_DL, null) == rel.tag) return@launch
            if (isAuto(ctx) && rel.apkUrl != null) {
                prefs.edit().putString(KEY_DL, rel.tag).apply()
                toast(ctx, "⬇ Mise à jour ${rel.tag} : téléchargement automatique…")
                downloadAndInstall(ctx, rel)
            }
        }
    }

    /** Dialogue manuel (bouton 🔄). */
    fun checkAndOffer(ctx: Context, currentVersion: String) {
        MainScope().launch {
            val rel = latestRelease()
            if (rel == null) {
                AlertDialog.Builder(ctx).setTitle("Mise à jour").setMessage("Vérification impossible (hors ligne ?).").setPositiveButton("OK", null).show()
                return@launch
            }
            if (!isNewer(rel.tag, currentVersion)) {
                AlertDialog.Builder(ctx)
                    .setTitle("✔ À jour")
                    .setMessage("Vous avez déjà la dernière version de DroidWeb Client (${currentVersion.removePrefix("v")}). Aucune mise à jour à télécharger.")
                    .setPositiveButton("OK", null).show()
                return@launch
            }
            AlertDialog.Builder(ctx)
                .setTitle("🎉 Nouvelle version ${rel.tag}")
                .setMessage("Vous avez ${currentVersion.removePrefix("v")}. Télécharger et installer ${rel.tag} maintenant ?\n(Réglage « mise à jour automatique » : ${if (isAuto(ctx)) "activé" else "désactivé"})")
                .setPositiveButton("Télécharger et installer") { _, _ ->
                    if (rel.apkUrl != null) {
                        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_DL, rel.tag).apply()
                        downloadAndInstall(ctx, rel)
                    }
                }
                .setNegativeButton("Plus tard", null)
                .show()
        }
    }

    /**
     * 🧹 Supprime les APK de mises à jour téléchargés (dir app + ancien dossier Downloads public).
     * Appelé au démarrage : si l'app tourne, l'installation précédente est terminée,
     * les fichiers téléchargés ne servent plus → on libère la place.
     */
    fun cleanupDownloadedApks(ctx: Context) {
        MainScope().launch(Dispatchers.IO) {
            val dirs = mutableListOf<File>()
            ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.let { dirs.add(it) }
            try { dirs.add(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)) } catch (_: Exception) {}
            for (dir in dirs) {
                try {
                    dir.listFiles()?.filter { it.name.startsWith("DroidWeb-Client-") && it.name.endsWith(".apk") }?.forEach {
                        try { if (it.delete()) android.util.Log.i("DroidWeb", "🧹 ${it.name} supprimé (${it.length() / 1e6} Mo libérés)") } catch (_: Exception) {}
                    }
                } catch (_: Exception) {}
            }
        }
    }

    // ---------- Téléchargement + installation ----------

    private fun downloadFile(ctx: Context, tag: String): File {
        val dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: ctx.filesDir
        dir.mkdirs()
        return File(dir, "DroidWeb-Client-$tag.apk")
    }

    /** Télécharge + installe, en publiant la progression dans [progress]. */
    fun downloadAndInstall(ctx: Context, rel: Release) {
        val apkUrl = rel.apkUrl ?: run {
            progress.value = Progress(Phase.ERROR, 0, 0, -1, 0, -1, "❌ APK introuvable dans la release ${rel.tag}")
            return
        }
        cancelFlag.set(false)
        MainScope().launch {
            val file = downloadFile(ctx, rel.tag)
            try {
                val total = withContext(Dispatchers.IO) { downloadApk(ctx, apkUrl, rel.tag, file) }
                if (total > 0 && file.length() != total) throw IOException("Téléchargement incomplet (${file.length()}/$total o)")
                progress.value = Progress(Phase.INSTALL, 0, 0, file.length(), 0, -1, "📦 Installation de ${rel.tag}…")
                withContext(Dispatchers.IO) { installApk(ctx, file, rel.tag) }
                progress.value = Progress(Phase.DONE, 100, file.length(), file.length(), 0, 0, "✔ ${rel.tag} téléchargée et installation lancée. L'appli se relancera toute seule.")
                notifyDone(ctx, rel.tag)
            } catch (e: CancellationException) {
                progress.value = Progress(Phase.ERROR, 0, 0, -1, 0, -1, "⏹ Mise à jour annulée.")
            } catch (e: Exception) {
                android.util.Log.e("DroidWeb", "❌ MAJ échouée", e)
                progress.value = Progress(Phase.ERROR, 0, 0, -1, 0, -1, "❌ Échec de la mise à jour : ${e.message ?: e.javaClass.simpleName}. Nouvel essai au prochain démarrage.")
                // on retire la marque pour réessayer au prochain lancement
                ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY_DL).apply()
            } finally {
                cancelNotification(ctx)
            }
        }
    }

    /** Connexion HTTPS en suivant les redirections manuellement (Range conservé). */
    private fun connect(url: String, rangeFrom: Long): Pair<HttpURLConnection, Int> {
        var u = url
        var conn: HttpURLConnection? = null
        var code = 0
        for (i in 0..5) {
            conn = (URL(u).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 15000
                readTimeout = 30000
                setRequestProperty("User-Agent", "DroidWeb-Client")
                setRequestProperty("Accept", "application/vnd.android.package-archive, */*")
                if (rangeFrom > 0) setRequestProperty("Range", "bytes=$rangeFrom-")
            }
            conn.connect()
            code = conn.responseCode
            if (code in 300..399) {
                val loc = conn.getHeaderField("Location")
                conn.disconnect()
                if (loc == null) break
                u = URL(URL(u), loc).toString()
                continue
            }
            break
        }
        return Pair(conn!!, code)
    }

    /**
     * Téléchargement avec reprise (Range) et 3 tentatives.
     * Publie la progression (%, octets, vitesse, ETA) dans [progress] et la notification.
     * Retourne la taille totale attendue (-1 si inconnue).
     */
    private suspend fun downloadApk(ctx: Context, apkUrl: String, tag: String, file: File): Long {
        var attempt = 0
        while (true) {
            attempt++
            try {
                var downloaded = if (file.exists()) file.length() else 0L
                val (conn, code) = connect(apkUrl, downloaded)
                if (code != 200 && code != 206) throw IOException("HTTP $code")
                val total: Long = when (code) {
                    206 -> conn.getHeaderField("Content-Range")?.substringAfterLast('/')?.toLongOrNull() ?: -1L
                    else -> if (conn.contentLengthLong > 0) conn.contentLengthLong else -1L
                }
                if (code == 200 && downloaded > 0) {
                    // le serveur ignore Range : on repart de zéro
                    file.delete(); downloaded = 0L
                }
                conn.getInputStream().use { input ->
                    RandomAccessFile(file, "rw").use { raf ->
                        if (code == 206 && downloaded > 0) raf.seek(downloaded) else { raf.setLength(0); downloaded = 0L }
                        val buf = ByteArray(64 * 1024)
                        val samples = ArrayDeque<Pair<Long, Long>>() // (nanoTime, octets cumulés)
                        var lastEmit = 0L
                        var lastNotify = 0L
                        var read = downloaded
                        while (true) {
                            if (cancelFlag.get()) throw CancellationException("annulé par l'utilisateur")
                            val n = input.read(buf)
                            if (n == -1) break
                            raf.write(buf, 0, n)
                            read += n
                            val now = System.nanoTime()
                            samples.addLast(now to read)
                            while (samples.size > 2 && now - samples.first.first > 2_000_000_000L) samples.removeFirst()
                            if (now - lastEmit > 150_000_000L) {
                                lastEmit = now
                                val speed = if (samples.size >= 2) {
                                    val dt = (samples.last.first - samples.first.first).coerceAtLeast(1L)
                                    (samples.last.second - samples.first.second) * 1_000_000_000L / dt
                                } else 0L
                                val pct = if (total > 0) (read * 100 / total).toInt().coerceIn(0, 99) else 0
                                val eta = if (speed > 0 && total > 0) ((total - read) / speed).toLong() else -1L
                                progress.value = Progress(Phase.DOWNLOAD, pct, read, total, speed, eta, "⬇ Téléchargement de $tag…")
                                if (now - lastNotify > 500_000_000L) {
                                    lastNotify = now
                                    notifyProgress(ctx, tag, pct, read, total, speed, eta)
                                }
                            }
                        }
                        raf.fd.sync()
                        progress.value = Progress(Phase.DOWNLOAD, 100, read, if (total > 0) total else read, 0, 0, "⬇ $tag téléchargée (${fmtBytes(read)})")
                        return total
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (attempt >= 3) throw e
                android.util.Log.w("DroidWeb", "⚠ tentative $attempt échouée, nouvel essai…", e)
                delay(1000L * attempt)
                // la reprise se fera depuis la taille actuelle du fichier
            }
        }
    }

    /**
     * Installation via PackageInstaller : on copie l'APK dans la session en publiant
     * le pourcentage réel, puis on commit. Le système Android affiche ensuite sa propre
     * progression dans son installateur.
     */
    private suspend fun installApk(ctx: Context, file: File, tag: String) {
        val pm = ctx.packageManager
        val installer = pm.packageInstaller
        val result = CompletableDeferred<String>()

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                    PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                        val activityIntent = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
                        activityIntent?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        if (activityIntent != null) {
                            try { c.startActivity(activityIntent) } catch (_: Exception) {}
                        }
                        progress.value = Progress(Phase.INSTALL, 100, file.length(), file.length(), 0, -1, "📦 Android finalise l'installation de $tag… (validez « Installer »)")
                    }
                    PackageInstaller.STATUS_SUCCESS -> result.complete("OK")
                    else -> result.complete("ERR:${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "code ${intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -1)}"}")
                }
            }
        }
        ContextCompat.registerReceiver(ctx, receiver, IntentFilter(ACTION_INSTALL_RESULT), ContextCompat.RECEIVER_NOT_EXPORTED)
        try {
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(ctx.packageName)
            val sessionId = installer.createSession(params)
            val session = installer.openSession(sessionId)
            try {
                val total = file.length()
                var written = 0L
                var lastEmit = 0L
                session.openWrite("droidweb_update", 0, total).use { out ->
                    FileInputStream(file).use { input ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            if (cancelFlag.get()) { session.abandon(); throw CancellationException("annulé par l'utilisateur") }
                            val n = input.read(buf)
                            if (n == -1) break
                            out.write(buf, 0, n)
                            written += n
                            val now = System.nanoTime()
                            if (now - lastEmit > 150_000_000L) {
                                lastEmit = now
                                val pct = (written * 100 / total).toInt().coerceIn(0, 99)
                                progress.value = Progress(Phase.INSTALL, pct, written, total, 0, -1, "📦 Installation de $tag… $pct%")
                            }
                        }
                        out.flush()
                    }
                }
                val piIntent = Intent(ACTION_INSTALL_RESULT).setPackage(ctx.packageName)
                val sender = PendingIntent.getBroadcast(ctx, sessionId, piIntent, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                session.commit(sender.intentSender)
            } catch (e: Exception) {
                try { session.abandon() } catch (_: Exception) {}
                throw e
            }
            // attend le résultat (l'installation elle-même est faite par le système)
            when (val r = result.await()) {
                "OK" -> {}
                else -> throw IOException("Installation refusée par le système ($r)")
            }
        } catch (e: Exception) {
            // Fallback : installateur classique via FileProvider
            android.util.Log.w("DroidWeb", "PackageInstaller indisponible, fallback ACTION_VIEW", e)
            val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION
            }
            ctx.startActivity(intent)
        } finally {
            try { ctx.unregisterReceiver(receiver) } catch (_: Exception) {}
        }
    }

    // ---------- Notifications ----------

    private fun nm(ctx: Context) = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    private fun ensureChannel(ctx: Context) {
        if (Build.VERSION.SDK_INT >= 26) {
            nm(ctx).createNotificationChannel(NotificationChannel("droidweb-updates", "Mises à jour", NotificationManager.IMPORTANCE_HIGH))
        }
    }

    private fun notifyProgress(ctx: Context, tag: String, pct: Int, done: Long, total: Long, speed: Long, eta: Long) {
        try {
            ensureChannel(ctx)
            val txt = buildString {
                append("$pct% — ${fmtBytes(done)}")
                if (total > 0) append(" / ${fmtBytes(total)}")
                append(" — ${fmtSpeed(speed)}")
                if (eta >= 0) append(" — reste ~${fmtEta(eta)}")
            }
            nm(ctx).notify(NOTIF_ID, NotificationCompat.Builder(ctx, "droidweb-updates")
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle("⬇ DroidWeb Client $tag")
                .setContentText(txt)
                .setProgress(100, pct, total <= 0)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build())
        } catch (_: Exception) {}
    }

    private fun notifyDone(ctx: Context, tag: String) {
        try {
            ensureChannel(ctx)
            nm(ctx).notify(NOTIF_ID, NotificationCompat.Builder(ctx, "droidweb-updates")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("✔ DroidWeb Client $tag prête")
                .setContentText("Mise à jour téléchargée et installation lancée.")
                .setAutoCancel(true)
                .build())
        } catch (_: Exception) {}
    }

    private fun cancelNotification(ctx: Context) {
        try {
            if (progress.value?.phase == Phase.DOWNLOAD || progress.value?.phase == Phase.INSTALL) return
            nm(ctx).cancel(NOTIF_ID)
        } catch (_: Exception) {}
    }

    private fun toast(ctx: Context, msg: String) = MainScope().launch {
        Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show()
    }
}
