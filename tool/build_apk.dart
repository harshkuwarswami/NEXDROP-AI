#!/usr/bin/env dart

import 'dart:io';

void main(List<String> args) async {
  final isDebug = args.contains('--debug');
  final isHelp = args.contains('--help') || args.contains('-h');

  if (isHelp) {
    print('''
NexDrop Android APK Export Tool
================================
Usage:
  dart run tool/build_apk.dart [options]
  ./tool/build_apk.sh [options]

Options:
  --release      Build optimized release APK (Default)
  --debug        Build fast debug APK
  --open         Open the export folder after successful build
  --help, -h     Show this help message
''');
    exit(0);
  }

  final buildType = isDebug ? 'debug' : 'release';
  print('\n==============================================');
  print('  NEXDROP ANDROID APK EXPORT SYSTEM');
  print('  Target Build: ${buildType.toUpperCase()}');
  print('==============================================\n');

  // 1. Resolve Project Root & Flutter App Directory
  final scriptDir = File(Platform.script.toFilePath()).parent;
  Directory projectRoot;
  Directory flutterAppDir;

  if (File('${Directory.current.path}/pubspec.yaml').existsSync()) {
    flutterAppDir = Directory.current;
    projectRoot = flutterAppDir.parent.path.endsWith('apps')
        ? flutterAppDir.parent.parent
        : flutterAppDir;
  } else if (Directory('${Directory.current.path}/apps/nexdrop_app').existsSync()) {
    projectRoot = Directory.current;
    flutterAppDir = Directory('${projectRoot.path}/apps/nexdrop_app');
  } else if (scriptDir.parent.path.endsWith('apps/nexdrop_app')) {
    flutterAppDir = scriptDir.parent;
    projectRoot = flutterAppDir.parent.parent;
  } else {
    projectRoot = scriptDir.parent;
    flutterAppDir = Directory('${projectRoot.path}/apps/nexdrop_app');
  }

  print('📁 Project Root: ${projectRoot.path}');
  print('📱 Flutter App:  ${flutterAppDir.path}');

  // 2. Read App Version from pubspec.yaml
  final pubspecFile = File('${flutterAppDir.path}/pubspec.yaml');
  if (!pubspecFile.existsSync()) {
    print('❌ Error: pubspec.yaml not found at ${pubspecFile.path}');
    exit(1);
  }

  final pubspecContent = pubspecFile.readAsStringSync();
  final versionMatch = RegExp(r'^version:\s*([^\s]+)', multiLine: true).firstMatch(pubspecContent);
  final fullVersion = versionMatch?.group(1) ?? '1.0.0+1';
  final versionParts = fullVersion.split('+');
  final appVersion = versionParts[0];
  final buildNumber = versionParts.length > 1 ? versionParts[1] : '1';

  print('🏷️  App Version:  $appVersion (Build $buildNumber)');

  // 3. Verify Flutter is available
  print('\n🔍 Verifying Flutter toolchain...');
  final flutterCmd = Platform.isWindows ? 'flutter.bat' : 'flutter';
  try {
    final doctorResult = await Process.run(flutterCmd, ['--version']);
    if (doctorResult.exitCode != 0) {
      print('❌ Flutter command failed: ${doctorResult.stderr}');
      exit(1);
    }
    final firstLine = (doctorResult.stdout as String).split('\n').first.trim();
    print('   ✓ $firstLine');
  } catch (e) {
    print('❌ Error: Flutter executable not found in PATH: $e');
    exit(1);
  }

  // 4. Execute Flutter Build APK
  final buildArgs = ['build', 'apk', isDebug ? '--debug' : '--release'];
  print('\n⚙️  Running: flutter ${buildArgs.join(' ')}');
  print('   (Compiling Android Native libraries, C++ & Java code...)');

  final stopwatch = Stopwatch()..start();
  final process = await Process.start(
    flutterCmd,
    buildArgs,
    workingDirectory: flutterAppDir.path,
    mode: ProcessStartMode.inheritStdio,
  );

  final exitCode = await process.exitCode;
  stopwatch.stop();

  if (exitCode != 0) {
    print('\n❌ APK Build Failed with exit code $exitCode');
    exit(exitCode);
  }

  // 5. Locate Generated APK
  final sourceApkName = isDebug ? 'app-debug.apk' : 'app-release.apk';
  final sourceApk = File('${flutterAppDir.path}/build/app/outputs/flutter-apk/$sourceApkName');

  if (!sourceApk.existsSync()) {
    print('\n❌ Build succeeded but expected APK was not found at:');
    print('   ${sourceApk.path}');
    exit(1);
  }

  final fileSizeInBytes = sourceApk.lengthSync();
  final fileSizeInMB = (fileSizeInBytes / (1024 * 1024)).toStringAsFixed(1);

  // 6. Copy to Project Export Directory
  final exportDir = Directory('${projectRoot.path}/exports/android');
  if (!exportDir.existsSync()) {
    exportDir.createSync(recursive: true);
  }

  // Also create export directory inside apps/nexdrop_app/exports/android for symmetry
  final appExportDir = Directory('${flutterAppDir.path}/exports/android');
  if (!appExportDir.existsSync()) {
    appExportDir.createSync(recursive: true);
  }

  final exportFileName = 'NexDrop-$fullVersion-$buildType.apk';
  final destinationFile = File('${exportDir.path}/$exportFileName');
  final appDestinationFile = File('${appExportDir.path}/$exportFileName');

  sourceApk.copySync(destinationFile.path);
  sourceApk.copySync(appDestinationFile.path);

  // 7. Output Final Success Summary
  print('\n==============================================');
  print('  ✓ ANDROID APK GENERATED SUCCESSFULLY');
  print('==============================================');
  print('  App:        NexDrop');
  print('  Version:    $appVersion');
  print('  Build:      $buildNumber');
  print('  Type:       ${isDebug ? "Debug" : "Release"}');
  print('  APK Size:   $fileSizeInMB MB ($fileSizeInBytes bytes)');
  print('  File:       $exportFileName');
  print('  Location:   ${destinationFile.path}');
  print('  Local Copy: ${appDestinationFile.path}');
  print('  Duration:   ${stopwatch.elapsed.inSeconds}s');
  print('==============================================\n');

  // 8. Open Folder if requested
  if (args.contains('--open')) {
    openExportFolder(exportDir.path);
  } else {
    print('💡 Tip: Run with --open to automatically reveal the APK in file manager.');
  }
}

void openExportFolder(String path) {
  print('📂 Opening output folder: $path');
  try {
    if (Platform.isMacOS) {
      Process.run('open', [path]);
    } else if (Platform.isWindows) {
      Process.run('explorer', [path]);
    } else if (Platform.isLinux) {
      Process.run('xdg-open', [path]);
    }
  } catch (e) {
    print('⚠️ Could not open folder automatically: $e');
  }
}
