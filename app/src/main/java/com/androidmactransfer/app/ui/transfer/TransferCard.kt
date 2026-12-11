package com.androidmactransfer.app.ui.transfer

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.UploadFile
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.androidmactransfer.app.core.transfer.TransferProgress
import com.androidmactransfer.app.core.transfer.TransferStatus
import com.androidmactransfer.app.data.tcp.ControlMessage
import java.io.File

@Composable
fun TransferCard(
    activeProgress: TransferProgress?,
    pendingOffer: ControlMessage.TransferRequest?,
    selectedFile: File?,
    connectedRemoteName: String,
    onSelectFileClick: () -> Unit,
    onSendClick: () -> Unit,
    onAcceptOffer: () -> Unit,
    onRejectOffer: () -> Unit,
    onPauseClick: () -> Unit,
    onResumeClick: () -> Unit,
    onCancelClick: () -> Unit,
    onResetClick: () -> Unit
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceVariant
        ),
        elevation = CardDefaults.cardElevation(defaultElevation = 3.dp)
    ) {
        Column(modifier = Modifier.padding(16.dp)) {

            // ── 1. Pending Incoming Offer ──────────────────────────────────────
            if (pendingOffer != null) {
                IncomingOfferContent(
                    offer = pendingOffer,
                    senderName = connectedRemoteName,
                    onAccept = onAcceptOffer,
                    onReject = onRejectOffer
                )
            }
            // ── 2. Active Transfer in Progress ─────────────────────────────────
            else if (activeProgress != null && activeProgress.status != TransferStatus.IDLE) {
                ActiveTransferContent(
                    progress = activeProgress,
                    remoteName = connectedRemoteName,
                    onPause = onPauseClick,
                    onResume = onResumeClick,
                    onCancel = onCancelClick,
                    onReset = onResetClick
                )
            }
            // ── 3. Selected Local File Ready to Send ───────────────────────────
            else if (selectedFile != null) {
                SelectedFileContent(
                    file = selectedFile,
                    remoteName = connectedRemoteName,
                    onChangeFile = onSelectFileClick,
                    onSend = onSendClick
                )
            }
            // ── 4. File Picker Trigger ─────────────────────────────────────────
            else {
                FilePickerPromptContent(
                    remoteName = connectedRemoteName,
                    onPickFile = onSelectFileClick
                )
            }
        }
    }
}

@Composable
private fun IncomingOfferContent(
    offer: ControlMessage.TransferRequest,
    senderName: String,
    onAccept: () -> Unit,
    onReject: () -> Unit
) {
    Column {
        Text(
            text = "Incoming Transfer Request",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.primary
        )
        Spacer(Modifier.height(4.dp))
        Text(
            text = "$senderName wants to send you a file:",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(Modifier.height(10.dp))

        Surface(
            shape = RoundedCornerShape(10.dp),
            color = MaterialTheme.colorScheme.surface,
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier.padding(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = Icons.Default.Description,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(32.dp)
                )
                Spacer(Modifier.width(12.dp))
                Column {
                    Text(
                        text = offer.fileName,
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = formatBytes(offer.fileSize),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }

        Spacer(Modifier.height(14.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedButton(
                onClick = onReject,
                modifier = Modifier.weight(1f)
            ) {
                Text("Reject")
            }
            Button(
                onClick = onAccept,
                modifier = Modifier.weight(1f)
            ) {
                Text("Accept")
            }
        }
    }
}

@Composable
private fun ActiveTransferContent(
    progress: TransferProgress,
    remoteName: String,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onCancel: () -> Unit,
    onReset: () -> Unit
) {
    Column {
        // Status header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = when (progress.status) {
                    TransferStatus.PREPARING -> "Preparing file…"
                    TransferStatus.OFFERING -> "Waiting for $remoteName to accept…"
                    TransferStatus.TRANSFERRING -> "Transferring with $remoteName"
                    TransferStatus.PAUSED -> "Transfer Paused"
                    TransferStatus.VERIFYING -> "Verifying SHA-256 Checksum…"
                    TransferStatus.COMPLETED -> "✓ Transfer Complete"
                    TransferStatus.CANCELLED -> "Transfer Cancelled"
                    TransferStatus.FAILED -> "Transfer Failed"
                    else -> "File Transfer"
                },
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                color = when (progress.status) {
                    TransferStatus.COMPLETED -> MaterialTheme.colorScheme.primary
                    TransferStatus.FAILED -> MaterialTheme.colorScheme.error
                    else -> MaterialTheme.colorScheme.onSurface
                }
            )

            if (progress.status == TransferStatus.TRANSFERRING || progress.status == TransferStatus.PAUSED) {
                Text(
                    text = "${progress.progressPercent}%",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.primary
                )
            }
        }

        Spacer(Modifier.height(6.dp))

        Text(
            text = progress.fileName,
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1
        )

        Spacer(Modifier.height(10.dp))

        // Progress bar
        if (progress.status == TransferStatus.PREPARING || progress.status == TransferStatus.VERIFYING) {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
        } else if (progress.status == TransferStatus.TRANSFERRING || progress.status == TransferStatus.PAUSED) {
            LinearProgressIndicator(
                progress = { progress.progressFraction },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(8.dp)
                    .clip(RoundedCornerShape(4.dp))
            )
        }

        Spacer(Modifier.height(8.dp))

        // Stats row: transferred / total, speed, ETA
        if (progress.status == TransferStatus.TRANSFERRING || progress.status == TransferStatus.PAUSED) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "${formatBytes(progress.bytesTransferred)} / ${formatBytes(progress.totalBytes)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                if (progress.bytesPerSecond > 0 && progress.status == TransferStatus.TRANSFERRING) {
                    Text(
                        text = "${formatSpeed(progress.bytesPerSecond)} · ${progress.etaSeconds}s left",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary
                    )
                }
            }
        }

        // Error message if any
        if (progress.status == TransferStatus.FAILED && progress.errorMessage != null) {
            Spacer(Modifier.height(6.dp))
            Text(
                text = "Error: ${progress.errorMessage}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error
            )
        }

        Spacer(Modifier.height(14.dp))

        // Action controls
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            when (progress.status) {
                TransferStatus.TRANSFERRING -> {
                    OutlinedButton(
                        onClick = onPause,
                        modifier = Modifier.weight(1f)
                    ) {
                        Icon(Icons.Default.Pause, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Pause")
                    }
                    OutlinedButton(
                        onClick = onCancel,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)
                    ) {
                        Text("Cancel")
                    }
                }
                TransferStatus.PAUSED -> {
                    Button(
                        onClick = onResume,
                        modifier = Modifier.weight(1f)
                    ) {
                        Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Resume")
                    }
                    OutlinedButton(
                        onClick = onCancel,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)
                    ) {
                        Text("Cancel")
                    }
                }
                TransferStatus.COMPLETED -> {
                    Button(
                        onClick = onReset,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Send Another File")
                    }
                }
                TransferStatus.FAILED, TransferStatus.CANCELLED -> {
                    Button(
                        onClick = onReset,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Dismiss")
                    }
                }
                else -> {
                    OutlinedButton(
                        onClick = onCancel,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Cancel")
                    }
                }
            }
        }
    }
}

@Composable
private fun SelectedFileContent(
    file: File,
    remoteName: String,
    onChangeFile: () -> Unit,
    onSend: () -> Unit
) {
    Column {
        Text(
            text = "Selected File",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.primary
        )
        Spacer(Modifier.height(10.dp))

        Surface(
            shape = RoundedCornerShape(10.dp),
            color = MaterialTheme.colorScheme.surface,
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier.padding(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = Icons.Default.Description,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(36.dp)
                )
                Spacer(Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = file.name,
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1
                    )
                    Text(
                        text = formatBytes(file.length()),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                TextButton(onClick = onChangeFile) {
                    Text("Change")
                }
            }
        }

        Spacer(Modifier.height(14.dp))

        Button(
            onClick = onSend,
            modifier = Modifier.fillMaxWidth()
        ) {
            Icon(Icons.Default.Send, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text("Send to $remoteName")
        }
    }
}

@Composable
private fun FilePickerPromptContent(
    remoteName: String,
    onPickFile: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Icon(
            imageVector = Icons.Default.UploadFile,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(40.dp)
        )
        Spacer(Modifier.height(8.dp))
        Text(
            text = "Send File to $remoteName",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold
        )
        Spacer(Modifier.height(4.dp))
        Text(
            text = "Direct peer-to-peer Wi-Fi transfer",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(Modifier.height(14.dp))
        Button(
            onClick = onPickFile,
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Choose File to Send")
        }
    }
}

private fun formatBytes(bytes: Long): String {
    if (bytes < 1024) return "$bytes B"
    val exp = (Math.log(bytes.toDouble()) / Math.log(1024.0)).toInt()
    val pre = "KMGTPE"[exp - 1]
    return "%.1f %sB".format(bytes / Math.pow(1024.0, exp.toDouble()), pre)
}

private fun formatSpeed(bytesPerSec: Long): String {
    val mbps = bytesPerSec.toDouble() / (1024.0 * 1024.0)
    return "%.1f MB/s".format(mbps)
}
