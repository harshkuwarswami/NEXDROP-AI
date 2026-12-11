package com.androidmactransfer.app.ui.discovery

import android.app.Application
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.androidmactransfer.app.core.transfer.*
import com.androidmactransfer.app.data.model.DiscoveredDevice
import com.androidmactransfer.app.data.pairing.PairingState
import com.androidmactransfer.app.data.pairing.SessionAuthState
import com.androidmactransfer.app.data.pairing.TrustedDevice
import com.androidmactransfer.app.data.tcp.ConnectionState
import com.androidmactransfer.app.data.tcp.ControlMessage
import com.androidmactransfer.app.repository.ConnectionRepository
import com.androidmactransfer.app.repository.DiscoveryRepository
import com.androidmactransfer.app.repository.TransferHistoryRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.io.File

/**
 * Main ViewModel for NexDrop. Coordinates discovery, connection, pairing, and transfers.
 * Integrates with Foreground Service and History Persistence.
 */
class DiscoveryViewModel(application: Application) : AndroidViewModel(application) {

    private val discoveryRepository = DiscoveryRepository(application)
    private val connectionRepository = ConnectionRepository(application)
    val historyRepository = TransferHistoryRepository(application)

    // ── Discovery state ───────────────────────────────────────────────────────

    val devices: StateFlow<List<DiscoveredDevice>> = discoveryRepository.devices
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    val isDiscovering: StateFlow<Boolean> = discoveryRepository.isDiscovering
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), false)

    val error: StateFlow<String?> = discoveryRepository.error
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    // ── Connection state ──────────────────────────────────────────────────────

    val connectionState: StateFlow<ConnectionState> = connectionRepository.connectionState
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ConnectionState.Disconnected)

    // ── Pairing state ─────────────────────────────────────────────────────────

    val pairingState: StateFlow<PairingState> = connectionRepository.pairingState
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), PairingState.NotPaired)

    val authState: StateFlow<SessionAuthState> = connectionRepository.authState
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SessionAuthState.UNPAIRED)

    // ── Transfer state ────────────────────────────────────────────────────────

    val activeProgress: StateFlow<TransferProgress?> = connectionRepository.activeProgress
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    val pendingIncomingOffer: StateFlow<ControlMessage.TransferRequest?> = connectionRepository.pendingIncomingOffer
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    private val _selectedFiles = MutableStateFlow<List<File>>(emptyList())
    val selectedFiles: StateFlow<List<File>> = _selectedFiles.asStateFlow()

    val selectedFile = MutableStateFlow<File?>(null).also { flow ->
        viewModelScope.launch {
            _selectedFiles.collect { files ->
                flow.value = files.firstOrNull()
            }
        }
    }.asStateFlow()

    private val _trustedDevices = MutableStateFlow<List<TrustedDevice>>(emptyList())
    val trustedDevices: StateFlow<List<TrustedDevice>> = _trustedDevices.asStateFlow()

    // ── Service Binding ───────────────────────────────────────────────────────
    
    private var transferService: TransferService? = null
    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val binder = service as TransferService.LocalBinder
            transferService = binder.getService()
            transferService?.setRepository(connectionRepository)
        }
        override fun onServiceDisconnected(name: ComponentName?) {
            transferService = null
        }
    }

    init {
        refreshTrustedDevices()
        startDiscovery()
        
        // Bind foreground service
        val intent = Intent(application, TransferService::class.java)
        application.bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)

        // Record history when transfers complete
        viewModelScope.launch {
            connectionRepository.activeProgress.collect { progress ->
                if (progress?.status == TransferStatus.COMPLETED) {
                    val manifest = connectionRepository.manifestStore.getManifest(progress.transferId)
                    if (manifest != null) {
                        historyRepository.addEntry(manifest)
                    }
                    
                    // Simple multi-file queue: send next if more are selected
                    if (_selectedFiles.value.size > 1) {
                        _selectedFiles.value = _selectedFiles.value.drop(1)
                        sendNextFile()
                    } else {
                        _selectedFiles.value = emptyList()
                    }
                }
            }
        }
    }

    private fun sendNextFile() {
        val file = _selectedFiles.value.firstOrNull() ?: return
        connectionRepository.sendFile(file, viewModelScope)
    }

    fun refreshTrustedDevices() {
        _trustedDevices.value = connectionRepository.getAllTrustedDevices()
    }

    // ── Actions ──────────────────────────────────────────────────────────────

    fun startDiscovery() = discoveryRepository.startDiscovery(viewModelScope)
    fun stopDiscovery() = discoveryRepository.stopDiscovery()
    fun retryDiscovery() {
        stopDiscovery()
        startDiscovery()
    }

    fun connectToDevice(device: DiscoveredDevice) = connectionRepository.connect(device, viewModelScope)
    fun disconnect() = connectionRepository.disconnect(viewModelScope)

    fun submitPin(pin: String) {
        viewModelScope.launch {
            connectionRepository.submitPin(pin)
            refreshTrustedDevices()
        }
    }

    fun removeTrustedDevice(macDeviceId: String) {
        connectionRepository.removeTrustedDevice(macDeviceId)
        refreshTrustedDevices()
    }

    fun selectLocalFile(file: File) { _selectedFiles.value = listOf(file) }
    fun addSelectedFiles(files: List<File>) { _selectedFiles.value += files }
    
    fun sendSelectedFile() = sendNextFile()

    fun acceptIncomingTransfer(targetDirectory: File) {
        val offer = pendingIncomingOffer.value ?: return
        // Sanitise filename
        val sanitizedName = offer.fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val sanitizedOffer = offer.copy(fileName = sanitizedName)
        connectionRepository.transferEngine?.acceptIncomingTransfer(sanitizedOffer, targetDirectory, viewModelScope)
    }

    fun rejectIncomingTransfer() = connectionRepository.rejectIncomingTransfer()
    fun pauseTransfer() = connectionRepository.pauseTransfer()
    fun resumeTransfer() = connectionRepository.resumeTransfer()
    fun cancelTransfer() {
        connectionRepository.cancelTransfer()
        _selectedFiles.value = emptyList()
    }
    fun resetTransfer() {
        connectionRepository.cancelTransfer()
        _selectedFiles.value = emptyList()
    }

    override fun onCleared() {
        super.onCleared()
        discoveryRepository.stopDiscovery()
        connectionRepository.disconnect(viewModelScope)
        try {
            getApplication<Application>().unbindService(serviceConnection)
        } catch (_: Exception) {}
    }
}
