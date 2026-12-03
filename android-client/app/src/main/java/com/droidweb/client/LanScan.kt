package com.droidweb.client

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/** Un ordinateur DroidWeb trouvé sur le réseau local. */
data class LanServer(
    val host: String,
    val version: String,
    val token: String,
    val fp: String,
    val streamPort: Int,
    val deviceId: String = "",
    val deviceKey: String = "",
)

/** Auth par appareil appairé : HMAC-SHA256(deviceKey, "droidweb-v1:"+deviceId+":"+ts) en base64url. */
fun deviceAuthHeaders(deviceId: String, deviceKey: String): Map<String, String> {
    val ts = System.currentTimeMillis()
    val mac = javax.crypto.Mac.getInstance("HmacSHA256")
    mac.init(javax.crypto.spec.SecretKeySpec(deviceKey.toByteArray(Charsets.UTF_8), "HmacSHA256"))
    val h = mac.doFinal("droidweb-v1:$deviceId:$ts".toByteArray(Charsets.UTF_8))
    return mapOf(
        "x-droidweb-device" to deviceId,
        "x-droidweb-ts" to ts.toString(),
        "x-droidweb-auth" to android.util.Base64.encodeToString(h, android.util.Base64.NO_WRAP or android.util.Base64.URL_SAFE),
    )
}

/**
 * Scan du réseau local (même Wi-Fi) à la recherche d'un ordinateur DroidWeb.
 * Étape 1 : sonde TCP rapide du port portail (8001) sur le /24.
 * Étape 2 : GET https://IP:8001/api/discover (identification) puis /api/pairinfo
 *           (token + empreinte certificat — mêmes infos que le QR code).
 * Le client HTTPS de sonde accepte tout certificat : on ne connaît pas encore
 * l'empreinte à ce stade. Le vrai flux vidéo utilisera, lui, le certificat ÉPINGLÉ.
 */
object LanScan {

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

    private val trustAllClient: OkHttpClient by lazy {
        val tm = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        val sc = SSLContext.getInstance("TLS")
        sc.init(null, arrayOf(tm), SecureRandom())
        OkHttpClient.Builder()
            .sslSocketFactory(sc.socketFactory, tm)
            .hostnameVerifier { _, _ -> true }
            .connectTimeout(900, TimeUnit.MILLISECONDS)
            .readTimeout(1500, TimeUnit.MILLISECONDS)
            .build()
    }

    /**
     * Récupère l'appairage (token + empreinte SPKI du certificat) d'un serveur DroidWeb connu.
     * Client HTTPS trust-all : on ne connaît pas encore l'empreinte à ce stade (TOFU sur le LAN,
     * même périmètre de confiance que le QR code). Utilisé pour l'auto-réparation du pinning.
     */
    fun pairInfo(host: String, portalPort: Int = 8001): LanServer? {
        val portPart = if (portalPort == 443) "" else ":$portalPort"
        val d = getJson(trustAllClient, "https://$host$portPart/api/discover") ?: return null
        if (d.optString("app") != "DroidWeb") return null
        // pairinfo peut être 403 (mode Internet) : on accepte quand même, token vide
        val pj = getJson(trustAllClient, "https://$host$portPart/api/pairinfo")
        return LanServer(
            host = host,
            version = d.optString("version", pj?.optString("version", "?") ?: "?"),
            token = pj?.optString("token", "") ?: "",
            fp = pj?.optString("fp", "") ?: "",
            streamPort = pj?.optInt("streamPort", d.optInt("streamPort", 8000)) ?: d.optInt("streamPort", 8000),
            deviceId = pj?.optString("deviceId", "") ?: "",
            deviceKey = pj?.optString("deviceKey", "") ?: "",
        )
    }

    /**
     * Empreinte SPKI réelle du certificat présenté par host:port (handshake TLS trust-all).
     * Format OkHttp : sha256/<base64(SHA-256(publicKey.encoded))>.
     */
    fun spkiOf(host: String, port: Int): String? {
        return try {
            val tm = object : X509TrustManager {
                override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
                override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
                override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
            }
            val sc = SSLContext.getInstance("TLS")
            sc.init(null, arrayOf(tm), SecureRandom())
            (sc.socketFactory.createSocket(host, port) as javax.net.ssl.SSLSocket).use { s ->
                s.soTimeout = 3000
                s.startHandshake()
                val cert = s.session.peerCertificates.firstOrNull() as? X509Certificate ?: return null
                val md = java.security.MessageDigest.getInstance("SHA-256")
                "sha256/" + android.util.Base64.encodeToString(md.digest(cert.publicKey.encoded), android.util.Base64.NO_WRAP)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun getJson(client: OkHttpClient, url: String): JSONObject? {
        try {
            client.newCall(Request.Builder().url(url).build()).execute().use { r ->
                if (!r.isSuccessful) return null
                val body = r.body?.string() ?: return null
                return JSONObject(body)
            }
        } catch (_: Exception) {
            return null
        }
    }

    suspend fun scan(portalPort: Int = 8001, onProgress: (Int) -> Unit): List<LanServer> =
        withContext(Dispatchers.IO) {
            val ip = localIpv4() ?: return@withContext emptyList()
            val prefix = ip.substringBeforeLast('.')

            // Étape 1 : quels hôtes ont le port portail ouvert ?
            val open = Collections.synchronizedList(mutableListOf<String>())
            val pool = Executors.newFixedThreadPool(48)
            val probes = (1..254).map { i ->
                pool.submit {
                    try {
                        Socket().use { s ->
                            s.connect(InetSocketAddress("$prefix.$i", portalPort), 150)
                            open.add("$prefix.$i")
                        }
                    } catch (_: Exception) {}
                }
            }
            var done = 0
            probes.forEach {
                it.get()
                done++
                onProgress(done * 100 / 254)
            }
            pool.shutdown()

            // Étape 2 : identifier DroidWeb + récupérer l'appairage
            val out = Collections.synchronizedList(mutableListOf<LanServer>())
            val pool2 = Executors.newFixedThreadPool(12)
            val checks = open.map { h ->
                pool2.submit {
                    val d = getJson(trustAllClient, "https://$h:$portalPort/api/discover") ?: return@submit
                    if (d.optString("app") != "DroidWeb") return@submit
                    val version = d.optString("version", "?")
                    val streamPort = d.optInt("streamPort", 8000)
                    var token = ""
                    var fp = ""
                    getJson(trustAllClient, "https://$h:$portalPort/api/pairinfo")?.let { pj ->
                        token = pj.optString("token", "")
                        fp = pj.optString("fp", "")
                    }
                    val pj2 = getJson(trustAllClient, "https://$h:$portalPort/api/pairinfo")
                    out.add(LanServer(h, version, token, fp, streamPort,
                        pj2?.optString("deviceId", "") ?: "", pj2?.optString("deviceKey", "") ?: ""))
                }
            }
            checks.forEach { it.get() }
            pool2.shutdown()
            out.sortedBy { it.host }
        }
}
