import 'package:flutter/material.dart';
import '../../transfer/models/transfer_models.dart';
import '../theme/app_theme.dart';

class TransferScreen extends StatelessWidget {
  final TransferProgressState? progress;
  final VoidCallback onCancel;
  final VoidCallback? onPause;
  final VoidCallback? onResume;

  const TransferScreen({
    super.key,
    required this.progress,
    required this.onCancel,
    this.onPause,
    this.onResume,
  });

  String _formatBytes(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    if (bytes < 1024 * 1024 * 1024) return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    if (progress == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Transfer')),
        body: const Center(child: Text('No active transfer in progress.')),
      );
    }

    final p = progress!;
    final isCompleted = p.status == TransferStatus.completed;
    final isVerifying = p.status == TransferStatus.verifying || p.status == TransferStatus.saving;
    final isFailed = p.status == TransferStatus.failed;

    return Scaffold(
      appBar: AppBar(
        title: Text(
          p.direction == TransferDirection.outgoing ? 'Sending File' : 'Receiving File',
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 20),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              // Icon & State Badge
              Container(
                width: 80,
                height: 80,
                decoration: BoxDecoration(
                  color: isCompleted
                      ? AppColors.success.withValues(alpha: 0.15)
                      : (isFailed
                          ? AppColors.error.withValues(alpha: 0.15)
                          : AppColors.primary.withValues(alpha: 0.15)),
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  isCompleted
                      ? Icons.check_circle_rounded
                      : (isFailed
                          ? Icons.error_rounded
                          : (p.direction == TransferDirection.outgoing
                              ? Icons.arrow_upward_rounded
                              : Icons.arrow_downward_rounded)),
                  size: 40,
                  color: isCompleted
                      ? AppColors.success
                      : (isFailed ? AppColors.error : AppColors.primary),
                ),
              ),

              const SizedBox(height: 24),

              // File Name
              Text(
                p.fileName,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700),
              ),

              const SizedBox(height: 8),

              // Peer info
              if (p.remoteDeviceName != null)
                Text(
                  '${p.direction == TransferDirection.outgoing ? 'To' : 'From'}: ${p.remoteDeviceName} (${p.remotePlatform ?? 'Unknown'})',
                  style: TextStyle(
                    color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
                    fontSize: 13,
                  ),
                ),

              const SizedBox(height: 32),

              // Progress Linear Bar
              ClipRRect(
                borderRadius: BorderRadius.circular(8),
                child: LinearProgressIndicator(
                  value: isCompleted ? 1.0 : p.percent,
                  minHeight: 12,
                  backgroundColor: isDark ? AppColors.darkElevated : AppColors.lightBorder,
                  valueColor: AlwaysStoppedAnimation<Color>(
                    isCompleted
                        ? AppColors.success
                        : (isFailed ? AppColors.error : AppColors.primary),
                  ),
                ),
              ),

              const SizedBox(height: 16),

              // Stats Row (Percent & Bytes)
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    '${(p.percent * 100).toStringAsFixed(0)}%',
                    style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                  ),
                  Text(
                    '${_formatBytes(p.bytesTransferred)} / ${_formatBytes(p.totalBytes)}',
                    style: TextStyle(
                      color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
              ),

              const SizedBox(height: 20),

              // Speed & Time Remaining Card
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
                decoration: BoxDecoration(
                  color: isDark ? AppColors.darkSurface : AppColors.lightSurface,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceAround,
                  children: [
                    Column(
                      children: [
                        Text(
                          'Speed',
                          style: TextStyle(
                            fontSize: 12,
                            color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          isCompleted ? '--' : p.formattedSpeed,
                          style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                        ),
                      ],
                    ),
                    Container(width: 1, height: 28, color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
                    Column(
                      children: [
                        Text(
                          'Remaining',
                          style: TextStyle(
                            fontSize: 12,
                            color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          isCompleted ? 'Done' : p.estimatedRemaining,
                          style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                        ),
                      ],
                    ),
                  ],
                ),
              ),

              if (isVerifying) ...[
                const SizedBox(height: 20),
                const Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                    SizedBox(width: 10),
                    Text('Verifying SHA-256 integrity & saving file...', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                  ],
                ),
              ],

              const Spacer(),

              // Actions (Cancel / Done)
              if (isCompleted || isFailed)
                SizedBox(
                  width: double.infinity,
                  height: 48,
                  child: ElevatedButton(
                    onPressed: () => Navigator.of(context).pop(),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: isCompleted ? AppColors.success : AppColors.primary,
                    ),
                    child: Text(isCompleted ? '✓ Done' : 'Close'),
                  ),
                )
              else
                SizedBox(
                  width: double.infinity,
                  height: 48,
                  child: OutlinedButton(
                    onPressed: onCancel,
                    style: OutlinedButton.styleFrom(foregroundColor: AppColors.error),
                    child: const Text('Cancel Transfer'),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
