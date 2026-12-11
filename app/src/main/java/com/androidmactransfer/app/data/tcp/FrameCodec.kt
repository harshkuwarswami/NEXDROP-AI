package com.androidmactransfer.app.data.tcp

import java.io.DataInputStream
import java.io.DataOutputStream

/**
 * Stateless codec for the AndroidMacTransfer length-prefixed frame format.
 *
 * Frame wire format (per protocol-spec.md §3):
 *
 *   ┌─────────────────────────────────────────┐
 *   │  Payload Length  │  Payload bytes        │
 *   │  (4 bytes BE     │  (Length bytes)       │
 *   │   unsigned int)  │                       │
 *   └─────────────────────────────────────────┘
 *
 * All control frames carry a UTF-8 JSON payload.
 * Maximum single-frame payload: [MAX_FRAME_BYTES] bytes (4 MiB).
 *
 * This object has no I/O state and is safe to use from multiple coroutines,
 * provided the callers do not share the same [DataInputStream] / [DataOutputStream].
 */
object FrameCodec {

    /** Maximum allowed payload size. Matches protocol-spec.md. */
    const val MAX_FRAME_BYTES = 4 * 1024 * 1024 // 4 MiB

    // ── Encoding ──────────────────────────────────────────────────────────────

    /**
     * Encodes a raw [payload] into a complete length-prefixed frame byte array.
     *
     * @throws IllegalArgumentException if [payload] is empty or exceeds [MAX_FRAME_BYTES].
     */
    fun encode(payload: ByteArray): ByteArray {
        require(payload.isNotEmpty()) { "Frame payload must not be empty" }
        require(payload.size <= MAX_FRAME_BYTES) {
            "Frame payload size ${payload.size} exceeds maximum $MAX_FRAME_BYTES bytes"
        }
        val frame = ByteArray(4 + payload.size)
        val len = payload.size
        frame[0] = (len ushr 24).toByte()
        frame[1] = (len ushr 16).toByte()
        frame[2] = (len ushr  8).toByte()
        frame[3] =  len         .toByte()
        payload.copyInto(frame, destinationOffset = 4)
        return frame
    }

    /**
     * Convenience overload: UTF-8-encodes [json] and then calls [encode].
     */
    fun encode(json: String): ByteArray = encode(json.toByteArray(Charsets.UTF_8))

    /**
     * Writes a complete length-prefixed frame containing [payload] to [out].
     * The caller is responsible for flushing [out] after this call if needed.
     *
     * @throws IllegalArgumentException if [payload] is empty or exceeds [MAX_FRAME_BYTES].
     * @throws java.io.IOException on any write error.
     */
    fun writeFrame(out: DataOutputStream, payload: ByteArray) {
        require(payload.isNotEmpty()) { "Frame payload must not be empty" }
        require(payload.size <= MAX_FRAME_BYTES) {
            "Frame payload size ${payload.size} exceeds maximum $MAX_FRAME_BYTES bytes"
        }
        out.writeInt(payload.size) // DataOutputStream.writeInt writes big-endian
        out.write(payload)
    }

    /**
     * Convenience overload: UTF-8-encodes [json] and then calls [writeFrame].
     */
    fun writeFrame(out: DataOutputStream, json: String) =
        writeFrame(out, json.toByteArray(Charsets.UTF_8))

    // ── Decoding ──────────────────────────────────────────────────────────────

    /**
     * Reads exactly one length-prefixed frame from [input] and returns its payload.
     *
     * This call blocks until the full frame is available or an error occurs.
     *
     * @throws FrameException if the declared length is 0 or exceeds [MAX_FRAME_BYTES].
     * @throws java.io.EOFException if the stream ends before the frame is complete.
     * @throws java.io.IOException on any read error.
     */
    fun readFrame(input: DataInputStream): ByteArray {
        val length = input.readInt() // big-endian 4-byte signed int; non-negative ints are valid
        if (length <= 0) throw FrameException("Invalid frame length: $length (must be > 0)")
        if (length > MAX_FRAME_BYTES) {
            throw FrameException("Frame length $length exceeds maximum $MAX_FRAME_BYTES bytes")
        }
        val payload = ByteArray(length)
        input.readFully(payload) // blocks until all bytes are read
        return payload
    }

    /**
     * Reads one frame and decodes the payload as a UTF-8 string.
     */
    fun readFrameAsString(input: DataInputStream): String =
        readFrame(input).toString(Charsets.UTF_8)

    // ── Errors ────────────────────────────────────────────────────────────────

    /**
     * Thrown when a received frame violates the protocol framing rules
     * (e.g. invalid length declaration). Not thrown for I/O errors.
     */
    class FrameException(message: String) : Exception(message)
}
