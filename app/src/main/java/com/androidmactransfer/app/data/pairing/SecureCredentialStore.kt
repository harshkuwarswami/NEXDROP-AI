package com.androidmactransfer.app.data.pairing

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

private const val TAG = "SecureCredentialStore"
private const val PREFS_FILE = "com.androidmactransfer.secure_credentials"
private const val KEY_DEVICE_ID = "local_device_id"
private const val KEY_TRUSTED_DEVICES_JSON = "trusted_devices_json"

/**
 * Interface for persistent trusted device storage.
 */
interface CredentialStore {
    fun getDeviceId(): String
    fun getTrustedDevice(macDeviceId: String): TrustedDevice?
    fun getAllTrustedDevices(): List<TrustedDevice>
    fun saveTrustedDevice(device: TrustedDevice)
    fun removeTrustedDevice(macDeviceId: String)
    fun clearAll()
}

/**
 * Android Keystore backed [CredentialStore] using [EncryptedSharedPreferences].
 */
class SecureCredentialStore(private val context: Context) : CredentialStore {

    private val prefs: SharedPreferences by lazy {
        createEncryptedPrefs()
    }

    private fun createEncryptedPrefs(): SharedPreferences {
        return try {
            val masterKey = MasterKey.Builder(context)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()

            EncryptedSharedPreferences.create(
                context,
                PREFS_FILE,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (e: Exception) {
            Log.w(TAG, "EncryptedSharedPreferences unavailable (e.g. JVM/test env), fallback to standard: ${e.message}")
            context.getSharedPreferences(PREFS_FILE, Context.MODE_PRIVATE)
        }
    }

    @Synchronized
    override fun getDeviceId(): String {
        var id = prefs.getString(KEY_DEVICE_ID, null)
        if (id == null) {
            id = UUID.randomUUID().toString()
            prefs.edit().putString(KEY_DEVICE_ID, id).apply()
        }
        return id
    }

    @Synchronized
    override fun getTrustedDevice(macDeviceId: String): TrustedDevice? {
        return getAllTrustedDevices().firstOrNull { it.deviceId == macDeviceId }
    }

    @Synchronized
    override fun getAllTrustedDevices(): List<TrustedDevice> {
        val raw = prefs.getString(KEY_TRUSTED_DEVICES_JSON, null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            val list = mutableListOf<TrustedDevice>()
            for (i in 0 until array.length()) {
                val obj = array.getJSONObject(i)
                list.add(
                    TrustedDevice(
                        deviceId = obj.getString("deviceId"),
                        deviceName = obj.getString("deviceName"),
                        pairingToken = obj.getString("pairingToken"),
                        pairedAt = obj.optLong("pairedAt", System.currentTimeMillis())
                    )
                )
            }
            list
        } catch (e: Exception) {
            Log.e(TAG, "Failed to parse trusted devices json: ${e.message}")
            emptyList()
        }
    }

    @Synchronized
    override fun saveTrustedDevice(device: TrustedDevice) {
        val current = getAllTrustedDevices().toMutableList()
        val existingIndex = current.indexOfFirst { it.deviceId == device.deviceId }
        if (existingIndex >= 0) {
            current[existingIndex] = device
        } else {
            current.add(device)
        }
        persistList(current)
    }

    @Synchronized
    override fun removeTrustedDevice(macDeviceId: String) {
        val current = getAllTrustedDevices().filter { it.deviceId != macDeviceId }
        persistList(current)
    }

    @Synchronized
    override fun clearAll() {
        prefs.edit().remove(KEY_TRUSTED_DEVICES_JSON).apply()
    }

    private fun persistList(list: List<TrustedDevice>) {
        val array = JSONArray()
        list.forEach { dev ->
            val obj = JSONObject().apply {
                put("deviceId", dev.deviceId)
                put("deviceName", dev.deviceName)
                put("pairingToken", dev.pairingToken)
                put("pairedAt", dev.pairedAt)
            }
            array.put(obj)
        }
        prefs.edit().putString(KEY_TRUSTED_DEVICES_JSON, array.toString()).apply()
    }
}

/**
 * In-memory implementation for unit testing without Android context.
 */
class InMemoryCredentialStore(
    private val fixedDeviceId: String = "test-device-id-android"
) : CredentialStore {
    private val devices = mutableMapOf<String, TrustedDevice>()

    override fun getDeviceId(): String = fixedDeviceId

    override fun getTrustedDevice(macDeviceId: String): TrustedDevice? = devices[macDeviceId]

    override fun getAllTrustedDevices(): List<TrustedDevice> = devices.values.toList()

    override fun saveTrustedDevice(device: TrustedDevice) {
        devices[device.deviceId] = device
    }

    override fun removeTrustedDevice(macDeviceId: String) {
        devices.remove(macDeviceId)
    }

    override fun clearAll() {
        devices.clear()
    }
}
