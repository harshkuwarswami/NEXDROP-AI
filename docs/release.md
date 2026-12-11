# NexDrop Release & Distribution Guide

Instructions for packaging and distributing NexDrop for Android, iOS, iPadOS, macOS, and Windows.

---

## 1. Android Release

### Generate Keystore
```bash
keytool -genkey -v -keystore nexdrop-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias nexdrop
```

### Build APK / AAB
```bash
cd apps/nexdrop_app
# Build signed App Bundle for Google Play
flutter build appbundle --release

# Build standalone APK
flutter build apk --release
```

---

## 2. iOS & iPadOS Release

### Xcode Configuration
1. Open `apps/nexdrop_app/ios` in Xcode.
2. Select target `Runner` -> Signing & Capabilities.
3. Select your Apple Developer Team and Provisioning Profile.
4. Set Bundle Identifier to `com.nexdrop.app`.

### Build IPA
```bash
flutter build ipa --release
```

---

## 3. macOS Release

### Notarization & App Store
1. Open `apps/nexdrop_app/macos` in Xcode.
2. Verify Sandboxing entitlements in `Release.entitlements`.
3. Build signed application:
```bash
flutter build macos --release
```

---

## 4. Windows Release

### MSIX Package
```bash
flutter build windows --release
```
The output executable will be placed in `build/windows/x64/runner/Release/`.
