package com.androidmactransfer.app.core.transfer

/**
 * Transfer direction relative to local device.
 */
enum class TransferDirection {
    SEND,
    RECEIVE
}

/**
 * Lifecycle status of a file transfer session.
 */
enum class TransferStatus {
    IDLE,
    PREPARING,
    OFFERING,
    TRANSFERRING,
    PAUSED,
    VERIFYING,
    COMPLETED,
    CANCELLED,
    FAILED
}

/**
 * High-level progress model for UI observation and speed/ETA calculation.
 */
data class TransferProgress(
    val transferId: String,
    val fileName: String,
    val totalBytes: Long,
    val bytesTransferred: Long,
    val chunkIndex: Int,
    val totalChunks: Int,
    val status: TransferStatus,
    val bytesPerSecond: Long = 0L,
    val etaSeconds: Long = 0L,
    val errorMessage: String? = null
) {
    val progressFraction: Float
        get() = if (totalBytes > 0) (bytesTransferred.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f) else 0f

    val progressPercent: Int
        get() = (progressFraction * 100).toInt()
}

/**
 * Persistent transfer manifest record for resume capabilities.
 */
data class TransferManifest(
    val transferId: String,
    val sessionId: String,
    val fileName: String,
    val fileSize: Long,
    val mimeType: String,
    val sha256: String,
    val chunkSize: Int,
    val totalChunks: Int,
    val lastCompletedChunk: Int,
    val bytesTransferred: Long,
    val localFilePath: String,
    val direction: TransferDirection,
    val status: TransferStatus = TransferStatus.TRANSFERRING,
    val updatedAt: Long = System.currentTimeMillis()
)
