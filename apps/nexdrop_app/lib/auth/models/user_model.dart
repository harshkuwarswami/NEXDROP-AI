class NexDropUser {
  final String id;
  final String email;
  final String name;
  final String? avatar;
  final int createdAt;
  final String? token;
  final int filesSent;
  final int filesReceived;
  final int totalTransfers;

  NexDropUser({
    required this.id,
    required this.email,
    required this.name,
    this.avatar,
    required this.createdAt,
    this.token,
    this.filesSent = 0,
    this.filesReceived = 0,
    this.totalTransfers = 0,
  });

  factory NexDropUser.fromJson(Map<String, dynamic> json, {String? token}) {
    final stats = json['stats'] as Map<String, dynamic>?;
    return NexDropUser(
      id: json['id'] as String? ?? '',
      email: json['email'] as String? ?? '',
      name: json['name'] as String? ?? 'NexDrop User',
      avatar: json['avatar'] as String?,
      createdAt: (json['createdAt'] as num?)?.toInt() ?? DateTime.now().millisecondsSinceEpoch,
      token: token ?? json['token'] as String?,
      filesSent: (stats?['filesSent'] as num?)?.toInt() ?? (json['filesSent'] as num?)?.toInt() ?? 0,
      filesReceived: (stats?['filesReceived'] as num?)?.toInt() ?? (json['filesReceived'] as num?)?.toInt() ?? 0,
      totalTransfers: (stats?['totalTransfers'] as num?)?.toInt() ?? (json['totalTransfers'] as num?)?.toInt() ?? 0,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'email': email,
      'name': name,
      'avatar': avatar,
      'createdAt': createdAt,
      'token': token,
      'filesSent': filesSent,
      'filesReceived': filesReceived,
      'totalTransfers': totalTransfers,
    };
  }
}
