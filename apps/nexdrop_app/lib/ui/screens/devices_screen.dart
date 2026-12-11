import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:qr_flutter/qr_flutter.dart';
import '../../discovery/models/device_model.dart';
import '../../pairing/qr/qr_payload.dart';
import '../theme/app_theme.dart';

class DevicesScreen extends StatefulWidget {
  final List<DiscoveredDevice> devices;
  final QrPairPayload? myPairPayload;
  final String? myPairPin;
  final Function(String code) onJoinWithPin;
  final Function(QrPairPayload payload) onScannedQr;
  final VoidCallback onRefresh;

  const DevicesScreen({
    super.key,
    required this.devices,
    this.myPairPayload,
    this.myPairPin,
    required this.onJoinWithPin,
    required this.onScannedQr,
    required this.onRefresh,
  });

  @override
  State<DevicesScreen> createState() => _DevicesScreenState();
}

class _DevicesScreenState extends State<DevicesScreen> with SingleTickerProviderStateMixin {
  late TabController _tabController;
  final TextEditingController _pinController = TextEditingController();

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 3, vsync: this);
  }

  @override
  void dispose() {
    _tabController.dispose();
    _pinController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Devices & Pairing', style: TextStyle(fontWeight: FontWeight.w700)),
        bottom: TabBar(
          controller: _tabController,
          indicatorColor: AppColors.primary,
          labelColor: AppColors.primary,
          unselectedLabelColor: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
          tabs: const [
            Tab(text: 'Nearby', icon: Icon(Icons.devices_rounded, size: 20)),
            Tab(text: 'My QR Code', icon: Icon(Icons.qr_code_rounded, size: 20)),
            Tab(text: 'Enter PIN / Scan', icon: Icon(Icons.pin_rounded, size: 20)),
          ],
        ),
      ),
      body: TabBarView(
        controller: _tabController,
        children: [
          // 1. Nearby Devices List
          _buildNearbyList(isDark),

          // 2. My QR Code & 6-Digit PIN
          _buildMyQrCode(isDark),

          // 3. Scan QR or Enter PIN
          _buildScanOrPin(isDark),
        ],
      ),
    );
  }

  Widget _buildNearbyList(bool isDark) {
    if (widget.devices.isEmpty) {
      return Center(
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const Icon(Icons.radar_rounded, size: 48, color: AppColors.primary),
            const SizedBox(height: 16),
            const Text('No devices found yet', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
            const SizedBox(height: 8),
            Text(
              'Devices on the same network will show up here automatically.',
              style: TextStyle(color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary),
            ),
            const SizedBox(height: 20),
            ElevatedButton.icon(
              onPressed: widget.onRefresh,
              icon: const Icon(Icons.refresh_rounded, size: 18),
              label: const Text('Refresh'),
            ),
          ],
        ),
      );
    }

    return ListView.builder(
      padding: const EdgeInsets.all(20),
      itemCount: widget.devices.length,
      itemBuilder: (context, index) {
        final dev = widget.devices[index];
        return Card(
          margin: const EdgeInsets.only(bottom: 10),
          child: ListTile(
            leading: const Icon(Icons.devices_rounded, color: AppColors.primary),
            title: Text(dev.name, style: const TextStyle(fontWeight: FontWeight.w600)),
            subtitle: Text('${dev.platform} • NexDrop ${dev.appVersion}'),
            trailing: Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(
                color: AppColors.success.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(6),
              ),
              child: const Text('Online', style: TextStyle(color: AppColors.success, fontSize: 11, fontWeight: FontWeight.w600)),
            ),
          ),
        );
      },
    );
  }

  Widget _buildMyQrCode(bool isDark) {
    final payload = widget.myPairPayload;
    final pin = widget.myPairPin ?? '------';

    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Column(
          children: [
            Container(
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(20),
                boxShadow: [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.08),
                    blurRadius: 20,
                    offset: const Offset(0, 4),
                  ),
                ],
              ),
              child: payload != null
                  ? QrImageView(
                      data: payload.toBase64Url(),
                      version: QrVersions.auto,
                      size: 200.0,
                    )
                  : const SizedBox(
                      width: 200,
                      height: 200,
                      child: Center(child: CircularProgressIndicator()),
                    ),
            ),
            const SizedBox(height: 24),
            Text(
              'Pairing PIN: $pin',
              style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800, letterSpacing: 4),
            ),
            const SizedBox(height: 8),
            Text(
              'Scan this QR code from another device or enter the 6-digit PIN to establish a trusted connection.',
              textAlign: TextAlign.center,
              style: TextStyle(
                color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary,
                fontSize: 13,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildScanOrPin(bool isDark) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // PIN Input Section
          const Text('Enter 6-Digit PIN', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
          const SizedBox(height: 8),
          TextField(
            controller: _pinController,
            keyboardType: TextInputType.number,
            maxLength: 6,
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w800, letterSpacing: 8),
            decoration: const InputDecoration(
              hintText: '123456',
              counterText: '',
            ),
          ),
          const SizedBox(height: 12),
          ElevatedButton(
            onPressed: () {
              final pin = _pinController.text.trim();
              if (pin.length == 6) {
                widget.onJoinWithPin(pin);
              }
            },
            child: const Text('Connect with PIN'),
          ),

          const SizedBox(height: 32),
          Row(
            children: [
              Expanded(child: Divider(color: isDark ? AppColors.darkBorder : AppColors.lightBorder)),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Text('OR SCAN QR', style: TextStyle(color: isDark ? AppColors.darkTextSecondary : AppColors.lightTextSecondary, fontSize: 12)),
              ),
              Expanded(child: Divider(color: isDark ? AppColors.darkBorder : AppColors.lightBorder)),
            ],
          ),
          const SizedBox(height: 24),

          // Camera Scanner Button
          OutlinedButton.icon(
            onPressed: () => _openScanner(context),
            icon: const Icon(Icons.camera_alt_rounded),
            label: const Text('Open QR Camera Scanner'),
            style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16)),
          ),
        ],
      ),
    );
  }

  void _openScanner(BuildContext context) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => Scaffold(
          appBar: AppBar(title: const Text('Scan NexDrop QR')),
          body: MobileScanner(
            onDetect: (capture) {
              final barcodes = capture.barcodes;
              for (final barcode in barcodes) {
                if (barcode.rawValue != null) {
                  final payload = QrPairPayload.parse(barcode.rawValue!);
                  if (payload != null) {
                    Navigator.of(context).pop();
                    widget.onScannedQr(payload);
                    break;
                  }
                }
              }
            },
          ),
        ),
      ),
    );
  }
}
