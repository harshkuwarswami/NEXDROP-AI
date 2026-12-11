package com.androidmactransfer.app

import com.androidmactransfer.app.core.transfer.StreamingChecksum
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.security.MessageDigest

class StreamingChecksumTest {

    @Test
    fun `incremental update matches all-at-once digest`() {
        val part1 = "The quick brown fox ".toByteArray(Charsets.UTF_8)
        val part2 = "jumps over the lazy dog".toByteArray(Charsets.UTF_8)
        val full = "The quick brown fox jumps over the lazy dog".toByteArray(Charsets.UTF_8)

        val streaming = StreamingChecksum()
        streaming.update(part1)
        streaming.update(part2)
        val incrementalHex = streaming.finalizeDigest()

        val directDigest = MessageDigest.getInstance("SHA-256").digest(full)
        val directHex = directDigest.joinToString("") { "%02x".format(it) }

        assertEquals(directHex, incrementalHex)
        assertTrue(StreamingChecksum.verifyChecksum(directHex, incrementalHex))
    }

    @Test
    fun `file streaming checksum matches`() {
        val tempFile = File.createTempFile("checksum_test", ".tmp")
        tempFile.deleteOnExit()
        val testContent = "AndroidMacTransfer cross platform P2P file share".toByteArray(Charsets.UTF_8)
        tempFile.writeBytes(testContent)

        val fileHex = StreamingChecksum.computeFileSha256(tempFile)
        val directHex = MessageDigest.getInstance("SHA-256").digest(testContent).joinToString("") { "%02x".format(it) }

        assertEquals(directHex, fileHex)
        assertTrue(StreamingChecksum.verifyChecksum(directHex, fileHex))
        assertFalse(StreamingChecksum.verifyChecksum(directHex, "0000000000000000000000000000000000000000000000000000000000000000"))

        tempFile.delete()
    }
}
