package com.droidweb.client

import android.app.AlertDialog
import android.app.DownloadManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.content.FileProvider
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import org.json.JSONObject
import java.io.File
import java.net.URL

/**
 * Mises à jour DroidWeb Client via la dernière release GitHub.
 * - comparaison sémver correcte (1.3.0 vs 1.10.0)
 * - mode AUTO par défaut : télécharge et lance l'installation tout seul, sans rien demander
 * - message clair quand on a déjà la dernière version
 */
object Updater {
    private const val REPO_API = "https://api.github.com/repos/happybug01/DroidWeb/releases/latest"
    private const val PREFS = "droidweb"
    private const val KEY_AUTO = "autoUpdate"
    private const val KEY_OFFERED = "lastOfferedTag"
    private const val KEY_DL = "lastDownloadedTag"

    data class Release(val tag: String, val pageUrl: String, val apkUrl: String?, val notes: String)
    enum class State { A_jour, MAJ_LANCEE, MAJ_DISPO, ERREUR }

    suspend fun latestRelease(): Release? = withContext(Dispatchers.IO) {
        try {
            val conn = URL(REPO_API).openConnection()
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

    /**
     * Vérifie la dernière release. Si une MAJ existe :
     *  - mode auto (défaut) : télécharge + ouvre l'installation automatiquement
     *  - sinon : simple notification « mise à jour disponible »
     * Retourne l'état pour afficher un message clair.
     */
    /**
     * Retourne l'état pour l'UI : "a_jour:vX" | "maj:vX" | "erreur"
     * Mode AUTO : télécharge et ouvre l'installateur automatiquement, UNE SEULE fois par version
     * (mémorisé dans lastDownloadedTag) — plus de boucle si on annule l'installation.
     */
    fun checkAuto(ctx: Context, currentVersion: String): kotlinx.coroutines.Job {
        return MainScope().launch {
            val rel = latestRelease() ?: return@launch
            val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (!isNewer(rel.tag, currentVersion)) {
                prefs.edit().remove(KEY_OFFERED).remove(KEY_DL).apply()
                return@launch
            }
            val alreadyDl = prefs.getString(KEY_DL, null) == rel.tag
            if (isAuto(ctx) && !alreadyDl) {
                prefs.edit().putString(KEY_DL, rel.tag).apply()
                toast(ctx, "⬇ Mise à jour ${rel.tag} : téléchargement automatique…")
                rel.apkUrl?.let { downloadAndAutoInstall(ctx, it, rel.tag) }
            }
        }
    }

    /**
     * 🧹 Supprime les APK de mises à jour téléchargés (Downloads/DroidWeb-Client-*.apk).
     * Appelé au démarrage : si l'app tourne, l'installation précédente est terminée,
     * les fichiers téléchargés ne servent plus → on libère la place.
     */
    fun cleanupDownloadedApks(ctx: Context) {
        MainScope().launch(Dispatchers.IO) {
            try {
                val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                dir.listFiles()?.filter { it.name.startsWith("DroidWeb-Client-") && it.name.endsWith(".apk") }?.forEach {
                    try { if (it.delete()) android.util.Log.i("DroidWeb", "🧹 ${it.name} supprimé (${it.length() / 1e6} Mo libérés)") } catch (_: Exception) {}
                }
            } catch (_: Exception) {}
        }
    }

    /** État clair pour l'affichage : "✔ Dernière version (vX.Y.Z)" ou "⬇ vX.Y.Z disponible". */
    suspend fun statusText(ctx: Context, currentVersion: String): String {
        val rel = latestRelease() ?: return "❓ vérification impossible (hors ligne)"
        return if (!isNewer(rel.tag, currentVersion))
            "✔ Dernière version installée : v${currentVersion.removePrefix("v")}"
        else "⬇ Nouvelle version disponible : ${rel.tag}"
    }

    /** Dialogue manuel (bouton 🔄) avec message clair dans les deux cas. */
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
                .setPositiveButton("Télécharger et installer") { _, _ -> rel.apkUrl?.let { downloadAndAutoInstall(ctx, it, rel.tag) } }
                .setNegativeButton("Plus tard", null)
                .show()
        }
    }

    private fun toast(ctx: Context, msg: String) = MainScope().launch {
        Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show()
    }

    private fun notify(ctx: Context, title: String, text: String) {
        try {
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= 26) {
                nm.createNotificationChannel(NotificationChannel("droidweb-updates", "Mises à jour", NotificationManager.IMPORTANCE_HIGH))
            }
            nm.notify(4242, NotificationCompat.Builder(ctx, "droidweb-updates")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(title).setContentText(text)
                .setAutoCancel(true).build())
        } catch (_: Exception) {}
    }

    /** Télécharge l'APK puis ouvre automatiquement la fenêtre d'installation (aucune action requise). */
    private fun downloadAndAutoInstall(ctx: Context, apkUrl: String, tag: String) {
        val dm = ctx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val file = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "DroidWeb-Client-$tag.apk")
        if (file.exists()) file.delete()
        val req = DownloadManager.Request(Uri.parse(apkUrl))
            .setTitle("DroidWeb Client $tag")
            .setDescription("Mise à jour automatique DroidWeb")
            .setDestinationUri(Uri.fromFile(file))
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setAllowedOverMetered(true)
        val id = dm.enqueue(req)
        MainScope().launch(Dispatchers.IO) {
            while (true) {
                val q = DownloadManager.Query().setFilterById(id)
                dm.query(q).use { c ->
                    if (c.moveToFirst()) {
                        when (c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))) {
                            DownloadManager.STATUS_SUCCESSFUL -> {
                                val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
                                val intent = Intent(Intent.ACTION_VIEW).apply {
                                    setDataAndType(uri, "application/vnd.android.package-archive")
                                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION
                                }
                                ctx.startActivity(intent) // ouvre l'installateur : il ne reste qu'à taper « Installer »
                                withContext(Dispatchers.Main) { notify(ctx, "DroidWeb Client $tag téléchargé", "Touchez pour installer la mise à jour.") }
                                return@launch
                            }
                            DownloadManager.STATUS_FAILED -> return@launch
                        }
                    }
                }
                delay(500)
            }
        }
    }
}
