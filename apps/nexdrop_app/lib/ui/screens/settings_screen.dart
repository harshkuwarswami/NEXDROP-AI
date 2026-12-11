import 'package:flutter/material.dart';
import '../../core/config/app_config.dart';
import '../theme/app_theme.dart';

class SettingsScreen extends StatelessWidget {
  final bool isDarkMode;
  final ValueChanged<bool> onThemeChanged;
  final String deviceName;
  final ValueChanged<String> onDeviceNameChanged;
  final String signalingUrl;
  final ValueChanged<String> onSignalingUrlChanged;
  final bool autoAcceptTrusted;
  final ValueChanged<bool> onAutoAcceptChanged;
  final String downloadPath;

  const SettingsScreen({
    super.key,
    required this.isDarkMode,
    required this.onThemeChanged,
    required this.deviceName,
    required this.onDeviceNameChanged,
    required this.signalingUrl,
    required this.onSignalingUrlChanged,
    required this.autoAcceptTrusted,
    required this.onAutoAcceptChanged,
    required this.downloadPath,
  });

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Settings', style: TextStyle(fontWeight: FontWeight.w700)),
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
          children: [
            // Appearance
            const Text('Appearance', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
            const SizedBox(height: 10),
            Card(
              child: SwitchListTile(
                title: const Text('Dark Mode', style: TextStyle(fontWeight: FontWeight.w600)),
                subtitle: const Text('Use sleek dark theme'),
                secondary: const Icon(Icons.dark_mode_rounded, color: AppColors.primary),
                value: isDarkMode,
                onChanged: onThemeChanged,
              ),
            ),

            const SizedBox(height: 24),

            // Device & Network
            const Text('Device & Network', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
            const SizedBox(height: 10),
            Card(
              child: Column(
                children: [
                  ListTile(
                    leading: const Icon(Icons.badge_rounded, color: AppColors.primary),
                    title: const Text('Device Name', style: TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Text(deviceName),
                    trailing: const Icon(Icons.edit_rounded, size: 18),
                    onTap: () => _editDeviceName(context),
                  ),
                  Divider(height: 1, color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
                  ListTile(
                    leading: const Icon(Icons.cloud_queue_rounded, color: AppColors.primary),
                    title: const Text('Signaling Server', style: TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Text(signalingUrl),
                    trailing: const Icon(Icons.edit_rounded, size: 18),
                    onTap: () => _editSignalingUrl(context),
                  ),
                  Divider(height: 1, color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
                  ListTile(
                    leading: const Icon(Icons.devices_rounded, color: AppColors.primary),
                    title: const Text('Platform', style: TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Text('${AppConfig.getPlatformName()} • App v${AppConfig.appVersion}'),
                  ),
                ],
              ),
            ),

            const SizedBox(height: 24),

            // Security & Storage
            const Text('Security & Storage', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
            const SizedBox(height: 10),
            Card(
              child: Column(
                children: [
                  SwitchListTile(
                    title: const Text('Auto-Accept Trusted', style: TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: const Text('Automatically accept incoming transfers from paired devices'),
                    secondary: const Icon(Icons.verified_user_rounded, color: AppColors.success),
                    value: autoAcceptTrusted,
                    onChanged: onAutoAcceptChanged,
                  ),
                  Divider(height: 1, color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
                  ListTile(
                    leading: const Icon(Icons.folder_rounded, color: AppColors.primary),
                    title: const Text('Download Location', style: TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Text(downloadPath, maxLines: 1, overflow: TextOverflow.ellipsis),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  void _editDeviceName(BuildContext context) {
    final ctrl = TextEditingController(text: deviceName);
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Edit Device Name'),
        content: TextField(
          controller: ctrl,
          decoration: const InputDecoration(labelText: 'Device Name'),
          autofocus: true,
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          ElevatedButton(
            onPressed: () {
              final newName = ctrl.text.trim();
              if (newName.isNotEmpty) {
                onDeviceNameChanged(newName);
              }
              Navigator.pop(ctx);
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
  }

  void _editSignalingUrl(BuildContext context) {
    final ctrl = TextEditingController(text: signalingUrl);
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Signaling Server URL'),
        content: TextField(
          controller: ctrl,
          decoration: const InputDecoration(labelText: 'Server URL (e.g. http://192.168.1.50:4000)'),
          autofocus: true,
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          ElevatedButton(
            onPressed: () {
              final newUrl = ctrl.text.trim();
              if (newUrl.isNotEmpty) {
                onSignalingUrlChanged(newUrl);
              }
              Navigator.pop(ctx);
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
  }
}
