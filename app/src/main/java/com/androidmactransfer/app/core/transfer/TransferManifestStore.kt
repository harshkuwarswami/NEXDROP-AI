package com.androidmactransfer.app.core.transfer

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * Interface for persisting transfer manifests across app restarts and disconnections.
 */
interface TransferManifestStore {
    fun saveManifest(manifest: TransferManifest)
    fun getManifest(transferId: String): TransferManifest?
    fun getAllManifests(): List<TransferManifest>
    fun removeManifest(transferId: String)
    fun clearAll()
}

/**
 * SharedPreferences-backed [TransferManifestStore] implementation.
 */
class SharedPrefsTransferManifestStore(
    context: Context
) : TransferManifestStore {

    private val prefs: SharedPreferences = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    override fun saveManifest(manifest: TransferManifest) {
        val list = getAllManifests().toMutableList()
        val index = list.indexOfFirst { it.transferId == manifest.transferId }
        if (index >= 0) {
            list[index] = manifest
        } else {
            list.add(manifest)
        }
        persistList(list)
    }

    @Synchronized
    override fun getManifest(transferId: String): TransferManifest? {
        return getAllManifests().firstOrNull { it.transferId == transferId }
    }

    @Synchronized
    override fun getAllManifests(): List<TransferManifest> {
        val raw = prefs.getString(KEY_MANIFESTS, null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            val result = mutableListOf<TransferManifest>()
            for (i in 0 until array.length()) {
                val obj = array.getJSONObject(i)
                result.add(
                    TransferManifest(
                        transferId = obj.getString("transferId"),
                        sessionId = obj.getString("sessionId"),
                        fileName = obj.getString("fileName"),
                        fileSize = obj.getLong("fileSize"),
                        mimeType = obj.optString("mimeType", "application/octet-stream"),
                        sha256 = obj.getString("sha256"),
                        chunkSize = obj.getInt("chunkSize"),
                        totalChunks = obj.getInt("totalChunks"),
                        lastCompletedChunk = obj.getInt("lastCompletedChunk"),
                        bytesTransferred = obj.getLong("bytesTransferred"),
                        localFilePath = obj.getString("localFilePath"),
                        direction = TransferDirection.valueOf(obj.getString("direction")),
                        status = TransferStatus.valueOf(obj.getString("status")),
                        updatedAt = obj.optLong("updatedAt", System.currentTimeMillis())
                    )
                )
            }
            result
        } catch (_: Exception) {
            emptyList()
        }
    }

    @Synchronized
    override fun removeManifest(transferId: String) {
        val list = getAllManifests().filter { it.transferId != transferId }
        persistList(list)
    }

    @Synchronized
    override fun clearAll() {
        prefs.edit().remove(KEY_MANIFESTS).apply()
    }

    private fun persistList(list: List<TransferManifest>) {
        val array = JSONArray()
        list.forEach { m ->
            val obj = JSONObject().apply {
                put("transferId", m.transferId)
                put("sessionId", m.sessionId)
                put("fileName", m.fileName)
                put("fileSize", m.fileSize)
                put("mimeType", m.mimeType)
                put("sha256", m.sha256)
                put("chunkSize", m.chunkSize)
                put("totalChunks", m.totalChunks)
                put("lastCompletedChunk", m.lastCompletedChunk)
                put("bytesTransferred", m.bytesTransferred)
                put("localFilePath", m.localFilePath)
                put("direction", m.direction.name)
                put("status", m.status.name)
                put("updatedAt", m.updatedAt)
            }
            array.put(obj)
        }
        prefs.edit().putString(KEY_MANIFESTS, array.toString()).apply()
    }

    companion object {
        private const val PREFS_NAME = "com.androidmactransfer.transfer_manifests"
        private const val KEY_MANIFESTS = "manifests_json"
    }
}

/**
 * In-memory store for unit tests.
 */
class InMemoryTransferManifestStore : TransferManifestStore {
    private val manifests = mutableMapOf<String, TransferManifest>()

    override fun saveManifest(manifest: TransferManifest) {
        manifests[manifest.transferId] = manifest
    }

    override fun getManifest(transferId: String): TransferManifest? = manifests[transferId]

    override fun getAllManifests(): List<TransferManifest> = manifests.values.toList()

    override fun removeManifest(transferId: String) {
        manifests.remove(transferId)
    }

    override fun clearAll() {
        manifests.clear()
    }
}
