package com.androidmactransfer.app.repository

import android.content.Context
import android.util.Log
import com.androidmactransfer.app.data.model.DiscoveredDevice
import com.androidmactransfer.app.data.pairing.CredentialStore
import com.androidmactransfer.app.data.pairing.PairingManager
import com.androidmactransfer.app.data.pairing.PairingState
import com.androidmactransfer.app.data.pairing.SecureCredentialStore
import com.androidmactransfer.app.data.pairing.SessionAuthState
import com.androidmactransfer.app.data.pairing.TrustedDevice
import com.androidmactransfer.app.data.tcp.ConnectionState
import com.androidmactransfer.app.data.tcp.ControlMessage
import com.androidmactransfer.app.data.tcp.TcpClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

private const val TAG = "ConnectionRepository"

/**
 * Manages the lifecycle of a single TCP connection to one macOS device,
 * including Phase 3 PIN pairing and trusted authentication.
 */
class ConnectionRepository(
    private val context: Context,
    val credentialStore: CredentialStore = SecureCredentialStore(context)
) {

    private var client: TcpClient? = null
    private var connectJob: Job? = null
    private var messageJob: Job? = null

    private val _connectionState = MutableStateFlow<ConnectionState>(ConnectionState.Disconnected)
    val connectionState: StateFlow<ConnectionState> = _connectionState.asStateFlow()

    private val _pairingState = MutableStateFlow<PairingState>(PairingState.NotPaired)
    val pairingState: StateFlow<PairingState> = _pairingState.asStateFlow()

    private val _authState = MutableStateFlow<SessionAuthState>(SessionAuthState.UNPAIRED)
    val authState: StateFlow<SessionAuthState> = _authState.asStateFlow()

    private var pairingManager: PairingManager? = null
    val manifestStore: com.androidmactransfer.app.core.transfer.TransferManifestStore =
        com.androidmactransfer.app.core.transfer.SharedPrefsTransferManifestStore(context)

    var transferEngine: com.androidmactransfer.app.core.transfer.TransferEngine? = null
        private set

    private val _activeProgress = MutableStateFlow<com.androidmactransfer.app.core.transfer.TransferProgress?>(null)
    val activeProgress: StateFlow<com.androidmactransfer.app.core.transfer.TransferProgress?> = _activeProgress.asStateFlow()

    private val _pendingIncomingOffer = MutableStateFlow<ControlMessage.TransferRequest?>(null)
    val pendingIncomingOffer: StateFlow<ControlMessage.TransferRequest?> = _pendingIncomingOffer.asStateFlow()

    /** Non-null while a device is being connected or is connected. */
    private var targetDevice: DiscoveredDevice? = null

    // ── Public API ────────────────────────────────────────────────────────────

    /**
     * Initiates a connection to [device] using [scope].
     * If a connection is already active, it is disconnected first.
     */
    fun connect(device: DiscoveredDevice, scope: CoroutineScope) {
        if (device.host == null) {
            _connectionState.value = ConnectionState.Failed("Device has no resolved IP address")
            return
        }

        // Disconnect any existing session first
        connectJob?.cancel()
        messageJob?.cancel()
        client?.let { scope.launch { it.disconnect() } }

        targetDevice = device
        val localName = android.os.Build.MODEL
        val deviceId = credentialStore.getDeviceId()

        val newClient = TcpClient(
            host            = device.host,
            port            = device.port,
            localDeviceName = localName,
            localDeviceId   = deviceId
        )
        client = newClient

        val pManager = PairingManager(
            credentialStore  = credentialStore,
            localDeviceName  = localName,
            sendMessage      = { msg -> newClient.sendControlMessage(msg) }
        )
        pairingManager = pManager

        val tEngine = com.androidmactransfer.app.core.transfer.TransferEngine(
            manifestStore = manifestStore,
            sendControlMessage = { msg -> newClient.sendControlMessage(msg) },
            sendBinaryChunk = { chunk -> newClient.sendBinaryChunk(chunk) },
            context = context
        )
        transferEngine = tEngine

        connectJob = scope.launch {
            // Forward state
            launch {
                newClient.state.collect { state ->
                    _connectionState.value = state
                    if (state is ConnectionState.Connected) {
                        pManager.onConnected(
                            macDeviceId = state.session.macDeviceId,
                            remoteDeviceName = state.session.remoteName
                        )
                    } else if (state is ConnectionState.Disconnected || state is ConnectionState.Failed) {
                        pManager.reset()
                        tEngine.reset()
                    }
                }
            }

            launch {
                pManager.pairingState.collect {
                    _pairingState.value = it
                }
            }

            launch {
                pManager.authState.collect {
                    _authState.value = it
                }
            }

            launch {
                tEngine.activeProgress.collect {
                    _activeProgress.value = it
                }
            }

            launch {
                tEngine.pendingIncomingOffer.collect {
                    _pendingIncomingOffer.value = it
                }
            }

            // Forward control messages
            messageJob = launch {
                newClient.incomingMessages.collect { msg ->
                    pManager.handleMessage(msg, scope)
                    tEngine.handleControlMessage(msg, scope)
                }
            }

            // Forward binary chunk frames
            launch {
                newClient.incomingBinaryChunks.collect { chunk ->
                    tEngine.handleBinaryChunk(chunk)
                }
            }

            newClient.connect(scope)
        }

        Log.i(TAG, "Connecting to ${device.name} (${device.host}:${device.port})")
    }

    /**
     * Sends [file] to the connected peer. Only permitted if authenticated.
     */
    fun sendFile(file: java.io.File, scope: CoroutineScope): Boolean {
        if (_authState.value != SessionAuthState.AUTHENTICATED) {
            Log.w(TAG, "Cannot send file: session not authenticated")
            return false
        }
        val conn = _connectionState.value
        if (conn !is ConnectionState.Connected) {
            Log.w(TAG, "Cannot send file: not connected")
            return false
        }
        val engine = transferEngine ?: return false
        engine.startSend(file, conn.session.sessionId, scope)
        return true
    }

    /**
     * Accepts a pending incoming transfer.
     */
    fun acceptIncomingTransfer(targetDirectory: java.io.File, scope: CoroutineScope) {
        val offer = _pendingIncomingOffer.value ?: return
        transferEngine?.acceptIncomingTransfer(offer, targetDirectory, scope)
    }

    /**
     * Rejects a pending incoming transfer.
     */
    fun rejectIncomingTransfer() {
        val offer = _pendingIncomingOffer.value ?: return
        transferEngine?.rejectIncomingTransfer(offer)
    }

    fun pauseTransfer() {
        transferEngine?.pause()
    }

    fun resumeTransfer() {
        transferEngine?.resume()
    }

    fun cancelTransfer() {
        transferEngine?.cancel()
    }

    /**
     * Submits the 6-digit PIN entered by user.
     */
    suspend fun submitPin(pin: String): Boolean {
        return pairingManager?.submitPin(pin) ?: false
    }

    /**
     * Removes trust for a Mac.
     */
    fun removeTrustedDevice(macDeviceId: String) {
        credentialStore.removeTrustedDevice(macDeviceId)
        pairingManager?.removeTrustedDevice(macDeviceId)
    }

    fun getAllTrustedDevices(): List<TrustedDevice> {
        return credentialStore.getAllTrustedDevices()
    }

    /**
     * Disconnects the current session and resets state to [ConnectionState.Disconnected].
     */
    fun disconnect(scope: CoroutineScope) {
        connectJob?.cancel()
        connectJob = null
        messageJob?.cancel()
        messageJob = null
        val c = client
        client = null
        targetDevice = null
        pairingManager?.reset()
        pairingManager = null
        transferEngine?.reset()
        transferEngine = null

        if (c != null) {
            scope.launch { c.disconnect() }
        } else {
            _connectionState.value = ConnectionState.Disconnected
        }
        _pairingState.value = PairingState.NotPaired
        _authState.value = SessionAuthState.UNPAIRED
        Log.i(TAG, "Disconnect requested")
    }

    /** The device currently targeted for connection (may not yet be connected). */
    fun targetDevice(): DiscoveredDevice? = targetDevice
}

