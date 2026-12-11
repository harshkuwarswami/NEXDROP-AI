package com.androidmactransfer.app

import com.androidmactransfer.app.data.tcp.ControlMessage
import com.androidmactransfer.app.data.tcp.ControlMessage.ProtocolException
import org.json.JSONException
import org.junit.Assert.*
import org.junit.Test

/**
 * Unit tests for [ControlMessage] JSON serialisation and deserialisation.
 *
 * Uses the real [org.json] library (available on any JDK/Android classpath)
 * — no mocking required.
 */
class TcpProtocolMessageTest {

    private val sampleSessionId = "550e8400-e29b-41d4-a716-446655440000"

    // ── HELLO serialisation ───────────────────────────────────────────────────

    @Test
    fun `Hello serialises all required fields`() {
        val msg  = ControlMessage.Hello(sessionId = sampleSessionId, deviceName = "Pixel 8 Pro")
        val json = ControlMessage.toJson(msg)

        assertTrue(json.contains("\"type\":\"HELLO\""))
        assertTrue(json.contains("\"sessionId\":\"$sampleSessionId\""))
        assertTrue(json.contains("\"deviceName\":\"Pixel 8 Pro\""))
        assertTrue(json.contains("\"protocolVersion\":${ControlMessage.PROTOCOL_VERSION}"))
        assertTrue(json.contains("\"platform\":\"android\""))
        assertTrue(json.contains("\"appVersion\":\"${ControlMessage.APP_VERSION}\""))
    }

    @Test
    fun `Hello round-trips through JSON`() {
        val original = ControlMessage.Hello(
            sessionId    = sampleSessionId,
            deviceName   = "Pixel 9",
            capabilities = listOf("discovery")
        )
        val parsed = ControlMessage.fromJson(ControlMessage.toJson(original)) as ControlMessage.Hello

        assertEquals(original.sessionId,       parsed.sessionId)
        assertEquals(original.deviceName,      parsed.deviceName)
        assertEquals(original.protocolVersion, parsed.protocolVersion)
        assertEquals(original.capabilities,    parsed.capabilities)
        assertEquals(original.platform,        parsed.platform)
    }

    // ── HELLO_ACK serialisation ───────────────────────────────────────────────

    @Test
    fun `HelloAck serialises all required fields`() {
        val msg  = ControlMessage.HelloAck(
            sessionId       = sampleSessionId,
            deviceName      = "John's Mac",
            protocolVersion = 1
        )
        val json = ControlMessage.toJson(msg)

        assertTrue(json.contains("\"type\":\"HELLO_ACK\""))
        assertTrue(json.contains("\"sessionId\":\"$sampleSessionId\""))
        assertTrue(json.contains("\"deviceName\":\"John"))
        assertTrue(json.contains("\"protocolVersion\":1"))
    }

    @Test
    fun `HelloAck round-trips through JSON`() {
        val original = ControlMessage.HelloAck(
            sessionId       = sampleSessionId,
            deviceName      = "Studio Mac",
            protocolVersion = 1,
            capabilities    = listOf("transfer_v1")
        )
        val parsed = ControlMessage.fromJson(ControlMessage.toJson(original)) as ControlMessage.HelloAck

        assertEquals(original.sessionId,       parsed.sessionId)
        assertEquals(original.deviceName,      parsed.deviceName)
        assertEquals(original.protocolVersion, parsed.protocolVersion)
        assertEquals(original.capabilities,    parsed.capabilities)
    }

    // ── ERROR serialisation ───────────────────────────────────────────────────

    @Test
    fun `ErrorMsg serialises code and message`() {
        val msg  = ControlMessage.ErrorMsg(code = "PROTOCOL_VERSION_MISMATCH", message = "Unsupported version 99")
        val json = ControlMessage.toJson(msg)

        assertTrue(json.contains("\"type\":\"ERROR\""))
        assertTrue(json.contains("\"code\":\"PROTOCOL_VERSION_MISMATCH\""))
        assertTrue(json.contains("\"message\":\"Unsupported version 99\""))
    }

    @Test
    fun `ErrorMsg round-trips through JSON`() {
        val original = ControlMessage.ErrorMsg(code = "DISK_FULL", message = "No space left")
        val parsed   = ControlMessage.fromJson(ControlMessage.toJson(original)) as ControlMessage.ErrorMsg
        assertEquals(original.code,    parsed.code)
        assertEquals(original.message, parsed.message)
    }

    // ── GOODBYE serialisation ─────────────────────────────────────────────────

    @Test
    fun `Goodbye serialises to type GOODBYE`() {
        val json = ControlMessage.toJson(ControlMessage.Goodbye)
        assertTrue(json.contains("\"type\":\"GOODBYE\""))
    }

    @Test
    fun `Goodbye round-trips through JSON`() {
        val parsed = ControlMessage.fromJson(ControlMessage.toJson(ControlMessage.Goodbye))
        assertSame(ControlMessage.Goodbye, parsed)
    }

    // ── fromJson error handling ───────────────────────────────────────────────

    @Test(expected = ProtocolException::class)
    fun `fromJson throws ProtocolException when type field is missing`() {
        ControlMessage.fromJson("""{"protocolVersion":1,"deviceName":"Mac"}""")
    }

    @Test(expected = ProtocolException::class)
    fun `fromJson throws ProtocolException for unknown type`() {
        ControlMessage.fromJson("""{"type":"PING"}""")
    }

    @Test(expected = ProtocolException::class)
    fun `fromJson throws ProtocolException when Hello is missing sessionId`() {
        ControlMessage.fromJson("""{"type":"HELLO","deviceName":"Pixel","protocolVersion":1}""")
    }

    @Test(expected = ProtocolException::class)
    fun `fromJson throws ProtocolException when HelloAck is missing sessionId`() {
        ControlMessage.fromJson("""{"type":"HELLO_ACK","deviceName":"Mac","protocolVersion":1}""")
    }

    @Test(expected = JSONException::class)
    fun `fromJson throws JSONException for malformed JSON`() {
        ControlMessage.fromJson("{not valid json}")
    }

    @Test(expected = JSONException::class)
    fun `fromJson throws JSONException for empty string`() {
        ControlMessage.fromJson("")
    }

    // ── Protocol version constant ─────────────────────────────────────────────

    @Test
    fun `PROTOCOL_VERSION is 1`() {
        assertEquals(1, ControlMessage.PROTOCOL_VERSION)
    }

    @Test
    fun `Hello uses PROTOCOL_VERSION by default`() {
        val hello = ControlMessage.Hello(sessionId = sampleSessionId, deviceName = "Test")
        assertEquals(ControlMessage.PROTOCOL_VERSION, hello.protocolVersion)
    }

    // ── Capabilities round-trip ───────────────────────────────────────────────

    @Test
    fun `capabilities list survives JSON round-trip`() {
        val hello = ControlMessage.Hello(
            sessionId    = sampleSessionId,
            deviceName   = "Device",
            capabilities = listOf("feature_a", "feature_b", "feature_c")
        )
        val parsed = ControlMessage.fromJson(ControlMessage.toJson(hello)) as ControlMessage.Hello
        assertEquals(listOf("feature_a", "feature_b", "feature_c"), parsed.capabilities)
    }

    @Test
    fun `empty capabilities list survives JSON round-trip`() {
        val hello  = ControlMessage.Hello(sessionId = sampleSessionId, deviceName = "Device")
        val parsed = ControlMessage.fromJson(ControlMessage.toJson(hello)) as ControlMessage.Hello
        assertTrue(parsed.capabilities.isEmpty())
    }
}
