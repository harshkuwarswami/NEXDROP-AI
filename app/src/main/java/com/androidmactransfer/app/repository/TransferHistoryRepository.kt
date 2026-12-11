package com.androidmactransfer.app.repository

import android.content.Context
import com.androidmactransfer.app.core.transfer.TransferManifest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Repository for persisting and retrieving file transfer history.
 */
class TransferHistoryRepository(context: Context) {
    private val _history = MutableStateFlow<List<TransferManifest>>(emptyList())
    val history: StateFlow<List<TransferManifest>> = _history.asStateFlow()

    fun addEntry(manifest: TransferManifest) {
        _history.value = listOf(manifest) + _history.value
    }

    fun clearHistory() {
        _history.value = emptyList()
    }
}
