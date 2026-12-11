package com.androidmactransfer.app.data.pairing

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * Pure cryptographic functions for PIN pairing and trusted authentication.
 *
 * Implements:
 *   - PBKDF2-HMAC-SHA256 (200,000 iterations default)
 *   - HMAC-SHA256
 *   - Constant-time verification
 *   - Secure random generation
 *   - Deterministic byte packaging
 */
object PairingCrypto {

    const val DEFAULT_KDF_ITERATIONS = 200_000
    const val DEFAULT_KEY_LENGTH_BYTES = 32
    private const val DOMAIN_PAIRING_TOKEN = "AMTRANSFER_PAIRING_TOKEN_V1"

    /**
     * Derives a 32-byte key from a PIN using PBKDF2-HMAC-SHA256.
     */
    fun deriveKey(
        pin: String,
        salt: ByteArray,
        iterations: Int = DEFAULT_KDF_ITERATIONS,
        keyLengthBytes: Int = DEFAULT_KEY_LENGTH_BYTES
    ): ByteArray {
        require(pin.isNotEmpty()) { "PIN must not be empty" }
        require(salt.isNotEmpty()) { "Salt must not be empty" }
        val spec = PBEKeySpec(pin.toCharArray(), salt, iterations, keyLengthBytes * 8)
        val skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        return skf.generateSecret(spec).encoded
    }

    /**
     * Computes HMAC-SHA256 of [data] using [key].
     */
    fun computeHmac(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    /**
     * Computes the HMAC for PAIRING_RESPONSE:
     *   input = challenge || UTF8(pairingSessionId) || UTF8(sessionId)
     */
    fun computePairingResponseHmac(
        kdfKey: ByteArray,
        challenge: ByteArray,
        pairingSessionId: String,
        sessionId: String
    ): ByteArray {
        val pSessionBytes = pairingSessionId.toByteArray(Charsets.UTF_8)
        val sessionBytes = sessionId.toByteArray(Charsets.UTF_8)
        val input = ByteArray(challenge.size + pSessionBytes.size + sessionBytes.size)

        var offset = 0
        System.arraycopy(challenge, 0, input, offset, challenge.size)
        offset += challenge.size
        System.arraycopy(pSessionBytes, 0, input, offset, pSessionBytes.size)
        offset += pSessionBytes.size
        System.arraycopy(sessionBytes, 0, input, offset, sessionBytes.size)

        return computeHmac(kdfKey, input)
    }

    /**
     * Derives a long-term pairing token after successful pairing:
     *   pairingToken = HMAC-SHA256(kdfKey, "AMTRANSFER_PAIRING_TOKEN_V1" || UTF8(pairingSessionId))
     */
    fun derivePairingToken(kdfKey: ByteArray, pairingSessionId: String): ByteArray {
        val domainBytes = DOMAIN_PAIRING_TOKEN.toByteArray(Charsets.UTF_8)
        val pSessionBytes = pairingSessionId.toByteArray(Charsets.UTF_8)
        val input = ByteArray(domainBytes.size + pSessionBytes.size)

        System.arraycopy(domainBytes, 0, input, 0, domainBytes.size)
        System.arraycopy(pSessionBytes, 0, input, domainBytes.size, pSessionBytes.size)

        return computeHmac(kdfKey, input)
    }

    /**
     * Computes HMAC for TRUST_RESPONSE:
     *   input = challenge || UTF8(sessionId)
     */
    fun computeTrustResponseHmac(
        pairingToken: ByteArray,
        challenge: ByteArray,
        sessionId: String
    ): ByteArray {
        val sessionBytes = sessionId.toByteArray(Charsets.UTF_8)
        val input = ByteArray(challenge.size + sessionBytes.size)

        System.arraycopy(challenge, 0, input, 0, challenge.size)
        System.arraycopy(sessionBytes, 0, input, challenge.size, sessionBytes.size)

        return computeHmac(pairingToken, input)
    }

    /**
     * Constant-time comparison to prevent timing attacks.
     */
    fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean {
        return MessageDigest.isEqual(a, b)
    }

    /**
     * Generates cryptographically secure random bytes.
     */
    fun generateRandomBytes(count: Int = 32): ByteArray {
        val bytes = ByteArray(count)
        SecureRandom().nextBytes(bytes)
        return bytes
    }

    /**
     * Generates a random 6-digit numeric PIN string (for testing/macOS generation).
     */
    fun generatePin(): String {
        val random = SecureRandom()
        val pinNumber = random.nextInt(1_000_000)
        return String.format("%06d", pinNumber)
    }

    // ── Base64 Helpers ────────────────────────────────────────────────────────

    fun toBase64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    fun fromBase64(str: String): ByteArray = Base64.getDecoder().decode(str)
}
