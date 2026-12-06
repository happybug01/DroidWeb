package com.droidweb.client

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView

/** Empreinte SHA-256 (base64) du certificat présenté par le serveur HTTPS. */
private fun serverFingerprint(pageUrl: String): String? {
    return try {
        val u = java.net.URL(pageUrl)
        if (!u.protocol.equals("https", ignoreCase = true)) return null
        val port = if (u.port > 0) u.port else 443
        // La chaîne auto-signée du serveur LAN ne peut pas être validée par les CA système.
        // Ce trust manager ne sert qu'à lire la clé : la navigation reste conditionnée au pin.
        val trustAll = object : javax.net.ssl.X509TrustManager {
            override fun checkClientTrusted(chain: Array<out java.security.cert.X509Certificate>?, authType: String?) {}
            override fun checkServerTrusted(chain: Array<out java.security.cert.X509Certificate>?, authType: String?) {}
            override fun getAcceptedIssuers(): Array<java.security.cert.X509Certificate> = emptyArray()
        }
        val context = javax.net.ssl.SSLContext.getInstance("TLS")
        val trustManagers = arrayOf<javax.net.ssl.TrustManager>(trustAll)
        context.init(null, trustManagers, java.security.SecureRandom())
        (context.socketFactory.createSocket(u.host, port) as javax.net.ssl.SSLSocket).use { s ->
            s.startHandshake()
            val cert = s.session.peerCertificates.firstOrNull() as? java.security.cert.X509Certificate ?: return null
            val md = java.security.MessageDigest.getInstance("SHA-256")
            // Hash de la CLÉ PUBLIQUE (SPKI) — même format que le pin OkHttp du lecteur natif
            "sha256/" + android.util.Base64.encodeToString(md.digest(cert.publicKey.encoded), android.util.Base64.NO_WRAP)
        }
    } catch (_: Exception) { null }
}

private fun sameHttpsOrigin(pageUrl: String, errorUrl: String?): Boolean {
    if (errorUrl.isNullOrBlank()) return false
    return try {
        val expected = java.net.URL(pageUrl)
        val actual = java.net.URL(errorUrl)
        fun effectivePort(url: java.net.URL) = if (url.port >= 0) url.port else 443
        expected.protocol.equals("https", ignoreCase = true) &&
            actual.protocol.equals("https", ignoreCase = true) &&
            expected.host.equals(actual.host, ignoreCase = true) &&
            effectivePort(expected) == effectivePort(actual)
    } catch (_: Exception) { false }
}

@SuppressLint("SetJavaScriptEnabled")
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlayerScreen(url: String, onExit: () -> Unit) {
    val ctx = LocalContext.current
    var loading by remember { mutableStateOf(true) }
    var title by remember { mutableStateOf(url) }
    val webView = remember {
        WebView(ctx).apply {
            settings.javaScriptEnabled = true
            // Accessibilité : suit la taille de police système (Réglages > Affichage > Taille de police)
            try { settings.textZoom = (ctx.resources.configuration.fontScale * 100).toInt().coerceIn(50, 300) } catch (_: Exception) {}
            settings.domStorageEnabled = true
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            settings.setSupportZoom(true)
            settings.builtInZoomControls = true
            settings.displayZoomControls = false
            webViewClient = object : WebViewClient() {
                override fun onPageStarted(view: WebView?, u: String?, favicon: Bitmap?) { loading = true }
                override fun onPageFinished(view: WebView?, u: String?) { loading = false; u?.let { title = it } }
                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                    val u = request?.url?.toString() ?: return false
                    if (u.startsWith("http://") || u.startsWith("https://")) { view?.loadUrl(u); return true }
                    Toast.makeText(ctx, "Lien externe bloqué : $u", Toast.LENGTH_SHORT).show()
                    return true
                }
                // Pinning du certificat : on n'accepte que l'empreinte SHA-256 connue (lue dans le QR d'appairage)
                override fun onReceivedSslError(view: WebView?, handler: android.webkit.SslErrorHandler?, error: android.net.http.SslError?) {
                    val expected = ctx.getSharedPreferences("droidweb", android.content.Context.MODE_PRIVATE).getString("fp", null)
                    val sameOrigin = sameHttpsOrigin(url, error?.url)
                    val actual = if (sameOrigin) serverFingerprint(url) else null
                    if (!expected.isNullOrBlank() && sameOrigin && actual != null && expected == actual) {
                        handler?.proceed() // certificat auto-signé, mais clé publique épinglée via le QR
                    } else {
                        handler?.cancel() // fail closed : jamais de secret sur un certificat non épinglé
                        Toast.makeText(ctx, "🔒 Certificat refusé : épingle absente ou empreinte inconnue.", Toast.LENGTH_LONG).show()
                    }
                }
            }
            webChromeClient = WebChromeClient()
            loadUrl(url)
        }
    }

    BackHandler {
        if (webView.canGoBack()) webView.goBack() else onExit()
    }

    DisposableEffect(Unit) {
        onDispose { webView.destroy() }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(title, maxLines = 1) },
                navigationIcon = {
                    IconButton(onClick = { if (webView.canGoBack()) webView.goBack() else onExit() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, "Retour")
                    }
                }
            )
        }
    ) { pad ->
        Column(modifier = Modifier.fillMaxSize().padding(pad)) {
            if (loading) LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            AndroidView(
                factory = { webView },
                modifier = Modifier.fillMaxSize()
            )
        }
    }
}
