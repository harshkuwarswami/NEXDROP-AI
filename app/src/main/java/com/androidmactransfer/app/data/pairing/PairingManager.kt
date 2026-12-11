package com.androidmactransfer.app.data.pairing

import android.util.Log
import com.androidmactransfer.app.data.tcp.ControlMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val TAG = "PairingManager"

/**
 * Client-side manager for PIN pairing and trusted device authentication on Android.
 */
class PairingManager(
    private val credentialStore: CredentialStore,
    private val localDeviceName: String,
    private val sendMessage: suspend (ControlMessage) -> Boolean
) {

    private val _pairingState = MutableStateFlow<PairingState>(PairingState.NotPaired)
    val pairingState: StateFlow<PairingState> = _pairingState.asStateFlow()

    private val _authState = MutableStateFlow<SessionAuthState>(SessionAuthState.UNPAIRED)
    val authState: StateFlow<SessionAuthState> = _authState.asStateFlow()

    // Temporary pending pairing data
    private var activeChallenge: ControlMessage.PairingChallenge? = null
    private var pendingKdfKey: ByteArray? = null
    private var pendingMacDeviceId: String = ""
    private var connectedRemoteName: String = ""

    /**
     * Initializes session context upon TCP HELLO_ACK.
     */
    fun onConnected(macDeviceId: String, remoteDeviceName: String) {
        pendingMacDeviceId = macDeviceId
        connectedRemoteName = remoteDeviceName
        val existing = if (macDeviceId.isNotEmpty()) credentialStore.getTrustedDevice(macDeviceId) else null
        if (existing != null) {
            Log.i(TAG, "Device $macDeviceId is already trusted in store")
        } else {
            _pairingState.value = PairingState.NotPaired
            _authState.value = SessionAuthState.UNPAIRED
        }
    }

    /**
     * Handles incoming control frames from macOS.
     */
    suspend fun handleMessage(message: ControlMessage, scope: CoroutineScope) {
        when (message) {
            is ControlMessage.PairingChallenge -> {
                Log.i(TAG, "Received PAIRING_CHALLENGE (session ${message.pairingSessionId})")
                activeChallenge = message
                _pairingState.value = PairingState.WaitingForPin(message)
                _authState.value = SessionAuthState.PAIRING
            }

            is ControlMessage.PairingSuccess -> {
                Log.i(TAG, "Received PAIRING_SUCCESS for ${message.macDeviceId}")
                val key = pendingKdfKey
                val challenge = activeChallenge
                if (key != null && challenge != null) {
                    val tokenBytes = PairingCrypto.derivePairingToken(key, challenge.pairingSessionId)
                    val tokenBase64 = PairingCrypto.toBase64(tokenBytes)
                    val macId = message.macDeviceId.ifEmpty { pendingMacDeviceId }

                    val trusted = TrustedDevice(
                        deviceId = macId,
                        deviceName = connectedRemoteName.ifEmpty { "Mac" },
                        pairingToken = tokenBase64
                    )
                    credentialStore.saveTrustedDevice(trusted)
                    Log.i(TAG, "Saved trusted device: $macId")

                    _pairingState.value = PairingState.Paired(trusted)
                    _authState.value = SessionAuthState.AUTHENTICATED
                } else {
                    Log.e(TAG, "PairingSuccess received without active KDF key")
                    _pairingState.value = PairingState.Failed("Missing pairing key material")
                }
                clearPendingPairing()
            }

            is ControlMessage.PairingFailure -> {
                Log.w(TAG, "Received PAIRING_FAILURE: ${message.reason}, attempts left: ${message.attemptsRemaining}")
                _pairingState.value = PairingState.Failed(message.reason, message.attemptsRemaining)
                if (message.attemptsRemaining <= 0) {
                    _authState.value = SessionAuthState.UNPAIRED
                    clearPendingPairing()
                }
            }

            is ControlMessage.TrustChallenge -> {
                Log.i(TAG, "Received TRUST_CHALLENGE from Mac")
                _authState.value = SessionAuthState.AUTHENTICATING
                _pairingState.value = PairingState.Authenticating

                val trusted = if (pendingMacDeviceId.isNotEmpty()) {
                    credentialStore.getTrustedDevice(pendingMacDeviceId)
                } else {
                    credentialStore.getAllTrustedDevices().firstOrNull()
                }
                if (trusted != null) {
                    scope.launch(Dispatchers.Default) {
                        try {
                            val tokenBytes = PairingCrypto.fromBase64(trusted.pairingToken)
                            val challengeBytes = PairingCrypto.fromBase64(message.challenge)
                            val hmac = PairingCrypto.computeTrustResponseHmac(
                                tokenBytes,
                                challengeBytes,
                                message.sessionId
                            )
                            val response = ControlMessage.TrustResponse(
                                sessionId = message.sessionId,
                                deviceId = credentialStore.getDeviceId(),
                                responseHmac = PairingCrypto.toBase64(hmac)
                            )
                            sendMessage(response)
                            Log.i(TAG, "Sent TRUST_RESPONSE")
                        } catch (e: Exception) {
                            Log.e(TAG, "Failed computing TRUST_RESPONSE: ${e.message}")
                            _pairingState.value = PairingState.Failed("Authentication failed: ${e.message}")
                        }
                    }
                } else {
                    Log.w(TAG, "TRUST_CHALLENGE received but no trusted credential found in store")
                    _pairingState.value = PairingState.Failed("No trusted credential found")
                }
            }

            is ControlMessage.Authenticated -> {
                Log.i(TAG, "Received AUTHENTICATED from Mac (${message.macDeviceId})")
                _pairingState.value = PairingState.Authenticated(message.macDeviceId)
                _authState.value = SessionAuthState.AUTHENTICATED
            }

            else -> {
                // Other messages ignored by PairingManager
            }
        }
    }

    /**
     * Called when the user enters the PIN on Android.
     */
    suspend fun submitPin(pin: String): Boolean = withContext(Dispatchers.Default) {
        val challenge = activeChallenge ?: run {
            Log.e(TAG, "No active pairing challenge")
            return@withContext false
        }

        if (pin.length != 6 || !pin.all { it.isDigit() }) {
            _pairingState.value = PairingState.Failed("PIN must be 6 digits", 0)
            return@withContext false
        }

        _pairingState.value = PairingState.Verifying
        Log.i(TAG, "Deriving KDF key for PIN...")

        try {
            val saltBytes = PairingCrypto.fromBase64(challenge.salt)
            val challengeBytes = PairingCrypto.fromBase64(challenge.challenge)

            val kdfKey = PairingCrypto.deriveKey(
                pin = pin,
                salt = saltBytes,
                iterations = challenge.kdfIterations,
                keyLengthBytes = challenge.kdfKeyLength
            )
            pendingKdfKey = kdfKey

            val hmacBytes = PairingCrypto.computePairingResponseHmac(
                kdfKey = kdfKey,
                challenge = challengeBytes,
                pairingSessionId = challenge.pairingSessionId,
                sessionId = challenge.sessionId
            )

            val response = ControlMessage.PairingResponse(
                sessionId = challenge.sessionId,
                pairingSessionId = challenge.pairingSessionId,
                deviceId = credentialStore.getDeviceId(),
                deviceName = localDeviceName,
                responseHmac = PairingCrypto.toBase64(hmacBytes)
            )

            Log.i(TAG, "Sending PAIRING_RESPONSE")
            sendMessage(response)
            true
        } catch (e: Exception) {
            Log.e(TAG, "Error computing pairing response: ${e.message}")
            _pairingState.value = PairingState.Failed("Crypto error: ${e.message}")
            false
        }
    }

    fun removeTrustedDevice(macDeviceId: String) {
        credentialStore.removeTrustedDevice(macDeviceId)
        if (_pairingState.value is PairingState.Paired || _pairingState.value is PairingState.Authenticated) {
            _pairingState.value = PairingState.NotPaired
            _authState.value = SessionAuthState.UNPAIRED
        }
    }

    fun reset() {
        clearPendingPairing()
        _pairingState.value = PairingState.NotPaired
        _authState.value = SessionAuthState.UNPAIRED
    }

    private fun clearPendingPairing() {
        activeChallenge = null
        pendingKdfKey = null
    }
}
