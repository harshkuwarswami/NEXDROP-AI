import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../theme/app_theme.dart';

class ExportScreen extends StatelessWidget {
  const ExportScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Export & Builds', style: TextStyle(fontWeight: FontWeight.w700)),
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
          children: [
            // Header Description
            Text(
              'Package & Export NexDrop',
              style: TextStyle(
                fontSize: 20,
                fontWeight: FontWeight.w800,
                color: isDark ? AppColors.darkTextPrimary : AppColors.lightTextPrimary,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              'Build and access standalone packages for Android, desktop, and other platforms.',
              style: TextStyle(
                fontSize: 13,
                color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
              ),
            ),
            const SizedBox(height: 20),

            // Android APK Section
            _buildSectionHeader('Android Packages', Icons.android_rounded, isDark),
            const SizedBox(height: 12),

            // Release APK Card
            _buildApkCard(
              context: context,
              isDark: isDark,
              type: 'Release APK',
              fileName: 'NexDrop-1.0.0+1-release.apk',
              size: '101.4 MB',
              path: 'exports/android/NexDrop-1.0.0+1-release.apk',
              status: 'Built & Verified',
              isRelease: true,
              command: './tool/build_apk.sh --release',
            ),
            const SizedBox(height: 12),

            // Debug APK Card
            _buildApkCard(
              context: context,
              isDark: isDark,
              type: 'Debug APK',
              fileName: 'NexDrop-1.0.0+1-debug.apk',
              size: '205.8 MB',
              path: 'exports/android/NexDrop-1.0.0+1-debug.apk',
              status: 'Built & Verified',
              isRelease: false,
              command: './tool/build_apk.sh --debug',
            ),
            const SizedBox(height: 24),

            // Other Target Platforms
            _buildSectionHeader('Other Platform Builds', Icons.devices_rounded, isDark),
            const SizedBox(height: 12),

            _buildPlatformInstructionCard(
              isDark: isDark,
              platform: 'iOS / iPadOS',
              icon: Icons.apple_rounded,
              instruction: 'Requires Xcode on macOS. Run:\nflutter build ipa --export-method development',
            ),
            const SizedBox(height: 10),

            _buildPlatformInstructionCard(
              isDark: isDark,
              platform: 'macOS Desktop',
              icon: Icons.desktop_mac_rounded,
              instruction: 'Requires complete Xcode tools. Run:\nflutter build macos --release',
            ),
            const SizedBox(height: 10),

            _buildPlatformInstructionCard(
              isDark: isDark,
              platform: 'Windows Desktop',
              icon: Icons.window_rounded,
              instruction: 'Requires Visual Studio 2022 on Windows. Run:\nflutter build windows --release',
            ),
            const SizedBox(height: 30),
          ],
        ),
      ),
    );
  }

  Widget _buildSectionHeader(String title, IconData icon, bool isDark) {
    return Row(
      children: [
        Icon(icon, color: AppColors.primary, size: 20),
        const SizedBox(width: 8),
        Text(
          title,
          style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
        ),
      ],
    );
  }

  Widget _buildApkCard({
    required BuildContext context,
    required bool isDark,
    required String type,
    required String fileName,
    required String size,
    required String path,
    required String status,
    required bool isRelease,
    required String command,
  }) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : AppColors.lightSurface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: isRelease ? AppColors.primary.withValues(alpha: 0.4) : (isDark ? AppColors.darkBorder : AppColors.lightBorder),
          width: isRelease ? 1.5 : 1,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                decoration: BoxDecoration(
                  color: isRelease ? AppColors.primary.withValues(alpha: 0.15) : AppColors.darkBorder,
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  type,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: isRelease ? AppColors.primary : (isDark ? Colors.white70 : Colors.black87),
                  ),
                ),
              ),
              const Spacer(),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: AppColors.success.withValues(alpha: 0.15),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.check_circle_rounded, color: AppColors.success, size: 14),
                    const SizedBox(width: 4),
                    Text(
                      status,
                      style: const TextStyle(color: AppColors.success, fontSize: 11, fontWeight: FontWeight.w600),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Text(
            fileName,
            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
          ),
          const SizedBox(height: 4),
          Text(
            'Size: $size • Location: $path',
            style: TextStyle(
              fontSize: 12,
              color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
            ),
          ),
          const SizedBox(height: 12),
          // Command badge
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF0F0F17) : const Color(0xFFF1F1F5),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Row(
              children: [
                const Icon(Icons.terminal_rounded, size: 14, color: AppColors.primary),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    command,
                    style: const TextStyle(fontFamily: 'monospace', fontSize: 11),
                  ),
                ),
                InkWell(
                  onTap: () {
                    Clipboard.setData(ClipboardData(text: command));
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(content: Text('Copied "$command" to clipboard!')),
                    );
                  },
                  child: const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 4),
                    child: Icon(Icons.copy_rounded, size: 14),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: () {
                    Clipboard.setData(ClipboardData(text: path));
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(content: Text('Copied path to clipboard: $path')),
                    );
                  },
                  icon: const Icon(Icons.copy_rounded, size: 16),
                  label: const Text('Copy Path'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: ElevatedButton.icon(
                  onPressed: () {
                    showDialog(
                      context: context,
                      builder: (ctx) => AlertDialog(
                        title: Text(fileName),
                        content: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Text('The APK file is generated and stored locally in your project at:'),
                            const SizedBox(height: 8),
                            SelectableText(
                              path,
                              style: const TextStyle(fontWeight: FontWeight.bold),
                            ),
                            const SizedBox(height: 12),
                            const Text('To install on a connected device via USB / adb:'),
                            const SizedBox(height: 6),
                            SelectableText(
                              'adb install -r $path',
                              style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
                            ),
                          ],
                        ),
                        actions: [
                          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Close')),
                        ],
                      ),
                    );
                  },
                  icon: const Icon(Icons.folder_open_rounded, size: 16),
                  label: const Text('Details'),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildPlatformInstructionCard({
    required bool isDark,
    required String platform,
    required IconData icon,
    required String instruction,
  }) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: isDark ? AppColors.darkSurface : AppColors.lightSurface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 22, color: isDark ? Colors.white70 : Colors.black87),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(platform, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                const SizedBox(height: 4),
                Text(
                  instruction,
                  style: TextStyle(
                    fontSize: 11,
                    fontFamily: 'monospace',
                    color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
