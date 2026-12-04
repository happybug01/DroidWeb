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
import java.io.ByteArrayOutputStream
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
 * directement sur le flux scrcpy du PC, décodage H.264 via MediaCodec (Surface),
 * envoi des touchs/clavier (protocole de contrôle scrcpy), audio de l'Android
 * (WS /audio → AudioTrack) et micro (WS /mic → AudioRecord).
 *
 * Protocole (serveur ws-scrcpy patché DroidWeb, action=proxy-adb) :
 * - messages binaires commençant par "scrcpy_initial" : infos device (nom 64 octets après le magic)
 * - "scrcpy_message" : messages device (presse-papier, etc.) — ignorés
 * - sinon : flux H.264 Annex B (morceaux TCP arbitraires, NALs séparés par des start codes)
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
        val b = ByteArray(13)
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
    private val viaPortal: Boolean = false, // true = mode Internet (tunnel) : le flux passe par wss://host/stream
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

        /** Interroge le portail PC (HTTPS épinglé) : liste des Android + port du flux vidéo. */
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

    private var decoder: MediaCodec? = null
    private var decodeJob: Job? = null
    @Volatile private var surface: Surface? = null
    @Volatile var running = false
        private set

    private val nalBuf = ByteArrayOutputStream()
    private var sps: ByteArray? = null
    private var pps: ByteArray? = null
    private var configured = false
    private var videoW = 0
    private var videoH = 0
    var onFirstFrame: (() -> Unit)? = null
    private var firstFrame = false

    fun attachSurface(s: Surface) { surface = s; maybeConfigure() }

    private var dbgJob: Job? = null

    fun start() {
        if (running) return
        running = true
        scope.launch { videoLoop() }
        scope.launch { audioLoop() }
        dbgJob = scope.launch { while (running) { kotlinx.coroutines.delay(2000); dbg() } }
    }

    fun stop() {
        running = false
        dbgJob?.cancel()
        try { videoWs?.close(1000, "bye") } catch (_: Exception) {}
        try { audioWs?.close(1000, "bye") } catch (_: Exception) {}
        try { micWs?.close(1000, "bye") } catch (_: Exception) {}
        micJob?.cancel()
        try { decoder?.stop(); decoder?.release() } catch (_: Exception) {}
        decoder = null; configured = false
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
                val url = if (viaPortal)
                    "wss://$host/stream?action=proxy-adb&remote=tcp:8886" +
                        "&udid=${URLEncoder.encode(udid, "UTF-8")}&token=${URLEncoder.encode(token, "UTF-8")}"
                else
                    "wss://$host:$streamPort/?action=proxy-adb&remote=tcp:8886" +
                        "&udid=${URLEncoder.encode(udid, "UTF-8")}&token=${URLEncoder.encode(token, "UTF-8")}"
                val rb = Request.Builder().url(url)
                authHeaders().forEach { (k, v) -> rb.header(k, v) }
                val req = rb.build()
                ui.value = ui.value.copy(conn = if (videoWs == null) ConnState.CONNECTING else ConnState.RECONNECTING,
                    step = if (viaPortal) "Ouverture du flux vidéo via Internet (tunnel)…" else "Ouverture du flux vidéo…", progress = 60)
                val done = CompletableDeferred<Unit>()
                // Timeout : si le WS n'ouvre pas en 25 s, on affiche l'erreur au lieu de tourner en boucle
                val timeoutJob = scope.launch {
                    delay(45000)
                    if (running && videoWs == null) {
                        ui.value = ui.value.copy(conn = ConnState.ERROR,
                            error = "Timeout : le flux vidéo n'a pas répondu en 45 s" +
                                (if (viaPortal) " — vérifiez que le tunnel Internet est actif (onglet Émulateur → 🌍 Internet) et que l'émulateur tourne." else " — même Wi-Fi ? pare-feu ?"))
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
                                (if (viaPortal) " — tunnel Internet actif ? (onglet Émulateur → 🌍)" else ""))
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

    private var screenW = 0
    private var screenH = 0

    private fun handleVideo(data: ByteArray) {
        if (startsWith(data, "scrcpy_initial")) {
            val name = String(data, 14, minOf(64, data.size - 14)).trimEnd('\u0000')
            ui.value = ui.value.copy(device = name.ifBlank { udid })
            // parse: magic(14) + name(64) + displaysCount(i32) + DisplayInfo{displayId,w,h,...}(24)
            try {
                if (data.size >= 14 + 64 + 4 + 24) {
                    val o = 14 + 64
                    val displays = readInt32(data, o)
                    if (displays >= 1) {
                        screenW = readInt32(data, o + 4 + 4)
                        screenH = readInt32(data, o + 4 + 8)
                    }
                }
            } catch (_: Exception) {}
            sendVideoSettings()
            return
        }
        if (startsWith(data, "scrcpy_message")) return
        feedAnnexB(data)
    }

    private fun readInt32(b: ByteArray, o: Int): Int =
        ((b[o].toInt() and 0xff) shl 24) or ((b[o + 1].toInt() and 0xff) shl 16) or
            ((b[o + 2].toInt() and 0xff) shl 8) or (b[o + 3].toInt() and 0xff)

    /** Envoie les réglages vidéo (message de contrôle 101) — indispensable pour démarrer l'encodeur. */
    private fun sendVideoSettings() {
        var w = screenW; var h = screenH
        if (w <= 0 || h <= 0) { w = 1080; h = 2400 }
        var bitrate = 8_000_000
        var maxFps = 60
        var iFrame = 10
        var codecOpts = ""
        var maxSize = 0
        when (qpreset) {
            "haute" -> { bitrate = 16_000_000; maxFps = 60; iFrame = 5 }
            "latence" -> { bitrate = 6_000_000; maxFps = 60; maxSize = 1280; iFrame = 2; codecOpts = "tune=zerolatency" }
        }
        if (maxSize > 0 && maxOf(w, h) > maxSize) {
            val s = maxSize.toFloat() / maxOf(w, h)
            w = (w * s).toInt(); h = (h * s).toInt()
        }
        // s'assurer que les dimensions sont paires (requis par H.264)
        w = w and 0x7ffffffe; h = h and 0x7ffffffe
        val opts = codecOpts.toByteArray(Charsets.UTF_8)
        val b = ByteArray(1 + 35 + 4 + opts.size + 4)
        var o = 0
        b[o++] = 101 // TYPE_CHANGE_STREAM_PARAMETERS
        o = putInt(b, o, bitrate); o = putInt(b, o, maxFps)
        b[o++] = iFrame.toByte()
        o = putShort(b, o, w); o = putShort(b, o, h)
        o += 8 // crop l/t/r/b = 0
        b[o++] = 0 // sendFrameMeta
        b[o++] = 0xff.toByte() // lockedVideoOrientation = -1
        o = putInt(b, o, 0) // displayId
        o = putInt(b, o, opts.size); System.arraycopy(opts, 0, b, o, opts.size); o += opts.size
        putInt(b, o, 0) // encoderName len = 0 (auto)
        send(b)
    }

    private fun putInt(b: ByteArray, o: Int, v: Int): Int {
        b[o] = (v shr 24).toByte(); b[o + 1] = (v shr 16).toByte()
        b[o + 2] = (v shr 8).toByte(); b[o + 3] = v.toByte()
        return o + 4
    }
    private fun putShort(b: ByteArray, o: Int, v: Int): Int {
        b[o] = (v shr 8).toByte(); b[o + 1] = v.toByte()
        return o + 2
    }

    private fun startsWith(d: ByteArray, magic: String): Boolean {
        if (d.size < magic.length) return false
        for (i in magic.indices) if (d[i] != magic[i].code.toByte()) return false
        return true
    }

    /** Accumule les octets et découpe les NALs complets (start codes Annex B). */
    private fun feedAnnexB(chunk: ByteArray) {
        synchronized(nalBuf) {
            nalBuf.write(chunk)
            val buf = nalBuf.toByteArray()
            val positions = ArrayList<Int>()
            var i = 0
            while (i < buf.size - 3) {
                if (buf[i] == 0.toByte() && buf[i + 1] == 0.toByte() && buf[i + 2] == 1.toByte()) { positions.add(i); i += 3 } else i++
            }
            if (positions.size < 2) {
                if (buf.size > 16 * 1024 * 1024) nalBuf.reset()
                return
            }
            val complete = ArrayList<ByteArray>()
            for (k in 0 until positions.size - 1) {
                val s = positions[k] + 3
                var e = positions[k + 1]
                while (e > s && buf[e - 1] == 0.toByte()) e-- // retire les 0 du prochain start code
                if (e > s) complete.add(buf.copyOfRange(s, e))
            }
            nalBuf.reset()
            nalBuf.write(buf, positions.last(), buf.size - positions.last())
            for (nal in complete) handleNal(nal)
        }
    }

    private fun handleNal(nal: ByteArray) {
        if (nal.isEmpty()) return
        when (nal[0].toInt() and 0x1f) {
            7 -> { sps = nal; dbg(); maybeConfigure() }
            8 -> { pps = nal; dbg(); maybeConfigure() }
            else -> feedDecoder(nal)
        }
    }

    private fun avcc(nal: ByteArray): ByteBuffer {
        val b = ByteBuffer.allocate(4 + nal.size)
        b.putInt(nal.size)
        b.put(nal)
        b.flip()
        return b
    }

    private fun maybeConfigure() {
        val s = sps ?: return
        val p = pps ?: return
        if (configured) return
        val surf = surface ?: return
        val size = parseSpsSize(s)
        if (size == null) { decErr = "SPS illisible"; dbg(); return }
        videoW = size.first; videoH = size.second
        ui.value = ui.value.copy(videoW = videoW, videoH = videoH)
        try {
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, videoW, videoH)
            format.setByteBuffer("csd-0", avcc(s))
            format.setByteBuffer("csd-1", avcc(p))
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 4 * 1024 * 1024)
            val dec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
            dec.configure(format, surf, null, 0)
            dec.start()
            decoder = dec
            configured = true
            decodeJob = scope.launch { decodeLoop(dec) }
        } catch (e: Exception) {
            ui.value = ui.value.copy(error = "décodeur: ${e.message}")
        }
    }

    private var ptsBase = -1L
    private var nalCount = 0
    private var framesIn = 0
    private var framesOut = 0
    private var decErr = ""
    private var rxBytes = 0L
    private var rxT = System.currentTimeMillis()
    private fun dbg() {
        val now = System.currentTimeMillis()
        val dt = (now - rxT) / 1000.0
        val kbs = if (dt > 0.5) (rxBytes * 8 / 1000.0 / dt).toInt() else 0
        ui.value = ui.value.copy(dbg = "rx:${kbs}Kbit/s NAL:$nalCount SPS:${if (sps != null) "✓" else "✗"} PPS:${if (pps != null) "✓" else "✗"} in:$framesIn out:$framesOut $decErr")
        rxBytes = 0; rxT = now
    }
    private fun feedDecoder(nal: ByteArray) {
        val dec = decoder ?: return
        if (!configured) return
        nalCount++
        try {
            var idx = dec.dequeueInputBuffer(10000)
            if (idx < 0) idx = dec.dequeueInputBuffer(10000)
            if (idx >= 0) {
                framesIn++
                val buf = dec.getInputBuffer(idx) ?: return
                val avcc = avcc(nal)
                val n = avcc.remaining()
                if (n <= buf.remaining()) {
                    if (ptsBase < 0) ptsBase = System.nanoTime() / 1000
                    buf.put(avcc)
                    dec.queueInputBuffer(idx, 0, n, System.nanoTime() / 1000 - ptsBase, 0)
                } else {
                    dec.queueInputBuffer(idx, 0, 0, 0, 0)
                }
            }
        } catch (e: Exception) { decErr = e.javaClass.simpleName; }
        dbg()
    }

    private fun decodeLoop(dec: MediaCodec) {
        val info = MediaCodec.BufferInfo()
        while (running) {
            try {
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
            } catch (e: Exception) { decErr = e.javaClass.simpleName; dbg(); return }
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

    // ---------- Parse SPS (résolution) ----------

    private fun parseSpsSize(sps: ByteArray): Pair<Int, Int>? {
        try {
            // retire le header NAL (1 octet) et l'emulation prevention (00 00 03)
            val rbsp = ByteArrayOutputStream()
            var i = 1
            while (i < sps.size) {
                if (i + 2 < sps.size && sps[i] == 0.toByte() && sps[i + 1] == 0.toByte() && sps[i + 2] == 3.toByte()) {
                    rbsp.write(0); rbsp.write(0); i += 3
                } else {
                    rbsp.write(sps[i].toInt()); i++
                }
            }
            val bits2 = BitReader(rbsp.toByteArray())
            val prof = bits2.readBits(8).toInt()
            bits2.readBits(8); bits2.readBits(8)
            bits2.readUE()
            if (prof == 100 || prof == 110 || prof == 122 || prof == 244 || prof == 44 || prof == 83 || prof == 86 || prof == 118 || prof == 128 || prof == 138 || prof == 139 || prof == 134 || prof == 135) {
                val chroma = bits2.readUE().toInt()
                if (chroma == 3) bits2.readBits(1)
                bits2.readUE() // bit depth luma
                bits2.readUE() // bit depth chroma
                bits2.readBits(1) // qpprime
                if (bits2.readBits(1) == 1L) { // seq scaling matrix
                    val count = if (chroma == 3) 12 else 8
                    for (j in 0 until count) {
                        if (bits2.readBits(1) == 1L) {
                            val size = if (j < 6) 16 else 64
                            var lastScale = 8; var nextScale = 8
                            for (k in 0 until size) {
                                if (nextScale != 0) {
                                    val delta = bits2.readSE()
                                    nextScale = (lastScale + delta + 256) % 256
                                }
                                lastScale = if (nextScale == 0) lastScale else nextScale
                            }
                        }
                    }
                }
            }
            bits2.readUE() // log2 max frame num
            val picOrder = bits2.readUE().toInt()
            if (picOrder == 0) bits2.readUE()
            else if (picOrder == 1) { bits2.readBits(1); bits2.readSE(); bits2.readSE(); val n = bits2.readUE().toInt(); for (j in 0 until n) bits2.readSE() }
            bits2.readUE() // max num ref frames
            bits2.readBits(1) // gaps
            val picW = bits2.readUE().toInt() + 1
            val picHMap = bits2.readUE().toInt() + 1
            val frameMbsOnly = bits2.readBits(1).toInt()
            if (frameMbsOnly == 0) bits2.readBits(1)
            bits2.readBits(1) // direct 8x8
            if (bits2.readBits(1) == 1L) { // frame cropping
                bits2.readUE(); bits2.readUE(); bits2.readUE(); bits2.readUE()
            }
            val h = picHMap * (2 - frameMbsOnly)
            return Pair(picW * 16, h * 16)
        } catch (_: Exception) { return null }
    }

    private class BitReader(private val data: ByteArray) {
        private var bitPos = 0
        fun readBits(n: Int): Long {
            var v = 0L
            repeat(n) {
                val byte = if (bitPos / 8 < data.size) data[bitPos / 8].toInt() and 0xff else 0
                v = (v shl 1) or ((byte shr (7 - (bitPos % 8))) and 1).toLong()
                bitPos++
            }
            return v
        }
        fun readUE(): Long {
            var zeros = 0
            while (readBits(1) == 0L && zeros < 32) zeros++
            return (1L shl zeros) - 1 + readBits(zeros)
        }
        fun readSE(): Int {
            val k = readUE()
            return if (k % 2 == 0L) -((k / 2).toInt()) else ((k + 1) / 2).toInt()
        }
    }
}
