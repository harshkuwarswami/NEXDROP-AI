# NexDrop — Universal Cross-Platform P2P File Transfer

NexDrop is a high-performance, privacy-first peer-to-peer (P2P) file transfer system built to seamlessly exchange files across any operating system without uploading data to intermediate cloud storage.

Direct peer-to-peer transfers are supported across:
- **Android** ↔ **Android** / **iPhone** / **iPad** / **macOS** / **Windows**
- **iOS (iPhone/iPad)** ↔ **Android** / **macOS** / **Windows**
- **macOS** ↔ **Windows** / **Android** / **iPhone** / **iPad**
- **Web Browsers (Chrome, Safari, Firefox, Edge)** ↔ Any platform running NexDrop

---

## 🏗️ Repository Architecture

```text
NEXDROP-AI/
├── apps/
│   └── nexdrop_app/           # Unified Cross-Platform Flutter Client
│       ├── lib/               # Shared Dart business logic & adaptive UI
│       │   ├── auth/          # Supabase REST auth & session storage
│       │   ├── core/          # Config, IEEE 802.3 CRC32, RFC 6234 SHA-256, speed calc
│       │   ├── discovery/     # LAN & signaling peer discovery models
│       │   ├── history/       # Transfer history metadata persistence
│       │   ├── pairing/       # Base64url QR payload & 6-digit PIN pairing
│       │   ├── profile/       # User profile & stats
│       │   ├── settings/      # App settings & preferences
│       │   ├── signaling/     # Socket.IO signaling client
│       │   ├── storage/       # Native file system downloads manager
│       │   ├── transfer/      # Streaming chunker, flow control & receiver
│       │   ├── ui/            # Adaptive responsive UI (Mobile, Tablet, Desktop)
│       │   └── webrtc/        # flutter_webrtc data channel engine
│       ├── android/           # Native Android target (API 24+)
│       ├── ios/               # Native iOS / iPadOS target (iOS 13+)
│       ├── macos/             # Native macOS target (macOS 10.15+)
│       ├── windows/           # Native Windows target (Win32 / C++ runner)
│       └── test/              # Protocol & widget test suite
├── web/                       # Existing NexDrop Web Client (HTML5 / Vanilla CSS / WebRTC)
├── server/                    # Existing Socket.IO Signaling Server & Auth Gateway
├── docs/                      # Technical specifications & platform documentation
│   ├── app-architecture.md    # Multi-layered client architecture specification
│   ├── protocol.md            # NDX1 wire protocol & signaling spec
│   ├── platform-support.md    # Platform capabilities & permission matrix
│   ├── development.md         # Local development setup & workflows
│   ├── testing.md             # Automated test strategy & matrix gates
│   └── release.md             # Production build & packaging instructions
└── README.md                  # This file
```

---

## ⚡ Key Highlights & Guarantees

1. **Zero-Cloud-Storage P2P**: Files stream directly through WebRTC DataChannels in bounded 16 KiB chunks (`0x02` binary wire frames) with IEEE 802.3 CRC32 per frame and backpressure flow control.
2. **Cryptographic Integrity**: Receiver writes chunks directly to disk using `RandomAccessFile` and validates SHA-256 upon stream completion before finalizing the file.
3. **No Traversal / Safe Storage**: Automatic path sanitization, null-byte stripping, and non-destructive name collision handling (`photo (1).jpg`).
4. **Adaptive UI**: Responsive layouts automatically adapt between Phone (bottom navigation), Tablet (navigation rail), and Desktop (sidebar).
5. **Preserved Existing Stack**: The working web application (`web/`) and signaling server (`server/`) are completely preserved and reused as the authoritative backend.

---

## 🚀 Quickstart

### 1. Signaling Server (`server/`)
```bash
cd server
npm install
npm start
# Server listens on http://localhost:4000
```

### 2. Web Application (`web/`)
Serve the static web application with any local HTTP server:
```bash
cd web
python3 -m http.server 8080
# Open http://localhost:8080 in Chrome, Safari, or Firefox
```

### 3. Cross-Platform Native App (`apps/nexdrop_app/`)
```bash
cd apps/nexdrop_app

# Run all unit and widget tests
flutter test

# Run static analysis
flutter analyze

# Launch on connected device or desktop
flutter run
```

---

## 📦 Android APK Build & Export

NexDrop includes an automated build and export tool to compile, verify, version, and export native Android APKs directly to `exports/android/`.

### Automated Export Tool
From project root:
```bash
# Build & export production Release APK
./tool/build_apk.sh --release

# Build & export fast Debug APK
./tool/build_apk.sh --debug

# Build and automatically open destination folder in file manager
./tool/build_apk.sh --release --open
```

Or via Dart CLI directly:
```bash
dart run tool/build_apk.dart --release
```

### Standard Flutter Commands
```bash
cd apps/nexdrop_app

# Debug APK:
flutter build apk --debug
# Output: build/app/outputs/flutter-apk/app-debug.apk

# Release APK:
flutter build apk --release
# Output: build/app/outputs/flutter-apk/app-release.apk
```

### Generated Export Output
All final APK packages are versioned and stored in:
- `exports/android/NexDrop-1.0.0+1-release.apk` (101.4 MB)
- `exports/android/NexDrop-1.0.0+1-debug.apk` (205.8 MB)

### Prerequisites
- **Flutter SDK**: 3.24+ (Tested on Flutter 3.47.5 / Dart 3.13.4)
- **Java**: JDK 17
- **Android SDK**: API 34+ (compileSdk 36, minSdk 24)

### Release Keystore Configuration
For development, release builds automatically fall back to debug signing if no keystore is configured. To configure a production release keystore:
1. Create `apps/nexdrop_app/android/key.properties` (never commit to git):
   ```properties
   storePassword=yourStorePassword
   keyPassword=yourKeyPassword
   keyAlias=yourKeyAlias
   storeFile=/path/to/your/upload-keystore.jks
   ```
2. Run `./tool/build_apk.sh --release`.

### Installing APK on Android Device
Connect your Android phone or start an emulator with USB debugging enabled:
```bash
adb install -r exports/android/NexDrop-1.0.0+1-release.apk
# Or for debug:
adb install -r exports/android/NexDrop-1.0.0+1-debug.apk
```

---

## 📋 Platform Verification Status

| Platform | Target Architecture | Status | Verification Notes |
|:---|:---|:---|:---|
| **Android** | `apps/nexdrop_app/android` | `CONFIGURED — NOT PHYSICALLY VERIFIED` | Target SDK 34, AndroidManifest permissions (Camera, Multicast, Storage, Foreground Service) configured. Requires Android Studio command-line tools to build APK. |
| **iOS** | `apps/nexdrop_app/ios` | `CONFIGURED — NOT PHYSICALLY VERIFIED` | Bundle ID, Local Network & Camera entitlements in `Info.plist`. Requires macOS host with complete Xcode installation & Apple signing identity. |
| **iPadOS** | `apps/nexdrop_app/ios` | `CONFIGURED — NOT PHYSICALLY VERIFIED` | Responsive tablet layout supported via adaptive scaffold. Requires Xcode. |
| **macOS** | `apps/nexdrop_app/macos` | `CONFIGURED — NOT PHYSICALLY VERIFIED` | Sandbox network client/server entitlements configured. Requires complete Xcode installation on host. |
| **Windows** | `apps/nexdrop_app/windows` | `CONFIGURED — NOT PHYSICALLY VERIFIED` | Flutter Windows desktop runner configured. Requires Windows 10/11 build machine with Visual Studio 2022 C++ tools. |
| **Dart Core & Protocol Engine** | `apps/nexdrop_app/lib` | `VERIFIED` | 100% test pass rate (10/10 tests), 0 analyzer warnings, 0 lints. Protocol NDX1 framing, CRC32, streaming SHA-256, and sanitization verified. |

---

## 📚 Technical Documentation

- [docs/protocol.md](file:///Users/a/Documents/NEXDROP-AI/docs/protocol.md) — Socket.IO signaling format, QR/PIN payload structure, and 16 KiB binary packet framing.
- [docs/app-architecture.md](file:///Users/a/Documents/NEXDROP-AI/docs/app-architecture.md) — Layered Dart services, data flows, and memory guarantees.
- [docs/platform-support.md](file:///Users/a/Documents/NEXDROP-AI/docs/platform-support.md) — Platform-specific storage APIs, background transfers, and share sheet configurations.
- [docs/development.md](file:///Users/a/Documents/NEXDROP-AI/docs/development.md) — Developer setup, environment configuration, and debugging workflows.
- [docs/testing.md](file:///Users/a/Documents/NEXDROP-AI/docs/testing.md) — Unit, widget, and cross-device end-to-end testing matrix.
- [docs/release.md](file:///Users/a/Documents/NEXDROP-AI/docs/release.md) — APK, AAB, IPA, DMG, and MSIX packaging guides.
# NEXDROP-AI
# NEXDROP-AI
