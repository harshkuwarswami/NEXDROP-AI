package com.androidmactransfer.app

import com.androidmactransfer.app.data.model.DiscoveredDevice
import org.junit.Assert.*
import org.junit.Test
import java.net.InetAddress

/**
 * Tests for discovery list-management logic (the duplicate-handling and removal
 * rules that live in [com.androidmactransfer.app.repository.DiscoveryRepository]).
 *
 * These tests exercise the pure logic in isolation using plain Kotlin lists,
 * without requiring Android SDK or coroutine infrastructure.
 */
class DiscoveryStateTest {

    private val host = InetAddress.getByName("192.168.1.50")

    // Mirrors the update logic in DiscoveryRepository.startDiscovery()
    private fun applyDeviceFound(
        current: List<DiscoveredDevice>,
        incoming: DiscoveredDevice
    ): List<DiscoveredDevice> {
        val existingIndex = current.indexOfFirst { it.name == incoming.name }
        return if (existingIndex >= 0) {
            current.toMutableList().also { it[existingIndex] = incoming }
        } else {
            current + incoming
        }
    }

    private fun applyDeviceLost(
        current: List<DiscoveredDevice>,
        serviceName: String
    ): List<DiscoveredDevice> = current.filter { it.name != serviceName }

    @Test
    fun `found device is added to empty list`() {
        val device = DiscoveredDevice(name = "Mac", host = host, port = 7777, isResolved = true)
        val result = applyDeviceFound(emptyList(), device)
        assertEquals(1, result.size)
        assertEquals(device, result[0])
    }

    @Test
    fun `finding same device again replaces existing entry`() {
        val original = DiscoveredDevice(name = "Mac", host = host, port = 7777, isResolved = false)
        val updated = DiscoveredDevice(name = "Mac", host = host, port = 7777, isResolved = true)

        val withOriginal = applyDeviceFound(emptyList(), original)
        val withUpdated = applyDeviceFound(withOriginal, updated)

        assertEquals(1, withUpdated.size)
        assertTrue(withUpdated[0].isResolved)
    }

    @Test
    fun `multiple different devices are all retained`() {
        val mac1 = DiscoveredDevice(name = "Mac 1", host = host, port = 7777, isResolved = true)
        val mac2 = DiscoveredDevice(name = "Mac 2", host = InetAddress.getByName("192.168.1.51"), port = 7778, isResolved = true)

        val result = applyDeviceFound(applyDeviceFound(emptyList(), mac1), mac2)
        assertEquals(2, result.size)
    }

    @Test
    fun `lost device is removed from list`() {
        val mac1 = DiscoveredDevice(name = "Mac 1", host = host, port = 7777, isResolved = true)
        val mac2 = DiscoveredDevice(name = "Mac 2", host = InetAddress.getByName("192.168.1.51"), port = 7778, isResolved = true)

        val populated = listOf(mac1, mac2)
        val afterLoss = applyDeviceLost(populated, "Mac 1")

        assertEquals(1, afterLoss.size)
        assertEquals("Mac 2", afterLoss[0].name)
    }

    @Test
    fun `losing unknown service name leaves list unchanged`() {
        val mac = DiscoveredDevice(name = "Mac", host = host, port = 7777, isResolved = true)
        val result = applyDeviceLost(listOf(mac), "NonExistentMac")
        assertEquals(1, result.size)
    }

    @Test
    fun `losing last device results in empty list`() {
        val mac = DiscoveredDevice(name = "Mac", host = host, port = 7777, isResolved = true)
        val result = applyDeviceLost(listOf(mac), "Mac")
        assertTrue(result.isEmpty())
    }
}
