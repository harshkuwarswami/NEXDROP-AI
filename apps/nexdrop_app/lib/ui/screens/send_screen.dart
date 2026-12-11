import 'dart:io';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import '../../core/platform/platform_info.dart';
import '../../discovery/models/device_model.dart';
import '../theme/app_theme.dart';

class PickedTransferFile {
  final String name;
  final int size;
  final String? path;
  final File? file;

  PickedTransferFile({
    required this.name,
    required this.size,
    this.path,
    this.file,
  });
}

class SendScreen extends StatefulWidget {
  final List<DiscoveredDevice> availableDevices;
  final DiscoveredDevice? preselectedDevice;
  final Function(List<File> files, DiscoveredDevice targetDevice) onSendConfirmed;

  const SendScreen({
    super.key,
    required this.availableDevices,
    this.preselectedDevice,
    required this.onSendConfirmed,
  });

  @override
  State<SendScreen> createState() => _SendScreenState();
}

class _SendScreenState extends State<SendScreen> {
  final List<PickedTransferFile> _selectedFiles = [];
  DiscoveredDevice? _targetDevice;

  @override
  void initState() {
    super.initState();
    _targetDevice = widget.preselectedDevice ??
        (widget.availableDevices.isNotEmpty ? widget.availableDevices.first : null);
  }

  Future<void> _pickFiles() async {
    final result = await FilePicker.platform.pickFiles(
      allowMultiple: true,
      withData: PlatformInfo.isWeb,
    );
    if (result != null && result.files.isNotEmpty) {
      setState(() {
        for (final pf in result.files) {
          final alreadySelected = _selectedFiles.any((f) => f.name == pf.name && f.size == pf.size);
          if (!alreadySelected) {
            File? nativeF;
            if (!PlatformInfo.isWeb && pf.path != null) {
              nativeF = File(pf.path!);
            }
            _selectedFiles.add(PickedTransferFile(
              name: pf.name,
              size: pf.size,
              path: pf.path,
              file: nativeF,
            ));
          }
        }
      });
    }
  }

  int get _totalBytes => _selectedFiles.fold(0, (sum, f) => sum + f.size);

  String _formatBytes(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    if (bytes < 1024 * 1024 * 1024) return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Send Files', style: TextStyle(fontWeight: FontWeight.w700)),
      ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: ListView(
                padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
                children: [
                  if (PlatformInfo.isWeb)
                    Container(
                      margin: const EdgeInsets.only(bottom: 16),
                      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                      decoration: BoxDecoration(
                        color: AppColors.primary.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.primary.withValues(alpha: 0.3)),
                      ),
                      child: const Row(
                        children: [
                          Icon(Icons.info_outline, color: AppColors.primary, size: 20),
                          SizedBox(width: 12),
                          Expanded(
                            child: Text(
                              'Web Preview Mode — Direct P2P filesystem transfers require the NexDrop native app (Android, iOS, macOS, Windows).',
                              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500),
                            ),
                          ),
                        ],
                      ),
                    ),

                  // Pick files dropzone / card
                  InkWell(
                    onTap: _pickFiles,
                    borderRadius: BorderRadius.circular(16),
                    child: Container(
                      padding: const EdgeInsets.symmetric(vertical: 32, horizontal: 20),
                      decoration: BoxDecoration(
                        color: isDark ? AppColors.darkSurface : AppColors.lightSurface,
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: AppColors.primary.withValues(alpha: 0.4),
                          width: 1.5,
                          style: BorderStyle.solid,
                        ),
                      ),
                      child: Column(
                        children: [
                          Container(
                            padding: const EdgeInsets.all(14),
                            decoration: BoxDecoration(
                              color: AppColors.primary.withValues(alpha: 0.12),
                              shape: BoxShape.circle,
                            ),
                            child: const Icon(Icons.add_to_photos_rounded, color: AppColors.primary, size: 30),
                          ),
                          const SizedBox(height: 12),
                          const Text(
                            'Select Files to Transfer',
                            style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            'Photos, videos, documents, or archives (unlimited direct P2P)',
                            style: TextStyle(
                              color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
                              fontSize: 12,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),

                  const SizedBox(height: 24),

                  // Selected files section
                  if (_selectedFiles.isNotEmpty) ...[
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          'Selected Files (${_selectedFiles.length})',
                          style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                        ),
                        Text(
                          _formatBytes(_totalBytes),
                          style: const TextStyle(
                            color: AppColors.primary,
                            fontWeight: FontWeight.w700,
                            fontSize: 14,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    ..._selectedFiles.map((file) {
                      final name = file.name;
                      final size = file.size;
                      return Container(
                        margin: const EdgeInsets.only(bottom: 8),
                        decoration: BoxDecoration(
                          color: isDark ? AppColors.darkSurface : AppColors.lightSurface,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(
                            color: isDark ? AppColors.darkBorder : AppColors.lightBorder,
                          ),
                        ),
                        child: ListTile(
                          dense: true,
                          leading: const Icon(Icons.insert_drive_file_rounded, color: AppColors.primary),
                          title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
                          subtitle: Text(_formatBytes(size)),
                          trailing: IconButton(
                            icon: const Icon(Icons.close_rounded, size: 18),
                            onPressed: () {
                              setState(() {
                                _selectedFiles.remove(file);
                              });
                            },
                          ),
                        ),
                      );
                    }),
                    const SizedBox(height: 20),
                  ],

                  // Target device selector
                  const Text(
                    'Select Receiver Device',
                    style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                  ),
                  const SizedBox(height: 10),
                  if (widget.availableDevices.isEmpty)
                    Container(
                      padding: const EdgeInsets.all(16),
                      decoration: BoxDecoration(
                        color: isDark ? AppColors.darkSurface : AppColors.lightSurface,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: isDark ? AppColors.darkBorder : AppColors.lightBorder),
                      ),
                      child: const Text('No nearby devices detected yet. Ensure the receiver is online.'),
                    )
                  else
                    ...widget.availableDevices.map((dev) {
                      final isSelected = _targetDevice?.deviceId == dev.deviceId;
                      return InkWell(
                        onTap: () {
                          setState(() {
                            _targetDevice = dev;
                          });
                        },
                        borderRadius: BorderRadius.circular(12),
                        child: Container(
                          margin: const EdgeInsets.only(bottom: 8),
                          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                          decoration: BoxDecoration(
                            color: isSelected
                                ? AppColors.primary.withValues(alpha: 0.1)
                                : (isDark ? AppColors.darkSurface : AppColors.lightSurface),
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(
                              color: isSelected
                                  ? AppColors.primary
                                  : (isDark ? AppColors.darkBorder : AppColors.lightBorder),
                              width: isSelected ? 1.5 : 1,
                            ),
                          ),
                          child: Row(
                            children: [
                              Icon(
                                isSelected ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded,
                                color: isSelected ? AppColors.primary : Colors.grey,
                                size: 20,
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(dev.name, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                                    Text(
                                      '${dev.platform} • NexDrop ${dev.appVersion}',
                                      style: TextStyle(
                                        fontSize: 11,
                                        color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      );
                    }),
                ],
              ),
            ),

            // Send Confirmation Button
            Padding(
              padding: const EdgeInsets.all(20),
              child: SizedBox(
                width: double.infinity,
                height: 52,
                child: ElevatedButton.icon(
                  onPressed: (_selectedFiles.isNotEmpty && _targetDevice != null)
                      ? () {
                          if (PlatformInfo.isWeb) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text('Web Preview: Direct P2P file transfers require the NexDrop native app (Android, iOS, macOS, Windows).'),
                                duration: Duration(seconds: 4),
                              ),
                            );
                            return;
                          }
                          final nativeFiles = _selectedFiles.map((f) => f.file).whereType<File>().toList();
                          if (nativeFiles.isNotEmpty) {
                            widget.onSendConfirmed(nativeFiles, _targetDevice!);
                          }
                        }
                      : null,
                  icon: const Icon(Icons.send_rounded, size: 20),
                  label: Text(
                    _targetDevice != null
                        ? 'Send ${_selectedFiles.length} file(s) to ${_targetDevice!.name}'
                        : 'Select Receiver Device',
                    style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
