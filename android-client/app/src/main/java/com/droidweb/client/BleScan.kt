package com.droidweb.client

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.ParcelUuid
import androidx.core.content.ContextCompat
import kotlinx.coroutines.suspendCancellableCoroutine

import kotlin.coroutines.resume

/** Service BLE annoncé par le Mac DroidWeb : UUID 16-bit 0xFE44. */
val DROIDWEB_BLE_SERVICE: ParcelUuid =
    ParcelUuid.fromString("0000FE44-0000-1000-8000-00805F9B34FB")

/** Permissions BLE nécessaires selon la version d'Android. */
fun blePermissions(): Array<String> {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
    } else {
        arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
    }
}

fun hasBlePermissions(ctx: Context): Boolean =
    blePermissions().all { ContextCompat.checkSelfPermission(ctx, it) == PackageManager.PERMISSION_GRANTED }

/**
 * Scanne les annonces BLE DroidWeb (service 0xFE44) pendant [timeoutMs].
 * Retourne la première annonce trouvée (la plus forte en RSSI si plusieurs).
 */
@SuppressLint("MissingPermission")
suspend fun scanBle(ctx: Context, timeoutMs: Long = 15000): BleServer? {
    val bm = ctx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager ?: return null
    val adapter: BluetoothAdapter = bm.adapter ?: return null
    if (!adapter.isEnabled) return null
    val scanner: BluetoothLeScanner = adapter.bluetoothLeScanner ?: return null
    val filter = ScanFilter.Builder().setServiceUuid(DROIDWEB_BLE_SERVICE).build()
    val settings = ScanSettings.Builder()
        .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
        .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES)
        .build()
    var best: BleServer? = null
    return suspendCancellableCoroutine { cont ->
        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                // Paquet = manufacturer data, company ID 0xFFFF (test) + payload 'D','W',v3,ip,port,flags,name
                val mfg = result.scanRecord?.manufacturerSpecificData?.get(0xFFFF) ?: return
                if (mfg.size < 12) return
                val parsed = parseBleServiceData(mfg.copyOfRange(2, mfg.size), result.rssi)
                if (parsed != null && (best == null || parsed.rssi > best!!.rssi)) best = parsed
                if (parsed != null && !cont.isActive) return
                if (parsed != null) cont.resume(parsed)
            }
            override fun onScanFailed(errorCode: Int) {
                if (cont.isActive) cont.resume(null)
            }
        }
        try {
            scanner.startScan(listOf(filter), settings, cb)
        } catch (_: Exception) {
            cont.resume(null); return@suspendCancellableCoroutine
        }
        cont.invokeOnCancellation {
            try { scanner.stopScan(cb) } catch (_: Exception) {}
        }
        // timeout
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            try { scanner.stopScan(cb) } catch (_: Exception) {}
            if (cont.isActive) cont.resume(best)
        }, timeoutMs)
    }
}
