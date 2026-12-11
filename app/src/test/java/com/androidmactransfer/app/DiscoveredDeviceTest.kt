package com.androidmactransfer.app

import com.androidmactransfer.app.data.model.DiscoveredDevice
import org.junit.Assert.*
import org.junit.Test
import java.net.InetAddress

/**
 * Unit tests for [DiscoveredDevice].
 * No Android framework dependencies — runs on the JVM.
 */
class DiscoveredDeviceTest {

    private val sampleHost: InetAddress = InetAddress.getByName("192.168.1.100")

    @Test
    fun `device stores name correctly`() {
        val device = DiscoveredDevice(name = "John's Mac", host = sampleHost, port = 7777)
        assertEquals("John's Mac", device.name)
    }

    @Test
    fun `device stores port correctly`() {
        val device = DiscoveredDevice(name = "Mac", host = sampleHost, port = 7777)
        assertEquals(7777, device.port)
    }

    @Test
    fun `hostAddress returns dotted-decimal IP string`() {
        val device = DiscoveredDevice(name = "Mac", host = sampleHost, port = 7777)
        assertEquals("192.168.1.100", device.hostAddress)
    }

    @Test
    fun `hostAddress returns resolving placeholder when host is null`() {
        val device = DiscoveredDevice(name = "Mac", host = null, port = 0)
        assertEquals("Resolving…", device.hostAddress)
    }

    @Test
    fun `isResolved defaults to false`() {
        val device = DiscoveredDevice(name = "Mac", host = sampleHost, port = 7777)
        assertFalse(device.isResolved)
    }

    @Test
    fun `isResolved can be set to true`() {
        val device = DiscoveredDevice(name = "Mac", host = sampleHost, port = 7777, isResolved = true)
        assertTrue(device.isResolved)
    }

    @Test
    fun `devices with identical fields are equal`() {
        val a = DiscoveredDevice(name = "My Mac", host = sampleHost, port = 7777, isResolved = true)
        val b = DiscoveredDevice(name = "My Mac", host = sampleHost, port = 7777, isResolved = true)
        assertEquals(a, b)
        assertEquals(a.hashCode(), b.hashCode())
    }

    @Test
    fun `devices with different names are not equal`() {
        val a = DiscoveredDevice(name = "Mac A", host = sampleHost, port = 7777, isResolved = true)
        val b = DiscoveredDevice(name = "Mac B", host = sampleHost, port = 7777, isResolved = true)
        assertNotEquals(a, b)
    }

    @Test
    fun `devices with different ports are not equal`() {
        val a = DiscoveredDevice(name = "Mac", host = sampleHost, port = 7777, isResolved = true)
        val b = DiscoveredDevice(name = "Mac", host = sampleHost, port = 8080, isResolved = true)
        assertNotEquals(a, b)
    }

    @Test
    fun `copy produces independent instance`() {
        val original = DiscoveredDevice(name = "Mac", host = sampleHost, port = 7777, isResolved = true)
        val copy = original.copy(port = 9000)
        assertEquals(7777, original.port)
        assertEquals(9000, copy.port)
    }
}
