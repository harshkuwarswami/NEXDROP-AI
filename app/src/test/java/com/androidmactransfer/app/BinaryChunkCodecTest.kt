package com.androidmactransfer.app

import com.androidmactransfer.app.core.transfer.BinaryChunk
import org.junit.Assert.*
import org.junit.Test

class BinaryChunkCodecTest {

    @Test
    fun `encode and decode preserves chunk data and CRC32`() {
        val payload = "Hello World binary transfer payload 1234567890".toByteArray(Charsets.UTF_8)
        val chunk = BinaryChunk(
            transferId = "transfer-uuid-12345",
            chunkIndex = 7,
            payload = payload
        )

        val encoded = BinaryChunk.encode(chunk)
        assertNotNull(encoded)
        assertTrue(encoded.isNotEmpty())

        val decoded = BinaryChunk.decode(encoded)
        assertEquals(chunk.transferId, decoded.transferId)
        assertEquals(chunk.chunkIndex, decoded.chunkIndex)
        assertArrayEquals(chunk.payload, decoded.payload)
        assertEquals(chunk.crc32, decoded.crc32)
    }

    @Test(expected = BinaryChunk.ChunkDecodeException::class)
    fun `decode detects corrupted payload via CRC32 mismatch`() {
        val payload = "Secret file content".toByteArray(Charsets.UTF_8)
        val chunk = BinaryChunk(
            transferId = "transfer-corrupt-test",
            chunkIndex = 0,
            payload = payload
        )

        val encoded = BinaryChunk.encode(chunk)
        // Corrupt the last byte in the payload
        encoded[encoded.size - 1] = (encoded[encoded.size - 1] + 1).toByte()

        BinaryChunk.decode(encoded)
    }

    @Test(expected = BinaryChunk.ChunkDecodeException::class)
    fun `decode rejects invalid magic byte`() {
        val payload = "Valid payload".toByteArray(Charsets.UTF_8)
        val chunk = BinaryChunk("tid", 0, payload)
        val encoded = BinaryChunk.encode(chunk)
        encoded[0] = 0x01 // wrong magic byte

        BinaryChunk.decode(encoded)
    }
}
