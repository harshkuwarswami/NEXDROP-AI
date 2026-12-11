import 'dart:convert';
import 'dart:typed_data';
import 'package:crypto/crypto.dart';

class _DigestSink implements Sink<Digest> {
  Digest? value;

  @override
  void add(Digest data) {
    value = data;
  }

  @override
  void close() {}
}

/// Memory-safe incremental streaming SHA-256 hasher.
/// Processes chunks in O(1) RAM without buffering the entire file into memory.
class StreamingSha256 {
  final _DigestSink _output = _DigestSink();
  late final ByteConversionSink _input;

  StreamingSha256() {
    _input = sha256.startChunkedConversion(_output);
  }

  void update(Uint8List chunk) {
    _input.add(chunk);
  }

  String digest() {
    _input.close();
    return (_output.value?.toString() ?? '').toLowerCase();
  }
}
