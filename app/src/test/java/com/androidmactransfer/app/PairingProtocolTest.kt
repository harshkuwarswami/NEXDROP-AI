package com.androidmactransfer.app

import com.androidmactransfer.app.data.pairing.InMemoryCredentialStore
import com.androidmactransfer.app.data.pairing.PairingCrypto
import com.androidmactransfer.app.data.pairing.PairingManager
import com.androidmactransfer.app.data.pairing.PairingState
import com.androidmactransfer.app.data.pairing.SessionAuthState
import com.androidmactransfer.app.data.tcp.ControlMessage
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PairingProtocolTest {

    private val testDispatcher = StandardTestDispatcher()
    private val testScope = TestScope(testDispatcher)

    // ── Message Serialization Tests ──────────────────────────────────────────

    @Test
    fun `PairingChallenge serializes and deserializes correctly`() {
        val original = ControlMessage.PairingChallenge(
            sessionId = "sess-1",
            pairingSessionId = "psess-1",
            challenge = "Y2hhbGxlbmdl",
            salt = "c2FsdA==",
            kdfIterations = 200_000,
            expiresInSeconds = 120
        )
        val json = ControlMessage.toJson(original)
        val deserialized = ControlMessage.fromJson(json) as ControlMessage.PairingChallenge

        assertEquals(original.sessionId, deserialized.sessionId)
        assertEquals(original.pairingSessionId, deserialized.pairingSessionId)
        assertEquals(original.challenge, deserialized.challenge)
        assertEquals(original.salt, deserialized.salt)
        assertEquals(original.kdfIterations, deserialized.kdfIterations)
        assertEquals(original.expiresInSeconds, deserialized.expiresInSeconds)
    }

    @Test
    fun `PairingResponse serializes and deserializes correctly`() {
        val original = ControlMessage.PairingResponse(
            sessionId = "sess-1",
            pairingSessionId = "psess-1",
            deviceId = "dev-1",
            deviceName = "Pixel 8",
            responseHmac = "aG1hYw=="
        )
        val json = ControlMessage.toJson(original)
        val deserialized = ControlMessage.fromJson(json) as ControlMessage.PairingResponse

        assertEquals(original.sessionId, deserialized.sessionId)
        assertEquals(original.pairingSessionId, deserialized.pairingSessionId)
        assertEquals(original.deviceId, deserialized.deviceId)
        assertEquals(original.deviceName, deserialized.deviceName)
        assertEquals(original.responseHmac, deserialized.responseHmac)
    }

    @Test
    fun `PairingSuccess serializes and deserializes correctly`() {
        val original = ControlMessage.PairingSuccess(
            sessionId = "sess-1",
            pairingSessionId = "psess-1",
            macDeviceId = "mac-1"
        )
        val json = ControlMessage.toJson(original)
        val deserialized = ControlMessage.fromJson(json) as ControlMessage.PairingSuccess

        assertEquals(original.sessionId, deserialized.sessionId)
        assertEquals(original.pairingSessionId, deserialized.pairingSessionId)
        assertEquals(original.macDeviceId, deserialized.macDeviceId)
    }

    @Test
    fun `PairingFailure serializes and deserializes correctly`() {
        val original = ControlMessage.PairingFailure(
            sessionId = "sess-1",
            pairingSessionId = "psess-1",
            reason = "INVALID_RESPONSE",
            attemptsRemaining = 2
        )
        val json = ControlMessage.toJson(original)
        val deserialized = ControlMessage.fromJson(json) as ControlMessage.PairingFailure

        assertEquals(original.sessionId, deserialized.sessionId)
        assertEquals(original.reason, deserialized.reason)
        assertEquals(2, deserialized.attemptsRemaining)
    }

    @Test
    fun `TrustChallenge and TrustResponse serialize correctly`() {
        val challenge = ControlMessage.TrustChallenge(sessionId = "sess-1", challenge = "Y2hhbA==")
        val chalJson = ControlMessage.toJson(challenge)
        val parsedChal = ControlMessage.fromJson(chalJson) as ControlMessage.TrustChallenge
        assertEquals(challenge.challenge, parsedChal.challenge)

        val response = ControlMessage.TrustResponse(sessionId = "sess-1", deviceId = "dev-1", responseHmac = "aG1hYw==")
        val respJson = ControlMessage.toJson(response)
        val parsedResp = ControlMessage.fromJson(respJson) as ControlMessage.TrustResponse
        assertEquals(response.responseHmac, parsedResp.responseHmac)
    }

    @Test
    fun `Authenticated serializes and deserializes correctly`() {
        val original = ControlMessage.Authenticated(sessionId = "sess-1", macDeviceId = "mac-1")
        val json = ControlMessage.toJson(original)
        val deserialized = ControlMessage.fromJson(json) as ControlMessage.Authenticated

        assertEquals(original.sessionId, deserialized.sessionId)
        assertEquals(original.macDeviceId, deserialized.macDeviceId)
    }

    // ── PairingManager State Flow Tests ──────────────────────────────────────

    @Test
    fun `PairingManager happy path - challenge, submit PIN, success`() = testScope.runTest {
        val store = InMemoryCredentialStore()
        val sentMessages = mutableListOf<ControlMessage>()

        val manager = PairingManager(
            credentialStore = store,
            localDeviceName = "Pixel 8",
            sendMessage = { msg ->
                sentMessages.add(msg)
                true
            }
        )

        manager.onConnected(macDeviceId = "mac-1", remoteDeviceName = "John's Mac")
        assertEquals(PairingState.NotPaired, manager.pairingState.value)
        assertEquals(SessionAuthState.UNPAIRED, manager.authState.value)

        // 1. Receive PAIRING_CHALLENGE from Mac
        val salt = PairingCrypto.toBase64(ByteArray(32) { 0x01 })
        val challenge = PairingCrypto.toBase64(ByteArray(32) { 0x02 })
        val challengeMsg = ControlMessage.PairingChallenge(
            sessionId = "sess-1",
            pairingSessionId = "psess-1",
            challenge = challenge,
            salt = salt,
            kdfIterations = 1000 // fast in unit test
        )

        manager.handleMessage(challengeMsg, this)
        assertTrue(manager.pairingState.value is PairingState.WaitingForPin)
        assertEquals(SessionAuthState.PAIRING, manager.authState.value)

        // 2. User enters correct PIN
        val success = manager.submitPin("123456")
        assertTrue(success)
        assertEquals(1, sentMessages.size)
        assertTrue(sentMessages[0] is ControlMessage.PairingResponse)

        // 3. Mac verifies and sends PAIRING_SUCCESS
        val successMsg = ControlMessage.PairingSuccess(
            sessionId = "sess-1",
            pairingSessionId = "psess-1",
            macDeviceId = "mac-1"
        )
        manager.handleMessage(successMsg, this)

        assertTrue(manager.pairingState.value is PairingState.Paired)
        assertEquals(SessionAuthState.AUTHENTICATED, manager.authState.value)
        assertNotNull(store.getTrustedDevice("mac-1"))
    }

    @Test
    fun `PairingManager invalid PIN rejection`() = testScope.runTest {
        val store = InMemoryCredentialStore()
        val manager = PairingManager(
            credentialStore = store,
            localDeviceName = "Pixel 8",
            sendMessage = { true }
        )

        val challengeMsg = ControlMessage.PairingChallenge(
            sessionId = "sess-1",
            pairingSessionId = "psess-1",
            challenge = PairingCrypto.toBase64(ByteArray(32)),
            salt = PairingCrypto.toBase64(ByteArray(32))
        )
        manager.handleMessage(challengeMsg, this)

        // Submit bad format PIN (less than 6 digits)
        val submitted = manager.submitPin("123")
        assertFalse(submitted)
        assertTrue(manager.pairingState.value is PairingState.Failed)
    }

    @Test
    fun `PairingManager failure message handling`() = testScope.runTest {
        val store = InMemoryCredentialStore()
        val manager = PairingManager(
            credentialStore = store,
            localDeviceName = "Pixel 8",
            sendMessage = { true }
        )

        val failureMsg = ControlMessage.PairingFailure(
            sessionId = "sess-1",
            pairingSessionId = "psess-1",
            reason = "INVALID_RESPONSE",
            attemptsRemaining = 1
        )
        manager.handleMessage(failureMsg, this)

        val state = manager.pairingState.value
        assertTrue(state is PairingState.Failed)
        assertEquals("INVALID_RESPONSE", (state as PairingState.Failed).reason)
        assertEquals(1, state.attemptsRemaining)
    }

    @Test
    fun `PairingManager trusted device removal`() = testScope.runTest {
        val store = InMemoryCredentialStore()
        store.saveTrustedDevice(
            com.androidmactransfer.app.data.pairing.TrustedDevice(
                deviceId = "mac-1",
                deviceName = "MacBook",
                pairingToken = "dG9rZW4="
            )
        )
        val manager = PairingManager(
            credentialStore = store,
            localDeviceName = "Pixel 8",
            sendMessage = { true }
        )

        assertEquals(1, store.getAllTrustedDevices().size)
        manager.removeTrustedDevice("mac-1")
        assertEquals(0, store.getAllTrustedDevices().size)
    }
}
