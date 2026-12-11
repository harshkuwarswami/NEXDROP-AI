enum DeviceConnectionState {
  discovered,
  connecting,
  connected,
  ready,
  transferring,
  disconnected,
  failed,
}

class DiscoveredDevice {
  final String id; // Socket ID
  final String deviceId; // Persistent unique ID
  final String name;
  final String platform; // Android, iOS, macOS, Windows, Web, etc.
  final String platformVersion;
  final String appVersion;
  final String ip;
  final Map<String, dynamic> capabilities;
  DeviceConnectionState connectionState;
  final int lastSeen;

  DiscoveredDevice({
    required this.id,
    required this.deviceId,
    required this.name,
    required this.platform,
    this.platformVersion = '',
    this.appVersion = '1.0.0',
    this.ip = '127.0.0.1',
    this.capabilities = const {'send': true, 'receive': true},
    this.connectionState = DeviceConnectionState.discovered,
    required this.lastSeen,
  });

  factory DiscoveredDevice.fromJson(Map<String, dynamic> json) {
    return DiscoveredDevice(
      id: json['id'] as String? ?? json['socketId'] as String? ?? '',
      deviceId: json['deviceId'] as String? ?? json['id'] as String? ?? '',
      name: json['name'] as String? ?? json['deviceName'] as String? ?? 'NexDrop Device',
      platform: json['platform'] as String? ?? 'Unknown',
      platformVersion: json['platformVersion'] as String? ?? '',
      appVersion: json['appVersion'] as String? ?? '1.0.0',
      ip: json['ip'] as String? ?? '127.0.0.1',
      capabilities: (json['capabilities'] as Map<String, dynamic>?) ?? {'send': true, 'receive': true},
      connectionState: DeviceConnectionState.discovered,
      lastSeen: DateTime.now().millisecondsSinceEpoch,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'deviceId': deviceId,
      'name': name,
      'platform': platform,
      'platformVersion': platformVersion,
      'appVersion': appVersion,
      'ip': ip,
      'capabilities': capabilities,
    };
  }

  DiscoveredDevice copyWith({
    String? id,
    String? deviceId,
    String? name,
    String? platform,
    String? platformVersion,
    String? appVersion,
    String? ip,
    Map<String, dynamic>? capabilities,
    DeviceConnectionState? connectionState,
    int? lastSeen,
  }) {
    return DiscoveredDevice(
      id: id ?? this.id,
      deviceId: deviceId ?? this.deviceId,
      name: name ?? this.name,
      platform: platform ?? this.platform,
      platformVersion: platformVersion ?? this.platformVersion,
      appVersion: appVersion ?? this.appVersion,
      ip: ip ?? this.ip,
      capabilities: capabilities ?? this.capabilities,
      connectionState: connectionState ?? this.connectionState,
      lastSeen: lastSeen ?? this.lastSeen,
    );
  }
}
