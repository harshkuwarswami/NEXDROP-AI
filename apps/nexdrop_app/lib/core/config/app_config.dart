import '../platform/platform_info.dart';

class AppConfig {
  static const String appName = 'NexDrop';
  static const String appVersion = '1.0.0';
  static const String protocolVersion = 'NDX1';

  // Default signaling server endpoint
  static String defaultSignalingUrl = 'http://localhost:4000';

  // STUN servers
  static const List<Map<String, dynamic>> iceServers = [
    {'urls': 'stun:stun.l.google.com:19302'},
    {'urls': 'stun:stun1.l.google.com:19302'},
    {'urls': 'stun:stun2.l.google.com:19302'},
  ];

  // Wire Protocol & Chunker Constants (NDX1)
  static const int chunkSize = 32 * 1024; // 32 KiB universally safe WebRTC chunk size
  static const int headerOverhead = 64;
  static const int chunkPayloadSize = chunkSize - headerOverhead; // 32704 bytes
  static const int bufferLowThreshold = 256 * 1024; // 256 KiB
  static const int maxBufferedAmount = 512 * 1024; // 512 KiB
  static const int ackBatchSize = 8; // Every 8 chunks (~256 KiB)

  // Public Supabase Config (Safe for clients)
  static String supabaseUrl = '';
  static String supabasePublishableKey = '';

  static String getPlatformName() => PlatformInfo.currentPlatform;
}
