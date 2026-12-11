package com.androidmactransfer.app.core.transfer

import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.IBinder
import com.androidmactransfer.app.repository.ConnectionRepository

/**
 * Foreground service to maintain TCP connections and file transfers.
 */
class TransferService : Service() {

    private val binder = LocalBinder()
    private var connectionRepository: ConnectionRepository? = null

    inner class LocalBinder : Binder() {
        fun getService(): TransferService = this@TransferService
    }

    override fun onBind(intent: Intent?): IBinder = binder

    fun setRepository(repository: ConnectionRepository) {
        this.connectionRepository = repository
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }
}
