package com.androidmactransfer.app.repository

import android.content.Context
import android.util.Log
import com.androidmactransfer.app.data.model.DiscoveredDevice
import com.androidmactransfer.app.data.nsd.DiscoveryEvent
import com.androidmactransfer.app.data.nsd.NsdDiscoveryManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private const val TAG = "DiscoveryRepository"

/**
 * Single source of truth for device discovery state.
 * Converts the event stream from [NsdDiscoveryManager] into observable [StateFlow]s
 * consumed by the ViewModel.
 */
class DiscoveryRepository(context: Context) {

    private val discoveryManager = NsdDiscoveryManager(context)

    private val _devices = MutableStateFlow<List<DiscoveredDevice>>(emptyList())
    val devices: StateFlow<List<DiscoveredDevice>> = _devices.asStateFlow()

    private val _isDiscovering = MutableStateFlow(false)
    val isDiscovering: StateFlow<Boolean> = _isDiscovering.asStateFlow()

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    private var discoveryJob: Job? = null

    /** Begin discovery. Clears the existing device list and any prior error. */
    fun startDiscovery(scope: CoroutineScope) {
        if (discoveryJob?.isActive == true) {
            Log.d(TAG, "Discovery already active, ignoring start request")
            return
        }

        _devices.value = emptyList()
        _error.value = null

        discoveryJob = scope.launch {
            discoveryManager.discoverDevices().collect { event ->
                when (event) {
                    is DiscoveryEvent.Started -> {
                        _isDiscovering.value = true
                        Log.i(TAG, "Discovery active")
                    }
                    is DiscoveryEvent.Stopped -> {
                        _isDiscovering.value = false
                        Log.i(TAG, "Discovery inactive")
                    }
                    is DiscoveryEvent.DeviceFound -> {
                        _devices.update { current ->
                            // If the device was seen before (e.g. re-resolved), replace it.
                            val existingIndex = current.indexOfFirst { it.name == event.device.name }
                            if (existingIndex >= 0) {
                                current.toMutableList().also { it[existingIndex] = event.device }
                            } else {
                                current + event.device
                            }
                        }
                        Log.i(TAG, "Device list updated: ${_devices.value.size} device(s)")
                    }
                    is DiscoveryEvent.DeviceLost -> {
                        _devices.update { current ->
                            current.filter { it.name != event.serviceName }
                        }
                        Log.i(TAG, "Device removed: ${event.serviceName}")
                    }
                    is DiscoveryEvent.Error -> {
                        _error.value = event.message
                        _isDiscovering.value = false
                        Log.e(TAG, "Discovery error: ${event.message}")
                    }
                }
            }
        }
    }

    /** Cancel discovery and release all resources. */
    fun stopDiscovery() {
        discoveryJob?.cancel()
        discoveryJob = null
        _isDiscovering.value = false
        Log.i(TAG, "Discovery stopped by caller")
    }
}
