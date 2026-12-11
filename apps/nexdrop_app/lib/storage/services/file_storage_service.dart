import 'dart:io';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import '../../core/platform/platform_info.dart';
import '../../core/utils/filename_sanitizer.dart';

class FileStorageService {
  Directory? _downloadsDir;

  Future<void> init() async {
    if (PlatformInfo.isWeb) {
      return;
    }
    try {
      if (PlatformInfo.isDesktop) {
        _downloadsDir = await getDownloadsDirectory();
      } else {
        // Android and iOS application documents / download directory
        _downloadsDir = await getApplicationDocumentsDirectory();
      }
    } catch (e) {
      try {
        _downloadsDir = await getTemporaryDirectory();
      } catch (_) {}
    }
  }

  Future<File> createTempFile(String transferId, String fileId) async {
    final tempDir = await getTemporaryDirectory();
    final dir = Directory(p.join(tempDir.path, 'nexdrop_incoming'));
    if (!await dir.exists()) {
      await dir.create(recursive: true);
    }
    return File(p.join(dir.path, '${transferId}_$fileId.part'));
  }

  Future<File> saveToDownloads(File tempFile, String originalFileName) async {
    if (_downloadsDir == null) {
      await init();
    }

    final targetDir = _downloadsDir ?? await getApplicationDocumentsDirectory();
    final finalFile = await FilenameSanitizer.resolveUniqueDestination(
      targetDir.path,
      originalFileName,
    );

    // Atomic move or copy
    await tempFile.copy(finalFile.path);
    try {
      await tempFile.delete();
    } catch (e) {
      // Ignored temp file delete error
    }

    return finalFile;
  }

  String get downloadPath {
    if (PlatformInfo.isWeb) {
      return 'Web Preview (Native downloads available on app)';
    }
    return _downloadsDir?.path ?? 'Downloads';
  }
}
