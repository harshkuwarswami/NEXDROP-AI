# NexDrop Development Guide

This guide describes how to run and develop the NexDrop cross-platform ecosystem locally.

---

## 1. Prerequisites

- **Node.js**: v18+ (tested on v20+)
- **Flutter SDK**: 3.24+ (Dart 3.5+)
- **Android Studio / Xcode** (for target OS development)
- **Local Network**: Wi-Fi or LAN connection for device discovery

---

## 2. Running the Signaling Server

The signaling server must be running to enable peer discovery and WebRTC handshake routing:

```bash
cd server
npm install
npm run dev
# Server will listen on http://localhost:4000 and broadcast LAN IP
```

---

## 3. Running the Flutter App

From the workspace root:

```bash
cd apps/nexdrop_app

# Fetch dependencies
flutter pub get

# Run on macOS desktop
flutter run -d macos

# Run on Android emulator / connected device
flutter run -d android

# Run on iOS simulator / connected iPhone
flutter run -d ios

# Run on Windows (when building on a Windows host)
flutter run -d windows
```

---

## 4. Environment Variables

Create `.env` in the root or configure via `apps/nexdrop_app/lib/core/config/app_config.dart`:

```env
# Signaling Server Endpoint
SIGNALING_URL=http://localhost:4000

# Public Supabase Client (Optional - Anonymous transfers work without this)
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_xxx
```

> **Security Reminder**: Never place Supabase `service_role` or secret keys in mobile or desktop client bundles.
