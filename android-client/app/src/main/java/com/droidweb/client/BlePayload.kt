package com.droidweb.client

/** Payload reçu par BLE : le Mac annonce son IP/port pour l'appairage sans QR. */
data class BleServer(
    val host: String,
    val port: Int,
    val name: String,
    val internetAvailable: Boolean,
    val rssi: Int,
)

/** Conserve l’annonceur au signal le plus fort (RSSI le plus proche de zéro). */
fun strongestBleServer(current: BleServer?, candidate: BleServer?): BleServer? = when {
    candidate == null -> current
    current == null || candidate.rssi > current.rssi -> candidate
    else -> current
}

/**
 * Parse le service data binaire de l'annonce DroidWeb :
 * 'D','W', version(1), ip(4), port(2 BE), flags(1: bit0=internet), name(utf8, le reste).
 * Fonction pure (testable en JVM, sans dépendance Android).
 */
fun parseBleServiceData(data: ByteArray, rssi: Int = 0): BleServer? {
    if (data.size < 10) return null
    if (data[0] != 'D'.code.toByte() || data[1] != 'W'.code.toByte()) return null
    val version = data[2].toInt() and 0xFF
    if (version != 3) return null
    val ip = "${data[3].toInt() and 0xFF}.${data[4].toInt() and 0xFF}.${data[5].toInt() and 0xFF}.${data[6].toInt() and 0xFF}"
    val port = ((data[7].toInt() and 0xFF) shl 8) or (data[8].toInt() and 0xFF)
    val flags = data[9].toInt() and 0xFF
    val name = String(data.copyOfRange(10, data.size), Charsets.UTF_8).ifBlank { "DroidWeb" }
    return BleServer(ip, port, name, flags and 1 == 1, rssi)
}
