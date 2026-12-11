package com.androidmactransfer.app.core.transfer

import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.security.MessageDigest

/**
 * Utility for incremental, memory-safe SHA-256 computation and verification.
 */
class StreamingChecksum {

    private val digest: MessageDigest = MessageDigest.getInstance("SHA-256")
    private var isFinalized = false
    private var finalizedHex: String? = null

    /**
     * Updates the digest with the given [bytes].
     */
    @Synchronized
    fun update(bytes: ByteArray, offset: Int = 0, length: Int = bytes.size) {
        check(!isFinalized) { "Cannot update finalized checksum" }
        digest.update(bytes, offset, length)
    }

    /**
     * Finalizes the digest and returns the lowercase 64-character hex string.
     */
    @Synchronized
    fun finalizeDigest(): String {
        if (isFinalized) {
            return finalizedHex ?: ""
        }
        val hashBytes = digest.digest()
        val hex = hashBytes.joinToString("") { "%02x".format(it) }
        finalizedHex = hex
        isFinalized = true
        return hex
    }

    /**
     * Resets the digest instance for reuse.
     */
    @Synchronized
    fun reset() {
        digest.reset()
        isFinalized = false
        finalizedHex = null
    }

    companion object {
        private const val STREAM_BUFFER_SIZE = 64 * 1024 // 64 KiB buffer

        /**
         * Computes the SHA-256 digest of a [File] incrementally without loading it into RAM.
         */
        fun computeFileSha256(file: File): String {
            FileInputStream(file).use { input ->
                return computeStreamSha256(input)
            }
        }

        /**
         * Computes the SHA-256 digest of an [InputStream] incrementally.
         */
        fun computeStreamSha256(input: InputStream): String {
            val checksum = StreamingChecksum()
            val buffer = ByteArray(STREAM_BUFFER_SIZE)
            var bytesRead: Int
            while (input.read(buffer).also { bytesRead = it } != -1) {
                if (bytesRead > 0) {
                    checksum.update(buffer, 0, bytesRead)
                }
            }
            return checksum.finalizeDigest()
        }

        /**
         * Constant-time comparison between two SHA-256 hex strings.
         */
        fun verifyChecksum(expectedHex: String, actualHex: String): Boolean {
            val a = expectedHex.lowercase().toByteArray(Charsets.UTF_8)
            val b = actualHex.lowercase().toByteArray(Charsets.UTF_8)
            return MessageDigest.isEqual(a, b)
        }
    }
}
