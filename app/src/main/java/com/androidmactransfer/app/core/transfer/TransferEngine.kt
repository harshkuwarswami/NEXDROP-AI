package com.androidmactransfer.app.core.transfer

import android.util.Log
import com.androidmactransfer.app.data.tcp.ControlMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

private const val TAG = "TransferEngine"

/**
 * Core engine managing bidirectional file transfers (send & receive),
 * progress tracking, flow control, pause/resume, and SHA-256 verification on Android.
 */
class TransferEngine(
    val manifestStore: TransferManifestStore,
    private val sendControlMessage: suspend (ControlMessage) -> Boolean,
    private val sendBinaryChunk: suspend (BinaryChunk) -> Boolean,
    private val context: android.content.Context? = null
) {

    private val _activeProgress = MutableStateFlow<TransferProgress?>(null)
    val activeProgress: StateFlow<TransferProgress?> = _activeProgress.asStateFlow()

    private val _pendingIncomingOffer = MutableStateFlow<ControlMessage.TransferRequest?>(null)
    val pendingIncomingOffer: StateFlow<ControlMessage.TransferRequest?> = _pendingIncomingOffer.asStateFlow()

    private var activeJob: Job? = null
    private var isPaused = false

    // Active sender context
    private var activeSenderChunker: FileChunker? = null
    private var activeSenderFile: File? = null
    private var activeTransferId: String? = null
    private var senderSessionId: String? = null
    private var activeSenderSha256: String? = null

    // Active receiver context
    private var activeChunkWriter: ChunkWriter? = null
    private var activeReceiverRequest: ControlMessage.TransferRequest? = null

    // Acks & coordination
    private var pendingChunkAck: CompletableDeferred<Int>? = null
    private var transferCompleteDeferred: CompletableDeferred<Boolean>? = null

    // Speed / ETA calculation tracking
    private var transferStartTimeMs = 0L
    private var lastSpeedCalcTimeMs = 0L
    private var lastBytesTransferred = 0L
    private var currentSpeedBps = 0L

    // ── Public API — Sending (Android → macOS) ────────────────────────────────

    /**
     * Starts sending [file] over the active session.
     */
    fun startSend(
        file: File,
        sessionId: String,
        scope: CoroutineScope
    ) {
        if (!file.exists() || !file.isFile) {
            _activeProgress.value = TransferProgress(
                transferId = "",
                fileName = file.name,
                totalBytes = 0L,
                bytesTransferred = 0L,
                chunkIndex = 0,
                totalChunks = 0,
                status = TransferStatus.FAILED,
                errorMessage = "File not found: ${file.name}"
            )
            return
        }

        activeJob?.cancel()
        isPaused = false
        val transferId = UUID.randomUUID().toString()
        activeTransferId = transferId
        activeSenderFile = file
        senderSessionId = sessionId

        val fileSize = file.length()
        val chunkSize = BinaryChunk.DEFAULT_CHUNK_SIZE
        val chunkCount = if (fileSize == 0L) 1 else ((fileSize + chunkSize - 1) / chunkSize).toInt()

        _activeProgress.value = TransferProgress(
            transferId = transferId,
            fileName = file.name,
            totalBytes = fileSize,
            bytesTransferred = 0L,
            chunkIndex = 0,
            totalChunks = chunkCount,
            status = TransferStatus.PREPARING
        )

        activeJob = scope.launch(Dispatchers.IO) {
            try {
                Log.i(TAG, "Computing SHA-256 for ${file.name} (${fileSize} bytes)...")
                val sha256 = StreamingChecksum.computeFileSha256(file)
                activeSenderSha256 = sha256

                val manifest = TransferManifest(
                    transferId = transferId,
                    sessionId = sessionId,
                    fileName = file.name,
                    fileSize = fileSize,
                    mimeType = guessMimeType(file.name),
                    sha256 = sha256,
                    chunkSize = chunkSize,
                    totalChunks = chunkCount,
                    lastCompletedChunk = -1,
                    bytesTransferred = 0L,
                    localFilePath = file.absolutePath,
                    direction = TransferDirection.SEND,
                    status = TransferStatus.OFFERING
                )
                manifestStore.saveManifest(manifest)

                val request = ControlMessage.TransferRequest(
                    sessionId = sessionId,
                    transferId = transferId,
                    fileName = file.name,
                    fileSize = fileSize,
                    sha256 = sha256,
                    chunkSize = chunkSize,
                    chunkCount = chunkCount,
                    mimeType = manifest.mimeType,
                    lastModified = file.lastModified()
                )

                val finalStatus = if (isPaused) TransferStatus.PAUSED else TransferStatus.OFFERING
                _activeProgress.value = _activeProgress.value?.copy(status = finalStatus)
                Log.i(TAG, "Sending TRANSFER_REQUEST for ${file.name}")
                sendControlMessage(request)
            } catch (e: CancellationException) {
                Log.i(TAG, "Send cancelled during preparation")
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Failed initiating send: ${e.message}")
                _activeProgress.value = _activeProgress.value?.copy(
                    status = TransferStatus.FAILED,
                    errorMessage = e.message ?: "Preparation failed"
                )
            }
        }
    }

    /**
     * Pauses the active transfer.
     */
    fun pause() {
        val current = _activeProgress.value ?: return
        isPaused = true
        _activeProgress.value = current.copy(status = TransferStatus.PAUSED)
        val tid = current.transferId
        if (tid.isNotEmpty()) {
            CoroutineScope(Dispatchers.IO).launch {
                sendControlMessage(ControlMessage.TransferPause(transferId = tid))
            }
        }
    }

    /**
     * Resumes the paused transfer.
     */
    fun resume() {
        val current = _activeProgress.value ?: return
        if (!isPaused) return
        isPaused = false
        _activeProgress.value = current.copy(status = TransferStatus.TRANSFERRING)
        val tid = current.transferId
        if (tid.isNotEmpty()) {
            CoroutineScope(Dispatchers.IO).launch {
                sendControlMessage(ControlMessage.TransferResume(transferId = tid))
            }
        }
    }

    /**
     * Cancels the active transfer.
     */
    fun cancel() {
        val current = _activeProgress.value
        val tid = current?.transferId ?: activeTransferId
        activeJob?.cancel()
        activeJob = null
        activeSenderChunker?.close()
        activeSenderChunker = null
        activeChunkWriter?.discard()
        activeChunkWriter = null

        if (tid != null) {
            manifestStore.removeManifest(tid)
            CoroutineScope(Dispatchers.IO).launch {
                sendControlMessage(ControlMessage.TransferCancel(transferId = tid))
            }
        }

        _activeProgress.value = current?.copy(status = TransferStatus.CANCELLED)
        _pendingIncomingOffer.value = null
        Log.i(TAG, "Transfer cancelled")
    }

    // ── Public API — Receiving (macOS → Android) ──────────────────────────────

    /**
     * Accepts a pending incoming transfer request.
     */
    fun acceptIncomingTransfer(
        request: ControlMessage.TransferRequest,
        targetDirectory: File,
        scope: CoroutineScope
    ) {
        _pendingIncomingOffer.value = null
        val transferId = request.transferId
        activeTransferId = transferId
        activeReceiverRequest = request

        val destinationFile = File(targetDirectory, request.fileName)
        val writer = ChunkWriter(
            destinationFile = destinationFile,
            transferId = transferId,
            expectedFileSize = request.fileSize,
            expectedSha256 = request.sha256,
            chunkSize = request.chunkSize
        )
        activeChunkWriter = writer

        val resumeChunk = writer.getResumeChunkIndex()
        val initialBytes = resumeChunk.toLong() * request.chunkSize

        val manifest = TransferManifest(
            transferId = transferId,
            sessionId = request.sessionId,
            fileName = request.fileName,
            fileSize = request.fileSize,
            mimeType = request.mimeType,
            sha256 = request.sha256,
            chunkSize = request.chunkSize,
            totalChunks = request.chunkCount,
            lastCompletedChunk = resumeChunk - 1,
            bytesTransferred = initialBytes,
            localFilePath = destinationFile.absolutePath,
            direction = TransferDirection.RECEIVE,
            status = TransferStatus.TRANSFERRING
        )
        manifestStore.saveManifest(manifest)

        transferStartTimeMs = System.currentTimeMillis()
        lastSpeedCalcTimeMs = transferStartTimeMs
        lastBytesTransferred = initialBytes

        _activeProgress.value = TransferProgress(
            transferId = transferId,
            fileName = request.fileName,
            totalBytes = request.fileSize,
            bytesTransferred = initialBytes,
            chunkIndex = resumeChunk,
            totalChunks = request.chunkCount,
            status = TransferStatus.TRANSFERRING
        )

        scope.launch(Dispatchers.IO) {
            val accept = ControlMessage.TransferAccept(
                sessionId = request.sessionId,
                transferId = transferId,
                resumeFromChunk = resumeChunk
            )
            Log.i(TAG, "Sending TRANSFER_ACCEPT (resumeFromChunk=$resumeChunk)")
            sendControlMessage(accept)
        }
    }

    /**
     * Rejects a pending incoming transfer request.
     */
    fun rejectIncomingTransfer(request: ControlMessage.TransferRequest) {
        _pendingIncomingOffer.value = null
        CoroutineScope(Dispatchers.IO).launch {
            val reject = ControlMessage.TransferReject(
                sessionId = request.sessionId,
                transferId = request.transferId,
                reason = "USER_REJECTED"
            )
            sendControlMessage(reject)
        }
    }

    // ── Incoming Message & Chunk Handlers ─────────────────────────────────────

    /**
     * Dispatches incoming [ControlMessage]s related to file transfer.
     */
    suspend fun handleControlMessage(message: ControlMessage, scope: CoroutineScope) {
        when (message) {
            is ControlMessage.TransferRequest -> {
                Log.i(TAG, "Received TRANSFER_REQUEST: ${message.fileName} (${message.fileSize} bytes)")
                _pendingIncomingOffer.value = message
            }

            is ControlMessage.TransferAccept -> {
                Log.i(TAG, "Received TRANSFER_ACCEPT for ${message.transferId}, resume from chunk ${message.resumeFromChunk}")
                if (message.transferId == activeTransferId && activeSenderFile != null) {
                    startStreamingSenderChunks(message.resumeFromChunk, scope)
                }
            }

            is ControlMessage.TransferReject -> {
                Log.w(TAG, "Received TRANSFER_REJECT: ${message.reason}")
                if (message.transferId == activeTransferId) {
                    _activeProgress.value = _activeProgress.value?.copy(
                        status = TransferStatus.FAILED,
                        errorMessage = "Transfer rejected: ${message.reason}"
                    )
                }
            }

            is ControlMessage.ChunkAck -> {
                if (message.transferId == activeTransferId) {
                    pendingChunkAck?.complete(message.chunkIndex)
                }
            }

            is ControlMessage.TransferPause -> {
                if (message.transferId == activeTransferId) {
                    isPaused = true
                    _activeProgress.value = _activeProgress.value?.copy(status = TransferStatus.PAUSED)
                }
            }

            is ControlMessage.TransferResume -> {
                if (message.transferId == activeTransferId) {
                    isPaused = false
                    _activeProgress.value = _activeProgress.value?.copy(status = TransferStatus.TRANSFERRING)
                }
            }

            is ControlMessage.TransferCancel -> {
                if (message.transferId == activeTransferId) {
                    Log.i(TAG, "Remote cancelled transfer")
                    activeJob?.cancel()
                    activeSenderChunker?.close()
                    activeChunkWriter?.discard()
                    _activeProgress.value = _activeProgress.value?.copy(status = TransferStatus.CANCELLED)
                    _pendingIncomingOffer.value = null
                }
            }

            is ControlMessage.TransferComplete -> {
                Log.i(TAG, "Received TRANSFER_COMPLETE (verified=${message.verified})")
                if (message.transferId == activeTransferId) {
                    transferCompleteDeferred?.complete(message.verified)
                    _activeProgress.value = _activeProgress.value?.copy(
                        status = if (message.verified) TransferStatus.COMPLETED else TransferStatus.FAILED,
                        bytesTransferred = _activeProgress.value?.totalBytes ?: 0L,
                        errorMessage = if (message.verified) null else "Verification failed"
                    )
                }
            }

            is ControlMessage.TransferErrorMsg -> {
                Log.e(TAG, "Received TRANSFER_ERROR: [${message.code}] ${message.message}")
                if (message.transferId == activeTransferId) {
                    _activeProgress.value = _activeProgress.value?.copy(
                        status = TransferStatus.FAILED,
                        errorMessage = "${message.code}: ${message.message}"
                    )
                }
            }

            else -> {}
        }
    }

    /**
     * Handles incoming binary chunk (when Android is receiving).
     */
    suspend fun handleBinaryChunk(chunk: BinaryChunk) {
        val writer = activeChunkWriter ?: return
        val request = activeReceiverRequest ?: return

        if (chunk.transferId != activeTransferId) {
            Log.w(TAG, "Ignoring chunk for mismatch transferId: ${chunk.transferId}")
            return
        }

        withContext(Dispatchers.IO) {
            try {
                writer.writeChunk(chunk)
                val bytesReceived = (chunk.chunkIndex.toLong() * request.chunkSize) + chunk.payload.size
                updateProgressStats(chunk.chunkIndex, request.chunkCount, bytesReceived, request.fileSize)

                // Send CHUNK_ACK
                val ack = ControlMessage.ChunkAck(
                    transferId = chunk.transferId,
                    chunkIndex = chunk.chunkIndex,
                    bytesReceived = bytesReceived
                )
                sendControlMessage(ack)

                // Check if final chunk
                if (chunk.chunkIndex == request.chunkCount - 1) {
                    Log.i(TAG, "All chunks received. Finalizing and verifying SHA-256...")
                    _activeProgress.value = _activeProgress.value?.copy(status = TransferStatus.VERIFYING)
                    val isVerified = writer.finalizeAndVerify()

                    if (isVerified) {
                        Log.i(TAG, "SHA-256 verification successful! Transfer completed.")

                        // Native Android: Save media files to MediaStore preserving original fileName and MIME type
                        context?.let { ctx ->
                            try {
                                MediaStoreSaver.saveToMediaStore(
                                    context = ctx,
                                    sourceFile = writer.destinationFile,
                                    originalFileName = request.fileName,
                                    mimeType = request.mimeType
                                )
                            } catch (e: Exception) {
                                Log.w(TAG, "MediaStore save note: ${e.message}")
                            }
                        }

                        val elapsed = System.currentTimeMillis() - transferStartTimeMs
                        val completeMsg = ControlMessage.TransferComplete(
                            transferId = chunk.transferId,
                            verified = true,
                            elapsedMs = elapsed
                        )
                        sendControlMessage(completeMsg)

                        _activeProgress.value = _activeProgress.value?.copy(
                            status = TransferStatus.COMPLETED,
                            bytesTransferred = request.fileSize
                        )
                        manifestStore.removeManifest(chunk.transferId)
                    } else {
                        Log.e(TAG, "SHA-256 checksum mismatch on received file!")
                        writer.discard()
                        val errorMsg = ControlMessage.TransferErrorMsg(
                            transferId = chunk.transferId,
                            code = "CHECKSUM_MISMATCH",
                            message = "Calculated SHA-256 does not match declared digest",
                            canRetry = true
                        )
                        sendControlMessage(errorMsg)

                        _activeProgress.value = _activeProgress.value?.copy(
                            status = TransferStatus.FAILED,
                            errorMessage = "Checksum mismatch: corrupted transfer"
                        )
                    }
                }
                Unit
            } catch (e: Exception) {
                Log.e(TAG, "Error processing incoming chunk: ${e.message}")
            }
        }
    }

    // ── Internal Streaming Chunk Loop (Sender) ───────────────────────────────

    private fun startStreamingSenderChunks(startChunk: Int, scope: CoroutineScope) {
        val file = activeSenderFile ?: return
        val transferId = activeTransferId ?: return

        activeJob = scope.launch(Dispatchers.IO) {
            try {
                val chunker = FileChunker(file, transferId, BinaryChunk.DEFAULT_CHUNK_SIZE)
                activeSenderChunker = chunker
                transferStartTimeMs = System.currentTimeMillis()
                lastSpeedCalcTimeMs = transferStartTimeMs
                lastBytesTransferred = startChunk.toLong() * chunker.chunkSize

                _activeProgress.value = TransferProgress(
                    transferId = transferId,
                    fileName = file.name,
                    totalBytes = chunker.fileSize,
                    bytesTransferred = lastBytesTransferred,
                    chunkIndex = startChunk,
                    totalChunks = chunker.totalChunks,
                    status = TransferStatus.TRANSFERRING
                )

                for (i in startChunk until chunker.totalChunks) {
                    if (!isActive) break

                    // Wait while paused
                    while (isPaused && isActive) {
                        delay(200)
                    }

                    val chunk = chunker.getChunk(i)
                    val ackDeferred = CompletableDeferred<Int>()
                    pendingChunkAck = ackDeferred

                    val sent = sendBinaryChunk(chunk)
                    if (!sent) {
                        throw Exception("Failed to send chunk $i")
                    }

                    val bytesSentSoFar = (i.toLong() * chunker.chunkSize) + chunk.payload.size
                    updateProgressStats(i, chunker.totalChunks, bytesSentSoFar, chunker.fileSize)

                    // Wait for ACK or timeout
                    // In LAN streaming we can await ack per chunk
                    ackDeferred.await()
                }

                _activeProgress.value = _activeProgress.value?.copy(status = TransferStatus.VERIFYING)
                Log.i(TAG, "All sender chunks transmitted, awaiting receiver verification...")

            } catch (e: CancellationException) {
                Log.i(TAG, "Sender streaming cancelled")
            } catch (e: Exception) {
                Log.e(TAG, "Streaming error: ${e.message}")
                _activeProgress.value = _activeProgress.value?.copy(
                    status = TransferStatus.FAILED,
                    errorMessage = e.message ?: "Transfer failed"
                )
            } finally {
                activeSenderChunker?.close()
                activeSenderChunker = null
            }
        }
    }

    private fun updateProgressStats(chunkIndex: Int, totalChunks: Int, bytesTransferred: Long, totalBytes: Long) {
        val now = System.currentTimeMillis()
        val timeDiffMs = now - lastSpeedCalcTimeMs
        if (timeDiffMs >= 500) {
            val bytesDiff = bytesTransferred - lastBytesTransferred
            currentSpeedBps = if (timeDiffMs > 0) (bytesDiff * 1000L) / timeDiffMs else 0L
            lastSpeedCalcTimeMs = now
            lastBytesTransferred = bytesTransferred
        }

        val remainingBytes = (totalBytes - bytesTransferred).coerceAtLeast(0L)
        val etaSec = if (currentSpeedBps > 0) remainingBytes / currentSpeedBps else 0L

        _activeProgress.value = _activeProgress.value?.copy(
            bytesTransferred = bytesTransferred,
            chunkIndex = chunkIndex,
            totalChunks = totalChunks,
            bytesPerSecond = currentSpeedBps,
            etaSeconds = etaSec
        )
    }

    fun reset() {
        activeJob?.cancel()
        activeJob = null
        activeSenderChunker?.close()
        activeSenderChunker = null
        activeChunkWriter?.discard()
        activeChunkWriter = null
        _activeProgress.value = null
        _pendingIncomingOffer.value = null
    }

    private fun guessMimeType(fileName: String): String {
        val ext = fileName.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "gif" -> "image/gif"
            "webp" -> "image/webp"
            "mp4" -> "video/mp4"
            "mkv" -> "video/x-matroska"
            "mov" -> "video/quicktime"
            "mp3" -> "audio/mpeg"
            "pdf" -> "application/pdf"
            "zip" -> "application/zip"
            "txt" -> "text/plain"
            else -> "application/octet-stream"
        }
    }
}
