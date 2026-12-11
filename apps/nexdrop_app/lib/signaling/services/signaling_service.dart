import 'dart:async';
import 'package:socket_io_client/socket_io_client.dart' as socket_io;
import '../../core/config/app_config.dart';
import '../../discovery/models/device_model.dart';

typedef OnPeerDiscovered = void Function(DiscoveredDevice peer);
typedef OnPeerDisconnected = void Function(String socketId, String? deviceId);
typedef OnSignalOffer = void Function(String from, Map<String, dynamic> offer, String? sessionId);
typedef OnSignalAnswer = void Function(String from, Map<String, dynamic> answer, String? sessionId);
typedef OnSignalIceCandidate = void Function(String from, Map<String, dynamic> candidate, String? sessionId);
typedef OnTransferRequest = void Function(String from, Map<String, dynamic> metadata, String? sessionId);
typedef OnTransferResponse = void Function(String from, bool accepted, String? reason, String? sessionId);
typedef OnPairCompleted = void Function(Map<String, dynamic> data);

class SignalingService {
  socket_io.Socket? _socket;
  bool _isConnected = false;
  String? _socketId;
  String? _deviceId;
  String? _deviceName;

  bool get isConnected => _isConnected;
  String? get socketId => _socketId;

  // Callbacks
  OnPeerDiscovered? onPeerDiscovered;
  OnPeerDisconnected? onPeerDisconnected;
  OnSignalOffer? onSignalOffer;
  OnSignalAnswer? onSignalAnswer;
  OnSignalIceCandidate? onSignalIceCandidate;
  OnTransferRequest? onTransferRequest;
  OnTransferResponse? onTransferResponse;
  OnPairCompleted? onPairCompleted;
  void Function(bool connected)? onConnectionChange;

  void connect({
    required String serverUrl,
    required String deviceId,
    required String deviceName,
  }) {
    _deviceId = deviceId;
    _deviceName = deviceName;

    if (_socket != null) {
      _socket?.dispose();
    }

    _socket = socket_io.io(
      serverUrl,
      socket_io.OptionBuilder()
          .setTransports(['websocket', 'polling'])
          .enableAutoConnect()
          .enableReconnection()
          .setReconnectionDelay(1000)
          .setReconnectionAttempts(10)
          .build(),
    );

    _socket?.onConnect((_) {
      _isConnected = true;
      _socketId = _socket?.id;
      onConnectionChange?.call(true);
      _registerSelf();
    });

    _socket?.onDisconnect((_) {
      _isConnected = false;
      _socketId = null;
      onConnectionChange?.call(false);
    });

    _socket?.on('peer:discovered', (data) {
      if (data is Map<String, dynamic>) {
        final peer = DiscoveredDevice.fromJson(data);
        if (peer.deviceId != _deviceId) {
          onPeerDiscovered?.call(peer);
        }
      }
    });

    _socket?.on('peer:updated', (data) {
      if (data is Map<String, dynamic>) {
        final peer = DiscoveredDevice.fromJson(data);
        if (peer.deviceId != _deviceId) {
          onPeerDiscovered?.call(peer);
        }
      }
    });

    _socket?.on('peer:disconnected', (data) {
      if (data is Map<String, dynamic>) {
        final sockId = data['socketId'] as String? ?? data['id'] as String? ?? '';
        final devId = data['deviceId'] as String?;
        onPeerDisconnected?.call(sockId, devId);
      }
    });

    _socket?.on('signal:offer', (data) {
      if (data is Map<String, dynamic>) {
        final from = data['from'] as String? ?? '';
        final offer = (data['offer'] as Map<String, dynamic>?) ?? {};
        final sesId = data['sessionId'] as String?;
        onSignalOffer?.call(from, offer, sesId);
      }
    });

    _socket?.on('signal:answer', (data) {
      if (data is Map<String, dynamic>) {
        final from = data['from'] as String? ?? '';
        final answer = (data['answer'] as Map<String, dynamic>?) ?? {};
        final sesId = data['sessionId'] as String?;
        onSignalAnswer?.call(from, answer, sesId);
      }
    });

    _socket?.on('signal:ice-candidate', (data) {
      if (data is Map<String, dynamic>) {
        final from = data['from'] as String? ?? '';
        final cand = (data['candidate'] as Map<String, dynamic>?) ?? {};
        final sesId = data['sessionId'] as String?;
        onSignalIceCandidate?.call(from, cand, sesId);
      }
    });

    _socket?.on('transfer:request', (data) {
      if (data is Map<String, dynamic>) {
        final from = data['from'] as String? ?? '';
        final meta = (data['metadata'] as Map<String, dynamic>?) ?? {};
        final sesId = data['sessionId'] as String?;
        onTransferRequest?.call(from, meta, sesId);
      }
    });

    _socket?.on('transfer:response', (data) {
      if (data is Map<String, dynamic>) {
        final from = data['from'] as String? ?? '';
        final accepted = data['accepted'] == true;
        final reason = data['reason'] as String?;
        final sesId = data['sessionId'] as String?;
        onTransferResponse?.call(from, accepted, reason, sesId);
      }
    });

    _socket?.on('pair:completed', (data) {
      if (data is Map<String, dynamic>) {
        onPairCompleted?.call(data);
      }
    });
  }

  void _registerSelf() {
    if (_socket == null || !_isConnected) return;

    final registration = {
      'deviceId': _deviceId,
      'name': _deviceName,
      'deviceName': _deviceName,
      'platform': AppConfig.getPlatformName(),
      'platformVersion': '',
      'appVersion': AppConfig.appVersion,
      'capabilities': {'send': true, 'receive': true, 'qrPairing': true},
    };

    _socket?.emitWithAck('peer:register', registration, ack: (response) {
      if (response is Map<String, dynamic>) {
        final existingPeers = response['existingPeers'];
        if (existingPeers is List) {
          for (final item in existingPeers) {
            if (item is Map<String, dynamic>) {
              final peer = DiscoveredDevice.fromJson(item);
              if (peer.deviceId != _deviceId) {
                onPeerDiscovered?.call(peer);
              }
            }
          }
        }
      }
    });
  }

  /// Updates current device name and advertises to room
  void updateDeviceName(String newName) {
    _deviceName = newName;
    _socket?.emit('peer:update-name', {'name': newName});
  }

  /// Creates a QR pairing session
  Future<Map<String, dynamic>?> createPairingSession() {
    final completer = Completer<Map<String, dynamic>?>();
    if (_socket == null || !_isConnected) {
      completer.complete(null);
      return completer.future;
    }

    _socket?.emitWithAck('session:create', {
      'deviceId': _deviceId,
      'deviceName': _deviceName,
      'platform': AppConfig.getPlatformName(),
    }, ack: (response) {
      if (response is Map<String, dynamic>) {
        completer.complete(response);
      } else {
        completer.complete(null);
      }
    });

    return completer.future;
  }

  /// Confirms QR pairing with host
  Future<Map<String, dynamic>?> confirmPairing({
    required String sessionId,
    required String hostId,
  }) {
    final completer = Completer<Map<String, dynamic>?>();
    if (_socket == null || !_isConnected) {
      completer.complete(null);
      return completer.future;
    }

    _socket?.emitWithAck('pair:confirm', {
      'sessionId': sessionId,
      'hostId': hostId,
      'deviceInfo': {
        'deviceId': _deviceId,
        'name': _deviceName,
        'platform': AppConfig.getPlatformName(),
      }
    }, ack: (response) {
      if (response is Map<String, dynamic>) {
        completer.complete(response);
      } else {
        completer.complete(null);
      }
    });

    return completer.future;
  }

  /// Joins session via 6-digit PIN
  Future<Map<String, dynamic>?> joinWithPin(String pin) {
    final completer = Completer<Map<String, dynamic>?>();
    if (_socket == null || !_isConnected) {
      completer.complete(null);
      return completer.future;
    }

    _socket?.emitWithAck('session:join', pin, ack: (response) {
      if (response is Map<String, dynamic>) {
        completer.complete(response);
      } else {
        completer.complete(null);
      }
    });

    return completer.future;
  }

  // WebRTC Signaling Forwarding
  void sendOffer(String to, Map<String, dynamic> offer, String? sessionId) {
    _socket?.emit('signal:offer', {'to': to, 'offer': offer, 'sessionId': sessionId});
  }

  void sendAnswer(String to, Map<String, dynamic> answer, String? sessionId) {
    _socket?.emit('signal:answer', {'to': to, 'answer': answer, 'sessionId': sessionId});
  }

  void sendIceCandidate(String to, Map<String, dynamic> candidate, String? sessionId) {
    _socket?.emit('signal:ice-candidate', {'to': to, 'candidate': candidate, 'sessionId': sessionId});
  }

  void sendTransferRequest(String to, Map<String, dynamic> metadata, String? sessionId) {
    _socket?.emit('transfer:request', {'to': to, 'metadata': metadata, 'sessionId': sessionId});
  }

  void sendTransferResponse(String to, bool accepted, {String? reason, String? sessionId}) {
    _socket?.emit('transfer:response', {
      'to': to,
      'accepted': accepted,
      'reason': reason,
      'sessionId': sessionId,
    });
  }

  void disconnect() {
    _socket?.disconnect();
    _socket?.dispose();
    _socket = null;
    _isConnected = false;
  }
}
