package com.androidmactransfer.app

import com.androidmactransfer.app.core.transfer.*
import com.androidmactransfer.app.data.tcp.ControlMessage
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.io.File
import java.util.UUID

@OptIn(ExperimentalCoroutinesApi::class)
class TransferEngineEndToEndTest {

    private val testDispatcher = UnconfinedTestDispatcher()
    private val testScope = TestScope(testDispatcher)

    private lateinit var manifestStore: InMemoryTransferManifestStore
    private val sentControlMessages = mutableListOf<ControlMessage>()
    private val sentBinaryChunks = mutableListOf<BinaryChunk>()

    private lateinit var senderEngine: TransferEngine
    private lateinit var receiverEngine: TransferEngine

    @Before
    fun setUp() {
        manifestStore = InMemoryTransferManifestStore()
        sentControlMessages.clear()
        sentBinaryChunks.clear()

        senderEngine = TransferEngine(
            manifestStore = manifestStore,
            sendControlMessage = { msg ->
                sentControlMessages.add(msg)
                true
            },
            sendBinaryChunk = { chunk ->
                sentBinaryChunks.add(chunk)
                true
            }
        )

        receiverEngine = TransferEngine(
            manifestStore = InMemoryTransferManifestStore(),
            sendControlMessage = { msg ->
                sentControlMessages.add(msg)
                true
            },
            sendBinaryChunk = { chunk ->
                sentBinaryChunks.add(chunk)
                true
            }
        )
    }

    @org.junit.After
    fun tearDown() {
        senderEngine.cancel()
        receiverEngine.cancel()
    }

    private suspend fun <T> waitFor(timeoutMs: Long = 3000, block: () -> T?): T {
        val start = System.currentTimeMillis()
        while (System.currentTimeMillis() - start < timeoutMs) {
            val res = block()
            if (res != null) return res
            kotlinx.coroutines.delay(20)
        }
        throw NoSuchElementException("Timed out waiting for test condition")
    }

    // ── 1. Transfer Request Encoding / Decoding ───────────────────────────────

    @Test
    fun `test transfer request message serialization roundtrip`() {
        val original = ControlMessage.TransferRequest(
            sessionId = "sess-123",
            transferId = "tid-456",
            fileName = "vacation photo (2026) 🎬.mp4",
            fileSize = 104857600L,
            sha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            chunkSize = 262144,
            chunkCount = 400,
            mimeType = "video/mp4",
            lastModified = 1700000000000L
        )

        val json = ControlMessage.toJson(original)
        val decoded = ControlMessage.fromJson(json) as ControlMessage.TransferRequest

        assertEquals(original.sessionId, decoded.sessionId)
        assertEquals(original.transferId, decoded.transferId)
        assertEquals(original.fileName, decoded.fileName)
        assertEquals(original.fileSize, decoded.fileSize)
        assertEquals(original.sha256, decoded.sha256)
        assertEquals(original.chunkSize, decoded.chunkSize)
        assertEquals(original.chunkCount, decoded.chunkCount)
        assertEquals(original.mimeType, decoded.mimeType)
    }

    // ── 2. Transfer Accept / Reject ───────────────────────────────────────────

    @Test
    fun `test transfer accept and reject serialization`() {
        val accept = ControlMessage.TransferAccept(
            sessionId = "s-1",
            transferId = "t-1",
            resumeFromChunk = 5
        )
        val acceptJson = ControlMessage.toJson(accept)
        val decodedAccept = ControlMessage.fromJson(acceptJson) as ControlMessage.TransferAccept
        assertEquals(5, decodedAccept.resumeFromChunk)

        val reject = ControlMessage.TransferReject(
            sessionId = "s-1",
            transferId = "t-1",
            reason = "USER_REJECTED"
        )
        val rejectJson = ControlMessage.toJson(reject)
        val decodedReject = ControlMessage.fromJson(rejectJson) as ControlMessage.TransferReject
        assertEquals("USER_REJECTED", decodedReject.reason)
    }

    // ── 3. Small File Full End-to-End Transfer ────────────────────────────────

    @Test
    fun `test small file complete transfer flow with sha256 verification`() = testScope.runTest {
        val srcFile = File.createTempFile("src_small", ".txt")
        val dstDir = File.createTempFile("dst_dir", "")
        dstDir.delete()
        dstDir.mkdirs()

        srcFile.writeText("Hello P2P Universal File Transfer Android ↔ macOS!")

        val expectedSha = StreamingChecksum.computeFileSha256(srcFile)
        val sessionId = "test-session-1"
        val engineScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO)

        // Sender initiates send
        senderEngine.startSend(srcFile, sessionId, engineScope)

        val transferRequest = waitFor {
            sentControlMessages.filterIsInstance<ControlMessage.TransferRequest>().firstOrNull()
        }
        assertEquals(srcFile.name, transferRequest.fileName)
        assertEquals(srcFile.length(), transferRequest.fileSize)
        assertEquals(expectedSha, transferRequest.sha256)

        // Receiver receives request and accepts
        receiverEngine.handleControlMessage(transferRequest, engineScope)
        assertEquals(transferRequest, receiverEngine.pendingIncomingOffer.value)

        receiverEngine.acceptIncomingTransfer(transferRequest, dstDir, engineScope)
        val acceptMsg = waitFor {
            sentControlMessages.filterIsInstance<ControlMessage.TransferAccept>().firstOrNull()
        }
        assertEquals(0, acceptMsg.resumeFromChunk)

        // Sender receives ACCEPT and streams chunks
        senderEngine.handleControlMessage(acceptMsg, engineScope)

        val chunk = waitFor {
            sentBinaryChunks.firstOrNull()
        }

        // Receiver processes incoming chunk
        receiverEngine.handleBinaryChunk(chunk)

        val completeMsg = waitFor {
            sentControlMessages.filterIsInstance<ControlMessage.TransferComplete>().firstOrNull()
        }
        assertTrue(completeMsg.verified)

        senderEngine.handleControlMessage(completeMsg, engineScope)

        val dstFile = File(dstDir, srcFile.name)
        assertTrue(dstFile.exists())
        assertEquals(srcFile.readText(), dstFile.readText())

        srcFile.delete()
        dstDir.deleteRecursively()
    }

    // ── 4. Large Multi-Chunk Transfer ─────────────────────────────────────────

    @Test
    fun `test large multi chunk file transfer`() = testScope.runTest {
        val srcFile = File.createTempFile("src_large", ".bin")
        val dstDir = File.createTempFile("dst_large_dir", "")
        dstDir.delete()
        dstDir.mkdirs()

        val data = ByteArray(600 * 1024) { (it % 256).toByte() }
        srcFile.writeBytes(data)

        val expectedSha = StreamingChecksum.computeFileSha256(srcFile)
        val sessionId = "large-session"
        val engineScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO)

        senderEngine.startSend(srcFile, sessionId, engineScope)
        val req = waitFor {
            sentControlMessages.filterIsInstance<ControlMessage.TransferRequest>().firstOrNull()
        }
        assertEquals(3, req.chunkCount)

        receiverEngine.acceptIncomingTransfer(req, dstDir, engineScope)
        val accept = waitFor {
            sentControlMessages.filterIsInstance<ControlMessage.TransferAccept>().firstOrNull()
        }

        // Transfer all 3 chunks manually
        val chunker = FileChunker(srcFile, req.transferId, BinaryChunk.DEFAULT_CHUNK_SIZE)
        for (i in 0 until chunker.totalChunks) {
            val chunk = chunker.getChunk(i)
            receiverEngine.handleBinaryChunk(chunk)
        }
        chunker.close()

        val complete = waitFor {
            sentControlMessages.filterIsInstance<ControlMessage.TransferComplete>().firstOrNull()
        }
        assertTrue(complete.verified)

        val dstFile = File(dstDir, srcFile.name)
        assertTrue(dstFile.exists())
        assertEquals(data.size.toLong(), dstFile.length())
        assertEquals(expectedSha, StreamingChecksum.computeFileSha256(dstFile))

        srcFile.delete()
        dstDir.deleteRecursively()
    }

    // ── 5. Resume from Checkpoint ─────────────────────────────────────────────

    @Test
    fun `test resume from partial chunk writer checkpoint`() = testScope.runTest {
        val dstDir = File.createTempFile("dst_resume_dir", "")
        dstDir.delete()
        dstDir.mkdirs()

        val transferId = "resume-tid-99"
        val fileName = "partial.bin"
        val dstFile = File(dstDir, fileName)
        val chunkSize = BinaryChunk.DEFAULT_CHUNK_SIZE

        // Pre-create partial file with 2 chunks
        val writer = ChunkWriter(dstFile, transferId, 3L * chunkSize, "dummy_hash", chunkSize)
        writer.writeChunk(BinaryChunk(transferId, 0, ByteArray(chunkSize)))
        writer.writeChunk(BinaryChunk(transferId, 1, ByteArray(chunkSize)))

        // Check resume index
        val resumeIndex = writer.getResumeChunkIndex()
        assertEquals(2, resumeIndex)

        writer.discard()
        dstDir.deleteRecursively()
    }

    // ── 6. CRC Corruption Detection ───────────────────────────────────────────

    @Test
    fun `test binary chunk with corrupted CRC throws exception`() {
        val originalChunk = BinaryChunk(
            transferId = "corrupt-test",
            chunkIndex = 0,
            payload = "Important Data".toByteArray(Charsets.UTF_8)
        )
        val encoded = BinaryChunk.encode(originalChunk)

        // Corrupt one byte
        encoded[encoded.size - 1] = (encoded[encoded.size - 1].toInt() xor 0xFF).toByte()

        try {
            BinaryChunk.decode(encoded)
            fail("Should throw exception on CRC32 mismatch")
        } catch (e: Exception) {
            assertTrue(e is BinaryChunk.ChunkDecodeException || e is IllegalArgumentException)
        }
    }

    // ── 7. SHA-256 Checksum Mismatch Detection ────────────────────────────────

    @Test
    fun `test chunk writer fails verification and deletes part file on sha mismatch`() {
        val tempDir = File.createTempFile("sha_fail_dir", "")
        tempDir.delete()
        tempDir.mkdirs()

        val dstFile = File(tempDir, "corrupted.bin")
        val declaredSha = "0000000000000000000000000000000000000000000000000000000000000000"

        val writer = ChunkWriter(
            destinationFile = dstFile,
            transferId = "sha-fail-test",
            expectedFileSize = 10,
            expectedSha256 = declaredSha,
            chunkSize = 256 * 1024
        )

        writer.writeChunk(BinaryChunk("sha-fail-test", 0, "ActualData".toByteArray()))
        val verified = writer.finalizeAndVerify()

        assertFalse(verified)
        assertFalse(dstFile.exists()) // Must not leave corrupt final file

        tempDir.deleteRecursively()
    }

    // ── 8. Filename Edge Cases ────────────────────────────────────────────────

    @Test
    fun `test filename edge cases with unicode spaces and special chars`() {
        val filenames = listOf(
            "My Vacation 🎬 (2026).mp4",
            "测试文件_日本語.pdf",
            "archive.tar.gz",
            "file-with-dash & ampersand.zip"
        )

        for (name in filenames) {
            val req = ControlMessage.TransferRequest(
                sessionId = "s",
                transferId = UUID.randomUUID().toString(),
                fileName = name,
                fileSize = 1024,
                sha256 = "abc",
                chunkSize = 256,
                chunkCount = 4
            )
            val json = ControlMessage.toJson(req)
            val decoded = ControlMessage.fromJson(json) as ControlMessage.TransferRequest
            assertEquals(name, decoded.fileName)
        }
    }

    // ── 9. Empty File Transfer ────────────────────────────────────────────────

    @Test
    fun `test empty 0-byte file transfer`() = testScope.runTest {
        val emptyFile = File.createTempFile("empty", ".txt")
        val dstDir = File.createTempFile("empty_dst", "")
        dstDir.delete()
        dstDir.mkdirs()

        val sha = StreamingChecksum.computeFileSha256(emptyFile)
        // Known SHA-256 for empty file
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", sha)

        val engineScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO)
        senderEngine.startSend(emptyFile, "empty-session", engineScope)
        val req = waitFor {
            sentControlMessages.filterIsInstance<ControlMessage.TransferRequest>().firstOrNull()
        }
        assertEquals(0L, req.fileSize)
        assertEquals(1, req.chunkCount)

        emptyFile.delete()
        dstDir.deleteRecursively()
    }

    // ── 10. Pause, Resume, and Cancel ─────────────────────────────────────────

    @Test
    fun `test pause resume and cancel state transitions`() = testScope.runTest {
        val file = File.createTempFile("state_test", ".txt")
        file.writeText("Testing state transitions")
        val engineScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO)

        senderEngine.startSend(file, "state-session", engineScope)
        val status = waitFor {
            val st = senderEngine.activeProgress.value?.status
            if (st == TransferStatus.OFFERING) st else null
        }
        assertEquals(TransferStatus.OFFERING, status)

        senderEngine.pause()
        assertEquals(TransferStatus.PAUSED, senderEngine.activeProgress.value?.status)

        senderEngine.resume()
        assertEquals(TransferStatus.TRANSFERRING, senderEngine.activeProgress.value?.status)

        senderEngine.cancel()
        assertEquals(TransferStatus.CANCELLED, senderEngine.activeProgress.value?.status)

        file.delete()
    }
}
