enum TransferStatus {
  idle,
  waitingForAccept,
  transferring,
  verifying,
  saving,
  completed,
  failed,
  cancelled,
  paused,
}

enum TransferDirection {
  outgoing,
  incoming,
}

class TransferFileItem {
  final String fileId;
  final String fileName;
  final int fileSize;
  final String mimeType;
  final int totalChunks;
  final String? localFilePath;
  final int fileIndex;

  TransferFileItem({
    required this.fileId,
    required this.fileName,
    required this.fileSize,
    required this.mimeType,
    required this.totalChunks,
    this.localFilePath,
    this.fileIndex = 1,
  });

  factory TransferFileItem.fromJson(Map<String, dynamic> json) {
    return TransferFileItem(
      fileId: json['fileId'] as String? ?? 'file_${DateTime.now().millisecondsSinceEpoch}',
      fileName: json['fileName'] as String? ?? json['name'] as String? ?? 'Incoming File',
      fileSize: (json['fileSize'] as num?)?.toInt() ?? (json['size'] as num?)?.toInt() ?? 0,
      mimeType: json['mimeType'] as String? ?? 'application/octet-stream',
      totalChunks: (json['totalChunks'] as num?)?.toInt() ?? 1,
      localFilePath: json['localFilePath'] as String?,
      fileIndex: (json['fileIndex'] as num?)?.toInt() ?? 1,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'fileId': fileId,
      'fileName': fileName,
      'name': fileName,
      'fileSize': fileSize,
      'size': fileSize,
      'mimeType': mimeType,
      'totalChunks': totalChunks,
      'fileIndex': fileIndex,
    };
  }
}

class TransferProgressState {
  final String transferId;
  final String fileName;
  final int fileIndex;
  final int totalFiles;
  final int bytesTransferred;
  final int totalBytes;
  final double percent;
  final double bytesPerSec;
  final String formattedSpeed;
  final String estimatedRemaining;
  final int currentChunk;
  final int totalChunks;
  final TransferStatus status;
  final TransferDirection direction;
  final String? remoteDeviceName;
  final String? remotePlatform;
  final String? errorMessage;

  TransferProgressState({
    required this.transferId,
    required this.fileName,
    this.fileIndex = 1,
    this.totalFiles = 1,
    required this.bytesTransferred,
    required this.totalBytes,
    required this.percent,
    required this.bytesPerSec,
    required this.formattedSpeed,
    required this.estimatedRemaining,
    required this.currentChunk,
    required this.totalChunks,
    required this.status,
    required this.direction,
    this.remoteDeviceName,
    this.remotePlatform,
    this.errorMessage,
  });

  TransferProgressState copyWith({
    String? transferId,
    String? fileName,
    int? fileIndex,
    int? totalFiles,
    int? bytesTransferred,
    int? totalBytes,
    double? percent,
    double? bytesPerSec,
    String? formattedSpeed,
    String? estimatedRemaining,
    int? currentChunk,
    int? totalChunks,
    TransferStatus? status,
    TransferDirection? direction,
    String? remoteDeviceName,
    String? remotePlatform,
    String? errorMessage,
  }) {
    return TransferProgressState(
      transferId: transferId ?? this.transferId,
      fileName: fileName ?? this.fileName,
      fileIndex: fileIndex ?? this.fileIndex,
      totalFiles: totalFiles ?? this.totalFiles,
      bytesTransferred: bytesTransferred ?? this.bytesTransferred,
      totalBytes: totalBytes ?? this.totalBytes,
      percent: percent ?? this.percent,
      bytesPerSec: bytesPerSec ?? this.bytesPerSec,
      formattedSpeed: formattedSpeed ?? this.formattedSpeed,
      estimatedRemaining: estimatedRemaining ?? this.estimatedRemaining,
      currentChunk: currentChunk ?? this.currentChunk,
      totalChunks: totalChunks ?? this.totalChunks,
      status: status ?? this.status,
      direction: direction ?? this.direction,
      remoteDeviceName: remoteDeviceName ?? this.remoteDeviceName,
      remotePlatform: remotePlatform ?? this.remotePlatform,
      errorMessage: errorMessage ?? this.errorMessage,
    );
  }
}
