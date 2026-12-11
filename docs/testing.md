# NexDrop Testing & Verification Strategy

This document outlines the automated unit testing, integration testing, and real device matrix verification procedures for NexDrop.

---

## 1. Automated Unit & Integration Tests

From `apps/nexdrop_app`:

```bash
flutter test
```

Key test suites:
- **Device Identity**: Tests device ID generation, hostname detection, and platform capability tagging.
- **Wire Protocol**: Validates 0x02 magic framing, header serialization/deserialization, CRC32 calculations, and chunk boundary checks.
- **Streaming Chunker**: Tests memory-safe file slicing into 16 KiB chunks with backpressure simulation.
- **Checksum Verification**: Validates RFC 6234 incremental SHA-256 calculation matches file hash upon transfer completion.
- **Path Sanitization**: Tests protection against path traversal (`../../../etc/passwd`, Windows drive absolute paths, illegal filename chars).
- **Session & PIN Pairing**: Tests 6-digit PIN validation and QR payload encoding/decoding.

---

## 2. Real-Device Interoperability Matrix

| From \ To | Android | iPhone | iPad | Windows | macOS | Web Browser |
|---|---|---|---|---|---|---|
| **Android** | Test | Test | Test | Test | Test | Test |
| **iPhone** | Test | Test | Test | Test | Test | Test |
| **iPad** | Test | Test | Test | Test | Test | Test |
| **Windows** | Test | Test | Test | Test | Test | Test |
| **macOS** | Test | Test | Test | Test | Test | Test |
| **Web Browser** | Test | Test | Test | Test | Test | Test |

---

## 3. Verification Acceptance Gates

Before marking any release or transfer as verified:
1. Expected byte count == Received byte count.
2. All chunks accounted for sequentially.
3. Checksum verification (SHA-256) matches sender.
4. File is flushed and confirmed written to physical non-volatile storage.
