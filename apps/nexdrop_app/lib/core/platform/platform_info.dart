import 'package:flutter/foundation.dart';

/// Platform-safe abstraction for environment and operating system detection.
/// Safe for use on Android, iOS, iPadOS, macOS, Windows, Linux, and Web preview.
class PlatformInfo {
  /// Whether the app is running in a web browser.
  static bool get isWeb => kIsWeb;

  /// Whether the app is running natively on Android.
  static bool get isAndroid => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  /// Whether the app is running natively on iOS (iPhone / iPad).
  static bool get isIOS => !kIsWeb && defaultTargetPlatform == TargetPlatform.iOS;

  /// Whether the app is running natively on macOS.
  static bool get isMacOS => !kIsWeb && defaultTargetPlatform == TargetPlatform.macOS;

  /// Whether the app is running natively on Windows.
  static bool get isWindows => !kIsWeb && defaultTargetPlatform == TargetPlatform.windows;

  /// Whether the app is running natively on Linux.
  static bool get isLinux => !kIsWeb && defaultTargetPlatform == TargetPlatform.linux;

  /// Whether the app is running on a desktop operating system (macOS, Windows, Linux).
  static bool get isDesktop => isMacOS || isWindows || isLinux;

  /// Whether the app is running on a mobile operating system (Android, iOS).
  static bool get isMobile => isAndroid || isIOS;

  /// Safe platform identifier string for signaling, peer identification, and UI.
  /// Returns 'Web', 'Android', 'iOS', 'macOS', 'Windows', or 'Linux'.
  static String get currentPlatform {
    if (kIsWeb) return 'Web';
    switch (defaultTargetPlatform) {
      case TargetPlatform.android:
        return 'Android';
      case TargetPlatform.iOS:
        return 'iOS';
      case TargetPlatform.macOS:
        return 'macOS';
      case TargetPlatform.windows:
        return 'Windows';
      case TargetPlatform.linux:
        return 'Linux';
      default:
        return 'Unknown';
    }
  }

  /// Descriptive platform summary for UI settings and headers.
  static String get platformDescription {
    if (kIsWeb) return 'Web Preview (Browser)';
    return currentPlatform;
  }
}
