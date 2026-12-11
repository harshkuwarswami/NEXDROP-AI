import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import '../../core/config/app_config.dart';
import '../../discovery/models/device_model.dart';
import '../../signaling/services/signaling_service.dart';
import '../models/webrtc_session.dart';

typedef OnMessageCallback = void Function(String peerId, dynamic message);
typedef OnPeerStateCallback = void Function(String deviceId, DeviceConnectionState state, String? error);

class WebRtcService {
  final SignalingService signaling;
  final String localDeviceId;
  final String localDeviceName;

  final Map<String, WebRtcSession> _sessionsByPeerId = {};
  final Map<String, WebRtcSession> _sessionsByDeviceId = {};
  final Map<String, List<RTCIceCandidate>> _queuedIceCandidates = {};

  OnMessageCallback? onControlMessage;
  OnMessageCallback? onBinaryChunk;
  OnPeerStateCallback? onPeerStateChanged;

  WebRtcService({
    required this.signaling,
    required this.localDeviceId,
    required this.localDeviceName,
  }) {
    _bindSignaling();
  }

  void _bindSignaling() {
    signaling.onSignalOffer = (from, offerMap, sessionId) async {
      await _handleRemoteOffer(from, offerMap, sessionId);
    };

    signaling.onSignalAnswer = (from, answerMap, sessionId) async {
      await _handleRemoteAnswer(from, answerMap, sessionId);
    };

    signaling.onSignalIceCandidate = (from, candidateMap, sessionId) async {
      await _handleRemoteIceCandidate(from, candidateMap, sessionId);
    };
  }

  WebRtcSession? getSession(String peerIdOrDeviceId) {
    return _sessionsByPeerId[peerIdOrDeviceId] ?? _sessionsByDeviceId[peerIdOrDeviceId];
  }

  bool isConnectionReady(String peerIdOrDeviceId) {
    final s = getSession(peerIdOrDeviceId);
    return s != null && s.isReady;
  }

  /// Initiates connection to remote peer (Sender)
  Future<WebRtcSession> connectToPeer(
    String peerId, {
    String? deviceId,
    String? sessionId,
  }) async {
    final existing = getSession(peerId) ?? (deviceId != null ? getSession(deviceId) : null);
    if (existing != null && existing.isReady) {
      return existing;
    }

    final resolvedDeviceId = deviceId ?? peerId;
    final resolvedSessionId = sessionId ?? 'ses_${DateTime.now().millisecondsSinceEpoch}';

    final session = WebRtcSession(
      peerId: peerId,
      deviceId: resolvedDeviceId,
      sessionId: resolvedSessionId,
      isInitiator: true,
      createdAt: DateTime.now().millisecondsSinceEpoch,
    );

    _sessionsByPeerId[peerId] = session;
    _sessionsByDeviceId[resolvedDeviceId] = session;
    _notifyState(session.deviceId, DeviceConnectionState.connecting);

    final rtcConfig = <String, dynamic>{
      'iceServers': AppConfig.iceServers,
      'sdpSemantics': 'unified-plan',
    };

    final pc = await createPeerConnection(rtcConfig);
    session.pc = pc;

    _setupPeerConnectionHandlers(session);

    // Initiator creates 'nexdrop-transfer' DataChannel
    final dcInit = RTCDataChannelInit()..ordered = true;
    final dc = await pc.createDataChannel('nexdrop-transfer', dcInit);
    _setupDataChannel(session, dc);

    // Create & send Offer
    final offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    signaling.sendOffer(peerId, {
      'sdp': offer.sdp,
      'type': offer.type,
    }, session.sessionId);

    return session;
  }

  Future<void> _handleRemoteOffer(String from, Map<String, dynamic> offerMap, String? sessionId) async {
    var session = getSession(from);
    if (session == null || session.connectionState == DeviceConnectionState.failed) {
      session = WebRtcSession(
        peerId: from,
        deviceId: from,
        sessionId: sessionId ?? 'ses_${DateTime.now().millisecondsSinceEpoch}',
        isInitiator: false,
        createdAt: DateTime.now().millisecondsSinceEpoch,
      );
      _sessionsByPeerId[from] = session;
      _sessionsByDeviceId[from] = session;
    }

    _notifyState(session.deviceId, DeviceConnectionState.connecting);

    final rtcConfig = <String, dynamic>{
      'iceServers': AppConfig.iceServers,
      'sdpSemantics': 'unified-plan',
    };

    final pc = await createPeerConnection(rtcConfig);
    session.pc = pc;
    _setupPeerConnectionHandlers(session);

    // Receiver listens on dataChannel
    pc.onDataChannel = (channel) {
      _setupDataChannel(session!, channel);
    };

    final sdp = offerMap['sdp'] as String? ?? '';
    final type = offerMap['type'] as String? ?? 'offer';
    await pc.setRemoteDescription(RTCSessionDescription(sdp, type));

    _drainQueuedIceCandidates(from, pc);

    final answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    signaling.sendAnswer(from, {
      'sdp': answer.sdp,
      'type': answer.type,
    }, session.sessionId);
  }

  Future<void> _handleRemoteAnswer(String from, Map<String, dynamic> answerMap, String? sessionId) async {
    final session = getSession(from);
    if (session?.pc == null) return;

    final sdp = answerMap['sdp'] as String? ?? '';
    final type = answerMap['type'] as String? ?? 'answer';
    await session!.pc!.setRemoteDescription(RTCSessionDescription(sdp, type));
    _drainQueuedIceCandidates(from, session.pc!);
  }

  Future<void> _handleRemoteIceCandidate(String from, Map<String, dynamic> candidateMap, String? sessionId) async {
    final candidate = RTCIceCandidate(
      candidateMap['candidate'] as String? ?? '',
      candidateMap['sdpMid'] as String?,
      (candidateMap['sdpMLineIndex'] as num?)?.toInt(),
    );

    final session = getSession(from);
    if (session?.pc != null && (await session!.pc!.getRemoteDescription()) != null) {
      try {
        await session.pc!.addCandidate(candidate);
      } catch (e) {
        // Ignored candidate error
      }
    } else {
      _queuedIceCandidates.putIfAbsent(from, () => []).add(candidate);
    }
  }

  void _drainQueuedIceCandidates(String peerId, RTCPeerConnection pc) async {
    final queue = _queuedIceCandidates[peerId];
    if (queue == null || queue.isEmpty) return;
    for (final cand in queue) {
      try {
        await pc.addCandidate(cand);
      } catch (e) {
        // Ignored candidate buffering error
      }
    }
    _queuedIceCandidates.remove(peerId);
  }

  void _setupPeerConnectionHandlers(WebRtcSession session) {
    session.pc?.onConnectionState = (state) {
      if (state == RTCPeerConnectionState.RTCPeerConnectionStateConnected) {
        session.connectionState = DeviceConnectionState.connected;
      } else if (state == RTCPeerConnectionState.RTCPeerConnectionStateFailed) {
        session.connectionState = DeviceConnectionState.failed;
        _notifyState(session.deviceId, DeviceConnectionState.failed, 'Peer connection failed');
      } else if (state == RTCPeerConnectionState.RTCPeerConnectionStateDisconnected ||
          state == RTCPeerConnectionState.RTCPeerConnectionStateClosed) {
        session.connectionState = DeviceConnectionState.disconnected;
        _notifyState(session.deviceId, DeviceConnectionState.disconnected);
      }
    };

    session.pc?.onIceCandidate = (candidate) {
      signaling.sendIceCandidate(session.peerId, {
        'candidate': candidate.candidate,
        'sdpMid': candidate.sdpMid,
        'sdpMLineIndex': candidate.sdpMLineIndex,
      }, session.sessionId);
    };
  }

  void _setupDataChannel(WebRtcSession session, RTCDataChannel channel) {
    session.dataChannel = channel;

    channel.onDataChannelState = (state) {
      if (state == RTCDataChannelState.RTCDataChannelOpen) {
        // Send DEVICE_HELLO
        final hello = {
          'type': 'DEVICE_HELLO',
          'sessionId': session.sessionId,
          'deviceId': localDeviceId,
          'deviceName': localDeviceName,
          'platform': AppConfig.getPlatformName(),
          'platformVersion': '',
          'appVersion': AppConfig.appVersion,
        };
        sendControlMessage(session.peerId, hello);
      } else if (state == RTCDataChannelState.RTCDataChannelClosed) {
        session.handshakeReady = false;
        session.connectionState = DeviceConnectionState.disconnected;
        _notifyState(session.deviceId, DeviceConnectionState.disconnected);
      }
    };

    channel.onMessage = (message) {
      if (message.isBinary) {
        onBinaryChunk?.call(session.peerId, message.binary);
      } else {
        try {
          final data = jsonDecode(message.text);
          _handleHandshakeMessage(session, data);
          onControlMessage?.call(session.peerId, data);
        } catch (e) {
          // Ignored malformed message
        }
      }
    };
  }

  void _handleHandshakeMessage(WebRtcSession session, Map<String, dynamic> data) {
    final type = data['type'];
    if (type == 'DEVICE_HELLO') {
      final reply = {
        'type': 'HANDSHAKE_READY',
        'sessionId': session.sessionId,
        'deviceId': localDeviceId,
        'deviceName': localDeviceName,
        'platform': AppConfig.getPlatformName(),
      };
      sendControlMessage(session.peerId, reply);
      _markSessionReady(session);
    } else if (type == 'HANDSHAKE_READY') {
      _markSessionReady(session);
    }
  }

  void _markSessionReady(WebRtcSession session) {
    session.handshakeReady = true;
    session.connectionState = DeviceConnectionState.ready;
    _notifyState(session.deviceId, DeviceConnectionState.ready);
  }

  void sendControlMessage(String peerId, Map<String, dynamic> msg) {
    final session = getSession(peerId);
    final dc = session?.dataChannel;
    if (dc != null && dc.state == RTCDataChannelState.RTCDataChannelOpen) {
      final jsonStr = jsonEncode(msg);
      dc.send(RTCDataChannelMessage(jsonStr));
    }
  }

  void sendBinaryFrame(String peerId, Uint8List frame) {
    final session = getSession(peerId);
    final dc = session?.dataChannel;
    if (dc != null && dc.state == RTCDataChannelState.RTCDataChannelOpen) {
      dc.send(RTCDataChannelMessage.fromBinary(frame));
    }
  }

  void _notifyState(String deviceId, DeviceConnectionState state, [String? error]) {
    onPeerStateChanged?.call(deviceId, state, error);
  }

  void closeSession(String peerId) {
    final session = getSession(peerId);
    if (session == null) return;

    session.dataChannel?.close();
    session.pc?.close();
    _sessionsByPeerId.remove(session.peerId);
    _sessionsByDeviceId.remove(session.deviceId);
  }
}
