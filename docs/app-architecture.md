# NexDrop Application Architecture

This document describes the unified cross-platform architecture of the NexDrop Flutter application across Android, iOS, iPadOS, Windows, and macOS.

---

## 1. Architectural Principles

1. **Shared Core Engine**: 95%+ of business logic, wire protocol, state machines, and networking are unified across all 5 operating systems in Dart.
2. **Direct Peer-to-Peer Streaming**: Files stream directly across devices using WebRTC DataChannels (`flutter_webrtc`) with bounded memory consumption (16 KiB chunks, 256 KiB backpressure window).
3. **Native Storage Fidelity**: Files are written as genuine filesystem entities directly to OS downloads/documents/mediastore rather than temporary browser blobs.
4. **Clean Separation of Concerns**: Strict separation between UI, state management, signaling, WebRTC, storage, and platform channels.
5. **Universal Backend Reusability**: Seamless interoperation with the existing NexDrop signaling server (`localhost:4000` / LAN IP) and existing Supabase auth/metadata backend.

---

## 2. Directory Layout (`apps/nexdrop_app/`)

```
apps/nexdrop_app/
├── lib/
│   ├── main.dart                      # App entry point, dependency injection, theme setup
│   ├── core/
│   │   ├── config/                    # Environment, constants, network URLs, STUN/TURN
│   │   ├── networking/                # Socket.IO client, REST client
│   │   ├── security/                  # Secure credential storage (Keychain/Keystore), CRC32, SHA-256
│   │   └── utils/                     # Formatting, speed calculations, filename sanitization
│   ├── auth/
│   │   ├── models/                    # User, Session, AuthToken
│   │   ├── services/                  # Supabase & backend REST auth service
│   │   └── repositories/              # Auth state repository
│   ├── discovery/
│   │   ├── models/                    # DiscoveredDevice, PeerCapabilities
│   │   ├── services/                  # Signaling discovery & LAN auto-discovery
│   │   └── repositories/              # Device cache & state
│   ├── pairing/
│   │   ├── qr/                        # QR code generator & camera scanner
│   │   ├── pin/                       # 6-digit PIN generator & verification
│   │   └── services/                  # Pairing session coordinator
│   ├── signaling/
│   │   ├── models/                    # SignalingMessage, SignalEvent
│   │   └── services/                  # Socket.IO WebRTC signaling bridge
│   ├── webrtc/
│   │   ├── models/                    # WebRtcSession, PeerState
│   │   └── services/                  # RTCPeerConnection & RTCDataChannel manager
│   ├── transfer/
│   │   ├── models/                    # TransferManifest, FileMeta, TransferProgress
│   │   ├── services/                  # Streaming chunker, flow controller, integrity verifier
│   │   └── repositories/              # Active & pending transfer tracking
│   ├── storage/
│   │   └── services/                  # Native platform file persistence, duplicate naming
│   ├── history/
│   │   ├── models/                    # TransferHistoryItem
│   │   └── repositories/              # Local SQLite & remote Supabase history sync
│   ├── profile/
│   │   ├── models/                    # UserProfile, DeviceStats
│   │   └── repositories/              # Profile repository
│   ├── settings/
│   │   └── services/                  # Settings service (theme, auto-accept, download path)
│   └── ui/
│       ├── theme/                     # Dark/Light theme tokens, typography, colors
│       ├── navigation/                # Adaptive navigation (BottomBar for phone, Sidebar for desktop/tablet)
│       ├── screens/                   # Home, Send, Receive, Devices, Transfer, History, Profile, Settings
│       └── widgets/                   # Progress indicators, Radar ripple, QR sheet, PIN modal
```

---

## 3. WebRTC DataChannel & Streaming Chunker

```
+-----------------------------------------------------------+
|                      SENDER DEVICE                        |
|                                                           |
|  File (Disk) ---> Chunk Stream (16 KiB slices)            |
|                          |                                |
|                   +------v-------+                        |
|                   |  CRC32/SHA   |                        |
|                   +------v-------+                        |
|                          |                                |
|                  0x02 Binary Frame                        |
|                          |                                |
|             BufferedAmount <= 256 KiB?                    |
|             YES: Send  /  NO: Wait low                    |
+--------------------------|--------------------------------+
                           | WebRTC DataChannel
                           | ('nexdrop-transfer')
+--------------------------v--------------------------------+
|                     RECEIVER DEVICE                       |
|                                                           |
|             Parse 0x02 Binary Frame                       |
|                          |                                |
|            Validate CRC32 checksum                        |
|                          |                                |
|           Update Incremental SHA-256                      |
|                          |                                |
|         Write Chunk to Disk (O(1) Memory)                 |
|                          |                                |
|       Every 64 chunks: Send CHUNK_ACK / FILE_ACK          |
|                          |                                |
|     Final Chunk: Verify SHA-256 vs Sender                 |
|            Send TRANSFER_VERIFIED                         |
+-----------------------------------------------------------+
```

---

## 4. Cross-Platform Adaptations

| Platform | Navigation | File Storage | Sharing Sheet | Secure Storage |
|---|---|---|---|---|
| **Android** | Bottom Navigation | Storage Access Framework / MediaStore / App Docs | Android Send Intent Filter | Android Keystore |
| **iOS / iPadOS** | Bottom Bar (iPhone) / Split Sidebar (iPad) | iOS Documents & `UIDocumentPickerViewController` | Share Extension | iOS Keychain |
| **macOS** | Desktop Sidebar | Native Save Panel / Standard `~/Downloads` | Share Menu | macOS Keychain |
| **Windows** | Desktop Sidebar | Win32 File Dialogs / `%USERPROFILE%\Downloads` | Shell Context Integration | Windows Credential Manager |

---

## 5. Security & Privacy Guarantees

1. **No Cloud Storage**: Files stream point-to-point without transit through Supabase or intermediate cloud buckets.
2. **Zero Plaintext Credentials**: All auth tokens and session secrets reside in platform-encrypted secure hardware enclaves.
3. **Path Traversal Prevention**: Filenames received from remote peers are strictly stripped of `../`, `\`, and non-printable characters.
4. **Explicit Trust Handshake**: Unknown peers require manual pairing confirmation before files can be accepted.
