package com.droidweb.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BleParseTest {
    // Paquet construit par le Mac : 'D','W', v3, 192.168.1.60, port 8001, internet=1, "Mac de Vic"
    private val pkt = byteArrayOf(
        0x44, 0x57, 0x03,
        0xC0.toByte(), 0xA8.toByte(), 0x01, 0x3C,
        0x1F, 0x41,
        0x01
    ) + "Mac de Vic".toByteArray(Charsets.UTF_8)

    @Test fun parseOk() {
        val b = parseBleServiceData(pkt, -55)
        assertEquals("192.168.1.60", b!!.host)
        assertEquals(8001, b.port)
        assertTrue(b.internetAvailable)
        assertEquals("Mac de Vic", b.name)
        assertEquals(-55, b.rssi)
    }
    @Test fun mauvaisMagic() {
        val bad = pkt.copyOf(); bad[0] = 0x00
        assertNull(parseBleServiceData(bad))
    }
    @Test fun tropCourt() { assertNull(parseBleServiceData(byteArrayOf(0x44, 0x57))) }
    @Test fun mauvaiseVersion() {
        val bad = pkt.copyOf(); bad[2] = 0x09
        assertNull(parseBleServiceData(bad))
    }
    @Test fun stripCompanyId() {
        // paquet manufacturer data complet : company 0xFFFF + payload
        val mfg = byteArrayOf(0xFF.toByte(), 0xFF.toByte()) + pkt
        val b = parseBleServiceData(mfg.copyOfRange(2, mfg.size), -60)
        assertEquals("192.168.1.60", b!!.host)
        assertEquals(8001, b.port)
    }
    @Test fun sansNom() {
        val b = parseBleServiceData(pkt.copyOfRange(0, 10))
        assertEquals("DroidWeb", b!!.name)
        assertEquals("192.168.1.60", b.host)
    }

    @Test fun selectionneLeSignalLePlusFort() {
        val faible = parseBleServiceData(pkt, -82)!!
        val fort = parseBleServiceData(pkt, -41)!!
        assertEquals(fort, strongestBleServer(faible, fort))
        assertEquals(faible, strongestBleServer(faible, null))
    }
}
