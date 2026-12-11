import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/foundation.dart';
import '../../core/config/app_config.dart';
import '../../core/security/crc32.dart';
import '../../core/security/sha256_stream.dart';
import '../../core/utils/speed_calculator.dart';
import '../../storage/services/file_storage_service.dart';
import '../../webrtc/services/webrtc_service.dart';
import '../models/transfer_models.dart';

typedef OnTransferProgress = void Function(TransferProgressState progress);
typedef OnIncomingTransferRequest = void Function(
  String fromPeerId,
  String transferId,
  String senderName,
  String senderPlatform,
  List<TransferFileItem> files,
  int totalBytes,
);

class TransferEngine {
  final WebRtcService webrtc;
  final FileStorageService storageService;

  final Map<String, Completer<bool>> _pendingVerifications = {};
  final Map<String, Completer<bool>> _pendingTransferAccepts = {};

  // Active incoming transfer state
  final Map<String, _ActiveIncomingState> _incomingTransfers = {};

  // Active outgoing transfer state
  final Map<String, _ActiveOutgoingState> _outgoingTransfers = {};

  OnTransferProgress? onProgress;
  OnIncomingTransferRequest? onIncomingRequest;
  void Function(String transferId, TransferStatus status, String? error)? onStateChanged;

  TransferEngine({
    required this.webrtc,
    required this.storageService,
  }) {
    webrtc.onControlMessage = _handleControlMessage;
    webrtc.onBinaryChunk = _handleBinaryChunk;
  }

  // ── 1. Binary Frame Encoding / Decoding (Magic 0x02) ────────────────────────
  static Uint8List encodeFrame({
    required String transferId,
    required int chunkIndex,
    required Uint8List payload,
    required int crc32,
  }) {
    final idBytes = utf8.encode(transferId);
    final headerLen = 1 + 1 + idBytes.length + 4 + 4 + 4;
    final totalLen = headerLen + payload.length;

    final frame = Uint8List(totalLen);
    final bdata = ByteData.view(frame.buffer);

    int offset = 0;
    bdata.setUint8(offset++, 0x02); // 0x02 Magic byte
    bdata.setUint8(offset++, idBytes.length);

    frame.setRange(offset, offset + idBytes.length, idBytes);
    offset += idBytes.length;

    bdata.setUint32(offset, chunkIndex, Endian.big);
    offset += 4;

    bdata.setUint32(offset, payload.length, Endian.big);
    offset += 4;

    bdata.setUint32(offset, crc32, Endian.big);
    offset += 4;

    frame.setRange(offset, offset + payload.length, payload);

    return frame;
  }

  static DecodedFrame? decodeFrame(Uint8List frame) {
    if (frame.length < 14) return null;
    final bdata = ByteData.view(frame.buffer, frame.offsetInBytes, frame.lengthInBytes);

    int offset = 0;
    final magic = bdata.getUint8(offset++);
    if (magic != 0x02) return null;

    final idLen = bdata.getUint8(offset++);
    if (offset + idLen + 12 > frame.length) return null;

    final idBytes = frame.sublist(offset, offset + idLen);
    final transferId = utf8.decode(idBytes);
    offset += idLen;

    final chunkIndex = bdata.getUint32(offset, Endian.big);
    offset += 4;

    final payloadLen = bdata.getUint32(offset, Endian.big);
    offset += 4;

    final expectedCrc = bdata.getUint32(offset, Endian.big);
    offset += 4;

    if (offset + payloadLen > frame.length) return null;

    final payload = frame.sublist(offset, offset + payloadLen);
    final calculatedCrc = Crc32.calculate(payload);

    if (calculatedCrc != expectedCrc) {
      return DecodedFrame(
        transferId: transferId,
        chunkIndex: chunkIndex,
        payload: payload,
        isCrcValid: false,
      );
    }

    return DecodedFrame(
      transferId: transferId,
      chunkIndex: chunkIndex,
      payload: payload,
      isCrcValid: true,
    );
  }

  // ── 2. Sender: Send Files ──────────────────────────────────────────────────
  Future<bool> sendFiles(String peerId, List<File> files) async {
    if (files.isEmpty) throw Exception('No files selected');

    final validFiles = files.where((f) => f.existsSync() && f.lengthSync() > 0).toList();
    if (validFiles.isEmpty) throw Exception('Selected files are empty or do not exist');

    final transferId = 'tx_${DateTime.now().millisecondsSinceEpoch}';
    final totalBytes = validFiles.fold<int>(0, (sum, f) => sum + f.lengthSync());

    final manifestFiles = validFiles.map((f) {
      final size = f.lengthSync();
      final totalChunks = (size / AppConfig.chunkPayloadSize).ceil();
      return TransferFileItem(
        fileId: 'file_${DateTime.now().millisecondsSinceEpoch}_${f.path.hashCode}',
        fileName: f.uri.pathSegments.last,
        fileSize: size,
        mimeType: 'application/octet-stream',
        totalChunks: totalChunks == 0 ? 1 : totalChunks,
        localFilePath: f.path,
      );
    }).toList();

    final outgoing = _ActiveOutgoingState(
      transferId: transferId,
      peerId: peerId,
      files: validFiles,
      manifest: manifestFiles,
      totalBytes: totalBytes,
    );
    _outgoingTransfers[transferId] = outgoing;

    // Send TRANSFER_REQUEST over WebRTC DataChannel (or signaling fallback)
    final requestMsg = {
      'type': 'TRANSFER_REQUEST',
      'transferId': transferId,
      'senderDeviceId': webrtc.localDeviceId,
      'senderName': webrtc.localDeviceName,
      'senderPlatform': AppConfig.getPlatformName(),
      'files': manifestFiles.map((m) => m.toJson()).toList(),
      'totalBytes': totalBytes,
    };

    final acceptCompleter = Completer<bool>();
    _pendingTransferAccepts[transferId] = acceptCompleter;

    webrtc.sendControlMessage(peerId, requestMsg);

    // Notify state WAITING_FOR_ACCEPT
    onStateChanged?.call(transferId, TransferStatus.waitingForAccept, null);

    final accepted = await acceptCompleter.future.timeout(
      const Duration(seconds: 45),
      onTimeout: () => false,
    );

    if (!accepted) {
      onStateChanged?.call(transferId, TransferStatus.failed, 'Transfer was declined or timed out');
      _outgoingTransfers.remove(transferId);
      return false;
    }

    // Send FILE_MANIFEST
    webrtc.sendControlMessage(peerId, {
      'type': 'FILE_MANIFEST',
      'transferId': transferId,
      'files': manifestFiles.map((m) => m.toJson()).toList(),
    });

    onStateChanged?.call(transferId, TransferStatus.transferring, null);

    // Stream each file sequentially
    for (int fIdx = 0; fIdx < manifestFiles.length; fIdx++) {
      if (outgoing.isCancelled) break;
      final fileMeta = manifestFiles[fIdx];
      final file = validFiles[fIdx];
      await _streamSingleFile(peerId, file, fileMeta, outgoing, fIdx, manifestFiles.length);
    }

    if (outgoing.isCancelled) {
      onStateChanged?.call(transferId, TransferStatus.cancelled, null);
      _outgoingTransfers.remove(transferId);
      return false;
    }

    onStateChanged?.call(transferId, TransferStatus.completed, null);
    _outgoingTransfers.remove(transferId);
    return true;
  }

  Future<void> _streamSingleFile(
    String peerId,
    File file,
    TransferFileItem meta,
    _ActiveOutgoingState outgoing,
    int fileIndex,
    int totalFiles,
  ) async {
    final totalChunks = meta.totalChunks;

    // Send FILE_START
    webrtc.sendControlMessage(peerId, {
      'type': 'FILE_START',
      'transferId': outgoing.transferId,
      'fileId': meta.fileId,
      'name': meta.fileName,
      'fileName': meta.fileName,
      'size': meta.fileSize,
      'fileSize': meta.fileSize,
      'mimeType': meta.mimeType,
      'chunkSize': AppConfig.chunkPayloadSize,
      'totalChunks': totalChunks,
      'fileIndex': fileIndex + 1,
      'totalFiles': totalFiles,
    });

    final hasher = StreamingSha256();
    final speedCalc = RollingSpeedCalculator();
    final raf = await file.open(mode: FileMode.read);

    try {
      for (int i = 0; i < totalChunks; i++) {
        if (outgoing.isCancelled) break;

        while (outgoing.isPaused && !outgoing.isCancelled) {
          await Future.delayed(const Duration(milliseconds: 200));
        }

        final sliceBytes = await raf.read(AppConfig.chunkPayloadSize);
        hasher.update(sliceBytes);
        final crc = Crc32.calculate(sliceBytes);

        final frame = encodeFrame(
          transferId: outgoing.transferId,
          chunkIndex: i,
          payload: sliceBytes,
          crc32: crc,
        );

        webrtc.sendBinaryFrame(peerId, frame);
        outgoing.bytesSent += sliceBytes.length;

        final speed = speedCalc.record(outgoing.bytesSent);
        final pct = (outgoing.bytesSent / outgoing.totalBytes).clamp(0.0, 1.0);

        onProgress?.call(TransferProgressState(
          transferId: outgoing.transferId,
          fileName: meta.fileName,
          fileIndex: fileIndex + 1,
          totalFiles: totalFiles,
          bytesTransferred: outgoing.bytesSent,
          totalBytes: outgoing.totalBytes,
          percent: pct,
          bytesPerSec: speed,
          formattedSpeed: speedCalc.getFormattedSpeed(),
          estimatedRemaining: speedCalc.estimateRemainingTime(outgoing.totalBytes, outgoing.bytesSent),
          currentChunk: i + 1,
          totalChunks: totalChunks,
          status: TransferStatus.transferring,
          direction: TransferDirection.outgoing,
        ));

        // Yield to event loop periodically
        if (i % 32 == 0) {
          await Future.delayed(Duration.zero);
        }
      }
    } finally {
      await raf.close();
    }

    if (outgoing.isCancelled) return;

    final sha256Hash = hasher.digest();

    // Send FILE_COMPLETE with SHA-256
    webrtc.sendControlMessage(peerId, {
      'type': 'FILE_COMPLETE',
      'transferId': outgoing.transferId,
      'fileId': meta.fileId,
      'name': meta.fileName,
      'fileName': meta.fileName,
      'size': meta.fileSize,
      'fileSize': meta.fileSize,
      'sha256': sha256Hash,
    });

    // Await TRANSFER_VERIFIED confirmation from receiver
    final verifyCompleter = Completer<bool>();
    _pendingVerifications[meta.fileId] = verifyCompleter;

    await verifyCompleter.future.timeout(
      const Duration(seconds: 30),
      onTimeout: () => false,
    );
  }

  // ── 3. Receiver: Incoming Handling ─────────────────────────────────────────
  void acceptIncomingTransfer(String transferId) {
    final incoming = _incomingTransfers[transferId];
    if (incoming == null) return;

    incoming.isAccepted = true;
    webrtc.sendControlMessage(incoming.peerId, {
      'type': 'TRANSFER_ACCEPT',
      'transferId': transferId,
      'receiverReady': true,
    });
    onStateChanged?.call(transferId, TransferStatus.transferring, null);
  }

  void rejectIncomingTransfer(String transferId, [String reason = 'Declined by user']) {
    final incoming = _incomingTransfers[transferId];
    if (incoming == null) return;

    webrtc.sendControlMessage(incoming.peerId, {
      'type': 'TRANSFER_REJECT',
      'transferId': transferId,
      'reason': reason,
    });
    onStateChanged?.call(transferId, TransferStatus.failed, reason);
    _cleanupIncoming(transferId);
  }

  void _handleControlMessage(String peerId, dynamic rawMsg) async {
    if (rawMsg is! Map<String, dynamic>) return;
    final type = rawMsg['type'];

    // 1. Incoming TRANSFER_REQUEST
    if (type == 'TRANSFER_REQUEST') {
      final transferId = rawMsg['transferId'] as String? ?? 'tx_${DateTime.now().millisecondsSinceEpoch}';
      final senderName = rawMsg['senderName'] as String? ?? 'Nearby Device';
      final senderPlatform = rawMsg['senderPlatform'] as String? ?? 'Unknown';
      final filesList = (rawMsg['files'] as List?) ?? [];
      final files = filesList.map((f) => TransferFileItem.fromJson(f as Map<String, dynamic>)).toList();
      final totalBytes = (rawMsg['totalBytes'] as num?)?.toInt() ?? 0;

      final incoming = _ActiveIncomingState(
        transferId: transferId,
        peerId: peerId,
        senderName: senderName,
        senderPlatform: senderPlatform,
        files: files,
        totalBytes: totalBytes,
      );
      _incomingTransfers[transferId] = incoming;

      onIncomingRequest?.call(peerId, transferId, senderName, senderPlatform, files, totalBytes);
      return;
    }

    // 2. Sender received TRANSFER_ACCEPT
    if (type == 'TRANSFER_ACCEPT' || type == 'file-accept' || type == 'FILE_ACCEPT') {
      final transferId = rawMsg['transferId'] as String?;
      if (transferId != null && _pendingTransferAccepts.containsKey(transferId)) {
        _pendingTransferAccepts.remove(transferId)?.complete(true);
      }
      return;
    }

    // 3. Sender received TRANSFER_REJECT
    if (type == 'TRANSFER_REJECT' || type == 'file-reject') {
      final transferId = rawMsg['transferId'] as String?;
      if (transferId != null && _pendingTransferAccepts.containsKey(transferId)) {
        _pendingTransferAccepts.remove(transferId)?.complete(false);
      }
      return;
    }

    // 4. Receiver received FILE_START
    if (type == 'FILE_START' || type == 'file-start') {
      final transferId = rawMsg['transferId'] as String? ?? '';
      final incoming = _incomingTransfers[transferId];
      if (incoming == null) return;

      final fileId = rawMsg['fileId'] as String? ?? 'file_0';
      final fileName = rawMsg['fileName'] as String? ?? rawMsg['name'] as String? ?? 'Incoming File';
      final fileSize = (rawMsg['fileSize'] as num?)?.toInt() ?? (rawMsg['size'] as num?)?.toInt() ?? 0;
      final totalChunks = (rawMsg['totalChunks'] as num?)?.toInt() ?? 1;

      // Create a native temporary file for stream writing (O(1) memory)
      final tempFile = await storageService.createTempFile(transferId, fileId);
      final raf = await tempFile.open(mode: FileMode.write);

      incoming.currentFileId = fileId;
      incoming.currentFileName = fileName;
      incoming.currentExpectedSize = fileSize;
      incoming.currentTotalChunks = totalChunks;
      incoming.currentTempFile = tempFile;
      incoming.currentRaf = raf;
      incoming.hasher = StreamingSha256();
      incoming.receivedChunks = 0;
      incoming.receivedBytesForFile = 0;
      return;
    }

    // 5. Receiver received FILE_COMPLETE -> Verify & Save
    if (type == 'FILE_COMPLETE' || type == 'file-complete') {
      final transferId = rawMsg['transferId'] as String? ?? '';
      final incoming = _incomingTransfers[transferId];
      if (incoming == null) return;

      onStateChanged?.call(transferId, TransferStatus.verifying, null);

      await incoming.currentRaf?.flush();
      await incoming.currentRaf?.close();
      incoming.currentRaf = null;

      final senderSha256 = (rawMsg['sha256'] as String? ?? '').toLowerCase();
      final calculatedSha256 = incoming.hasher?.digest() ?? '';

      final isSizeMatch = incoming.receivedBytesForFile == incoming.currentExpectedSize;
      final isHashMatch = senderSha256.isEmpty || senderSha256 == calculatedSha256;

      if (!isSizeMatch || !isHashMatch) {
        final reason = !isSizeMatch
            ? 'Size mismatch: expected ${incoming.currentExpectedSize} bytes, got ${incoming.receivedBytesForFile}'
            : 'Checksum verification failed (SHA-256 mismatch)';

        webrtc.sendControlMessage(peerId, {
          'type': 'FILE_ERROR',
          'transferId': transferId,
          'fileId': incoming.currentFileId,
          'code': !isSizeMatch ? 'SIZE_MISMATCH' : 'CHECKSUM_MISMATCH',
          'reason': reason,
        });

        onStateChanged?.call(transferId, TransferStatus.failed, reason);
        await incoming.currentTempFile?.delete();
        _cleanupIncoming(transferId);
        return;
      }

      onStateChanged?.call(transferId, TransferStatus.saving, null);

      // Save to real destination file
      if (incoming.currentTempFile != null) {
        await storageService.saveToDownloads(
          incoming.currentTempFile!,
          incoming.currentFileName,
        );
      }

      // Send TRANSFER_VERIFIED back to sender
      webrtc.sendControlMessage(peerId, {
        'type': 'TRANSFER_VERIFIED',
        'transferId': transferId,
        'fileId': incoming.currentFileId,
        'verified': true,
        'sha256': calculatedSha256,
        'bytes': incoming.receivedBytesForFile,
      });

      onStateChanged?.call(transferId, TransferStatus.completed, null);
      _cleanupIncoming(transferId);
      return;
    }

    // 6. Sender received TRANSFER_VERIFIED
    if (type == 'TRANSFER_VERIFIED') {
      final fileId = rawMsg['fileId'] as String?;
      if (fileId != null && _pendingVerifications.containsKey(fileId)) {
        _pendingVerifications.remove(fileId)?.complete(true);
      }
      return;
    }
  }

  void _handleBinaryChunk(String peerId, dynamic rawData) async {
    if (rawData is! Uint8List) return;
    final decoded = decodeFrame(rawData);
    if (decoded == null) return;

    if (!decoded.isCrcValid) {
      webrtc.sendControlMessage(peerId, {
        'type': 'FILE_ERROR',
        'transferId': decoded.transferId,
        'chunkIndex': decoded.chunkIndex,
        'code': 'CRC32_MISMATCH',
        'reason': 'CRC32 mismatch on chunk ${decoded.chunkIndex}',
      });
      return;
    }

    final incoming = _incomingTransfers[decoded.transferId];
    if (incoming == null || incoming.currentRaf == null) return;

    // Write chunk sequentially to native disk
    await incoming.currentRaf!.writeFrom(decoded.payload);
    incoming.hasher?.update(decoded.payload);

    incoming.receivedBytesForFile += decoded.payload.length;
    incoming.totalBytesReceived += decoded.payload.length;
    incoming.receivedChunks++;

    // Send periodic FILE_ACK every 64 chunks (~1MB) or on final chunk
    final isFinalChunk = incoming.receivedChunks == incoming.currentTotalChunks;
    if (incoming.receivedChunks % AppConfig.ackBatchSize == 0 || isFinalChunk) {
      webrtc.sendControlMessage(peerId, {
        'type': 'FILE_ACK',
        'transferId': decoded.transferId,
        'fileId': incoming.currentFileId,
        'chunkIndex': decoded.chunkIndex,
        'highestContiguousChunk': decoded.chunkIndex,
        'receivedBytes': incoming.receivedBytesForFile,
      });
    }

    final speed = incoming.speedCalc.record(incoming.totalBytesReceived);
    final totalExpected = incoming.totalBytes > 0 ? incoming.totalBytes : 1;
    final pct = (incoming.totalBytesReceived / totalExpected).clamp(0.0, 1.0);

    onProgress?.call(TransferProgressState(
      transferId: decoded.transferId,
      fileName: incoming.currentFileName,
      bytesTransferred: incoming.totalBytesReceived,
      totalBytes: incoming.totalBytes,
      percent: pct,
      bytesPerSec: speed,
      formattedSpeed: incoming.speedCalc.getFormattedSpeed(),
      estimatedRemaining: incoming.speedCalc.estimateRemainingTime(incoming.totalBytes, incoming.totalBytesReceived),
      currentChunk: incoming.receivedChunks,
      totalChunks: incoming.currentTotalChunks,
      status: TransferStatus.transferring,
      direction: TransferDirection.incoming,
      remoteDeviceName: incoming.senderName,
      remotePlatform: incoming.senderPlatform,
    ));
  }

  void cancelTransfer(String transferId) {
    final outgoing = _outgoingTransfers[transferId];
    if (outgoing != null) {
      outgoing.isCancelled = true;
      webrtc.sendControlMessage(outgoing.peerId, {
        'type': 'TRANSFER_CANCEL',
        'transferId': transferId,
      });
      _outgoingTransfers.remove(transferId);
    }

    final incoming = _incomingTransfers[transferId];
    if (incoming != null) {
      webrtc.sendControlMessage(incoming.peerId, {
        'type': 'TRANSFER_CANCEL',
        'transferId': transferId,
      });
      _cleanupIncoming(transferId);
    }

    onStateChanged?.call(transferId, TransferStatus.cancelled, 'Cancelled by user');
  }

  void _cleanupIncoming(String transferId) async {
    final incoming = _incomingTransfers.remove(transferId);
    if (incoming?.currentRaf != null) {
      try {
        await incoming!.currentRaf!.close();
      } catch (e) {
        // Ignored close error during cleanup
      }
    }
  }
}

class DecodedFrame {
  final String transferId;
  final int chunkIndex;
  final Uint8List payload;
  final bool isCrcValid;

  DecodedFrame({
    required this.transferId,
    required this.chunkIndex,
    required this.payload,
    required this.isCrcValid,
  });
}

class _ActiveOutgoingState {
  final String transferId;
  final String peerId;
  final List<File> files;
  final List<TransferFileItem> manifest;
  final int totalBytes;
  int bytesSent = 0;
  bool isPaused = false;
  bool isCancelled = false;

  _ActiveOutgoingState({
    required this.transferId,
    required this.peerId,
    required this.files,
    required this.manifest,
    required this.totalBytes,
  });
}

class _ActiveIncomingState {
  final String transferId;
  final String peerId;
  final String senderName;
  final String senderPlatform;
  final List<TransferFileItem> files;
  final int totalBytes;

  bool isAccepted = false;
  String currentFileId = '';
  String currentFileName = 'Incoming File';
  int currentExpectedSize = 0;
  int currentTotalChunks = 1;
  int receivedBytesForFile = 0;
  int totalBytesReceived = 0;
  int receivedChunks = 0;

  File? currentTempFile;
  RandomAccessFile? currentRaf;
  StreamingSha256? hasher;
  final RollingSpeedCalculator speedCalc = RollingSpeedCalculator();

  _ActiveIncomingState({
    required this.transferId,
    required this.peerId,
    required this.senderName,
    required this.senderPlatform,
    required this.files,
    required this.totalBytes,
  });
}
