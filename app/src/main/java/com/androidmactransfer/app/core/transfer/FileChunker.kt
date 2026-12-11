package com.androidmactransfer.app.core.transfer

import java.io.File
import java.io.RandomAccessFile

/**
 * Splits a file into fixed-size [BinaryChunk]s on-the-fly for streaming transfer.
 *
 * Designed for files of any size (megabytes to gigabytes) with O(chunkSize) memory usage.
 */
class FileChunker(
    val file: File,
    val transferId: String,
    val chunkSize: Int = BinaryChunk.DEFAULT_CHUNK_SIZE
) : AutoCloseable {

    val fileSize: Long = file.length()
    val totalChunks: Int = if (fileSize == 0L) 0 else ((fileSize + chunkSize - 1) / chunkSize).toInt()

    private var randomAccessFile: RandomAccessFile? = null

    init {
        require(file.exists()) { "File does not exist: ${file.absolutePath}" }
        require(file.isFile) { "Target is not a file: ${file.absolutePath}" }
        require(chunkSize > 0 && chunkSize <= BinaryChunk.MAX_CHUNK_SIZE) { "Invalid chunk size: $chunkSize" }
    }

    private fun ensureOpen(): RandomAccessFile {
        var raf = randomAccessFile
        if (raf == null) {
            raf = RandomAccessFile(file, "r")
            randomAccessFile = raf
        }
        return raf
    }

    /**
     * Reads the [BinaryChunk] at [chunkIndex] (0-indexed).
     *
     * @param chunkIndex 0-indexed chunk number.
     * @throws IndexOutOfBoundsException if [chunkIndex] is negative or >= [totalChunks].
     */
    @Synchronized
    fun getChunk(chunkIndex: Int): BinaryChunk {
        if (chunkIndex < 0 || chunkIndex >= totalChunks) {
            throw IndexOutOfBoundsException("chunkIndex $chunkIndex out of range [0, $totalChunks)")
        }

        val raf = ensureOpen()
        val offset = chunkIndex.toLong() * chunkSize
        raf.seek(offset)

        val remainingInFile = fileSize - offset
        val bytesToRead = remainingInFile.coerceAtMost(chunkSize.toLong()).toInt()

        val buffer = ByteArray(bytesToRead)
        raf.readFully(buffer)

        return BinaryChunk(
            transferId = transferId,
            chunkIndex = chunkIndex,
            payload = buffer
        )
    }

    /**
     * Creates a Kotlin Sequence yielding chunks starting from [startChunkIndex].
     */
    fun chunkSequence(startChunkIndex: Int = 0): Sequence<BinaryChunk> = sequence {
        for (i in startChunkIndex until totalChunks) {
            yield(getChunk(i))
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
