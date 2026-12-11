package com.androidmactransfer.app.data.nsd

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.util.Log
import com.androidmactransfer.app.data.model.DiscoveredDevice
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.launch
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

private const val TAG = "NsdDiscoveryManager"

/** Bonjour/mDNS service type — must match the macOS advertiser exactly. */
const val SERVICE_TYPE = "_androidmactransfer._tcp"

/** Events emitted by the discovery flow. */
sealed class DiscoveryEvent {
    data class DeviceFound(val device: DiscoveredDevice) : DiscoveryEvent()
    data class DeviceLost(val serviceName: String) : DiscoveryEvent()
    data class Error(val errorCode: Int, val message: String) : DiscoveryEvent()
    object Started : DiscoveryEvent()
    object Stopped : DiscoveryEvent()
}

/**
 * Wraps Android's [NsdManager] in a coroutine-friendly [Flow].
 *
 * Key design decisions:
 *  - Uses [callbackFlow] to bridge the callback-based NsdManager API to coroutines.
 *  - Acquires a [WifiManager.MulticastLock] before starting discovery.
 *    Many Android OEM ROMs (Xiaomi/MIUI, some Samsung builds) silently drop
 *    multicast packets unless an app holds this lock, breaking mDNS entirely.
 *  - Serialises [NsdManager.resolveService] calls via a [Channel] because the
 *    platform only supports one concurrent resolution on older API levels.
 */
class NsdDiscoveryManager(private val context: Context) {

    private val nsdManager = context.getSystemService(Context.NSD_SERVICE) as NsdManager

    /**
     * Returns a cold [Flow] of [DiscoveryEvent]s.
     * Discovery starts when the flow is collected and stops when collection is cancelled.
     */
    fun discoverDevices(): Flow<DiscoveryEvent> = callbackFlow {
        // Acquire multicast lock so mDNS packets are not filtered by the Wi-Fi driver.
        val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        val multicastLock = wifiManager.createMulticastLock(TAG).apply {
            setReferenceCounted(true)
            acquire()
        }
        Log.d(TAG, "Multicast lock acquired")

        // Channel used to serialise resolveService calls one at a time.
        val resolutionQueue = Channel<NsdServiceInfo>(Channel.UNLIMITED)

        // Coroutine that drains the queue and resolves services sequentially.
        launch {
            for (serviceInfo in resolutionQueue) {
                resolveService(serviceInfo)?.let { device ->
                    trySend(DiscoveryEvent.DeviceFound(device))
                }
            }
        }

        val discoveryListener = object : NsdManager.DiscoveryListener {

            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                Log.e(TAG, "Discovery start failed: errorCode=$errorCode")
                trySend(DiscoveryEvent.Error(errorCode, "Discovery start failed (code $errorCode)"))
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                Log.w(TAG, "Discovery stop failed: errorCode=$errorCode")
            }

            override fun onDiscoveryStarted(serviceType: String) {
                Log.i(TAG, "Discovery started for $serviceType")
                trySend(DiscoveryEvent.Started)
            }

            override fun onDiscoveryStopped(serviceType: String) {
                Log.i(TAG, "Discovery stopped for $serviceType")
                trySend(DiscoveryEvent.Stopped)
            }

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                Log.i(TAG, "Service found: ${serviceInfo.serviceName}")
                // Queue for sequential resolution — do not resolve inline.
                resolutionQueue.trySend(serviceInfo)
            }

            override fun onServiceLost(serviceInfo: NsdServiceInfo) {
                Log.i(TAG, "Service lost: ${serviceInfo.serviceName}")
                trySend(DiscoveryEvent.DeviceLost(serviceInfo.serviceName))
            }
        }

        Log.i(TAG, "Starting NSD discovery for $SERVICE_TYPE")
        nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discoveryListener)

        awaitClose {
            Log.i(TAG, "Stopping NSD discovery")
            resolutionQueue.close()
            multicastLock.release()
            Log.d(TAG, "Multicast lock released")
            try {
                nsdManager.stopServiceDiscovery(discoveryListener)
            } catch (e: IllegalArgumentException) {
                // Listener may already be unregistered if discovery failed to start.
                Log.w(TAG, "stopServiceDiscovery: listener already unregistered (${e.message})")
            }
        }
    }

    /**
     * Suspends until [NsdManager.resolveService] completes (success or failure).
     * Returns a [DiscoveredDevice] on success, null on failure.
     *
     * NOTE: resolveService(NsdServiceInfo, ResolveListener) and NsdServiceInfo.host are
     * deprecated in API 33 in favour of registerServiceInfoCallback / hostAddresses.
     * We suppress the warnings here because minSdk = 26 requires keeping the old path.
     * When minSdk is raised to 33+, replace this with registerServiceInfoCallback.
     */
    @Suppress("DEPRECATION")
    private suspend fun resolveService(serviceInfo: NsdServiceInfo): DiscoveredDevice? =
        suspendCoroutine { continuation ->
            nsdManager.resolveService(serviceInfo, object : NsdManager.ResolveListener {

                override fun onServiceResolved(resolved: NsdServiceInfo) {
                    Log.i(TAG, "Resolved: ${resolved.serviceName} → ${resolved.host}:${resolved.port}")
                    val device = DiscoveredDevice(
                        name = resolved.serviceName,
                        host = resolved.host,
                        port = resolved.port,
                        isResolved = true
                    )
                    continuation.resume(device)
                }

                override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
                    Log.w(TAG, "Resolution failed for ${info.serviceName}: errorCode=$errorCode")
                    continuation.resume(null)
                }
            })
        }
}
