package com.androidmactransfer.app

import com.androidmactransfer.app.core.transfer.ChunkWriter
import com.androidmactransfer.app.core.transfer.FileChunker
import com.androidmactransfer.app.core.transfer.StreamingChecksum
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class FileChunkerAndWriterTest {

    @Test
    fun `file chunker and writer roundtrip with exact SHA-256 verification`() {
        val srcFile = File.createTempFile("src_transfer_test", ".bin")
        val dstFile = File.createTempFile("dst_transfer_test", ".bin")
        srcFile.deleteOnExit()
        dstFile.deleteOnExit()

        // 700 KiB test data (will produce 3 chunks of 256 KiB, 256 KiB, 188 KiB)
        val testData = ByteArray(700 * 1024) { (it % 256).toByte() }
        srcFile.writeBytes(testData)

        val expectedSha256 = StreamingChecksum.computeFileSha256(srcFile)
        val transferId = "test-transfer-id-001"
        val chunkSize = 256 * 1024

        val chunker = FileChunker(srcFile, transferId, chunkSize)
        assertEquals(3, chunker.totalChunks)
        assertEquals(700L * 1024, chunker.fileSize)

        val writer = ChunkWriter(
            destinationFile = dstFile,
            transferId = transferId,
            expectedFileSize = chunker.fileSize,
            expectedSha256 = expectedSha256,
            chunkSize = chunkSize
        )

        // Write all chunks
        for (i in 0 until chunker.totalChunks) {
            val chunk = chunker.getChunk(i)
            assertEquals(i, chunk.chunkIndex)
            assertEquals(transferId, chunk.transferId)
            val written = writer.writeChunk(chunk)
            assertTrue(written)
        }

        // Verify and finalize
        val verified = writer.finalizeAndVerify()
        assertTrue("Final verification failed", verified)
        assertTrue(dstFile.exists())
        assertEquals(srcFile.length(), dstFile.length())
        assertArrayEquals(srcFile.readBytes(), dstFile.readBytes())

        chunker.close()
        srcFile.delete()
        dstFile.delete()
    }

    @Test
    fun `chunk writer detects resume index from partial temp file`() {
        val dstFile = File.createTempFile("dst_resume_test", ".bin")
        dstFile.deleteOnExit()

        val transferId = "test-resume-transfer-002"
        val chunkSize = 256 * 1024
        val totalSize = 512L * 1024 // 2 chunks

        val writer = ChunkWriter(
            destinationFile = dstFile,
            transferId = transferId,
            expectedFileSize = totalSize,
            expectedSha256 = "dummy-sha",
            chunkSize = chunkSize
        )

        assertEquals(0, writer.getResumeChunkIndex())

        // Write chunk 0 (256 KB)
        val chunk0Payload = ByteArray(chunkSize) { 0x42 }
        writer.writeChunk(com.androidmactransfer.app.core.transfer.BinaryChunk(transferId, 0, chunk0Payload))

        // Check that resume index is now 1
        assertEquals(1, writer.getResumeChunkIndex())

        writer.discard()
        dstFile.delete()
    }
}
