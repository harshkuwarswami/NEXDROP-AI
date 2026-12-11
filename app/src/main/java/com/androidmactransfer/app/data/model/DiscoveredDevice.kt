package com.androidmactransfer.app.data.model

import java.net.InetAddress

/**
 * Represents a NexDrop device discovered via mDNS/Bonjour on the local network.
 */
data class DiscoveredDevice(
    val deviceId: String = "",
    val name: String,
    val platform: String = "Unknown",
    val deviceType: String = "Unknown",
    val host: InetAddress?,
    val port: Int,
    val isResolved: Boolean = false,
    val status: String = "Ready",
    val capabilities: List<String> = emptyList(),
    val protocolVersion: Int = 1
) {
    /** Human-readable IP address string, or "Resolving…" while pending. */
    val hostAddress: String
        get() = host?.hostAddress ?: "Resolving…"
}
