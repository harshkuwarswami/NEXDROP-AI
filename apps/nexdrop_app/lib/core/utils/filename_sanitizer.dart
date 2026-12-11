import 'dart:io';
import 'package:path/path.dart' as p;

class FilenameSanitizer {
  /// Strips directory traversals, null bytes, backslashes, and dangerous characters.
  static String sanitize(String rawFileName) {
    if (rawFileName.trim().isEmpty) {
      return 'NexDrop_File';
    }

    // Normalize Windows and Unix path separators before taking basename
    final normalized = rawFileName.replaceAll('\\', '/');
    String safe = p.posix.basename(normalized);

    // Remove control characters, null bytes, and path delimiters
    safe = safe.replaceAll(RegExp(r'[\x00-\x1F\x7F/\\:]'), '_');

    // Prevent hidden files and double dots
    safe = safe.replaceAll(RegExp(r'^\.+'), '');
    safe = safe.replaceAll('..', '_');

    if (safe.trim().isEmpty) {
      safe = 'NexDrop_File';
    }

    return safe;
  }

  /// Resolves non-destructive duplicate file names (e.g. photo.jpg -> photo (1).jpg).
  static Future<File> resolveUniqueDestination(String directoryPath, String fileName) async {
    final cleanName = sanitize(fileName);
    final ext = p.extension(cleanName);
    final baseWithoutExt = p.basenameWithoutExtension(cleanName);

    File candidate = File(p.join(directoryPath, cleanName));
    int counter = 1;

    while (await candidate.exists()) {
      final newName = '$baseWithoutExt ($counter)$ext';
      candidate = File(p.join(directoryPath, newName));
      counter++;
    }

    return candidate;
  }
}
