package com.androidmactransfer.app

import com.androidmactransfer.app.core.transfer.InMemoryTransferManifestStore
import com.androidmactransfer.app.core.transfer.TransferDirection
import com.androidmactransfer.app.core.transfer.TransferManifest
import com.androidmactransfer.app.core.transfer.TransferStatus
import org.junit.Assert.*
import org.junit.Test

class TransferManifestTest {

    @Test
    fun `save, retrieve, and remove transfer manifest`() {
        val store = InMemoryTransferManifestStore()
        val manifest = TransferManifest(
            transferId = "tid-9988",
            sessionId = "sess-123",
            fileName = "video.mp4",
            fileSize = 10485760L,
            mimeType = "video/mp4",
            sha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            chunkSize = 256 * 1024,
            totalChunks = 40,
            lastCompletedChunk = 20,
            bytesTransferred = 5242880L,
            localFilePath = "/data/user/0/com.androidmactransfer.app/files/video.mp4",
            direction = TransferDirection.RECEIVE,
            status = TransferStatus.PAUSED
        )

        store.saveManifest(manifest)
        val retrieved = store.getManifest("tid-9988")
        assertNotNull(retrieved)
        assertEquals("video.mp4", retrieved?.fileName)
        assertEquals(20, retrieved?.lastCompletedChunk)
        assertEquals(TransferStatus.PAUSED, retrieved?.status)

        store.removeManifest("tid-9988")
        assertNull(store.getManifest("tid-9988"))
    }
}
