# NexDrop Protocol Specification (NDX1)

This document formalizes the wire protocol, signaling events, session negotiation, and binary data framing used across the NexDrop web client, signaling gateway, and native cross-platform applications.

---

## 1. Overview & Architecture

NexDrop is a **zero-cloud-storage peer-to-peer (P2P) file transfer system**.
The server is strictly used for:
1. Signaling (SDP Offer / Answer / ICE Candidates)
2. Local network (LAN) auto-discovery & clustering
3. High-entropy pairing sessions (QR & 6-digit PIN)
4. Optional account authentication & transfer metadata storage

**Zero file bytes ever pass through or are stored on the server.**

---

## 2. Peer Registration & LAN Auto-Discovery

### 2.1 Registration Event (`peer:register`)

Upon connecting via Socket.IO, each client emits `peer:register` with its persistent device identity:

```json
{
  "deviceId": "dev_abc123xyz",
  "deviceName": "Harsh's MacBook",
  "platform": "macOS",
  "platformVersion": "Darwin 24.1.0",
  "appVersion": "1.0.0",
  "capabilities": {
    "send": true,
    "receive": true,
    "qrPairing": true
  }
}
```

**Server Acknowledgement:**
```json
{
  "self": { /* peer info */ },
  "existingPeers": [ /* list of peers currently in the LAN room */ ],
  "roomId": "lan_192_168_1_50",
  "lanIp": "192.168.1.50"
}
```

### 2.2 Discovery Broadcasts
- `peer:discovered`: Broadcast to `roomId` when a new peer joins.
- `peer:updated`: Broadcast when a peer updates its device name (`peer:update-name`).
- `peer:disconnected`: Broadcast to all peers when a socket disconnects.

---

## 3. Session Pairing Protocol

### 3.1 QR Pairing (`session:create`)
The host device creates a pairing session:
- Request: `socket.emit('session:create', { deviceId, deviceName, platform }, ack)`
- Response payload:
```json
{
  "type": "NEXDROP_PAIR",
  "version": 1,
  "deviceId": "dev_mac_001",
  "deviceName": "Harsh's MacBook",
  "platform": "MACOS",
  "sessionId": "ses_9x2k4l1a",
  "pairingToken": "tok_8m9n2b7v",
  "token": "4k2j8s9d",
  "code": "482910",
  "roomId": "room_4k2j8s9d",
  "expiresAt": 1727764800000,
  "protocolVersion": "NDX1"
}
```

The QR code encodes a base64url JSON payload or direct join URL: `http://<LAN_IP>:<PORT>/?pair=<base64url>`.

### 3.2 QR Scanning & Pairing Confirmation (`pair:confirm`)
When the scanning device decodes the QR payload:
```json
socket.emit('pair:confirm', {
  "sessionId": "ses_9x2k4l1a",
  "hostId": "<hostSocketId>",
  "deviceInfo": {
    "deviceId": "dev_phone_002",
    "name": "Harsh's iPhone",
    "platform": "iOS"
  }
}, ack);
```
Server consumes the single-use token, joins both devices to `session.roomId`, and emits `pair:completed` to the host.

### 3.3 6-Digit PIN Pairing (`session:join`)
Users can enter the 6-digit numeric PIN:
`socket.emit('session:join', "482910", ack)`

---

## 4. WebRTC Signaling Layer

All WebRTC signaling messages are routed through Socket.IO:

| Socket Event | Direction | Payload Structure |
|---|---|---|
| `signal:offer` | Client → Server → Remote | `{ to: string, offer: RTCSessionDescriptionInit, sessionId: string }` |
| `signal:answer` | Client → Server → Remote | `{ to: string, answer: RTCSessionDescriptionInit, sessionId: string }` |
| `signal:ice-candidate` | Client → Server → Remote | `{ to: string, candidate: RTCIceCandidateInit, sessionId: string }` |
| `transfer:request` | Client → Server → Remote | `{ to: string, metadata: object, sessionId: string }` |
| `transfer:response` | Client → Server → Remote | `{ to: string, accepted: boolean, reason?: string, sessionId: string }` |

---

## 5. WebRTC DataChannel Protocol

### 5.1 Channel Setup
- **Channel Name:** `nexdrop-transfer`
- **Parameters:** `{ ordered: true }`
- **Initiator:** Sender creates the DataChannel; Receiver listens via `peerConnection.ondatachannel`.
- **Binary Type:** `arraybuffer`

### 5.2 Handshake Sequence
Immediately after the DataChannel opens:
1. Sender / Opener sends `DEVICE_HELLO`:
```json
{
  "type": "DEVICE_HELLO",
  "sessionId": "ses_uuid",
  "deviceId": "dev_abc",
  "deviceName": "Harsh's Phone",
  "platform": "Android",
  "platformVersion": "Android 14",
  "appVersion": "1.0.0"
}
```
2. Receiver responds with `HANDSHAKE_READY`:
```json
{
  "type": "HANDSHAKE_READY",
  "sessionId": "ses_uuid",
  "deviceId": "dev_mac",
  "deviceName": "Harsh's Mac",
  "platform": "macOS"
}
```
Connection status transitions to **READY** only after both DataChannel is `open` AND the handshake exchange is complete.

---

## 6. File Transfer Control & Wire Messages

All JSON control messages are UTF-8 encoded text sent over the DataChannel.

### 6.1 Transfer Request (`TRANSFER_REQUEST`)
```json
{
  "type": "TRANSFER_REQUEST",
  "transferId": "tx_1727764800_abc",
  "senderDeviceId": "dev_mac",
  "senderName": "Harsh's MacBook",
  "senderPlatform": "macOS",
  "files": [
    {
      "fileId": "file_0_1727764800",
      "name": "presentation.pdf",
      "fileName": "presentation.pdf",
      "size": 10485760,
      "fileSize": 10485760,
      "mimeType": "application/pdf",
      "totalChunks": 643
    }
  ],
  "totalBytes": 10485760
}
```

### 6.2 Transfer Acceptance (`TRANSFER_ACCEPT` / `TRANSFER_REJECT`)
- Accept:
```json
{
  "type": "TRANSFER_ACCEPT",
  "transferId": "tx_1727764800_abc",
  "receiverReady": true
}
```
- Reject:
```json
{
  "type": "TRANSFER_REJECT",
  "transferId": "tx_1727764800_abc",
  "reason": "Declined by user"
}
```

### 6.3 Manifest & Start
```json
{
  "type": "FILE_MANIFEST",
  "transferId": "tx_1727764800_abc",
  "files": [ /* files array */ ]
}
```
Followed by `FILE_START` per file:
```json
{
  "type": "FILE_START",
  "transferId": "tx_1727764800_abc",
  "fileId": "file_0_1727764800",
  "name": "presentation.pdf",
  "fileName": "presentation.pdf",
  "size": 10485760,
  "fileSize": 10485760,
  "mimeType": "application/pdf",
  "chunkSize": 16320,
  "totalChunks": 643,
  "fileIndex": 1,
  "totalFiles": 1
}
```

---

## 7. Binary Frame Specification (Magic `0x02`)

Binary chunks are strictly sized **<= 16 KiB (16,384 bytes)** for maximum WebRTC interoperability across mobile browsers and native engines.

### 7.1 Binary Header Layout

| Field Offset | Field Name | Type | Size | Description |
|---|---|---|---|---|
| `0` | Magic Byte | `uint8` | 1 byte | Always `0x02` |
| `1` | TransferId Length (`L`) | `uint8` | 1 byte | Byte length of `transferId` |
| `2` | TransferId String | `bytes` | `L` bytes | ASCII/UTF-8 transfer ID string |
| `2 + L` | Chunk Index | `uint32` (BE) | 4 bytes | 0-indexed chunk sequence number |
| `6 + L` | Payload Length (`P`) | `uint32` (BE) | 4 bytes | Length of actual file chunk slice |
| `10 + L` | CRC32 Checksum | `uint32` (BE) | 4 bytes | IEEE 802.3 CRC32 of payload |
| `14 + L` | Chunk Payload | `bytes` | `P` bytes | Raw file chunk bytes |

**Total Frame Length:** `1 + 1 + L + 4 + 4 + 4 + P` (Must be `<= 16,384` bytes).
Standard chunk payload size: `16,384 - 64 = 16,320` bytes.

---

## 8. Acknowledgements, Verification & Completion

### 8.1 Chunk / Batch Acknowledgements (`FILE_ACK` / `CHUNK_ACK`)
Sent every 64 chunks (~1 MiB) or on the final chunk:
```json
{
  "type": "FILE_ACK",
  "transferId": "tx_1727764800_abc",
  "fileId": "file_0_1727764800",
  "chunkIndex": 63,
  "highestContiguousChunk": 63,
  "receivedBytes": 1044480
}
```

### 8.2 File Complete (`FILE_COMPLETE`)
Sender computes streaming SHA-256 on the fly and emits:
```json
{
  "type": "FILE_COMPLETE",
  "transferId": "tx_1727764800_abc",
  "fileId": "file_0_1727764800",
  "name": "presentation.pdf",
  "fileName": "presentation.pdf",
  "size": 10485760,
  "fileSize": 10485760,
  "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
}
```

### 8.3 Receiver Verification & Acceptance (`TRANSFER_VERIFIED`)
The receiver verifies:
1. `receivedBytes === expectedFileSize`
2. `receivedChunks === totalChunks`
3. Incremental SHA-256 matches sender's `sha256`
4. File is successfully flushed/written to disk

Then the receiver sends:
```json
{
  "type": "TRANSFER_VERIFIED",
  "transferId": "tx_1727764800_abc",
  "fileId": "file_0_1727764800",
  "verified": true,
  "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "bytes": 10485760
}
```

---

## 9. Error & Interruption Handling

If a chunk fails CRC32 or verification fails:
```json
{
  "type": "FILE_ERROR",
  "transferId": "tx_1727764800_abc",
  "fileId": "file_0_1727764800",
  "code": "CHECKSUM_MISMATCH",
  "reason": "File integrity verification failed."
}
```

Cancellation:
```json
{
  "type": "TRANSFER_CANCEL",
  "transferId": "tx_1727764800_abc"
}
```
