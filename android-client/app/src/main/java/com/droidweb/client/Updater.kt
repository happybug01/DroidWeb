package com.droidweb.client

import android.app.AlertDialog
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import androidx.core.content.FileProvider
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import org.json.JSONObject
import java.io.File
import java.net.URL

/** Vérification optionnelle des mises à jour via la dernière release GitHub. */
object Updater {
    private const val REPO_API = "https://api.github.com/repos/happybug01/DroidWeb/releases/latest"

    data class Release(val tag: String, val pageUrl: String, val apkUrl: String?)

    suspend fun latestRelease(): Release? = withContext(Dispatchers.IO) {
        try {
            val conn = URL(REPO_API).openConnection()
            conn.setRequestProperty("User-Agent", "DroidWeb-Client")
            conn.connectTimeout = 10000
            conn.readTimeout = 10000
            val rel = JSONObject(conn.getInputStream().bufferedReader().readText())
            val tag = rel.getString("tag_name")
            val page = rel.getString("html_url")
            var apk: String? = null
            val assets = rel.getJSONArray("assets")
            for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                if (a.getString("name") == "DroidWeb-Client.apk") apk = a.getString("browser_download_url")
            }
            Release(tag, page, apk)
        } catch (e: Exception) {
            null
        }
    }

    fun isNewer(tag: String, current: String): Boolean {
        fun t(v: String) = v.removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
        val a = t(tag); val b = t(current)
        for (i in 0..2) if (a[i] != b[i]) return a[i] > b[i]
        return false
    }

    /** Affiche une boîte de dialogue si une nouvelle version existe (jamais forcée). */
    fun checkAndOffer(ctx: Context, currentVersion: String) {
        MainScope().launch {
            val rel = latestRelease() ?: return@launch
            if (!isNewer(rel.tag, currentVersion)) return@launch
            AlertDialog.Builder(ctx)
                .setTitle("🎉 Nouvelle version ${rel.tag}")
                .setMessage("DroidWeb Client ${rel.tag} est disponible (vous avez $currentVersion). Télécharger et installer ?")
                .setPositiveButton("Télécharger") { _, _ -> rel.apkUrl?.let { downloadAndInstall(ctx, it) } }
                .setNegativeButton("Plus tard", null)
                .show()
        }
    }

    private fun downloadAndInstall(ctx: Context, apkUrl: String) {
        val dm = ctx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val req = DownloadManager.Request(Uri.parse(apkUrl))
            .setTitle("DroidWeb Client")
            .setDescription("Mise à jour DroidWeb Client")
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "DroidWeb-Client.apk")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        val id = dm.enqueue(req)
        MainScope().launch {
            while (true) {
                val q = DownloadManager.Query().setFilterById(id)
                dm.query(q).use { c ->
                    if (c.moveToFirst()) {
                        when (c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))) {
                            DownloadManager.STATUS_SUCCESSFUL -> {
                                val file = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "DroidWeb-Client.apk")
                                val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
                                val intent = Intent(Intent.ACTION_VIEW).apply {
                                    setDataAndType(uri, "application/vnd.android.package-archive")
                                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION
                                }
                                ctx.startActivity(intent)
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
