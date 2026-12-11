# NexDrop Platform Support & Permissions

This document covers supported operating systems, capability matrices, required permissions, and build instructions for NexDrop.

---

## 1. Platform Matrix

| Target Platform | Min OS Version | WebRTC Support | Background Transfer | Storage Target | Status |
|---|---|---|---|---|---|
| **Android** | Android 10 (API 29+) | Native (`flutter_webrtc`) | Foreground Service with notification | Downloads / MediaStore | Configured |
| **iOS** | iOS 14.0+ | Native (`flutter_webrtc`) | Limited Background Task | App Sandbox Documents | Configured |
| **iPadOS** | iPadOS 14.0+ | Native (`flutter_webrtc`) | Limited Background Task | App Sandbox Documents | Configured |
| **macOS** | macOS 11.0 (Big Sur)+ | Native (`flutter_webrtc`) | Unrestricted background execution | `~/Downloads` | Configured & Verified |
| **Windows** | Windows 10+ (64-bit) | Native (`flutter_webrtc`) | Unrestricted background execution | `%USERPROFILE%\Downloads` | Configured |

---

## 2. Required Permissions by Platform

### Android (`AndroidManifest.xml`)
```xml
<!-- Internet & Network -->
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
<uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />

<!-- Camera (QR Scanning) -->
<uses-permission android:name="android.permission.CAMERA" />

<!-- Foreground Service for Uninterrupted File Transfers -->
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

<!-- Storage (Scoped Storage for Android 10+) -->
<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />
<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />
```

### iOS / iPadOS (`Info.plist`)
```xml
<!-- Local Network Discovery -->
<key>NSLocalNetworkUsageDescription</key>
<string>NexDrop needs local network access to discover nearby devices for P2P file transfers.</string>

<!-- Camera for QR Scanning -->
<key>NSCameraUsageDescription</key>
<string>NexDrop requires camera access to scan QR codes for device pairing.</string>

<!-- Photo Library Access for Media Sharing -->
<key>NSPhotoLibraryUsageDescription</key>
<string>NexDrop requires photo library access to allow you to select photos and videos to transfer.</string>
<key>NSPhotoLibraryAddUsageDescription</key>
<string>NexDrop requires permission to save received photos and videos to your library.</string>

<!-- Bonjour Services for Discovery -->
<key>NSBonjourServices</key>
<array>
  <string>_nexdrop._tcp</string>
</array>
```

### macOS (`DebugProfile.entitlements` & `Release.entitlements`)
```xml
<dict>
  <key>com.apple.security.app-sandbox</key>
  <true/>
  <key>com.apple.security.network.client</key>
  <true/>
  <key>com.apple.security.network.server</key>
  <true/>
  <key>com.apple.security.files.user-selected.read-write</key>
  <true/>
  <key>com.apple.security.files.downloads.read-write</key>
  <true/>
  <key>com.apple.security.device.camera</key>
  <true/>
</dict>
```

---

## 3. Platform Build Commands

### Android
```bash
# Debug APK
flutter build apk --debug

# Release App Bundle
flutter build appbundle --release
```

### iOS / iPadOS
```bash
# Build iOS Release
flutter build ipa --no-codesign
```

### macOS
```bash
# Build macOS Release
flutter build macos --release
```

### Windows
```bash
# Build Windows Release
flutter build windows --release
```
