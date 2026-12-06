package com.droidweb.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ScrcpyVideoProtocolTest {
    @Test
    fun parsesDisplayDimensionsFromInitialMessage() {
        val data = ByteArray(14 + 64 + 4 + 24)
        "scrcpy_initial".toByteArray(Charsets.US_ASCII).copyInto(data)
        putInt(data, 14 + 64, 1) // one display
        putInt(data, 14 + 64 + 4, 0) // display id
        putInt(data, 14 + 64 + 8, 1080)
        putInt(data, 14 + 64 + 12, 2400)

        assertEquals(ScrcpyVideoProtocol.DisplaySize(1080, 2400), ScrcpyVideoProtocol.parseInitialDisplaySize(data))
    }

    @Test
    fun rejectsInvalidOrIncompleteInitialMessage() {
        assertNull(ScrcpyVideoProtocol.parseInitialDisplaySize(ByteArray(8)))
        val data = ByteArray(14 + 64 + 4 + 24)
        "scrcpy_initial".toByteArray(Charsets.US_ASCII).copyInto(data)
        putInt(data, 14 + 64, 0) // no displays
        assertNull(ScrcpyVideoProtocol.parseInitialDisplaySize(data))
    }

    @Test
    fun videoSettingsHasExactWireLengthAndNoTrailingPadding() {
        val message = ScrcpyVideoProtocol.buildVideoSettings(1080, 2400, "auto")

        assertEquals(101, message[0].toInt() and 0xff)
        assertEquals(36, message.size)
        assertEquals(1080, readUnsignedShort(message, 10))
        assertEquals(2400, readUnsignedShort(message, 12))
        assertEquals(0, readInt(message, 28)) // options length
        assertEquals(0, readInt(message, 32)) // encoder name length
    }

    @Test
    fun latencyPresetIncludesExactlyItsOptionsAndEvenDimensions() {
        val message = ScrcpyVideoProtocol.buildVideoSettings(1080, 2400, "latence")
        val options = "tune=zerolatency".toByteArray(Charsets.UTF_8)

        assertEquals(36 + options.size, message.size)
        assertEquals(576, readUnsignedShort(message, 10))
        assertEquals(1280, readUnsignedShort(message, 12))
        assertEquals(options.size, readInt(message, 28))
        assertEquals(0, readInt(message, message.size - 4)) // encoder name length
        assertEquals(options.toList(), message.copyOfRange(32, 32 + options.size).toList())
    }

    @Test
    fun decoderWaitsUntilRunningSurfaceAndStreamDimensionsAreAvailable() {
        assertEquals(
            ScrcpyVideoProtocol.DecoderAction.WAIT,
            ScrcpyVideoProtocol.decoderAction(false, true, 1080, 2400, false, 0, 0),
        )
        assertEquals(
            ScrcpyVideoProtocol.DecoderAction.WAIT,
            ScrcpyVideoProtocol.decoderAction(true, false, 1080, 2400, false, 0, 0),
        )
        assertEquals(
            ScrcpyVideoProtocol.DecoderAction.WAIT,
            ScrcpyVideoProtocol.decoderAction(true, true, 0, 0, false, 0, 0),
        )
        assertEquals(
            ScrcpyVideoProtocol.DecoderAction.CONFIGURE,
            ScrcpyVideoProtocol.decoderAction(true, true, 1080, 2400, false, 0, 0),
        )
    }

    @Test
    fun decoderKeepsMatchingConfigurationAndRecreatesForChangedDimensions() {
        assertEquals(
            ScrcpyVideoProtocol.DecoderAction.KEEP,
            ScrcpyVideoProtocol.decoderAction(true, true, 1080, 2400, true, 1080, 2400),
        )
        assertEquals(
            ScrcpyVideoProtocol.DecoderAction.RECONFIGURE,
            ScrcpyVideoProtocol.decoderAction(true, true, 2400, 1080, true, 1080, 2400),
        )
    }

    private fun readUnsignedShort(data: ByteArray, offset: Int): Int =
        ((data[offset].toInt() and 0xff) shl 8) or (data[offset + 1].toInt() and 0xff)

    private fun readInt(data: ByteArray, offset: Int): Int =
        ((data[offset].toInt() and 0xff) shl 24) or
            ((data[offset + 1].toInt() and 0xff) shl 16) or
            ((data[offset + 2].toInt() and 0xff) shl 8) or
            (data[offset + 3].toInt() and 0xff)

    private fun putInt(data: ByteArray, offset: Int, value: Int) {
        data[offset] = (value shr 24).toByte()
        data[offset + 1] = (value shr 16).toByte()
        data[offset + 2] = (value shr 8).toByte()
        data[offset + 3] = value.toByte()
    }
}
