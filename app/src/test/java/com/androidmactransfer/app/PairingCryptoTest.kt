package com.androidmactransfer.app

import com.androidmactransfer.app.data.pairing.PairingCrypto
import org.junit.Assert.*
import org.junit.Test

/**
 * Deterministic test vectors and unit tests for [PairingCrypto].
 * Pure JVM tests without Android dependencies.
 */
class PairingCryptoTest {

    private val testPin = "123456"
    private val testSalt = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".let { PairingCrypto.fromBase64(it) }
    private val testChallenge = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=".let { PairingCrypto.fromBase64(it) }
    private val testPairingSessionId = "550e8400-e29b-41d4-a716-446655440000"
    private val testSessionId = "660e8400-e29b-41d4-a716-446655440001"

    @Test
    fun `deriveKey produces 32 bytes deterministically`() {
        val key1 = PairingCrypto.deriveKey(testPin, testSalt, iterations = 1000, keyLengthBytes = 32)
        val key2 = PairingCrypto.deriveKey(testPin, testSalt, iterations = 1000, keyLengthBytes = 32)

        assertEquals(32, key1.size)
        assertArrayEquals(key1, key2)
    }

    @Test
    fun `different PIN produces different key`() {
        val key1 = PairingCrypto.deriveKey("123456", testSalt, iterations = 1000, keyLengthBytes = 32)
        val key2 = PairingCrypto.deriveKey("654321", testSalt, iterations = 1000, keyLengthBytes = 32)

        assertFalse(PairingCrypto.constantTimeEquals(key1, key2))
    }

    @Test
    fun `different salt produces different key`() {
        val salt2 = ByteArray(32) { 0xFF.toByte() }
        val key1 = PairingCrypto.deriveKey(testPin, testSalt, iterations = 1000, keyLengthBytes = 32)
        val key2 = PairingCrypto.deriveKey(testPin, salt2, iterations = 1000, keyLengthBytes = 32)

        assertFalse(PairingCrypto.constantTimeEquals(key1, key2))
    }

    @Test
    fun `computeHmac produces consistent 32-byte output`() {
        val key = ByteArray(32) { 0x01 }
        val data = "Hello World".toByteArray(Charsets.UTF_8)
        val hmac1 = PairingCrypto.computeHmac(key, data)
        val hmac2 = PairingCrypto.computeHmac(key, data)

        assertEquals(32, hmac1.size)
        assertArrayEquals(hmac1, hmac2)
    }

    @Test
    fun `computePairingResponseHmac is deterministic and changes with input`() {
        val kdfKey = PairingCrypto.deriveKey(testPin, testSalt, iterations = 1000, keyLengthBytes = 32)
        val hmac1 = PairingCrypto.computePairingResponseHmac(kdfKey, testChallenge, testPairingSessionId, testSessionId)
        val hmac2 = PairingCrypto.computePairingResponseHmac(kdfKey, testChallenge, testPairingSessionId, testSessionId)

        assertArrayEquals(hmac1, hmac2)

        // Different session ID produces different HMAC
        val hmacDifferentSession = PairingCrypto.computePairingResponseHmac(kdfKey, testChallenge, testPairingSessionId, "other-session")
        assertFalse(PairingCrypto.constantTimeEquals(hmac1, hmacDifferentSession))
    }

    @Test
    fun `derivePairingToken derives consistent long-term token`() {
        val kdfKey = PairingCrypto.deriveKey(testPin, testSalt, iterations = 1000, keyLengthBytes = 32)
        val token1 = PairingCrypto.derivePairingToken(kdfKey, testPairingSessionId)
        val token2 = PairingCrypto.derivePairingToken(kdfKey, testPairingSessionId)

        assertEquals(32, token1.size)
        assertArrayEquals(token1, token2)
    }

    @Test
    fun `computeTrustResponseHmac verifies correctly with pairingToken`() {
        val pairingToken = ByteArray(32) { 0x42 }
        val hmac1 = PairingCrypto.computeTrustResponseHmac(pairingToken, testChallenge, testSessionId)
        val hmac2 = PairingCrypto.computeTrustResponseHmac(pairingToken, testChallenge, testSessionId)

        assertEquals(32, hmac1.size)
        assertArrayEquals(hmac1, hmac2)
    }

    @Test
    fun `constantTimeEquals matches equals and handles mismatches`() {
        val a = ByteArray(32) { 0x05 }
        val b = ByteArray(32) { 0x05 }
        val c = ByteArray(32) { 0x06 }

        assertTrue(PairingCrypto.constantTimeEquals(a, b))
        assertFalse(PairingCrypto.constantTimeEquals(a, c))
    }

    @Test
    fun `generatePin produces 6 numeric digits`() {
        val pin = PairingCrypto.generatePin()
        assertEquals(6, pin.length)
        assertTrue(pin.all { it.isDigit() })
    }

    @Test
    fun `generateRandomBytes produces requested length`() {
        val bytes16 = PairingCrypto.generateRandomBytes(16)
        val bytes32 = PairingCrypto.generateRandomBytes(32)

        assertEquals(16, bytes16.size)
        assertEquals(32, bytes32.size)
        assertFalse(bytes32.all { it == 0.toByte() })
    }

    @Test
    fun `base64 round-trip preserves byte data`() {
        val raw = ByteArray(32) { it.toByte() }
        val encoded = PairingCrypto.toBase64(raw)
        val decoded = PairingCrypto.fromBase64(encoded)

        assertArrayEquals(raw, decoded)
    }
}
