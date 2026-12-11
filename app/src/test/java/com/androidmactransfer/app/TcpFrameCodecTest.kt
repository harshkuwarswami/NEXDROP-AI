package com.androidmactransfer.app

import com.androidmactransfer.app.data.tcp.FrameCodec
import com.androidmactransfer.app.data.tcp.FrameCodec.FrameException
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException

/**
 * Byte-level unit tests for [FrameCodec].
 *
 * All tests run on the JVM — no Android SDK or network required.
 */
class TcpFrameCodecTest {

    // ── encode(ByteArray) ─────────────────────────────────────────────────────

    @Test
    fun `encode produces 4-byte big-endian length prefix followed by payload`() {
        val payload = "HELLO".toByteArray(Charsets.UTF_8)
        val frame   = FrameCodec.encode(payload)

        // Length prefix = 5 (big-endian)
        assertEquals(0x00.toByte(), frame[0])
        assertEquals(0x00.toByte(), frame[1])
        assertEquals(0x00.toByte(), frame[2])
        assertEquals(0x05.toByte(), frame[3])

        // Payload follows immediately
        val decoded = frame.copyOfRange(4, frame.size).toString(Charsets.UTF_8)
        assertEquals("HELLO", decoded)
    }

    @Test
    fun `encode total frame size is 4 + payload size`() {
        val payload = ByteArray(256) { it.toByte() }
        val frame   = FrameCodec.encode(payload)
        assertEquals(4 + 256, frame.size)
    }

    @Test(expected = IllegalArgumentException::class)
    fun `encode throws on empty payload`() {
        FrameCodec.encode(ByteArray(0))
    }

    @Test(expected = IllegalArgumentException::class)
    fun `encode throws when payload exceeds MAX_FRAME_BYTES`() {
        FrameCodec.encode(ByteArray(FrameCodec.MAX_FRAME_BYTES + 1))
    }

    @Test
    fun `encode string convenience overload produces same result as encode ByteArray`() {
        val json   = """{"type":"HELLO"}"""
        val bytes  = json.toByteArray(Charsets.UTF_8)
        assertArrayEquals(FrameCodec.encode(bytes), FrameCodec.encode(json))
    }

    // ── readFrame ─────────────────────────────────────────────────────────────

    @Test
    fun `readFrame round-trips an ASCII payload`() {
        val original = "Hello, World!"
        val stream   = DataInputStream(ByteArrayInputStream(FrameCodec.encode(original)))
        val result   = FrameCodec.readFrameAsString(stream)
        assertEquals(original, result)
    }

    @Test
    fun `readFrame round-trips a JSON payload`() {
        val json   = """{"type":"HELLO_ACK","protocolVersion":1,"sessionId":"abc-123","deviceName":"Mac"}"""
        val stream = DataInputStream(ByteArrayInputStream(FrameCodec.encode(json)))
        assertEquals(json, FrameCodec.readFrameAsString(stream))
    }

    @Test
    fun `readFrame round-trips binary payload with all byte values`() {
        val payload = ByteArray(256) { it.toByte() }
        val stream  = DataInputStream(ByteArrayInputStream(FrameCodec.encode(payload)))
        assertArrayEquals(payload, FrameCodec.readFrame(stream))
    }

    @Test(expected = FrameException::class)
    fun `readFrame throws FrameException when declared length is 0`() {
        // Craft a frame with length = 0 but no payload
        val baos = ByteArrayOutputStream()
        DataOutputStream(baos).writeInt(0)
        val stream = DataInputStream(ByteArrayInputStream(baos.toByteArray()))
        FrameCodec.readFrame(stream)
    }

    @Test(expected = FrameException::class)
    fun `readFrame throws FrameException when declared length exceeds max`() {
        val baos = ByteArrayOutputStream()
        DataOutputStream(baos).writeInt(FrameCodec.MAX_FRAME_BYTES + 1)
        val stream = DataInputStream(ByteArrayInputStream(baos.toByteArray()))
        FrameCodec.readFrame(stream)
    }

    @Test(expected = EOFException::class)
    fun `readFrame throws EOFException when stream ends mid-payload`() {
        // Declare length=100 but only supply 10 bytes of payload
        val baos = ByteArrayOutputStream()
        val dos  = DataOutputStream(baos)
        dos.writeInt(100)
        dos.write(ByteArray(10))
        val stream = DataInputStream(ByteArrayInputStream(baos.toByteArray()))
        FrameCodec.readFrame(stream)
    }

    @Test(expected = EOFException::class)
    fun `readFrame throws EOFException on empty stream`() {
        val stream = DataInputStream(ByteArrayInputStream(ByteArray(0)))
        FrameCodec.readFrame(stream)
    }

    // ── Multiple sequential frames ────────────────────────────────────────────

    @Test
    fun `readFrame reads multiple frames sequentially from the same stream`() {
        val msg1 = """{"type":"HELLO"}"""
        val msg2 = """{"type":"HELLO_ACK","sessionId":"x"}"""
        val msg3 = """{"type":"GOODBYE"}"""

        val baos = ByteArrayOutputStream()
        val dos  = DataOutputStream(baos)
        FrameCodec.writeFrame(dos, msg1)
        FrameCodec.writeFrame(dos, msg2)
        FrameCodec.writeFrame(dos, msg3)
        dos.flush()

        val stream = DataInputStream(ByteArrayInputStream(baos.toByteArray()))
        assertEquals(msg1, FrameCodec.readFrameAsString(stream))
        assertEquals(msg2, FrameCodec.readFrameAsString(stream))
        assertEquals(msg3, FrameCodec.readFrameAsString(stream))
    }

    // ── writeFrame ────────────────────────────────────────────────────────────

    @Test
    fun `writeFrame and readFrame are inverses`() {
        val payload = "Test payload 🚀".toByteArray(Charsets.UTF_8)

        val baos = ByteArrayOutputStream()
        FrameCodec.writeFrame(DataOutputStream(baos), payload)
        val stream = DataInputStream(ByteArrayInputStream(baos.toByteArray()))
        assertArrayEquals(payload, FrameCodec.readFrame(stream))
    }

    @Test(expected = IllegalArgumentException::class)
    fun `writeFrame throws on empty payload`() {
        FrameCodec.writeFrame(DataOutputStream(ByteArrayOutputStream()), ByteArray(0))
    }

    // ── Large payload ─────────────────────────────────────────────────────────

    @Test
    fun `encode and readFrame handle 1 MiB payload correctly`() {
        val payload = ByteArray(1024 * 1024) { 0xAB.toByte() }
        val stream  = DataInputStream(ByteArrayInputStream(FrameCodec.encode(payload)))
        val result  = FrameCodec.readFrame(stream)
        assertArrayEquals(payload, result)
        assertEquals(1024 * 1024, result.size)
    }

    // ── Big-endian correctness ────────────────────────────────────────────────

    @Test
    fun `length prefix is big-endian for a 256-byte payload`() {
        val payload = ByteArray(256)
        val frame   = FrameCodec.encode(payload)
        // 256 = 0x00_00_01_00
        assertEquals(0x00.toByte(), frame[0])
        assertEquals(0x00.toByte(), frame[1])
        assertEquals(0x01.toByte(), frame[2])
        assertEquals(0x00.toByte(), frame[3])
    }

    @Test
    fun `length prefix is big-endian for a 65536-byte payload`() {
        val payload = ByteArray(65536)
        val frame   = FrameCodec.encode(payload)
        // 65536 = 0x00_01_00_00
        assertEquals(0x00.toByte(), frame[0])
        assertEquals(0x01.toByte(), frame[1])
        assertEquals(0x00.toByte(), frame[2])
        assertEquals(0x00.toByte(), frame[3])
    }
}
