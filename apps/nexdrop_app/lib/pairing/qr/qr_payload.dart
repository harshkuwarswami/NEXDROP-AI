import 'dart:convert';

/// High-entropy QR pairing payload adhering strictly to NexDrop protocol NDX1.
/// Does NOT contain any private credentials or secret keys.
class QrPairPayload {
  final String type; // 'NEXDROP_PAIR'
  final int version; // 1
  final String deviceId;
  final String deviceName;
  final String platform;
  final String sessionId;
  final String pairingToken;
  final int expiresAt;
  final String protocolVersion; // 'NDX1'

  QrPairPayload({
    this.type = 'NEXDROP_PAIR',
    this.version = 1,
    required this.deviceId,
    required this.deviceName,
    required this.platform,
    required this.sessionId,
    required this.pairingToken,
    required this.expiresAt,
    this.protocolVersion = 'NDX1',
  });

  Map<String, dynamic> toJson() {
    return {
      'type': type,
      'version': version,
      'deviceId': deviceId,
      'deviceName': deviceName,
      'platform': platform,
      'sessionId': sessionId,
      'pairingToken': pairingToken,
      'expiresAt': expiresAt,
      'protocolVersion': protocolVersion,
    };
  }

  /// Encodes payload to compact base64url string suitable for URLs/QR codes.
  String toBase64Url() {
    final jsonStr = jsonEncode(toJson());
    return base64Url.encode(utf8.encode(jsonStr));
  }

  /// Parses raw QR scan text (either base64url string, URL query `pair=...`, or raw JSON).
  static QrPairPayload? parse(String rawContent) {
    try {
      String jsonStr = rawContent.trim();

      // Check if it's a URL with ?pair=...
      if (jsonStr.contains('pair=')) {
        final uri = Uri.tryParse(jsonStr);
        final pairParam = uri?.queryParameters['pair'];
        if (pairParam != null) {
          jsonStr = utf8.decode(base64Url.decode(pairParam));
        }
      } else if (!jsonStr.startsWith('{') && !jsonStr.startsWith('[')) {
        // Attempt base64url decoding
        jsonStr = utf8.decode(base64Url.decode(jsonStr));
      }

      final Map<String, dynamic> data = jsonDecode(jsonStr);
      if (data['type'] != 'NEXDROP_PAIR') return null;

      return QrPairPayload(
        type: data['type'] as String? ?? 'NEXDROP_PAIR',
        version: (data['version'] as num?)?.toInt() ?? 1,
        deviceId: data['deviceId'] as String? ?? '',
        deviceName: data['deviceName'] as String? ?? 'NexDrop Device',
        platform: data['platform'] as String? ?? 'Unknown',
        sessionId: data['sessionId'] as String? ?? '',
        pairingToken: data['pairingToken'] as String? ?? '',
        expiresAt: (data['expiresAt'] as num?)?.toInt() ?? 0,
        protocolVersion: data['protocolVersion'] as String? ?? 'NDX1',
      );
    } catch (e) {
      return null;
    }
  }

  bool isExpired() {
    return DateTime.now().millisecondsSinceEpoch > expiresAt;
  }
}
