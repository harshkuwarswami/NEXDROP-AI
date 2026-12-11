package com.androidmactransfer.app.data.pairing

import com.androidmactransfer.app.data.tcp.ControlMessage

/**
 * Session authorization states per architecture spec.
 */
enum class SessionAuthState {
    UNPAIRED,
    PAIRING,
    PAIRED,
    AUTHENTICATING,
    AUTHENTICATED
}

/**
 * High-level pairing state for UI & state machine on Android.
 */
sealed class PairingState {
    /** Idle / Not paired */
    object NotPaired : PairingState()

    /** Mac sent PAIRING_CHALLENGE, waiting for user to type the 6-digit PIN shown on Mac */
    data class WaitingForPin(val challenge: ControlMessage.PairingChallenge) : PairingState()

    /** PIN entered, deriving keys and sending PAIRING_RESPONSE */
    object Verifying : PairingState()

    /** Successfully paired with the Mac, credential stored */
    data class Paired(val device: TrustedDevice) : PairingState()

    /** Authenticating a known trusted device via TRUST_CHALLENGE */
    object Authenticating : PairingState()

    /** Session successfully authenticated and authorized */
    data class Authenticated(val macDeviceId: String) : PairingState()

    /** Pairing or authentication failed */
    data class Failed(val reason: String, val attemptsRemaining: Int = 0) : PairingState()

    /** Pairing session expired/timed out */
    object Timeout : PairingState()
}

/**
 * Representation of a stored trusted device.
 */
data class TrustedDevice(
    val deviceId: String,
    val deviceName: String,
    val pairingToken: String, // Base64 encoded 32-byte secret token
    val pairedAt: Long = System.currentTimeMillis()
)

/**
 * Versioned NexDrop QR pairing payload specification (Version 1).
 */
data class NexDropQrPayload(
    val type: String = "NEXDROP_PAIR",
    val version: Int = 1,
    val deviceId: String,
    val deviceName: String,
    val platform: String = "ANDROID",
    val sessionId: String,
    val pairingToken: String,
    val expiresAt: Long,
    val protocolVersion: String = "NDX1"
) {
    fun isExpired(): Boolean = System.currentTimeMillis() > expiresAt

    fun toJson(): String {
        val obj = org.json.JSONObject()
        obj.put("type", type)
        obj.put("version", version)
        obj.put("deviceId", deviceId)
        obj.put("deviceName", deviceName)
        obj.put("platform", platform)
        obj.put("sessionId", sessionId)
        obj.put("pairingToken", pairingToken)
        obj.put("expiresAt", expiresAt)
        obj.put("protocolVersion", protocolVersion)
        return obj.toString()
    }

    companion object {
        fun fromJson(jsonStr: String): NexDropQrPayload? {
            return try {
                val clean = jsonStr.trim()
                val jsonToParse = when {
                    clean.startsWith("{") && clean.endsWith("}") -> clean
                    clean.contains("?pair=") -> {
                        val part = clean.substringAfter("?pair=").substringBefore("&")
                        if (part.startsWith("{")) {
                            java.net.URLDecoder.decode(part, "UTF-8")
                        } else {
                            val base64 = part.replace('-', '+').replace('_', '/')
                            val padded = base64.padEnd(base64.length + (4 - base64.length % 4) % 4, '=')
                            String(android.util.Base64.decode(padded, android.util.Base64.DEFAULT), Charsets.UTF_8)
                        }
                    }
                    else -> return null
                }
                val obj = org.json.JSONObject(jsonToParse)
                if (obj.optString("type") != "NEXDROP_PAIR") return null
                if (obj.optInt("version", 0) != 1) return null

                NexDropQrPayload(
                    type = obj.getString("type"),
                    version = obj.getInt("version"),
                    deviceId = obj.getString("deviceId"),
                    deviceName = obj.optString("deviceName", "NexDrop Device"),
                    platform = obj.optString("platform", "UNKNOWN"),
                    sessionId = obj.getString("sessionId"),
                    pairingToken = obj.optString("pairingToken", ""),
                    expiresAt = obj.optLong("expiresAt", 0L),
                    protocolVersion = obj.optString("protocolVersion", "NDX1")
                )
            } catch (e: Exception) {
                null
            }
        }
    }
}
