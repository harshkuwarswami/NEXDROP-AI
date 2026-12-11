package com.androidmactransfer.app.core.transfer

import java.io.DataInputStream
import java.io.DataOutputStream
import java.nio.ByteBuffer
import java.util.zip.CRC32

/**
 * Representation of a single binary chunk frame for file transfers.
 *
 * Wire binary layout:
 *   - 1 byte:  Frame type (0x02 = BINARY_CHUNK)
 *   - 1 byte:  Transfer ID length (L, uint8)
 *   - L bytes: Transfer ID (UTF-8)
 *   - 4 bytes: Chunk index (uint32 BE)
 *   - 4 bytes: Payload length (uint32 BE)
 *   - 4 bytes: CRC32 checksum (uint32 BE)
 *   - N bytes: Chunk payload bytes
 */
data class BinaryChunk(
    val transferId: String,
    val chunkIndex: Int,
    val payload: ByteArray,
    val crc32: Long = computeCrc32(payload)
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (javaClass != other?.javaClass) return false
        other as BinaryChunk
        if (transferId != other.transferId) return false
        if (chunkIndex != other.chunkIndex) return false
        if (!payload.contentEquals(other.payload)) return false
        if (crc32 != other.crc32) return false
        return true
    }

    override fun hashCode(): Int {
        var result = transferId.hashCode()
        result = 31 * result + chunkIndex
        result = 31 * result + payload.contentHashCode()
        result = 31 * result + crc32.hashCode()
        return result
    }

    companion object {
        const val FRAME_TYPE_BINARY_CHUNK: Byte = 0x02
        const val DEFAULT_CHUNK_SIZE = 256 * 1024 // 256 KiB
        const val MAX_CHUNK_SIZE = 4 * 1024 * 1024 // 4 MiB

        fun computeCrc32(data: ByteArray): Long {
            val crc = CRC32()
            crc.update(data)
            return crc.value
        }

        /**
         * Encodes a [BinaryChunk] into a byte array payload suitable for length-prefixed framing.
         */
        fun encode(chunk: BinaryChunk): ByteArray {
            val transferIdBytes = chunk.transferId.toByteArray(Charsets.UTF_8)
            require(transferIdBytes.size <= 255) { "transferId length cannot exceed 255 bytes" }
            require(chunk.payload.isNotEmpty()) { "chunk payload cannot be empty" }
            require(chunk.payload.size <= MAX_CHUNK_SIZE) { "chunk payload exceeds maximum $MAX_CHUNK_SIZE" }

            val totalSize = 1 + 1 + transferIdBytes.size + 4 + 4 + 4 + chunk.payload.size
            val buffer = ByteBuffer.allocate(totalSize)

            buffer.put(FRAME_TYPE_BINARY_CHUNK)
            buffer.put(transferIdBytes.size.toByte())
            buffer.put(transferIdBytes)
            buffer.putInt(chunk.chunkIndex)
            buffer.putInt(chunk.payload.size)
            buffer.putInt((chunk.crc32 and 0xFFFFFFFFL).toInt())
            buffer.put(chunk.payload)

            return buffer.array()
        }

        /**
         * Decodes a [BinaryChunk] from a byte array payload.
         *
         * @throws IllegalArgumentException or [ChunkDecodeException] on invalid format or CRC32 mismatch.
         */
        fun decode(bytes: ByteArray): BinaryChunk {
            if (bytes.size < 1 + 1 + 4 + 4 + 4) {
                throw ChunkDecodeException("Byte array too small for chunk header: ${bytes.size} bytes")
            }

            val buffer = ByteBuffer.wrap(bytes)
            val frameType = buffer.get()
            if (frameType != FRAME_TYPE_BINARY_CHUNK) {
                throw ChunkDecodeException("Expected frame type 0x02, got 0x${"%02X".format(frameType)}")
            }

            val idLen = buffer.get().toInt() and 0xFF
            if (buffer.remaining() < idLen + 4 + 4 + 4) {
                throw ChunkDecodeException("Incomplete chunk header for idLen=$idLen")
            }

            val idBytes = ByteArray(idLen)
            buffer.get(idBytes)
            val transferId = String(idBytes, Charsets.UTF_8)

            val chunkIndex = buffer.getInt()
            val payloadLen = buffer.getInt()
            if (payloadLen <= 0 || payloadLen > MAX_CHUNK_SIZE) {
                throw ChunkDecodeException("Invalid payload length: $payloadLen")
            }

            val expectedCrc = buffer.getInt().toLong() and 0xFFFFFFFFL
            if (buffer.remaining() < payloadLen) {
                throw ChunkDecodeException("Declared payload length $payloadLen exceeds remaining bytes ${buffer.remaining()}")
            }

            val payload = ByteArray(payloadLen)
            buffer.get(payload)

            val actualCrc = computeCrc32(payload)
            if (actualCrc != expectedCrc) {
                throw ChunkDecodeException("CRC32 mismatch: expected $expectedCrc, actual $actualCrc")
            }

            return BinaryChunk(
                transferId = transferId,
                chunkIndex = chunkIndex,
                payload = payload,
                crc32 = actualCrc
            )
        }

        /**
         * Writes a [BinaryChunk] into a [DataOutputStream] with standard framing.
         */
        fun writeToStream(out: DataOutputStream, chunk: BinaryChunk) {
            val encoded = encode(chunk)
            out.writeInt(encoded.size)
            out.write(encoded)
        }

        /**
         * Reads a [BinaryChunk] from a [DataInputStream] after length prefix has been read.
         */
        fun readFromStream(input: DataInputStream, payloadLength: Int): BinaryChunk {
            val payload = ByteArray(payloadLength)
            input.readFully(payload)
            return decode(payload)
        }
    }

    class ChunkDecodeException(message: String) : Exception(message)
}
