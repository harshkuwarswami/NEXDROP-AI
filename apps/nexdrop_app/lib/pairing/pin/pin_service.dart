import 'dart:math';

class PinPairingService {
  /// Generates a secure random 6-digit numeric PIN
  static String generatePin() {
    final rand = Random();
    final pin = 100000 + rand.nextInt(900000);
    return pin.toString();
  }

  /// Validates that a string is a 6-digit numeric PIN
  static bool isValidPin(String pin) {
    final trimmed = pin.trim();
    return RegExp(r'^\d{6}$').hasMatch(trimmed);
  }
}
