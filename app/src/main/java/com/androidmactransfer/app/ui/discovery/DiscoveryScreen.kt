package com.androidmactransfer.app.ui.discovery

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.outlined.WifiFind
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.androidmactransfer.app.data.model.DiscoveredDevice
import com.androidmactransfer.app.data.pairing.PairingState
import com.androidmactransfer.app.data.pairing.SessionAuthState
import com.androidmactransfer.app.data.tcp.ConnectionState
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.ui.platform.LocalContext
import com.androidmactransfer.app.ui.pairing.PairingCard
import com.androidmactransfer.app.ui.pairing.TrustedDevicesList
import com.androidmactransfer.app.ui.transfer.TransferCard
import java.io.File

@Composable
fun DiscoveryScreen(
    viewModel: DiscoveryViewModel = viewModel(),
    onNavigateToHistory: (() -> Unit)? = null,
    onNavigateToSettings: (() -> Unit)? = null
) {
    val context         = LocalContext.current
    val devices         by viewModel.devices.collectAsStateWithLifecycle()
    val isDiscovering   by viewModel.isDiscovering.collectAsStateWithLifecycle()
    val error           by viewModel.error.collectAsStateWithLifecycle()
    val connectionState by viewModel.connectionState.collectAsStateWithLifecycle()
    val pairingState    by viewModel.pairingState.collectAsStateWithLifecycle()
    val authState       by viewModel.authState.collectAsStateWithLifecycle()
    val trustedDevices  by viewModel.trustedDevices.collectAsStateWithLifecycle()
    val activeProgress  by viewModel.activeProgress.collectAsStateWithLifecycle()
    val pendingOffer    by viewModel.pendingIncomingOffer.collectAsStateWithLifecycle()
    val selectedFile    by viewModel.selectedFile.collectAsStateWithLifecycle()

    val filePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.GetContent()
    ) { uri: Uri? ->
        uri?.let {
            val fileName = getFileNameFromUri(context, it) ?: "file_${System.currentTimeMillis()}"
            val tempFile = File(context.cacheDir, fileName)
            try {
                context.contentResolver.openInputStream(it)?.use { input ->
                    tempFile.outputStream().use { output ->
                        input.copyTo(output)
                    }
                }
                viewModel.selectLocalFile(tempFile)
            } catch (_: Exception) {}
        }
    }

    val targetDownloadDir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir

    Scaffold(
        topBar = {
            TopAppBarContent(
                isDiscovering = isDiscovering,
                onHistoryClick = onNavigateToHistory,
                onSettingsClick = onNavigateToSettings
            )
        },
        bottomBar = {
            ControlBar(
                isDiscovering = isDiscovering,
                onStart       = viewModel::startDiscovery,
                onStop        = viewModel::stopDiscovery,
                onRetry       = viewModel::retryDiscovery
            )
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .padding(horizontal = 16.dp)
        ) {

            // ── Error banner ───────────────────────────────────────────────
            AnimatedVisibility(visible = error != null, enter = fadeIn(), exit = fadeOut()) {
                error?.let { errorMsg ->
                    Card(
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.errorContainer
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 12.dp, bottom = 4.dp)
                    ) {
                        Text(
                            text     = "⚠ $errorMsg",
                            modifier = Modifier.padding(12.dp),
                            color    = MaterialTheme.colorScheme.onErrorContainer,
                            style    = MaterialTheme.typography.bodyMedium
                        )
                    }
                }
            }

            // ── Connection status banner ───────────────────────────────────
            ConnectionStatusBanner(state = connectionState)

            // ── Pairing / Auth Card ────────────────────────────────────────
            AnimatedVisibility(
                visible = connectionState is ConnectionState.Connected && authState != SessionAuthState.AUTHENTICATED,
                enter = fadeIn(),
                exit = fadeOut()
            ) {
                Column(modifier = Modifier.padding(top = 8.dp)) {
                    PairingCard(
                        pairingState = pairingState,
                        authState = authState,
                        onSubmitPin = viewModel::submitPin
                    )
                }
            }

            // ── Phase 5 Transfer Card ──────────────────────────────────────
            AnimatedVisibility(
                visible = (connectionState is ConnectionState.Connected && authState == SessionAuthState.AUTHENTICATED) ||
                        pendingOffer != null ||
                        activeProgress != null,
                enter = fadeIn(),
                exit = fadeOut()
            ) {
                val remoteName = (connectionState as? ConnectionState.Connected)?.session?.remoteName ?: "Mac"
                TransferCard(
                    activeProgress = activeProgress,
                    pendingOffer = pendingOffer,
                    selectedFile = selectedFile,
                    connectedRemoteName = remoteName,
                    onSelectFileClick = { filePickerLauncher.launch("*/*") },
                    onSendClick = viewModel::sendSelectedFile,
                    onAcceptOffer = { viewModel.acceptIncomingTransfer(targetDownloadDir) },
                    onRejectOffer = viewModel::rejectIncomingTransfer,
                    onPauseClick = viewModel::pauseTransfer,
                    onResumeClick = viewModel::resumeTransfer,
                    onCancelClick = viewModel::cancelTransfer,
                    onResetClick = viewModel::resetTransfer
                )
            }

            Spacer(Modifier.height(12.dp))

            if (devices.isEmpty()) {
                EmptyState(isDiscovering = isDiscovering)
            } else {
                Text(
                    text     = "${devices.size} Mac${if (devices.size > 1) "s" else ""} found",
                    style    = MaterialTheme.typography.labelMedium,
                    color    = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(bottom = 8.dp)
                )
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.weight(1f, fill = false)
                ) {
                    items(devices, key = { it.name }) { device ->
                        DeviceCard(
                            device          = device,
                            connectionState = connectionState,
                            authState       = authState,
                            onConnect       = { viewModel.connectToDevice(device) },
                            onDisconnect    = { viewModel.disconnect() }
                        )
                    }
                }
            }

            // ── Trusted devices list ───────────────────────────────────────
            if (trustedDevices.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                TrustedDevicesList(
                    trustedDevices = trustedDevices,
                    onRemove = viewModel::removeTrustedDevice
                )
            }
        }
    }
}

// ── Top App Bar ────────────────────────────────────────────────────────────────

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TopAppBarContent(
    isDiscovering: Boolean,
    onHistoryClick: (() -> Unit)? = null,
    onSettingsClick: (() -> Unit)? = null
) {
    TopAppBar(
        title = {
            Column {
                Text(
                    text       = "Nearby Macs",
                    style      = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (isDiscovering) {
                        CircularProgressIndicator(
                            modifier    = Modifier.size(10.dp),
                            strokeWidth = 1.5.dp,
                            color       = MaterialTheme.colorScheme.primary
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text  = "Searching…",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary
                        )
                    } else {
                        Text(
                            text  = "Discovery stopped",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        },
        actions = {
            if (onHistoryClick != null) {
                IconButton(onClick = onHistoryClick) {
                    Icon(Icons.Default.History, contentDescription = "History")
                }
            }
            if (onSettingsClick != null) {
                IconButton(onClick = onSettingsClick) {
                    Icon(Icons.Default.Settings, contentDescription = "Settings")
                }
            }
        },
        colors = TopAppBarDefaults.topAppBarColors(
            containerColor = MaterialTheme.colorScheme.surface
        )
    )
}

// ── Connection Status Banner ──────────────────────────────────────────────────

@Composable
private fun ConnectionStatusBanner(state: ConnectionState) {
    AnimatedVisibility(
        visible = state !is ConnectionState.Disconnected,
        enter   = fadeIn(),
        exit    = fadeOut()
    ) {
        val (color, icon, label) = when (state) {
            is ConnectionState.Connecting ->
                Triple(MaterialTheme.colorScheme.secondaryContainer, "⏳", "Connecting…")
            is ConnectionState.Connected  ->
                Triple(MaterialTheme.colorScheme.primaryContainer, "✓", "Connected to ${state.session.remoteName}")
            is ConnectionState.Failed     ->
                Triple(MaterialTheme.colorScheme.errorContainer, "✗", "Connection failed: ${state.reason}")
            else -> Triple(MaterialTheme.colorScheme.surface, "", "")
        }
        Card(
            colors   = CardDefaults.cardColors(containerColor = color),
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 8.dp, bottom = 4.dp)
        ) {
            Row(modifier = Modifier.padding(12.dp)) {
                Text(text = "$icon $label", style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

// ── Device Card ───────────────────────────────────────────────────────────────

@Composable
private fun DeviceCard(
    device: DiscoveredDevice,
    connectionState: ConnectionState,
    authState: SessionAuthState,
    onConnect: () -> Unit,
    onDisconnect: () -> Unit
) {
    val isConnectedDevice = connectionState is ConnectionState.Connected &&
        connectionState.session.remoteName == device.name
    val isConnectingDevice = connectionState is ConnectionState.Connecting

    Card(
        modifier  = Modifier.fillMaxWidth(),
        shape     = RoundedCornerShape(12.dp),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
        colors    = CardDefaults.cardColors(
            containerColor = if (isConnectedDevice)
                MaterialTheme.colorScheme.primaryContainer
            else
                MaterialTheme.colorScheme.surfaceVariant
        )
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(MaterialTheme.colorScheme.primaryContainer),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector        = Icons.Default.Computer,
                        contentDescription = null,
                        tint               = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier           = Modifier.size(24.dp)
                    )
                }

                Spacer(Modifier.width(14.dp))

                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text       = device.name,
                        style      = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color      = MaterialTheme.colorScheme.onSurface
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text  = device.hostAddress,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Text(
                        text  = "Port ${device.port}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (device.isResolved) {
                        StatusChip(label = "Resolved", primary = false)
                    }
                    if (isConnectedDevice) {
                        if (authState == SessionAuthState.AUTHENTICATED) {
                            StatusChip(label = "Trusted ✓", primary = true)
                        } else {
                            StatusChip(label = "Connected", primary = true)
                        }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))

            when {
                isConnectedDevice -> {
                    OutlinedButton(
                        onClick  = onDisconnect,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Disconnect")
                    }
                }
                device.isResolved && !isConnectingDevice -> {
                    Button(
                        onClick  = onConnect,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Connect")
                    }
                }
                isConnectingDevice -> {
                    OutlinedButton(
                        onClick  = {},
                        enabled  = false,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        CircularProgressIndicator(
                            modifier    = Modifier.size(14.dp),
                            strokeWidth = 2.dp
                        )
                        Spacer(Modifier.width(8.dp))
                        Text("Connecting…")
                    }
                }
                else -> {
                    Button(
                        onClick  = {},
                        enabled  = false,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Resolving…")
                    }
                }
            }
        }
    }
}

@Composable
private fun StatusChip(label: String, primary: Boolean) {
    Surface(
        shape = RoundedCornerShape(50),
        color = if (primary) MaterialTheme.colorScheme.primary
                else         MaterialTheme.colorScheme.primaryContainer
    ) {
        Text(
            text     = label,
            style    = MaterialTheme.typography.labelSmall,
            color    = if (primary) MaterialTheme.colorScheme.onPrimary
                       else         MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
        )
    }
}

// ── Empty State ───────────────────────────────────────────────────────────────

@Composable
private fun EmptyState(isDiscovering: Boolean) {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(
                imageVector        = Icons.Outlined.WifiFind,
                contentDescription = null,
                modifier           = Modifier.size(64.dp),
                tint               = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f)
            )
            Spacer(Modifier.height(16.dp))
            Text(
                text  = "No Macs found",
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            if (isDiscovering) {
                Spacer(Modifier.height(6.dp))
                Text(
                    text  = "Make sure the Mac is on the same Wi-Fi\nand has the macOS app running.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f)
                )
            }
        }
    }
}

// ── Control Bar ───────────────────────────────────────────────────────────────

@Composable
private fun ControlBar(
    isDiscovering: Boolean,
    onStart: () -> Unit,
    onStop: () -> Unit,
    onRetry: () -> Unit
) {
    Surface(tonalElevation = 2.dp) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Button(
                onClick  = onStart,
                enabled  = !isDiscovering,
                modifier = Modifier.weight(1f)
            ) {
                Text("Start")
            }
            OutlinedButton(
                onClick  = onStop,
                enabled  = isDiscovering,
                modifier = Modifier.weight(1f)
            ) {
                Icon(Icons.Default.Stop, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(4.dp))
                Text("Stop")
            }
            OutlinedButton(
                onClick  = onRetry,
                modifier = Modifier.weight(1f)
            ) {
                Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(4.dp))
                Text("Retry")
            }
        }
    }
}

private fun getFileNameFromUri(context: Context, uri: Uri): String? {
    var name: String? = null
    if (uri.scheme == "content") {
        try {
            context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (index >= 0) {
                        name = cursor.getString(index)
                    }
                }
            }
        } catch (_: Exception) {}
    }
    return name ?: uri.lastPathSegment
}

