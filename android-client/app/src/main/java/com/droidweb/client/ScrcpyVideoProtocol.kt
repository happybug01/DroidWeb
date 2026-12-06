package com.droidweb.client

/** Fonctions pures du protocole vidéo scrcpy, séparées pour pouvoir être testées sur la JVM. */
internal object ScrcpyVideoProtocol {
    private const val INITIAL_MAGIC = "scrcpy_initial"
    private const val INITIAL_FIXED_SIZE = 14 + 64 + 4 + 24
    private const val VIDEO_SETTINGS_FIXED_SIZE = 36 // type 1 + payload fixe 35 octets

    data class DisplaySize(val width: Int, val height: Int)
    enum class DecoderAction { WAIT, CONFIGURE, KEEP, RECONFIGURE }

    /** Détermine si le décodeur peut démarrer, rester actif ou doit être recréé. */
    fun decoderAction(
        running: Boolean,
        hasSurface: Boolean,
        width: Int,
        height: Int,
        isConfigured: Boolean,
        configuredWidth: Int,
        configuredHeight: Int,
    ): DecoderAction {
        if (!running || !hasSurface || width <= 0 || height <= 0) return DecoderAction.WAIT
        if (!isConfigured) return DecoderAction.CONFIGURE
        return if (configuredWidth == width && configuredHeight == height) DecoderAction.KEEP
        else DecoderAction.RECONFIGURE
    }

    /** Lit les dimensions du premier DisplayInfo dans un message scrcpy_initial. */
    fun parseInitialDisplaySize(data: ByteArray): DisplaySize? {
        if (data.size < INITIAL_FIXED_SIZE || !startsWith(data, INITIAL_MAGIC)) return null

        val displaysCountOffset = INITIAL_MAGIC.length + 64
        val displaysCount = readInt32(data, displaysCountOffset)
        if (displaysCount < 1) return null

        // DisplayInfo = displayId, width, height, rotation, layerStack, flags (six int32).
        val displayInfoOffset = displaysCountOffset + 4
        val width = readInt32(data, displayInfoOffset + 4)
        val height = readInt32(data, displayInfoOffset + 8)
        if (width <= 0 || height <= 0 || width > 32767 || height > 32767) return null
        return DisplaySize(width, height)
    }

    /** Construit le message binaire type 101, sans octets de remplissage après le dernier champ. */
    fun buildVideoSettings(screenWidth: Int, screenHeight: Int, preset: String): ByteArray {
        var width = screenWidth
        var height = screenHeight
        if (width <= 0 || height <= 0) {
            width = 1080
            height = 2400
        }

        var bitrate = 8_000_000
        var maxFps = 60
        var iFrameInterval = 3
        var codecOptions = ""
        var maxSize = 0
        when (preset) {
            "haute" -> {
                bitrate = 16_000_000
                maxFps = 60
                iFrameInterval = 5
            }
            "latence" -> {
                bitrate = 6_000_000
                maxFps = 60
                maxSize = 1280
                iFrameInterval = 2
                codecOptions = "tune=zerolatency"
            }
        }

        if (maxSize > 0 && maxOf(width, height) > maxSize) {
            val scale = maxSize.toFloat() / maxOf(width, height)
            width = (width * scale).toInt()
            height = (height * scale).toInt()
        }
        width = width and 0x7ffffffe
        height = height and 0x7ffffffe

        val options = codecOptions.toByteArray(Charsets.UTF_8)
        val message = ByteArray(VIDEO_SETTINGS_FIXED_SIZE + options.size)
        var offset = 0
        message[offset++] = 101 // TYPE_CHANGE_STREAM_PARAMETERS
        offset = putInt(message, offset, bitrate)
        offset = putInt(message, offset, maxFps)
        message[offset++] = iFrameInterval.toByte()
        offset = putShort(message, offset, width)
        offset = putShort(message, offset, height)
        offset += 8 // crop l/t/r/b = 0
        message[offset++] = 0 // sendFrameMeta
        message[offset++] = 0xff.toByte() // lockedVideoOrientation = -1
        offset = putInt(message, offset, 0) // displayId
        offset = putInt(message, offset, options.size)
        System.arraycopy(options, 0, message, offset, options.size)
        offset += options.size
        offset = putInt(message, offset, 0) // encoderName length = 0 (auto)
        check(offset == message.size) { "Video settings length mismatch: wrote $offset of ${message.size}" }
        return message
    }

    private fun startsWith(data: ByteArray, value: String): Boolean {
        if (data.size < value.length) return false
        for (index in value.indices) if (data[index] != value[index].code.toByte()) return false
        return true
    }

    private fun readInt32(data: ByteArray, offset: Int): Int =
        ((data[offset].toInt() and 0xff) shl 24) or
            ((data[offset + 1].toInt() and 0xff) shl 16) or
            ((data[offset + 2].toInt() and 0xff) shl 8) or
            (data[offset + 3].toInt() and 0xff)

    private fun putInt(data: ByteArray, offset: Int, value: Int): Int {
        data[offset] = (value shr 24).toByte()
        data[offset + 1] = (value shr 16).toByte()
        data[offset + 2] = (value shr 8).toByte()
        data[offset + 3] = value.toByte()
        return offset + 4
    }

    private fun putShort(data: ByteArray, offset: Int, value: Int): Int {
        data[offset] = (value shr 8).toByte()
        data[offset + 1] = value.toByte()
        return offset + 2
    }
}
