import 'dart:io';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

import 'auth/services/auth_service.dart';
import 'core/config/app_config.dart';
import 'core/platform/platform_info.dart';
import 'discovery/models/device_model.dart';
import 'history/models/history_item.dart';
import 'history/repositories/history_repository.dart';
import 'pairing/qr/qr_payload.dart';
import 'signaling/services/signaling_service.dart';
import 'storage/services/file_storage_service.dart';
import 'transfer/models/transfer_models.dart';
import 'transfer/services/transfer_engine.dart';
import 'ui/navigation/adaptive_scaffold.dart';
import 'ui/screens/devices_screen.dart';
import 'ui/screens/export_screen.dart';
import 'ui/screens/history_screen.dart';
import 'ui/screens/home_screen.dart';
import 'ui/screens/profile_screen.dart';
import 'ui/screens/receive_screen.dart';
import 'ui/screens/send_screen.dart';
import 'ui/screens/settings_screen.dart';
import 'ui/screens/transfer_screen.dart';
import 'ui/theme/app_theme.dart';
import 'webrtc/services/webrtc_service.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const NexDropApp());
}

class NexDropApp extends StatefulWidget {
  const NexDropApp({super.key});

  @override
  State<NexDropApp> createState() => _NexDropAppState();
}

class _NexDropAppState extends State<NexDropApp> {
  bool _isDarkMode = true;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'NexDrop',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.lightTheme,
      darkTheme: AppTheme.darkTheme,
      themeMode: _isDarkMode ? ThemeMode.dark : ThemeMode.light,
      home: MainCoordinator(
        isDarkMode: _isDarkMode,
        onThemeChanged: (val) => setState(() => _isDarkMode = val),
      ),
    );
  }
}

class MainCoordinator extends StatefulWidget {
  final bool isDarkMode;
  final ValueChanged<bool> onThemeChanged;

  const MainCoordinator({
    super.key,
    required this.isDarkMode,
    required this.onThemeChanged,
  });

  @override
  State<MainCoordinator> createState() => _MainCoordinatorState();
}

class _MainCoordinatorState extends State<MainCoordinator> {
  int _navIndex = 0;

  // Identity
  late String _deviceId;
  String _deviceName = '${AppConfig.getPlatformName()} Device';
  String _signalingUrl = AppConfig.defaultSignalingUrl;
  bool _autoAcceptTrusted = false;

  // Services
  late final SignalingService _signaling;
  late final WebRtcService _webrtc;
  late final FileStorageService _storage;
  late final TransferEngine _engine;
  late final AuthService _auth;
  late final HistoryRepository _history;

  // State
  bool _isInitialized = false;
  bool _isConnectedToSignaling = false;
  final Map<String, DiscoveredDevice> _nearbyMap = {};
  TransferProgressState? _activeProgress;
  QrPairPayload? _myQrPayload;
  String? _myPairPin;
  List<TransferHistoryItem> _historyItems = [];

  DiscoveredDevice? _preselectedDevice;

  @override
  void initState() {
    super.initState();
    _initApp();
  }

  Future<void> _initApp() async {
    final prefs = await SharedPreferences.getInstance();
    _deviceId = prefs.getString('nexdrop_device_id') ?? const Uuid().v4();
    await prefs.setString('nexdrop_device_id', _deviceId);

    _deviceName = prefs.getString('nexdrop_device_name') ?? '${AppConfig.getPlatformName()} User';
    _signalingUrl = prefs.getString('nexdrop_signaling_url') ?? AppConfig.defaultSignalingUrl;
    _autoAcceptTrusted = prefs.getBool('nexdrop_auto_accept') ?? false;

    // 1. Storage
    _storage = FileStorageService();
    await _storage.init();

    // 2. Auth & History
    _auth = AuthService(serverUrl: _signalingUrl);
    await _auth.init();

    _history = HistoryRepository(serverUrl: _signalingUrl);
    _loadHistory();

    // 3. Signaling & WebRTC
    _signaling = SignalingService();
    _webrtc = WebRtcService(
      signaling: _signaling,
      localDeviceId: _deviceId,
      localDeviceName: _deviceName,
    );

    // 4. Transfer Engine
    _engine = TransferEngine(
      webrtc: _webrtc,
      storageService: _storage,
    );

    _bindEngine();
    _connectSignaling();

    if (mounted) {
      setState(() {
        _isInitialized = true;
      });
    }
  }

  void _loadHistory() async {
    final list = await _history.getHistory(token: _auth.currentUser?.token);
    setState(() => _historyItems = list);
  }

  void _bindEngine() {
    _engine.onProgress = (prog) {
      setState(() => _activeProgress = prog);
    };

    _engine.onStateChanged = (transferId, status, error) {
      if (status == TransferStatus.completed && _activeProgress != null) {
        final item = TransferHistoryItem(
          id: 'hist_${DateTime.now().millisecondsSinceEpoch}',
          fileName: _activeProgress!.fileName,
          fileSize: _activeProgress!.totalBytes,
          mimeType: 'application/octet-stream',
          direction: _activeProgress!.direction == TransferDirection.outgoing ? 'sent' : 'received',
          peerName: _activeProgress!.remoteDeviceName ?? 'Nearby Device',
          peerPlatform: _activeProgress!.remotePlatform ?? 'Unknown',
          status: 'completed',
          sha256: '',
          createdAt: DateTime.now().millisecondsSinceEpoch,
        );
        _history.addEntry(item, token: _auth.currentUser?.token);
        _loadHistory();
      }
    };

    // Incoming Transfer Request
    _engine.onIncomingRequest = (fromPeerId, transferId, senderName, senderPlatform, files, totalBytes) {
      _showIncomingRequestDialog(fromPeerId, transferId, senderName, senderPlatform, files, totalBytes);
    };
  }

  void _connectSignaling() {
    _signaling.onConnectionChange = (connected) {
      setState(() => _isConnectedToSignaling = connected);
      if (connected) {
        _generateMyPairingSession();
      }
    };

    _signaling.onPeerDiscovered = (peer) {
      setState(() {
        _nearbyMap[peer.deviceId] = peer;
      });
    };

    _signaling.onPeerDisconnected = (socketId, devId) {
      setState(() {
        if (devId != null) {
          _nearbyMap.remove(devId);
        } else {
          _nearbyMap.removeWhere((k, v) => v.id == socketId);
        }
      });
    };

    _signaling.connect(
      serverUrl: _signalingUrl,
      deviceId: _deviceId,
      deviceName: _deviceName,
    );
  }

  Future<void> _generateMyPairingSession() async {
    final res = await _signaling.createPairingSession();
    if (res != null && mounted) {
      final payloadData = res['payload'];
      if (payloadData is Map<String, dynamic>) {
        setState(() {
          _myQrPayload = QrPairPayload.parse(payloadData['pairUrl'] ?? '') ??
              QrPairPayload(
                deviceId: _deviceId,
                deviceName: _deviceName,
                platform: AppConfig.getPlatformName(),
                sessionId: res['sessionId'] ?? '',
                pairingToken: res['pairingToken'] ?? '',
                expiresAt: (res['expiresAt'] as num?)?.toInt() ?? 0,
              );
          _myPairPin = res['code'] as String?;
        });
      }
    }
  }

  void _showIncomingRequestDialog(
    String fromPeerId,
    String transferId,
    String senderName,
    String senderPlatform,
    List<TransferFileItem> files,
    int totalBytes,
  ) {
    String formatSize(int b) {
      if (b < 1024) return '$b B';
      if (b < 1024 * 1024) return '${(b / 1024).toStringAsFixed(1)} KB';
      return '${(b / (1024 * 1024)).toStringAsFixed(1)} MB';
    }

    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        title: const Text('Incoming File Transfer', style: TextStyle(fontWeight: FontWeight.w700)),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('From: $senderName ($senderPlatform)'),
            const SizedBox(height: 8),
            Text('Files: ${files.length} (${formatSize(totalBytes)})'),
            const SizedBox(height: 4),
            Text(
              files.map((f) => f.fileName).join(', '),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 12, color: Colors.grey),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () {
              Navigator.pop(ctx);
              _engine.rejectIncomingTransfer(transferId, 'Declined by receiver');
            },
            child: const Text('Decline', style: TextStyle(color: AppColors.error)),
          ),
          ElevatedButton(
            onPressed: () {
              // Rule: Immediately dismiss dialog and transition to receiving screen!
              Navigator.pop(ctx);
              _engine.acceptIncomingTransfer(transferId);
              _openTransferScreen();
            },
            child: const Text('Accept'),
          ),
        ],
      ),
    );
  }

  void _startSendFlow(List<File> files, DiscoveredDevice targetDevice) async {
    if (PlatformInfo.isWeb) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Web Preview: Direct P2P file transfers require the NexDrop native app (Android, iOS, macOS, Windows).'),
          duration: Duration(seconds: 4),
        ),
      );
      return;
    }
    _openTransferScreen();
    await _webrtc.connectToPeer(targetDevice.id, deviceId: targetDevice.deviceId);
    await _engine.sendFiles(targetDevice.id, files);
  }

  void _openTransferScreen() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => TransferScreen(
          progress: _activeProgress,
          onCancel: () {
            if (_activeProgress != null) {
              _engine.cancelTransfer(_activeProgress!.transferId);
            }
            Navigator.of(context).pop();
          },
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!_isInitialized) {
      return Scaffold(
        backgroundColor: widget.isDarkMode ? const Color(0xFF09090F) : Colors.white,
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 64,
                height: 64,
                decoration: BoxDecoration(
                  gradient: const LinearGradient(
                    colors: [Color(0xFF5B4FE9), Color(0xFF7C6FF7)],
                  ),
                  borderRadius: BorderRadius.circular(16),
                ),
                child: const Icon(Icons.bolt, color: Colors.white, size: 36),
              ),
              const SizedBox(height: 16),
              const Text(
                'NexDrop',
                style: TextStyle(
                  fontSize: 24,
                  fontWeight: FontWeight.bold,
                  letterSpacing: -0.5,
                ),
              ),
              const SizedBox(height: 24),
              const SizedBox(
                width: 24,
                height: 24,
                child: CircularProgressIndicator(strokeWidth: 2.5),
              ),
            ],
          ),
        ),
      );
    }

    final nearbyDevices = _nearbyMap.values.toList();

    final pages = [
      // 0. Home
      HomeScreen(
        nearbyDevices: nearbyDevices,
        isConnectedToSignaling: _isConnectedToSignaling,
        onSendPressed: () => setState(() => _navIndex = 1),
        onReceivePressed: () => setState(() => _navIndex = 2),
        onDeviceSelected: (dev) {
          setState(() {
            _preselectedDevice = dev;
            _navIndex = 1;
          });
        },
        onPairingPressed: () => setState(() => _navIndex = 3),
      ),

      // 1. Send
      SendScreen(
        availableDevices: nearbyDevices,
        preselectedDevice: _preselectedDevice,
        onSendConfirmed: _startSendFlow,
      ),

      // 2. Receive
      ReceiveScreen(
        isListening: _isConnectedToSignaling,
        deviceName: _deviceName,
        onPairingPressed: () => setState(() => _navIndex = 3),
      ),

      // 3. Devices
      DevicesScreen(
        devices: nearbyDevices,
        myPairPayload: _myQrPayload,
        myPairPin: _myPairPin,
        onJoinWithPin: (pin) async {
          final messenger = ScaffoldMessenger.of(context);
          final res = await _signaling.joinWithPin(pin);
          if (res != null) {
            messenger.showSnackBar(
              const SnackBar(content: Text('Joined session! Establishing P2P link...')),
            );
          }
        },
        onScannedQr: (payload) async {
          final messenger = ScaffoldMessenger.of(context);
          final res = await _signaling.confirmPairing(
            sessionId: payload.sessionId,
            hostId: payload.deviceId,
          );
          if (res != null) {
            messenger.showSnackBar(
              SnackBar(content: Text('Paired with ${payload.deviceName}!')),
            );
          }
        },
        onRefresh: () => _connectSignaling(),
      ),

      // 4. History
      HistoryScreen(
        history: _historyItems,
        onClearHistory: () async {
          await _history.clearHistory(token: _auth.currentUser?.token);
          _loadHistory();
        },
        onRefresh: _loadHistory,
      ),

      // 5. Export
      const ExportScreen(),

      // 6. Profile
      ProfileScreen(
        authService: _auth,
        deviceId: _deviceId,
        deviceName: _deviceName,
      ),

      // 6. Settings
      SettingsScreen(
        isDarkMode: widget.isDarkMode,
        onThemeChanged: widget.onThemeChanged,
        deviceName: _deviceName,
        onDeviceNameChanged: (name) async {
          setState(() => _deviceName = name);
          final prefs = await SharedPreferences.getInstance();
          await prefs.setString('nexdrop_device_name', name);
          _signaling.updateDeviceName(name);
        },
        signalingUrl: _signalingUrl,
        onSignalingUrlChanged: (url) async {
          setState(() => _signalingUrl = url);
          final prefs = await SharedPreferences.getInstance();
          await prefs.setString('nexdrop_signaling_url', url);
          _connectSignaling();
        },
        autoAcceptTrusted: _autoAcceptTrusted,
        onAutoAcceptChanged: (val) async {
          setState(() => _autoAcceptTrusted = val);
          final prefs = await SharedPreferences.getInstance();
          await prefs.setBool('nexdrop_auto_accept', val);
        },
        downloadPath: _storage.downloadPath,
      ),
    ];

    return AdaptiveScaffold(
      currentIndex: _navIndex,
      onIndexChanged: (i) => setState(() => _navIndex = i),
      children: pages,
    );
  }
}
