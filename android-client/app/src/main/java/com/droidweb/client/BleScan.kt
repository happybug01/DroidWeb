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
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import androidx.core.content.ContextCompat
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.concurrent.atomic.AtomicBoolean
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
 * Le manufacturerSpecificData d'Android exclut déjà l'identifiant fabricant 0xFFFF.
 * Retourne, à la fin de la fenêtre, l'annonce valide reçue avec le meilleur RSSI.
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
    return suspendCancellableCoroutine { cont ->
        val lock = Any()
        var best: BleServer? = null
        val finished = AtomicBoolean(false)
        val handler = Handler(Looper.getMainLooper())
        lateinit var callback: ScanCallback
        lateinit var timeout: Runnable

        fun bestSoFar(): BleServer? = synchronized(lock) { best }
        fun finish(result: BleServer?) {
            if (!finished.compareAndSet(false, true)) return
            handler.removeCallbacks(timeout)
            try { scanner.stopScan(callback) } catch (_: Exception) {}
            if (cont.isActive) cont.resume(result)
        }

        timeout = Runnable { finish(bestSoFar()) }
        callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                // Android fournit ici uniquement le payload DW (l'ID fabricant est séparé).
                val manufacturerData = result.scanRecord?.manufacturerSpecificData?.get(0xFFFF) ?: return
                val parsed = parseBleServiceData(manufacturerData, result.rssi) ?: return
                synchronized(lock) { best = strongestBleServer(best, parsed) }
            }

            override fun onScanFailed(errorCode: Int) {
                finish(bestSoFar())
            }
        }
        try {
            scanner.startScan(listOf(filter), settings, callback)
        } catch (_: Exception) {
            finish(null)
            return@suspendCancellableCoroutine
        }
        cont.invokeOnCancellation {
            finished.set(true)
            handler.removeCallbacks(timeout)
            try { scanner.stopScan(callback) } catch (_: Exception) {}
        }
        handler.postDelayed(timeout, timeoutMs.coerceAtLeast(1L))
    }
}
