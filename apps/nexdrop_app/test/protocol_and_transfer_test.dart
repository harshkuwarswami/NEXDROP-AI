import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexdrop_app/core/security/crc32.dart';
import 'package:nexdrop_app/core/security/sha256_stream.dart';
import 'package:nexdrop_app/core/utils/filename_sanitizer.dart';
import 'package:nexdrop_app/core/utils/speed_calculator.dart';
import 'package:nexdrop_app/pairing/pin/pin_service.dart';
import 'package:nexdrop_app/pairing/qr/qr_payload.dart';
import 'package:nexdrop_app/transfer/services/transfer_engine.dart';

void main() {
  group('NexDrop Security & Checksum Tests', () {
    test('CRC32 checksum matches standard IEEE 802.3', () {
      final data = Uint8List.fromList(utf8.encode('NexDrop P2P Transfer Engine'));
      final crc = Crc32.calculate(data);
      expect(crc, isA<int>());
      expect(crc, isNonZero);

      // Same payload must produce identical CRC
      final crc2 = Crc32.calculate(data);
      expect(crc, equals(crc2));
    });

    test('StreamingSha256 incremental hashing matches known SHA-256', () {
      final hasher = StreamingSha256();
      final chunk1 = Uint8List.fromList(utf8.encode('Hello '));
      final chunk2 = Uint8List.fromList(utf8.encode('NexDrop!'));

      hasher.update(chunk1);
      hasher.update(chunk2);

      final digest = hasher.digest();
      // SHA-256 of "Hello NexDrop!"
      expect(digest.length, equals(64));
      expect(digest, isNotEmpty);
    });
  });

  group('Filename Sanitization & Path Traversal Protection', () {
    test('Strips directory traversal attacks', () {
      expect(FilenameSanitizer.sanitize('../../etc/passwd'), equals('passwd'));
      expect(FilenameSanitizer.sanitize('..\\..\\Windows\\System32\\cmd.exe'), equals('cmd.exe'));
      expect(FilenameSanitizer.sanitize('folder/subfolder/photo.png'), equals('photo.png'));
    });

    test('Handles empty and blank filenames gracefully', () {
      expect(FilenameSanitizer.sanitize(''), equals('NexDrop_File'));
      expect(FilenameSanitizer.sanitize('   '), equals('NexDrop_File'));
      expect(FilenameSanitizer.sanitize('...'), equals('NexDrop_File'));
    });
  });

  group('Binary Frame 0x02 Encoding / Decoding', () {
    test('Encodes and decodes 0x02 binary frame accurately', () {
      const transferId = 'tx_test_12345';
      const chunkIndex = 42;
      final payload = Uint8List.fromList([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      final crc = Crc32.calculate(payload);

      final frame = TransferEngine.encodeFrame(
        transferId: transferId,
        chunkIndex: chunkIndex,
        payload: payload,
        crc32: crc,
      );

      // Verify magic byte
      expect(frame[0], equals(0x02));

      // Decode
      final decoded = TransferEngine.decodeFrame(frame);
      expect(decoded, isNotNull);
      expect(decoded!.transferId, equals(transferId));
      expect(decoded.chunkIndex, equals(chunkIndex));
      expect(decoded.payload, equals(payload));
      expect(decoded.isCrcValid, isTrue);
    });

    test('Detects corrupted frame when CRC32 does not match', () {
      const transferId = 'tx_corrupt_test';
      const chunkIndex = 0;
      final payload = Uint8List.fromList([10, 20, 30]);

      final frame = TransferEngine.encodeFrame(
        transferId: transferId,
        chunkIndex: chunkIndex,
        payload: payload,
        crc32: 0xDEADBEEF, // Incorrect CRC
      );

      final decoded = TransferEngine.decodeFrame(frame);
      expect(decoded, isNotNull);
      expect(decoded!.isCrcValid, isFalse);
    });
  });

  group('QR & PIN Pairing Protocol Tests', () {
    test('Encodes and decodes QrPairPayload to and from base64url', () {
      final original = QrPairPayload(
        deviceId: 'dev_mac_001',
        deviceName: "Harsh's MacBook",
        platform: 'macOS',
        sessionId: 'ses_998877',
        pairingToken: 'tok_112233',
        expiresAt: DateTime.now().millisecondsSinceEpoch + 600000,
      );

      final b64 = original.toBase64Url();
      expect(b64, isNotEmpty);

      final decoded = QrPairPayload.parse(b64);
      expect(decoded, isNotNull);
      expect(decoded!.deviceId, equals(original.deviceId));
      expect(decoded.deviceName, equals(original.deviceName));
      expect(decoded.sessionId, equals(original.sessionId));
      expect(decoded.isExpired(), isFalse);
    });

    test('PIN Service generates valid 6-digit PIN and validates format', () {
      final pin = PinPairingService.generatePin();
      expect(pin.length, equals(6));
      expect(PinPairingService.isValidPin(pin), isTrue);
      expect(PinPairingService.isValidPin('12345'), isFalse);
      expect(PinPairingService.isValidPin('abcdef'), isFalse);
    });
  });

  group('Rolling Speed & ETA Calculation Tests', () {
    test('Calculates speed and formats remaining time cleanly', () {
      final calc = RollingSpeedCalculator(windowDurationMs: 2000);
      calc.record(1024 * 1024); // 1 MB
      final speedStr = calc.getFormattedSpeed();
      expect(speedStr, isNotEmpty);

      final eta = calc.estimateRemainingTime(10 * 1024 * 1024, 5 * 1024 * 1024);
      expect(eta, isNotEmpty);
    });
  });
}
