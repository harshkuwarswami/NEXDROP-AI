class TransferHistoryItem {
  final String id;
  final String fileName;
  final int fileSize;
  final String mimeType;
  final String direction; // 'sent' or 'received'
  final String peerName;
  final String peerPlatform;
  final String status; // 'completed', 'failed', 'cancelled'
  final String sha256;
  final int createdAt;
  final int? completedAt;

  TransferHistoryItem({
    required this.id,
    required this.fileName,
    required this.fileSize,
    required this.mimeType,
    required this.direction,
    required this.peerName,
    required this.peerPlatform,
    required this.status,
    required this.sha256,
    required this.createdAt,
    this.completedAt,
  });

  factory TransferHistoryItem.fromJson(Map<String, dynamic> json) {
    return TransferHistoryItem(
      id: json['id'] as String? ?? 'hist_${DateTime.now().millisecondsSinceEpoch}',
      fileName: json['file_name'] as String? ?? json['fileName'] as String? ?? 'File',
      fileSize: (json['file_size'] as num?)?.toInt() ?? (json['fileSize'] as num?)?.toInt() ?? 0,
      mimeType: json['mime_type'] as String? ?? json['mimeType'] as String? ?? 'application/octet-stream',
      direction: json['direction'] as String? ?? 'sent',
      peerName: json['sender_device'] as String? ?? json['receiver_device'] as String? ?? json['peerName'] as String? ?? 'Nearby Device',
      peerPlatform: json['sender_platform'] as String? ?? json['receiver_platform'] as String? ?? json['peerPlatform'] as String? ?? 'Unknown',
      status: json['status'] as String? ?? 'completed',
      sha256: json['sha256'] as String? ?? '',
      createdAt: (json['created_at'] as num?)?.toInt() ?? (json['createdAt'] as num?)?.toInt() ?? DateTime.now().millisecondsSinceEpoch,
      completedAt: (json['completed_at'] as num?)?.toInt() ?? (json['completedAt'] as num?)?.toInt(),
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'file_name': fileName,
      'file_size': fileSize,
      'mime_type': mimeType,
      'direction': direction,
      'peer_name': peerName,
      'peer_platform': peerPlatform,
      'status': status,
      'sha256': sha256,
      'created_at': createdAt,
      'completed_at': completedAt,
    };
  }
}
