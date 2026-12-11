import 'package:flutter_webrtc/flutter_webrtc.dart';
import '../../discovery/models/device_model.dart';

class WebRtcSession {
  final String peerId; // remote socketId
  final String deviceId; // remote persistent deviceId
  final String sessionId;
  final bool isInitiator;
  RTCPeerConnection? pc;
  RTCDataChannel? dataChannel;
  DeviceConnectionState connectionState;
  bool handshakeReady;
  int retryCount;
  final int createdAt;

  WebRtcSession({
    required this.peerId,
    required this.deviceId,
    required this.sessionId,
    required this.isInitiator,
    this.pc,
    this.dataChannel,
    this.connectionState = DeviceConnectionState.connecting,
    this.handshakeReady = false,
    this.retryCount = 0,
    required this.createdAt,
  });

  bool get isReady =>
      connectionState == DeviceConnectionState.ready &&
      handshakeReady &&
      dataChannel?.state == RTCDataChannelState.RTCDataChannelOpen;
}
