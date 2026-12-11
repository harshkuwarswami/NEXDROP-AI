package com.androidmactransfer.app.core.transfer

import java.io.File
import java.io.RandomAccessFile

/**
 * Manages writing incoming [BinaryChunk]s to a temporary `.part` file, updating
 * incremental SHA-256, and atomically finalizing the destination file upon verification.
 */
class ChunkWriter(
    val destinationFile: File,
    val transferId: String,
    val expectedFileSize: Long,
    val expectedSha256: String,
    val chunkSize: Int = BinaryChunk.DEFAULT_CHUNK_SIZE,
    val tempFile: File = File(destinationFile.parentFile ?: File("."), "${destinationFile.name}.$transferId.part")
) : AutoCloseable {

    private var randomAccessFile: RandomAccessFile? = null
    private val checksum = StreamingChecksum()
    private var bytesWrittenSoFar = 0L
    private var lastWrittenChunkIndex = -1

    init {
        val parent = destinationFile.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
    }

    private fun ensureOpen(): RandomAccessFile {
        var raf = randomAccessFile
        if (raf == null) {
            raf = RandomAccessFile(tempFile, "rw")
            randomAccessFile = raf
        }
        return raf
    }

    /**
     * Checks if a partial file already exists and returns the next chunk index to resume from,
     * or 0 if starting fresh.
     */
    @Synchronized
    fun getResumeChunkIndex(): Int {
        if (!tempFile.exists()) return 0
        val currentLength = tempFile.length()
        if (currentLength == 0L || chunkSize == 0) return 0
        val completedChunks = (currentLength / chunkSize).toInt()
        return completedChunks
    }

    /**
     * Writes a chunk to disk.
     *
     * @return true on successful write.
     */
    @Synchronized
    fun writeChunk(chunk: BinaryChunk): Boolean {
        require(chunk.transferId == transferId) { "TransferId mismatch: expected $transferId, got ${chunk.transferId}" }

        val raf = ensureOpen()
        val offset = chunk.chunkIndex.toLong() * chunkSize
        raf.seek(offset)
        raf.write(chunk.payload)

        bytesWrittenSoFar = offset + chunk.payload.size
        lastWrittenChunkIndex = chunk.chunkIndex
        checksum.update(chunk.payload)
        return true
    }

    /**
     * Finalizes the transfer: flushes data, computes the complete SHA-256,
     * compares against [expectedSha256], and atomically renames the temp file to [destinationFile].
     *
     * @return true if hash matches and file was successfully finalized; false otherwise.
     */
    @Synchronized
    fun finalizeAndVerify(): Boolean {
        ensureOpen().fd.sync()
        close()

        if (tempFile.length() != expectedFileSize) {
            return false
        }

        // Compute full file hash from disk if resumption happened or finalize stream checksum
        val actualSha256 = StreamingChecksum.computeFileSha256(tempFile)
        val isMatch = StreamingChecksum.verifyChecksum(expectedSha256, actualSha256)

        if (isMatch) {
            if (destinationFile.exists()) {
                destinationFile.delete()
            }
            val renamed = tempFile.renameTo(destinationFile)
            return renamed
        } else {
            return false
        }
    }

    /**
     * Discards the temporary partial file (e.g. on cancellation or corrupt transfer).
     */
    @Synchronized
    fun discard() {
        close()
        if (tempFile.exists()) {
            tempFile.delete()
        }
    }

    @Synchronized
    override fun close() {
        try {
            randomAccessFile?.close()
        } catch (_: Exception) {}
        randomAccessFile = null
    }
}
