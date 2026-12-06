package com.droidweb.client

import android.graphics.SurfaceTexture
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaFormat
import android.media.MediaRecorder
import android.view.Surface
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import okhttp3.CertificatePinner
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * Lecteur NATIF DroidWeb : connexion WebSocket sécurisée (wss + certificat épinglé SHA-256)
 * sur le portail (wss://host[:8001]/stream en LAN, wss://host/stream en Internet),
 * décodage H.264 via MediaCodec en mode BYTE-STREAM (le décodeur parse lui-même les start codes),
 * envoi des touchs/clavier (protocole de contrôle scrcpy), audio (WS /audio) et micro (WS /mic).
 *
 * Protocole (serveur ws-scrcpy patché DroidWeb, action=proxy-adb) :
 * - messages binaires commençant par "scrcpy_initial" : infos device (nom 64 octets après le magic)
 * - "scrcpy_message" : messages device (presse-papier, etc.) — ignorés
 * - sinon : flux H.264 brut (Annex B) envoyé tel quel au décodeur
 * - contrôle (client → serveur, binaire) : touch=2, keycode=0, scroll=3, back=4 (voir ScrcpyProto)
 */
object ScrcpyProto {
    const val TYPE_KEYCODE = 0
    const val TYPE_TOUCH = 2
    const val TYPE_SCROLL = 3
    const val TYPE_BACK = 4

    const val ACTION_DOWN = 0
    const val ACTION_UP = 1
    const val ACTION_MOVE = 2

    const val BUTTON_PRIMARY = 1

    const val KEY_BACK = 4
    const val KEY_HOME = 3
    const val KEY_APP_SWITCH = 187
    const val KEY_POWER = 26
    const val KEY_VOLUME_UP = 24
    const val KEY_VOLUME_DOWN = 25

    fun touch(action: Int, x: Int, y: Int, w: Int, h: Int, buttons: Int): ByteArray {
        val b = ByteArray(29)
        b[0] = TYPE_TOUCH.toByte()
        b[1] = action.toByte()
        // pointerId u64 = 0 (octets 2..9)
        putInt(b, 10, x); putInt(b, 14, y)
        putShort(b, 18, w); putShort(b, 20, h)
        putShort(b, 22, 0x8000) // pressure ~0.5
        putInt(b, 24, buttons)
        return b
    }

    fun keycode(action: Int, code: Int): ByteArray {
        // FIX v1.11.11 : 14 octets (type1+action1+keycode4+repeat4+meta4) — 13 plantait (IndexOutOfBounds)
        val b = ByteArray(14)
        b[0] = TYPE_KEYCODE.toByte(); b[1] = action.toByte()
        putInt(b, 2, code); putInt(b, 6, 0); putInt(b, 10, 0)
        return b
    }

    fun back(): ByteArray = byteArrayOf(TYPE_BACK.toByte())

    fun scroll(x: Int, y: Int, w: Int, h: Int, hScroll: Int, vScroll: Int): ByteArray {
        val b = ByteArray(21)
        b[0] = TYPE_SCROLL.toByte()
        putInt(b, 1, x); putInt(b, 5, y)
        putShort(b, 9, w); putShort(b, 11, h)
        putInt(b, 13, hScroll); putInt(b, 17, vScroll)
        return b
    }

    private fun putInt(b: ByteArray, o: Int, v: Int) {
        b[o] = (v shr 24).toByte(); b[o + 1] = (v shr 16).toByte()
        b[o + 2] = (v shr 8).toByte(); b[o + 3] = v.toByte()
    }
    private fun putShort(b: ByteArray, o: Int, v: Int) {
        b[o] = (v shr 8).toByte(); b[o + 1] = v.toByte()
    }
}

class NativePlayer(
    private val host: String,
    private val streamPort: Int,
    private val portalPort: Int,
    private val udid: String,
    private val token: String,
    private val fp: String?,
    private val qpreset: String = "auto",
    private val viaPortal: Boolean = false, // true = le flux passe par le proxy wss://host[:port]/stream du portail
    private val deviceId: String = "",
    private val deviceKey: String = "",
) {
    private fun authHeaders(): Map<String, String> =
        if (deviceId.isNotBlank() && deviceKey.isNotBlank()) deviceAuthHeaders(deviceId, deviceKey)
        else mapOf("x-droidweb-token" to token)

    enum class ConnState { CONNECTING, CONNECTED, RECONNECTING, ERROR }
    data class UiState(
        val conn: ConnState = ConnState.CONNECTING,
        val device: String = "",
        val videoW: Int = 0,
        val videoH: Int = 0,
        val error: String? = null,
        val audio: Boolean = false,
        val step: String = "Connexion au serveur…",
        val progress: Int = 5,
        val noVideo: Boolean = false,
        val dbg: String = "",
    )
    val ui = MutableStateFlow(UiState())

    data class Discovered(val ok: Boolean, val serial: String = "", val streamPort: Int = 8000, val model: String = "", val error: String = "")

    companion object {
        /**
         * Client OkHttp :
         * - fp présent (mode LAN) : certificat auto-signé accepté MAIS épinglé (SHA-256 SPKI) → anti-MITM.
         * - fp vide (mode Internet / tunnel Cloudflare) : vérification TLS STANDARD (vrai certificat public),
         *   aucun pinning (le certificat Cloudflare tourne), la sécurité repose sur TLS + token.
         */
        fun pinnedClient(host: String, fp: String?): OkHttpClient {
            val b = OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .pingInterval(20, TimeUnit.SECONDS)
            if (fp.isNullOrBlank()) {
                return b.build() // TLS standard
            }
            val tm = object : X509TrustManager {
                override fun checkClientTrusted(c: Array<X509Certificate>, a: String) {}
                override fun checkServerTrusted(c: Array<X509Certificate>, a: String) {}
                override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
            }
            val ssl = SSLContext.getInstance("TLS").apply {
                init(null, arrayOf<TrustManager>(tm), SecureRandom())
            }.socketFactory
            b.sslSocketFactory(ssl, tm)
                .hostnameVerifier { _, _ -> true }
                .certificatePinner(CertificatePinner.Builder().add(host, fp).build())
            return b.build()
        }

        /** Interroge le portail PC (HTTPS épinglé en LAN) : liste des Android + port du flux vidéo. */
        suspend fun discover(host: String, portalPort: Int, token: String, fp: String?, deviceId: String = "", deviceKey: String = ""): Discovered {
            return kotlinx.coroutines.withContext(Dispatchers.IO) {
                try {
                    val portPart = if (portalPort == 443) "" else ":$portalPort"
                    val url = "https://$host$portPart/api/devices?token=${URLEncoder.encode(token, "UTF-8")}"
                    val rb = Request.Builder().url(url)
                    val hdrs = if (deviceId.isNotBlank() && deviceKey.isNotBlank()) deviceAuthHeaders(deviceId, deviceKey) else mapOf("x-droidweb-token" to token)
                    hdrs.forEach { (k, v) -> rb.header(k, v) }
                    val req = rb.build()
                    pinnedClient(host, fp).newCall(req).execute().use { resp ->
                        if (!resp.isSuccessful) return@withContext Discovered(false, error = "HTTP ${resp.code} du portail $host:$portalPort (token ? certificat ?)")
                        val obj = JSONObject(resp.body!!.string())
                        val arr = obj.getJSONArray("devices")
                        if (arr.length() == 0) return@withContext Discovered(false, error = "Aucun appareil Android détecté sur le PC — démarrez l'émulateur dans l'app.")
                        val d = arr.getJSONObject(0)
                        Discovered(
                            ok = true,
                            serial = d.getString("serial"),
                            streamPort = obj.optInt("port", 8000),
                            model = d.optString("model", ""),
                        )
                    }
                } catch (e: Exception) {
                    Discovered(false, error = "Connexion au PC impossible (${e.message ?: e.javaClass.simpleName}) — même Wi-Fi ? pare-feu ? certificat épinglé ?")
                }
            }
        }
    }

    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private val client = pinnedClient(host, fp)

    private var videoWs: WebSocket? = null
    private var essai = 0
    private var audioWs: WebSocket? = null
    private var micWs: WebSocket? = null
    private var micJob: Job? = null
    private var audioTrack: AudioTrack? = null

    @Volatile private var decoder: MediaCodec? = null
    private var decodeJob: Job? = null
    private val decoderLock = Any()
    @Volatile private var surface: Surface? = null
    @Volatile var running = false
        private set

    @Volatile private var configured = false
    @Volatile private var streamInfoReceived = false
    private var configuredWidth = 0
    private var configuredHeight = 0
    private var configuredAt = 0L
    private var dropStreak = 0
    private var lastFramesOut = -1
    private var lastOutT = 0L
    private var videoW = 0
    private var videoH = 0
    var onFirstFrame: (() -> Unit)? = null
    private var firstFrame = false

    fun attachSurface(s: Surface) {
        synchronized(decoderLock) {
            val old = surface
            surface = s
            // Si la SurfaceView a été recréée, le décodeur doit être reconfiguré sur la NOUVELLE surface,
            // sinon il rend sur une surface morte → écran noir.
            if (old != null && old != s) releaseDecoderLocked()
        }
        configureDecoder()
    }

    fun detachSurface(s: Surface) {
        synchronized(decoderLock) {
            if (surface === s || surface == s) {
                surface = null
                releaseDecoderLocked()
            }
        }
    }

    private var dbgJob: Job? = null

    fun start() {
        if (running) return
        running = true
        configureDecoder()
        scope.launch { videoLoop() }
        scope.launch { audioLoop() }
        dbgJob = scope.launch { while (running) {
            kotlinx.coroutines.delay(2000)
            dbg()
            // FIX v1.11.12 : watchdog anti-écran-noir — force une reconnexion si aucune image
            // n'est décodée 15 s après la config, ou si le compteur de frames est figé depuis 20 s.
            val now = System.currentTimeMillis()
            if (configured && running) {
                if (framesOut == 0 && configuredAt > 0 && now - configuredAt > 15000) {
                    ui.value = ui.value.copy(error = "aucune image après 15 s — reconnexion…")
                    try { videoWs?.close(1000, "no-video") } catch (_: Exception) {}
                } else if (framesOut == lastFramesOut && lastFramesOut >= 0 && now - lastOutT > 20000) {
                    ui.value = ui.value.copy(error = "flux figé depuis 20 s — reconnexion…")
                    try { videoWs?.close(1000, "stalled") } catch (_: Exception) {}
                } else {
                    if (framesOut != lastFramesOut) { lastFramesOut = framesOut; lastOutT = now }
                }
            }
        } }
    }

    fun stop() {
        running = false
        dbgJob?.cancel()
        try { videoWs?.close(1000, "bye") } catch (_: Exception) {}
        try { audioWs?.close(1000, "bye") } catch (_: Exception) {}
        try { micWs?.close(1000, "bye") } catch (_: Exception) {}
        micJob?.cancel()
        releaseDecoder()
        surface = null
        try { audioTrack?.stop(); audioTrack?.release() } catch (_: Exception) {}
        audioTrack = null
        scope.cancel()
    }

    // ---------- Vidéo ----------

    private suspend fun videoLoop() {
        while (running) {
            try {
                essai++
                ui.value = ui.value.copy(conn = if (videoWs == null) ConnState.CONNECTING else ConnState.RECONNECTING,
                    step = (if (viaPortal) "🌍 Connexion Internet (tunnel)…" else "📶 Connexion au flux vidéo…") + (if (essai > 1) " (essai $essai)" else ""),
                    progress = if (essai > 1) 20 else 10)
                // Le port du portail est TOUJOURS inclus quand ≠ 443 (LAN = 8001 où /stream est servi).
                val pPart = if (portalPort == 443) "" else ":$portalPort"
                val url = if (viaPortal)
                    "wss://$host$pPart/stream?action=proxy-adb&remote=tcp:8886" +
                        "&udid=${URLEncoder.encode(udid, "UTF-8")}&token=${URLEncoder.encode(token, "UTF-8")}"
                else
                    "wss://$host:$streamPort/?action=proxy-adb&remote=tcp:8886" +
                        "&udid=${URLEncoder.encode(udid, "UTF-8")}&token=${URLEncoder.encode(token, "UTF-8")}"
                val rb = Request.Builder().url(url)
                authHeaders().forEach { (k, v) -> rb.header(k, v) }
                val req = rb.build()
                ui.value = ui.value.copy(conn = if (videoWs == null) ConnState.CONNECTING else ConnState.RECONNECTING,
                    step = if (viaPortal) "Ouverture du flux vidéo via le portail (${if (portalPort == 443) "Internet/tunnel" else "Wi-Fi :$portalPort"})…" else "Ouverture du flux vidéo…", progress = 60)
                val done = CompletableDeferred<Unit>()
                // Timeout : si le WS n'ouvre pas en 45 s, on affiche l'erreur au lieu de tourner en boucle
                val timeoutJob = scope.launch {
                    delay(45000)
                    if (running && videoWs == null) {
                        ui.value = ui.value.copy(conn = ConnState.ERROR,
                            error = "Timeout : le flux vidéo n'a pas répondu en 45 s" +
                                (if (viaPortal && portalPort == 443) " — vérifiez que le tunnel Internet est actif et que l'émulateur tourne." else if (viaPortal) " — même Wi-Fi ? pare-feu ? portail 8001 ouvert ?" else " — même Wi-Fi ? pare-feu ?"))
                        done.complete(Unit)
                    }
                }
                client.newWebSocket(req, object : WebSocketListener() {
                    override fun onOpen(ws: WebSocket, response: Response) {
                        timeoutJob.cancel()
                        videoWs = ws
                        firstFrame = false
                        ui.value = ui.value.copy(conn = ConnState.CONNECTED, error = null, noVideo = false,
                            step = "Flux ouvert — attente de la première image…", progress = 85)
                        scope.launch {
                            delay(10000)
                            if (running && !firstFrame) ui.value = ui.value.copy(noVideo = true)
                        }
                    }
                    override fun onMessage(ws: WebSocket, bytes: ByteString) {
                        rxBytes += bytes.size.toLong()
                        try { handleVideo(bytes.toByteArray()) } catch (_: Exception) {}
                    }
                    override fun onClosed(ws: WebSocket, code: Int, reason: String) { videoWs = null; done.complete(Unit) }
                    override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                        timeoutJob.cancel()
                        videoWs = null
                        val code = response?.code
                        ui.value = ui.value.copy(conn = ConnState.ERROR, step = "❌ Échec de connexion",
                            error = (t.message ?: "connexion perdue") + (if (code != null) " (HTTP $code)" else "") +
                                (if (viaPortal && portalPort == 443) " — tunnel Internet actif ?" else ""))
                        done.complete(Unit)
                    }
                })
                done.await()
            } catch (e: Exception) {
                if (!running) break
                ui.value = ui.value.copy(conn = ConnState.ERROR, error = e.message)
            }
            if (running) delay(2000)
        }
    }

    @Volatile private var screenW = 0
    @Volatile private var screenH = 0

    private fun handleVideo(data: ByteArray) {
        if (startsWith(data, "scrcpy_initial")) {
            val name = String(data, 14, minOf(64, data.size - 14)).trimEnd('\u0000')
            ui.value = ui.value.copy(device = name.ifBlank { udid })
            val displaySize = ScrcpyVideoProtocol.parseInitialDisplaySize(data)
            if (displaySize != null) {
                screenW = displaySize.width
                screenH = displaySize.height
                streamInfoReceived = true
                synchronized(decoderLock) {
                    if (configured) {
                        if (configuredWidth != screenW || configuredHeight != screenH) {
                            releaseDecoderLocked()
                        } else {
                            try { decoder?.flush() } catch (_: Exception) { releaseDecoderLocked() }
                        }
                    }
                }
                firstFrame = false
                framesIn = 0
                framesOut = 0
                ptsBase = -1L
                lastFramesOut = -1
                firstHexLogged = false
            }
            sendVideoSettings()
            configuredAt = System.currentTimeMillis()
            configureDecoder()
            return
        }
        if (startsWith(data, "scrcpy_message")) return
        feedRaw(data)
    }

    /** Envoie les réglages vidéo (message de contrôle 101) — indispensable pour démarrer l'encodeur. */
    private fun sendVideoSettings() {
        send(ScrcpyVideoProtocol.buildVideoSettings(screenW, screenH, qpreset))
    }

    private fun startsWith(d: ByteArray, magic: String): Boolean {
        if (d.size < magic.length) return false
        for (i in magic.indices) if (d[i] != magic[i].code.toByte()) return false
        return true
    }

    // v1.11.11 : PLUS DE PARSER NAL MAISON. Le flux (Annex B) est envoyé tel quel
    // au décodeur MediaCodec en mode byte-stream : il détecte lui-même les start codes.
    // L'ancien découpage feedAnnexB/feedAvcc était la source des écrans noirs (0 NAL détecté).
    private var firstHexLogged = false

    private fun feedRaw(chunk: ByteArray) {
        if (chunk.isEmpty()) return
        val dec = decoder
        if (dec == null || !configured) { rawBuffered += chunk.size.toLong(); return }
        if (!firstHexLogged && chunk.size >= 16) {
            firstHexLogged = true
            decErr = "head:" + chunk.take(16).joinToString("") { "%02x".format(it) }
        }
        rawBytes += chunk.size.toLong()
        var off = 0
        while (off < chunk.size) {
            try {
                val consumed = synchronized(decoderLock) {
                    if (decoder !== dec || !configured) return@synchronized -1
                    var idx = dec.dequeueInputBuffer(10000)
                    if (idx < 0) idx = dec.dequeueInputBuffer(10000)
                    if (idx < 0) {
                        // FIX v1.11.12 : decoder plein de façon persistante = retard qui s'accumule (latence) → flush
                        dropStreak++
                        if (dropStreak > 100) { try { dec.flush() } catch (_: Exception) {}; dropStreak = 0 }
                        return@synchronized 0 // on laisse tomber la fin (le flux est temps réel)
                    }
                    dropStreak = 0
                    val buf = dec.getInputBuffer(idx) ?: return@synchronized 0
                    val n = minOf(buf.remaining(), chunk.size - off)
                    if (ptsBase < 0) ptsBase = System.nanoTime() / 1000
                    buf.put(chunk, off, n)
                    dec.queueInputBuffer(idx, 0, n, System.nanoTime() / 1000 - ptsBase, 0)
                    framesIn++
                    n
                }
                if (consumed <= 0) break
                off += consumed
            } catch (e: Exception) { decErr = e.javaClass.simpleName; break }
        }
        dbg()
    }

    // v1.11.11 : configuration en mode byte-stream (pas de csd-0/csd-1, pas de parsing SPS) :
    // le décodeur reçoit le flux brut et extrait lui-même SPS/PPS/dimensions (INFO_OUTPUT_FORMAT_CHANGED).
    private fun configureDecoder() {
        synchronized(decoderLock) {
            val surf = surface ?: return
            val width = screenW
            val height = screenH
            when (ScrcpyVideoProtocol.decoderAction(
                running = running,
                hasSurface = surf.isValid,
                width = if (streamInfoReceived) width else 0,
                height = if (streamInfoReceived) height else 0,
                isConfigured = configured && decoder != null,
                configuredWidth = configuredWidth,
                configuredHeight = configuredHeight,
            )) {
                ScrcpyVideoProtocol.DecoderAction.WAIT,
                ScrcpyVideoProtocol.DecoderAction.KEEP -> return
                ScrcpyVideoProtocol.DecoderAction.CONFIGURE,
                ScrcpyVideoProtocol.DecoderAction.RECONFIGURE -> Unit
            }

            releaseDecoderLocked()
            videoW = width
            videoH = height
            ui.value = ui.value.copy(videoW = videoW, videoH = videoH)
            var created: MediaCodec? = null
            try {
                val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height)
                format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 8 * 1024 * 1024)
                val newDecoder = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
                created = newDecoder
                newDecoder.configure(format, surf, null, 0) // byte-stream : pas de csd
                newDecoder.start()
                decoder = newDecoder
                configured = true
                configuredWidth = width
                configuredHeight = height
                configuredAt = System.currentTimeMillis()
                lastFramesOut = -1
                lastOutT = System.currentTimeMillis()
                decodeJob = scope.launch { decodeLoop(newDecoder) }
            } catch (e: Exception) {
                try { created?.stop() } catch (_: Exception) {}
                try { created?.release() } catch (_: Exception) {}
                decoder = null
                configured = false
                configuredWidth = 0
                configuredHeight = 0
                decErr = "décodeur: ${e.message}"
                ui.value = ui.value.copy(error = "décodeur: ${e.message}")
                dbg()
            }
        }
    }

    private fun releaseDecoder() {
        synchronized(decoderLock) { releaseDecoderLocked() }
    }

    /** L'appelant doit détenir decoderLock. */
    private fun releaseDecoderLocked() {
        val old = decoder
        decoder = null
        configured = false
        configuredWidth = 0
        configuredHeight = 0
        decodeJob?.cancel()
        decodeJob = null
        if (old != null) {
            try { old.stop() } catch (_: Exception) {}
            try { old.release() } catch (_: Exception) {}
        }
    }

    private var ptsBase = -1L
    private var framesIn = 0
    private var framesOut = 0
    private var decErr = ""
    private var rxBytes = 0L
    private var rawBytes = 0L
    private var rawBuffered = 0L
    private var rxT = System.currentTimeMillis()
    private fun dbg() {
        val now = System.currentTimeMillis()
        val dt = (now - rxT) / 1000.0
        val kbs = if (dt > 0.5) (rxBytes * 8 / 1000.0 / dt).toInt() else 0
        ui.value = ui.value.copy(dbg = "rx:${kbs}Kbit/s raw:${rawBytes}B in:$framesIn out:$framesOut ${if (rawBuffered > 0) "buf:$rawBuffered" else ""} $decErr")
        rxBytes = 0; rawBytes = 0; rawBuffered = 0; rxT = now
    }


    private fun decodeLoop(dec: MediaCodec) {
        val info = MediaCodec.BufferInfo()
        while (running && decoder === dec) {
            try {
                synchronized(decoderLock) {
                    if (decoder !== dec) return
                    val out = dec.dequeueOutputBuffer(info, 10000)
                    when {
                        out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                            val f = dec.outputFormat
                            videoW = f.getInteger(MediaFormat.KEY_WIDTH)
                            videoH = f.getInteger(MediaFormat.KEY_HEIGHT)
                            ui.value = ui.value.copy(videoW = videoW, videoH = videoH)
                        }
                        out >= 0 -> {
                            framesOut++
                            if (!firstFrame) {
                                firstFrame = true
                                ui.value = ui.value.copy(noVideo = false, step = "✅ Android connecté — image reçue", progress = 100)
                                onFirstFrame?.invoke()
                            }
                            dec.releaseOutputBuffer(out, true)
                        }
                    }
                }
            } catch (e: Exception) {
                decErr = e.javaClass.simpleName + (e.message?.let { ": $it" } ?: "")
                dbg()
                if (decoder === dec) {
                    releaseDecoder()
                    try { videoWs?.close(1000, "decoder-error") } catch (_: Exception) {}
                }
                return
            }
        }
    }

    // ---------- Audio (Android → ce téléphone) ----------

    private suspend fun audioLoop() {
        while (running) {
            try {
                val pPart = if (portalPort == 443) "" else ":$portalPort"
                val url = "wss://$host$pPart/audio?token=${URLEncoder.encode(token, "UTF-8")}"
                val rb = Request.Builder().url(url)
                authHeaders().forEach { (k, v) -> rb.header(k, v) }
                val req = rb.build()
                val done = CompletableDeferred<Unit>()
                client.newWebSocket(req, object : WebSocketListener() {
                    override fun onOpen(ws: WebSocket, response: Response) {
                        audioWs = ws
                        startAudioTrack()
                        ui.value = ui.value.copy(audio = true)
                    }
                    override fun onMessage(ws: WebSocket, bytes: ByteString) {
                        val at = audioTrack
                        if (at != null) {
                            val b = bytes.toByteArray()
                            try { at.write(b, 0, b.size) } catch (_: Exception) {}
                        }
                    }
                    override fun onClosed(ws: WebSocket, code: Int, reason: String) { audioWs = null; ui.value = ui.value.copy(audio = false); done.complete(Unit) }
                    override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) { audioWs = null; ui.value = ui.value.copy(audio = false); done.complete(Unit) }
                })
                done.await()
            } catch (e: Exception) {
                if (!running) break
            }
            if (running) delay(1500)
        }
    }

    private fun startAudioTrack() {
        try {
            if (audioTrack != null) return
            val minBuf = AudioTrack.getMinBufferSize(48000, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val at = AudioTrack(
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build(),
                AudioFormat.Builder().setSampleRate(48000).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build(),
                maxOf(minBuf, 16384), AudioTrack.MODE_STREAM, AudioManager.AUDIO_SESSION_ID_GENERATE
            )
            at.play()
            audioTrack = at
        } catch (_: Exception) {}
    }

    fun setVolume(v: Float) {
        try { audioTrack?.setStereoVolume(v.coerceIn(0f, 1f), v.coerceIn(0f, 1f)) } catch (_: Exception) {}
    }

    // ---------- Micro (ce téléphone → Android) ----------

    fun startMic() {
        if (micJob != null) return
        try {
            val pPart = if (portalPort == 443) "" else ":$portalPort"
            val url = "wss://$host$pPart/mic?token=${URLEncoder.encode(token, "UTF-8")}"
            val rb = Request.Builder().url(url)
            authHeaders().forEach { (k, v) -> rb.header(k, v) }
            micWs = client.newWebSocket(rb.build(), object : WebSocketListener() {
                override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) { micWs = null }
            })
            val minBuf = AudioRecord.getMinBufferSize(48000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val rec = AudioRecord(MediaRecorder.AudioSource.MIC, 48000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf, 8192))
            rec.startRecording()
            micJob = scope.launch {
                val buf = ByteArray(4096)
                while (running) {
                    val n = try { rec.read(buf, 0, buf.size) } catch (_: Exception) { break }
                    if (n > 0) try { micWs?.send(ByteString.of(*buf.copyOfRange(0, n))) } catch (_: Exception) { break }
                }
                try { rec.stop(); rec.release() } catch (_: Exception) {}
            }
        } catch (_: Exception) {}
    }

    fun stopMic() {
        micJob?.cancel(); micJob = null
        try { micWs?.close(1000, "bye") } catch (_: Exception) {}
        micWs = null
    }

    // ---------- Contrôle (touch / clavier) ----------

    fun sendTouch(action: Int, x: Int, y: Int, buttons: Int) {
        val w = videoW; val h = videoH
        if (w <= 0 || h <= 0) return
        send(ScrcpyProto.touch(action, x, y, w, h, buttons))
    }

    fun sendKey(code: Int) {
        send(ScrcpyProto.keycode(0, code))
        send(ScrcpyProto.keycode(1, code))
    }

    fun sendBack() = send(ScrcpyProto.back())

    fun sendScroll(x: Int, y: Int, hScroll: Int, vScroll: Int) {
        val w = videoW; val h = videoH
        if (w <= 0 || h <= 0) return
        send(ScrcpyProto.scroll(x, y, w, h, hScroll, vScroll))
    }

    private fun send(b: ByteArray) {
        try { videoWs?.send(ByteString.of(*b)) } catch (_: Exception) {} // okio: ByteString.of(vararg)
    }

}
