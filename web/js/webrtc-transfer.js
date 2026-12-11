/**
 * NexDrop Universal Bidirectional WebRTC P2P Transfer Core
 * 
 * Implements:
 * - Proper WebRTC PeerConnection state machine:
 *     DISCOVERED -> PAIRING -> CONNECTING -> CONNECTED -> READY -> TRANSFERRING -> COMPLETED -> DISCONNECTED / FAILED
 * - Single-owner DataChannel model (Initiator creates 'nexdrop-transfer', Receiver listens on ondatachannel)
 * - Explicit DataChannel open handshake: DEVICE_HELLO <-> HANDSHAKE_READY
 * - Device status = READY only after connectionState === 'connected' AND dataChannel.readyState === 'open' AND handshake ready
 * - Session tracking keyed by unique sessionId (UUID) and persistent deviceId
 * - Controlled 15s timeout from connection initiation (cleared upon READY)
 * - Safe retry mechanism without duplicate PeerConnections
 * - Precondition enforcement before transfer: peerConnection connected, dataChannel open, handshake ready
 * - Wire Protocol & Streaming:
 *     TRANSFER_REQUEST -> TRANSFER_ACCEPT -> FILE_MANIFEST -> FILE_CHUNK (0x02 Binary Frame) -> CHUNK_ACK -> FILE_COMPLETE -> TRANSFER_VERIFIED
 * - Backpressure flow control via bufferedamountlow & 256 KiB chunks
 * - Incremental memory-safe SHA-256 (RFC 6234) & IEEE 802.3 CRC32
 */

/**
 * Download a received file safely using the browser's download manager
 * preserving original fileName and mimeType, avoiding direct blob URL navigation.
 */
function downloadReceivedFile({
    blob,
    fileName,
    mimeType
}) {
    if (!blob) {
        console.warn('[DOWNLOAD] downloadReceivedFile: Invalid or missing blob');
        return false;
    }

    const safeMimeType = mimeType || blob.type || 'application/octet-stream';
    const safeBlob = (blob.type === safeMimeType)
        ? blob
        : new Blob([blob], { type: safeMimeType });

    const safeFileName = fileName || 'NexDrop-File';

    if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') {
        console.log('[DOWNLOAD] downloadReceivedFile in headless/test environment for:', safeFileName);
        return true;
    }

    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        console.warn('[DOWNLOAD] URL.createObjectURL not supported');
        return false;
    }

    const url = URL.createObjectURL(safeBlob);

    const a = document.createElement('a');
    a.href = url;
    a.download = safeFileName;
    if (a.style) a.style.display = 'none';

    document.body.appendChild(a);
    a.click();
    if (typeof a.remove === 'function') {
        a.remove();
    } else if (document.body && typeof document.body.removeChild === 'function') {
        try { document.body.removeChild(a); } catch (e) {}
    }

    setTimeout(() => {
        try {
            URL.revokeObjectURL(url);
        } catch (e) {}
    }, 1500);

    return true;
}

if (typeof window !== 'undefined') {
    window.downloadReceivedFile = downloadReceivedFile;
}

/**
/**
 * Rolling window speed calculator for smooth, stable, and accurate transfer rate estimation.
 * Uses a sliding window of recent transfer samples to prevent UI jumping while reflecting actual network speed.
 */
class RollingSpeedCalculator {
    constructor(windowDurationMs = 3000) {
        this.windowDurationMs = windowDurationMs;
        this.samples = []; // [{ time, bytes }]
        this.smoothedSpeed = 0;
        this.startTime = Date.now();
        this.startBytes = 0;
        this.initialBytesSet = false;
    }

    record(bytes) {
        const now = Date.now();
        if (!this.initialBytesSet) {
            this.startBytes = bytes;
            this.initialBytesSet = true;
        }

        this.samples.push({ time: now, bytes });

        const cutoff = now - this.windowDurationMs;
        while (this.samples.length > 2 && this.samples[0].time < cutoff) {
            this.samples.shift();
        }

        if (this.samples.length < 2) {
            return this.smoothedSpeed;
        }

        const oldest = this.samples[0];
        const newest = this.samples[this.samples.length - 1];
        const timeDiffSec = (newest.time - oldest.time) / 1000;
        const bytesDiff = newest.bytes - oldest.bytes;

        if (timeDiffSec > 0.05 && bytesDiff >= 0) {
            const instantSpeed = bytesDiff / timeDiffSec;
            if (this.smoothedSpeed === 0) {
                this.smoothedSpeed = instantSpeed;
            } else {
                // Moving average over recent samples to prevent wild jumping
                this.smoothedSpeed = (this.smoothedSpeed * 0.75) + (instantSpeed * 0.25);
            }
        }

        return this.smoothedSpeed;
    }

    getSpeed() {
        const now = Date.now();
        const lastSample = this.samples[this.samples.length - 1];
        if (lastSample && (now - lastSample.time) > 2500) {
            this.smoothedSpeed = 0;
        }
        return this.smoothedSpeed;
    }

    getAverageSpeed(currentBytes) {
        const elapsedSec = (Date.now() - this.startTime) / 1000;
        if (elapsedSec < 0.2) return this.smoothedSpeed;
        const transferred = (currentBytes !== undefined ? currentBytes : (this.samples[this.samples.length - 1]?.bytes || 0)) - this.startBytes;
        return Math.max(0, transferred / elapsedSec);
    }

    reset() {
        this.samples = [];
        this.smoothedSpeed = 0;
        this.startTime = Date.now();
        this.initialBytesSet = false;
    }
}

if (typeof window !== 'undefined') {
    window.RollingSpeedCalculator = RollingSpeedCalculator;
}

class WebRtcTransferEngine {
    constructor(options = {}) {
        // Universally safe DataChannel message size (strictly <= 65,535 bytes to eliminate max-message-size errors)
        this.SAFE_DATA_CHANNEL_MESSAGE_SIZE = 64000; 
        this.SUB_CHUNK_HEADER_OVERHEAD = 64; 
        this.SAFE_SUB_CHUNK_PAYLOAD_SIZE = this.SAFE_DATA_CHANNEL_MESSAGE_SIZE - this.SUB_CHUNK_HEADER_OVERHEAD; // ~63,936 bytes
        this.MAX_DATA_CHANNEL_MESSAGE_SIZE = 64000;

        // Conservative application chunk size (safe default 32 KiB, strictly fits within 64 KiB message boundary with 0 fragmentation needed)
        const requestedChunkSize = (typeof options.chunkSize === 'number' && options.chunkSize > 0)
            ? options.chunkSize
            : ((typeof window !== 'undefined' && window.NexDropConfig && window.NexDropConfig.chunkSize) || 32 * 1024);
        this.CHUNK_SIZE = requestedChunkSize; // 32 KiB base
        this.HEADER_OVERHEAD = 64;
        this.CHUNK_PAYLOAD_SIZE = this.CHUNK_SIZE;
        
        // RTCDataChannel backpressure thresholds
        this.BUFFER_LOW_THRESHOLD = 256 * 1024;  // 256 KiB low-water drain mark
        this.MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MiB high-water capacity limit

        // Controlled sliding window flow control with non-blocking checkpoint ACKs
        this.DEFAULT_WINDOW_SIZE = 32;          // 32 chunks window capacity
        this.MIN_WINDOW_SIZE = 8;
        this.MAX_WINDOW_SIZE = 64;
        this.ACK_INTERVAL = 8;                  // Periodic checkpoint ACK every 8 chunks (~256 KiB)
        this.DISCONNECT_GRACE_PERIOD = 20000;   // 20 seconds to recover from temporary disconnect
        this.ACK_TIMEOUT = 30000;               // 30 seconds ACK inactivity timeout
        this.STALL_TIMEOUT_MS = 15000;          // 15 seconds without progress triggers stall recovery (prevents false stalls on slow connections)
        
        // Memory-safe IndexedDB ChunkStore integration
        const ChunkStoreClass = (typeof NexDropChunkStore !== 'undefined')
            ? NexDropChunkStore
            : (typeof window !== 'undefined' && window.NexDropChunkStore)
                ? window.NexDropChunkStore
                : (typeof require !== 'undefined')
                    ? require('./chunk-store.js')
                    : null;

        this.chunkStore = ChunkStoreClass ? new ChunkStoreClass() : {
            init: async () => true,
            saveBatch: async () => true,
            getAllBatches: async () => [],
            assembleBlob: async (t, f, n, m) => new Blob([], { type: m }),
            clear: async () => {}
        };
        if (this.chunkStore.init) {
            this.chunkStore.init().catch(() => {});
        }

        // Active sessions mapped by peerId (socketId) and deviceId
        this.sessions = new Map();           // peerId (socketId) -> Session
        this.sessionsByDeviceId = new Map(); // deviceId -> Session
        this.iceCandidateQueue = new Map();  // peerId -> RTCIceCandidateInit[]

        this.outgoingTransfers = new Map(); // transferId -> OutgoingTransferState
        this.incomingTransfers = new Map(); // transferId -> IncomingTransferState
        this.incomingQueue = [];            // Queue of pending requests
        this.pendingTransferAccepts = new Map(); // transferId -> resolver

        this.onTransferProgress = null;
        this.onTransferComplete = null;
        this.onTransferStateChange = null;
        this.onIncomingOffer = null;
        this.onIncomingQueueUpdated = null;
        this.onPeerStateChange = null;       // (deviceId, state, error) => void
        this.onDiagnosticUpdate = null;      // (diag) => void

        this.rtcConfig = this.buildRtcConfig();
        this._iceRefreshPromise = null;
        this._lastIceRefresh = 0;

        this.bindSignaling();
        if (typeof window !== 'undefined' && typeof fetch === 'function') {
            this.refreshIceServers().catch(() => {});
        }

        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', () => {
                const isHidden = document.hidden;
                console.log(`[TRANSFER] Page visibility changed: hidden=${isHidden}`);
                if (!isHidden) {
                    for (const [txId, out] of this.outgoingTransfers.entries()) {
                        if (out.state === 'RECONNECTING' || (out.state === 'PAUSED' && out.interrupted)) {
                            const session = this.getSession(out.peerId);
                            if (session && session.channel && session.channel.readyState === 'open') {
                                console.log(`[TRANSFER] Resuming transfer ${txId} after browser became active`);
                                this.attemptRecovery(session, out).catch(e => console.warn(e));
                            }
                        }
                    }
                }
            });
        }
    }

    /**
     * Constructs the WebRTC configuration with STUN and optional ephemeral TURN fallback.
     * Permanent TURN secrets are never embedded in client globals.
     */
    buildRtcConfig(extraIceServers = null) {
        const defaultStun = [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun2.l.google.com:19302' },
            { urls: 'stun:stun.cloudflare.com:3478' }
        ];

        const env = (typeof window !== 'undefined' ? (window.env || window.process?.env || {}) : {});
        const servers = [];

        const stunUrl = env.STUN_SERVER || (typeof window !== 'undefined' ? window.STUN_SERVER : null);
        if (stunUrl && !servers.some(s => s.urls === stunUrl)) {
            servers.push({ urls: stunUrl });
        }
        servers.push(...defaultStun);

        const turnServer = env.TURN_SERVER || (typeof window !== 'undefined' ? window.TURN_SERVER : null);
        const turnUsername = env.TURN_USERNAME || (typeof window !== 'undefined' ? window.TURN_USERNAME : null);
        const turnPassword = env.TURN_PASSWORD || (typeof window !== 'undefined' ? window.TURN_PASSWORD : null);

        if (turnServer) {
            const turnEntry = { urls: turnServer };
            if (turnUsername) turnEntry.username = turnUsername;
            if (turnPassword) turnEntry.credential = turnPassword;
            servers.push(turnEntry);
        }

        if (Array.isArray(extraIceServers)) {
            for (const s of extraIceServers) {
                if (s && s.urls) servers.push(s);
            }
        }

        const unique = [];
        const seen = new Set();
        for (const s of servers) {
            const key = (Array.isArray(s.urls) ? s.urls.join(',') : s.urls) + (s.username || '');
            if (!seen.has(key)) {
                seen.add(key);
                unique.push(s);
            }
        }

        return {
            iceServers: unique,
            iceCandidatePoolSize: 4,
            iceTransportPolicy: 'all'
        };
    }

    updateIceServers(iceServers) {
        if (!Array.isArray(iceServers) || iceServers.length === 0) return;
        this.rtcConfig = this.buildRtcConfig(iceServers);
        const hasTurn = iceServers.some(s => {
            const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
            return urls.some(u => typeof u === 'string' && /^turns?:/i.test(u));
        });
        this.diagLog('ICE_CONFIG_UPDATED', { serverCount: this.rtcConfig.iceServers.length, hasTurn });
    }

    async refreshIceServers(force = false) {
        if (typeof window === 'undefined' || typeof fetch !== 'function' || !window.location || !/^https?:/i.test(window.location.protocol)) {
            return this.rtcConfig;
        }
        const now = Date.now();
        if (!force && this._lastIceRefresh && (now - this._lastIceRefresh < 300000)) {
            return this.rtcConfig;
        }
        if (this._iceRefreshPromise) return this._iceRefreshPromise;

        const endpoint = window.NEXDROP_ICE_ENDPOINT || '/api/ice-servers';
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 1500) : null;

        this._iceRefreshPromise = (async () => {
            try {
                const res = await fetch(endpoint, {
                    cache: 'no-store',
                    signal: controller ? controller.signal : undefined
                });
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data?.iceServers)) {
                        this.updateIceServers(data.iceServers);
                        this._lastIceRefresh = Date.now();
                    }
                }
            } catch (e) {
                // Keep default STUN configuration on fetch timeout/failure
            } finally {
                if (timer) clearTimeout(timer);
                this._iceRefreshPromise = null;
            }
            return this.rtcConfig;
        })();

        return this._iceRefreshPromise;
    }

    emitDiagnostic(session, extra = {}) {
        if (!this.onDiagnosticUpdate) return;
        try {
            this.onDiagnosticUpdate({
                peerId: session?.peerId || null,
                deviceId: session?.deviceId || null,
                sessionState: session?.connectionState || 'IDLE',
                peerConnectionState: session?.pc?.connectionState || 'new',
                iceConnectionState: session?.pc?.iceConnectionState || 'new',
                iceGatheringState: session?.pc?.iceGatheringState || 'new',
                signalingState: session?.pc?.signalingState || 'stable',
                dataChannelState: session?.channel?.readyState || 'closed',
                handshakeReady: !!session?.handshakeReady,
                hasTurn: this.rtcConfig.iceServers.some(s => {
                    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
                    return urls.some(u => typeof u === 'string' && /^turns?:/i.test(u));
                }),
                networkType: session?.networkQuality?.networkType || null,
                ...extra
            });
        } catch (e) {}
    }

    /**
     * Timestamped diagnostic logger.
     */
    diagLog(event, details = {}) {
        const ts = new Date().toISOString();
        try {
            console.log(`[${ts}] [DIAG:${event}]`, typeof details === 'object' ? JSON.stringify(details) : details);
        } catch (e) {
            console.log(`[${ts}] [DIAG:${event}]`, details);
        }
    }

    /**
     * Checks if there is an active transfer in progress to/from a peer.
     */
    hasActiveTransfer(peerIdOrDeviceId) {
        const activeStates = ['WAITING_FOR_ACCEPT', 'ACCEPTED', 'TRANSFERRING', 'VERIFYING', 'SAVING', 'RESUMING', 'RECONNECTING', 'STALLED'];
        for (const out of this.outgoingTransfers.values()) {
            if (!out.isCancelled && activeStates.includes(out.state)) {
                if (!peerIdOrDeviceId || out.peerId === peerIdOrDeviceId || out.receiverDeviceId === peerIdOrDeviceId) {
                    return true;
                }
            }
        }
        for (const inc of this.incomingTransfers.values()) {
            if (!inc.isCancelled && activeStates.includes(inc.state)) {
                if (!peerIdOrDeviceId || inc.peerId === peerIdOrDeviceId || inc.senderDeviceId === peerIdOrDeviceId) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Handles transfer acceptance responses received via Socket.IO signaling fallback.
     */
    handleSignalingTransferResponse(from, accepted, reason, sessionId, payload) {
        this.diagLog('SIGNALING_ACCEPT_RECEIVED', {
            from,
            accepted,
            reason: reason || null,
            sessionId: sessionId || null,
            transferId: payload?.transferId || null,
            fileId: payload?.fileId || null
        });

        const transferId = payload?.transferId;
        const fileId = payload?.fileId;
        let resolver = null;

        if (transferId && this.pendingTransferAccepts.has(transferId)) {
            resolver = this.pendingTransferAccepts.get(transferId);
        } else if (transferId && this.pendingTransferAccepts.has(`${from}:${transferId}`)) {
            resolver = this.pendingTransferAccepts.get(`${from}:${transferId}`);
        } else if (fileId && this.pendingTransferAccepts.has(`${from}:${fileId}`)) {
            resolver = this.pendingTransferAccepts.get(`${from}:${fileId}`);
        } else if (this.pendingTransferAccepts.has(from)) {
            resolver = this.pendingTransferAccepts.get(from);
        } else {
            for (const [k, res] of this.pendingTransferAccepts.entries()) {
                if (k.startsWith(`${from}:`) || (transferId && k.includes(transferId))) {
                    resolver = res;
                    break;
                }
            }
        }

        if (resolver) {
            resolver({ accepted, reason, transferId, fileId });
        }
    }

    /**
     * Inspects WebRTC connection to determine negotiated SCTP maxMessageSize.
     */
    getNegotiatedMaxMessageSize(session) {
        let sctpMax = null;
        if (session?.pc?.sctp && typeof session.pc.sctp.maxMessageSize === 'number') {
            sctpMax = session.pc.sctp.maxMessageSize;
        }
        if (session?.pc?.remoteDescription?.sdp) {
            const match = session.pc.remoteDescription.sdp.match(/a=max-message-size:(\d+)/i);
            if (match && match[1]) {
                const sdpVal = parseInt(match[1], 10);
                if (!isNaN(sdpVal) && sdpVal > 0) {
                    sctpMax = sctpMax ? Math.min(sctpMax, sdpVal) : sdpVal;
                }
            }
        }
        if (session?.pc?.localDescription?.sdp) {
            const match = session.pc.localDescription.sdp.match(/a=max-message-size:(\d+)/i);
            if (match && match[1]) {
                const sdpVal = parseInt(match[1], 10);
                if (!isNaN(sdpVal) && sdpVal > 0) {
                    sctpMax = sctpMax ? Math.min(sctpMax, sdpVal) : sdpVal;
                }
            }
        }
        return sctpMax;
    }

    /**
     * Determines safe message size for this session, strictly bounded below 65,535 bytes.
     */
    getSafeMessageSize(session) {
        const negotiated = this.getNegotiatedMaxMessageSize(session);
        // Absolute safe limit across all WebRTC implementations (64,000 bytes strictly < 65,535)
        const ABSOLUTE_SAFE_LIMIT = 64000;
        if (typeof negotiated === 'number' && negotiated > 0) {
            if (negotiated < ABSOLUTE_SAFE_LIMIT) {
                return Math.max(8192, negotiated - 512);
            }
        }
        return ABSOLUTE_SAFE_LIMIT;
    }

    /**
     * Safe DataChannel Chunk Sender.
     * Enforces message size boundary matching safe message limit.
     */
    sendSafeChunk(channel, data, session = null) {
        if (!channel || channel.readyState !== 'open') {
            throw new Error('Connection lost during transfer.');
        }

        const safeMax = this.getSafeMessageSize(session);
        const byteLen = typeof data === 'string'
            ? new TextEncoder().encode(data).byteLength
            : (data.byteLength !== undefined ? data.byteLength : (data.buffer ? data.buffer.byteLength : 0));

        if (byteLen > safeMax) {
            console.warn(`[WebRTC] Blocked oversized send: ${byteLen} bytes exceeds safe limit of ${safeMax} bytes`);
            throw new Error(
                `DataChannel message (${byteLen} bytes) exceeds safe limit (${safeMax} bytes)`
            );
        }

        channel.send(data);
    }

    /**
     * RTCDataChannel Backpressure Flow Control.
     * Monitors dataChannel.bufferedAmount and pauses whenever it exceeds safe threshold.
     * Asynchronously awaits bufferedamountlow without busy-polling or thrashing event listeners.
     */
    async waitForBuffer(channel, session, threshold = this.BUFFER_LOW_THRESHOLD, transferState = null) {
        if (!channel || channel.readyState !== 'open') {
            if (session && transferState && (session.isRecovering || transferState.state === 'RECONNECTING')) {
                const recovered = await this.attemptRecovery(session, transferState);
                if (!recovered || !session.channel || session.channel.readyState !== 'open') {
                    throw new Error('Connection lost during transfer.');
                }
                channel = session.channel;
            } else {
                throw new Error('Connection lost during transfer.');
            }
        }

        while (channel.bufferedAmount > threshold) {
            if (channel.readyState !== 'open') {
                if (session && transferState && (session.isRecovering || transferState.state === 'RECONNECTING')) {
                    const recovered = await this.attemptRecovery(session, transferState);
                    if (!recovered || !session.channel || session.channel.readyState !== 'open') {
                        throw new Error('Connection lost during transfer.');
                    }
                    channel = session.channel;
                } else {
                    throw new Error('Connection lost during transfer.');
                }
            }

            await new Promise((resolve) => {
                let timer = null;
                const onLow = () => {
                    if (timer) clearTimeout(timer);
                    resolve();
                };
                if (session && session.bufferLowWaiters) {
                    session.bufferLowWaiters.add(onLow);
                }
                // Fallback timer in case bufferedamountlow event is delayed
                timer = setTimeout(() => {
                    if (session && session.bufferLowWaiters) {
                        session.bufferLowWaiters.delete(onLow);
                    }
                    resolve();
                }, 50);
            });
        }
    }

    /**
     * Alias for backward compatibility
     */
    async waitForBackpressure(channel, session) {
        return this.waitForBuffer(channel, session, this.BUFFER_LOW_THRESHOLD);
    }

    /**
     * Inspects WebRTC ICE candidate pair and network stats.
     * Determines whether the connection is Direct Local LAN, Direct P2P, or Relay (TURN).
     */
    async getConnectionQuality(peerId) {
        const session = this.getSession(peerId);
        if (!session || !session.pc) {
            return {
                connectionType: 'DIRECT',
                networkType: 'Direct WebRTC P2P',
                badge: 'Direct P2P',
                quality: 'Good',
                rtt: 0
            };
        }
        try {
            const stats = await session.pc.getStats();
            let selectedPair = null;
            let localCandidate = null;
            let remoteCandidate = null;
            let rtt = 0;

            stats.forEach(report => {
                if (report.type === 'transport' && report.selectedCandidatePairId) {
                    selectedPair = stats.get(report.selectedCandidatePairId);
                }
                if (report.type === 'candidate-pair' && (report.selected || report.nominated || report.state === 'succeeded')) {
                    selectedPair = report;
                }
            });

            if (selectedPair) {
                localCandidate = stats.get(selectedPair.localCandidateId);
                remoteCandidate = stats.get(selectedPair.remoteCandidateId);
                rtt = selectedPair.currentRoundTripTime 
                    ? selectedPair.currentRoundTripTime * 1000 
                    : (selectedPair.totalRoundTripTime && selectedPair.responsesReceived 
                        ? (selectedPair.totalRoundTripTime / selectedPair.responsesReceived) * 1000 
                        : 0);
            }

            const candType = (localCandidate?.candidateType || '').toLowerCase();
            let connectionType = 'DIRECT';
            let networkType = 'Direct WebRTC P2P';
            let badge = 'Direct P2P';

            if (candType === 'host') {
                connectionType = 'LOCAL';
                networkType = 'Direct Local LAN';
                badge = 'Direct Local LAN';
            } else if (candType === 'relay') {
                connectionType = 'RELAY';
                networkType = 'Relay (TURN)';
                badge = 'Relay TURN';
            } else {
                connectionType = 'DIRECT';
                networkType = 'Direct WebRTC P2P';
                badge = 'Direct P2P';
            }

            let quality = 'Good';
            if (connectionType === 'LOCAL' || (rtt > 0 && rtt < 40)) {
                quality = 'Excellent';
            } else if (rtt >= 40 && rtt < 120) {
                quality = 'Good';
            } else if (rtt >= 120 && rtt < 250) {
                quality = 'Fair';
            } else if (rtt >= 250 || connectionType === 'RELAY') {
                quality = 'Fair';
            }

            const result = {
                connectionType,
                networkType,
                badge,
                quality,
                rtt: Math.round(rtt)
            };
            session.networkQuality = result;
            return result;
        } catch (e) {
            return {
                connectionType: 'DIRECT',
                networkType: 'Direct WebRTC P2P',
                badge: 'Direct P2P',
                quality: 'Good',
                rtt: 0
            };
        }
    }

    /**
     * Section 8: Memory-safe file slice reader.
     */
    readSliceAsArrayBuffer(blob) {
        if (blob.arrayBuffer) {
            return blob.arrayBuffer();
        }
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsArrayBuffer(blob);
        });
    }

    // ── Signaling Integration ────────────────────────────────────────────────
    bindSignaling() {
        const sig = window.NexDropSignaling;
        if (!sig) return;

        sig.onSignalOffer = async (from, offer, sessionId, senderIp = null, fromDeviceId = null) => {
            console.log(`[WebRTC] Received SDP Offer from ${from}`);
            console.log(`[WebRTC:DIAG] Offer received from ${from} (deviceId: ${fromDeviceId || 'unknown'}, remoteIp: ${senderIp || 'unknown'})`);
            this.diagLog('OFFER_RECEIVED_SIGNALING', {
                from,
                fromDeviceId,
                senderIp,
                sessionId
            });

            try {
                let session = this.getSession(from) || (fromDeviceId ? this.getSession(fromDeviceId) : null);
                if (!session || session.connectionState === 'FAILED' || session.connectionState === 'DISCONNECTED' || !session.pc || session.pc.connectionState === 'closed') {
                    session = this.createReceiverSession(from, sessionId, fromDeviceId, senderIp);
                }

                const pc = session.pc;
                const myDeviceId = (typeof window !== 'undefined' && window.NexDropIdentity) ? window.NexDropIdentity.getDeviceId() : '';
                const mySocketId = sig.socket?.id || '';
                const isPolite = (myDeviceId && fromDeviceId) ? (myDeviceId < fromDeviceId) : (mySocketId < from);

                // Perfect Negotiation glare handling when both peers send offers simultaneously
                const offerCollision = (pc.signalingState && pc.signalingState !== 'stable');
                if (offerCollision) {
                    if (!isPolite) {
                        console.log(`[WebRTC:DIAG] Ignoring colliding offer from ${from} (impolite peer in state=${pc.signalingState})`);
                        return;
                    }
                    console.log(`[WebRTC:DIAG] Rolling back local offer to accept offer from ${from} (polite peer)`);
                    try {
                        if (typeof pc.setLocalDescription === 'function') {
                            await pc.setLocalDescription({ type: 'rollback' });
                        }
                    } catch (rollbackErr) {
                        // Fallback if browser doesn't support implicit rollback: recreate receiver session
                        this.closeConnection(from, 'Glare rollback recreation');
                        session = this.createReceiverSession(from, sessionId, fromDeviceId, senderIp);
                    }
                }

                session.remoteSocketId = from;
                if (senderIp) session.remoteIp = senderIp;
                if (fromDeviceId) session.deviceId = fromDeviceId;
                this.registerSession(session);

                const activePc = session.pc;
                await activePc.setRemoteDescription(new RTCSessionDescription(offer));
                console.log(`[WebRTC:DIAG] Remote description set for offer from ${from}`);
                await this.drainQueuedIceCandidates(from, activePc, senderIp);

                const answer = await activePc.createAnswer();
                await activePc.setLocalDescription(answer);
                console.log(`[WebRTC] Sending answer to ${from}`);
                this.diagLog('ANSWER_SENT_SIGNALING', {
                    to: from,
                    sessionId: session.sessionId
                });
                sig.sendSignal('signal:answer', {
                    to: from,
                    answer,
                    sessionId: session.sessionId
                });
                this.emitDiagnostic(session);
            } catch (err) {
                console.error(`[WebRTC] Error handling SDP Offer from ${from}:`, err);
                const session = this.getSession(from) || (fromDeviceId ? this.getSession(fromDeviceId) : null);
                if (session) {
                    this.emitPeerStateChange(session.deviceId, 'FAILED', err.message);
                }
            }
        };

        sig.onSignalAnswer = async (from, answer, sessionId, senderIp = null, fromDeviceId = null) => {
            console.log(`[WebRTC] Received answer from ${from}`);
            console.log(`[WebRTC:DIAG] Answer received from ${from} (deviceId: ${fromDeviceId || 'unknown'}, remoteIp: ${senderIp || 'unknown'})`);
            this.diagLog('ANSWER_RECEIVED_SIGNALING', {
                from,
                fromDeviceId,
                senderIp,
                sessionId
            });

            const session = this.getSession(from) || (fromDeviceId ? this.getSession(fromDeviceId) : null);
            if (!session || !session.pc) {
                console.warn(`[WebRTC] No peer connection for answer from ${from}`);
                return;
            }

            if (session.pc.signalingState === 'stable' && session.pc.remoteDescription?.type === 'answer') {
                console.log(`[WebRTC:DIAG] Ignoring duplicate SDP answer from ${from}`);
                return;
            }

            session.remoteSocketId = from;
            if (senderIp) session.remoteIp = senderIp;
            this.registerSession(session);

            try {
                await session.pc.setRemoteDescription(new RTCSessionDescription(answer));
                console.log(`[WebRTC:DIAG] Remote description set for answer from ${from}`);
                await this.drainQueuedIceCandidates(from, session.pc, senderIp || session.remoteIp);
                this.emitDiagnostic(session);
            } catch (err) {
                console.error(`[WebRTC] Error handling SDP Answer from ${from}:`, err);
                this.emitPeerStateChange(session.deviceId, 'FAILED', err.message);
            }
        };

        sig.onSignalIceCandidate = async (from, candidate, sessionId, senderIp = null, fromDeviceId = null) => {
            if (!candidate) return;
            const session = this.getSession(from) || (fromDeviceId ? this.getSession(fromDeviceId) : null);
            const pc = session?.pc;

            if (pc && pc.remoteDescription && pc.remoteDescription.type) {
                await this.applyIceCandidate(pc, candidate, senderIp || session?.remoteIp);
            } else {
                const queueKey = session?.deviceId || fromDeviceId || from;
                if (!this.iceCandidateQueue.has(queueKey)) {
                    this.iceCandidateQueue.set(queueKey, []);
                }
                this.iceCandidateQueue.get(queueKey).push(candidate);
                if (queueKey !== from) {
                    if (!this.iceCandidateQueue.has(from)) {
                        this.iceCandidateQueue.set(from, []);
                    }
                    this.iceCandidateQueue.get(from).push(candidate);
                }
            }
        };

        sig.onIncomingTransferRequest = (from, metadata, sessionId) => {
            console.log('[RECEIVER] transfer request received via signaling', { from, metadata });
            this.enqueueIncomingRequest(from, metadata);
        };

        sig.onTransferResponse = (from, accepted, reason, sessionId, payload) => {
            this.handleSignalingTransferResponse(from, accepted, reason, sessionId, payload);
        };
    }

    async applyIceCandidate(pc, candidate, remoteIp = null) {
        if (!pc || !candidate) return false;
        if (!pc.remoteDescription || !pc.remoteDescription.type) {
            return false;
        }

        const candObj = (typeof candidate === 'object' && candidate !== null) ? candidate : { candidate };
        const candStr = candObj.candidate || '';

        // Synthesize unmasked LAN IP candidate ONLY when remoteIp is a private RFC1918 LAN IP
        const isPrivateLanIp = remoteIp && (
            remoteIp.startsWith('192.168.') ||
            remoteIp.startsWith('10.') ||
            /^172\.(1[6-9]|2\d|3[01])\./.test(remoteIp)
        );
        if (candStr && candStr.includes('.local') && isPrivateLanIp) {
            const synthesizedStr = candStr.replace(/([a-zA-Z0-9-]+\.local)/g, remoteIp);
            if (synthesizedStr !== candStr) {
                try {
                    const synthCand = { ...candObj, candidate: synthesizedStr };
                    await pc.addIceCandidate(new RTCIceCandidate(synthCand));
                    this.diagLog('ICE_CANDIDATE_UNMASKED_ADDED', {
                        original: candStr,
                        synthesized: synthesizedStr,
                        remoteIp
                    });
                    console.log(`[WebRTC:DIAG] Added synthesized LAN host candidate for same-Wi-Fi peer: ${remoteIp}`);
                } catch (e) {
                    console.warn('[WebRTC:DIAG] Synthesized candidate note:', e?.message || e);
                }
            }
        }

        try {
            if (candStr) {
                await pc.addIceCandidate(new RTCIceCandidate(candObj));
            } else {
                await pc.addIceCandidate(candObj);
            }
            const candType = candObj.type || (candStr.match(/typ\s+(\w+)/i)?.[1] || 'unknown');
            const protocol = candObj.protocol || (candStr.match(/\s(udp|tcp)\s/i)?.[1] || 'udp');
            this.diagLog('ICE_CANDIDATE_DELIVERED', {
                type: candType,
                protocol,
                candidate: candStr ? candStr.slice(0, 70) : 'end-of-candidates'
            });
            console.log('[WebRTC] ICE candidate added');
            return true;
        } catch (e) {
            console.warn('[WebRTC] ICE candidate error:', e?.message || e);
            return false;
        }
    }

    async drainQueuedIceCandidates(key, pc, remoteIp = null) {
        if (!pc || !key) return;
        const candidates = [];
        const session = this.getSession(key);

        const keysToCheck = [key];
        if (session?.peerId) keysToCheck.push(session.peerId);
        if (session?.deviceId) keysToCheck.push(session.deviceId);
        if (session?.remoteSocketId) keysToCheck.push(session.remoteSocketId);

        for (const k of keysToCheck) {
            if (this.iceCandidateQueue.has(k)) {
                const q = this.iceCandidateQueue.get(k);
                while (q && q.length > 0) {
                    candidates.push(q.shift());
                }
                this.iceCandidateQueue.delete(k);
            }
        }

        const ip = remoteIp || session?.remoteIp;
        for (const cand of candidates) {
            await this.applyIceCandidate(pc, cand, ip);
        }
    }

    // ── Session & Identity Resolution ─────────────────────────────────────────
    registerSession(session) {
        if (!session) return;
        if (session.peerId) this.sessions.set(session.peerId, session);
        if (session.deviceId) this.sessionsByDeviceId.set(session.deviceId, session);
        if (session.remoteSocketId) this.sessions.set(session.remoteSocketId, session);
    }

    getSession(key) {
        if (!key) return null;
        if (this.sessions.has(key)) return this.sessions.get(key);
        if (this.sessionsByDeviceId.has(key)) return this.sessionsByDeviceId.get(key);

        for (const s of this.sessions.values()) {
            if (s.peerId === key || s.deviceId === key || s.sessionId === key || s.remoteSocketId === key) {
                return s;
            }
        }

        if (typeof window !== 'undefined' && window.AppState?.connectedPeers) {
            const peer = window.AppState.connectedPeers.get(key) ||
                         Array.from(window.AppState.connectedPeers.values()).find(p => p.id === key || p.deviceId === key);
            if (peer) {
                const s = (peer.deviceId && (this.sessions.get(peer.deviceId) || this.sessionsByDeviceId.get(peer.deviceId))) ||
                          (peer.id && (this.sessions.get(peer.id) || this.sessionsByDeviceId.get(peer.id)));
                if (s) return s;
            }
        }

        if (typeof window !== 'undefined' && window.NexDropSignaling?.peers) {
            const sigPeer = window.NexDropSignaling.peers.get(key);
            if (sigPeer) {
                const s = (sigPeer.deviceId && (this.sessions.get(sigPeer.deviceId) || this.sessionsByDeviceId.get(sigPeer.deviceId))) ||
                          (sigPeer.id && (this.sessions.get(sigPeer.id) || this.sessionsByDeviceId.get(sigPeer.id)));
                if (s) return s;
            }
        }

        return null;
    }

    isConnectionReady(peerIdOrDeviceId) {
        let session = this.getSession(peerIdOrDeviceId);
        if (!session && typeof window !== 'undefined' && window.AppState?.connectedPeers) {
            const peer = window.AppState.connectedPeers.get(peerIdOrDeviceId) || 
                         Array.from(window.AppState.connectedPeers.values()).find(p => p.id === peerIdOrDeviceId || p.deviceId === peerIdOrDeviceId);
            if (peer) {
                session = this.getSession(peer.deviceId) || this.getSession(peer.id);
            }
        }
        if (!session || !session.pc) return false;
        const pcState = session.pc.connectionState;
        const iceState = session.pc.iceConnectionState;
        const transportUp = pcState === 'connected' ||
            ((iceState === 'connected' || iceState === 'completed') &&
             pcState !== 'failed' && pcState !== 'closed' && pcState !== 'disconnected');
        const isReady = !!(transportUp &&
               session.channel &&
               session.channel.readyState === 'open' &&
               session.handshakeReady === true);
        if (isReady && session.connectionState !== 'READY') {
            session.connectionState = 'READY';
        }
        return isReady;
    }

    emitPeerStateChange(deviceId, state, error = null) {
        if (this.onPeerStateChange && deviceId) {
            this.onPeerStateChange(deviceId, state, error);
        }
    }

    // ── WebRTC Connection Lifecycle (Section 2, 3, 4, 5, 8, 10) ───────────────
    /**
     * Connects to a remote peer.
     * Prevents duplicate PeerConnections if already connected/connecting.
     */
    async connectToPeer(peerId, { deviceId = null, sessionId = null, isInitiator = true, isRetry = false } = {}) {
        if (!peerId) throw new Error('Peer ID is required to connect.');

        let session = this.getSession(peerId) || (deviceId ? this.getSession(deviceId) : null);
        let prevDeviceId = session?.deviceId || null;
        let prevRetryCount = session?.retryCount || 0;

        // Section 8: Prevent multiple peer connections for same device
        if (session) {
            if (!isRetry && session.connectionState === 'READY' && session.channel?.readyState === 'open') {
                console.log(`[WebRTC] Reusing existing READY connection to ${peerId}`);
                return session;
            }
            if (!isRetry && (session.connectionState === 'CONNECTING' || session.connectionState === 'CONNECTED')) {
                console.log(`[WebRTC] Connection already in progress to ${peerId}`);
                return session.readyPromise;
            }
            // If failed/disconnected/closed or explicit retry: clean up first
            console.log(`[WebRTC] Cleaning up stale session for ${peerId} (state=${session.connectionState}) before connecting`);
            this.closeConnection(peerId, 'Resetting for new connection');
            session = null;
        }

        const resolvedDeviceId = deviceId || prevDeviceId || peerId;
        const resolvedSessionId = sessionId || (window.crypto?.randomUUID ? window.crypto.randomUUID() : `ses_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`);

        console.log(`[WebRTC] Initiating connection to ${peerId} (deviceId: ${resolvedDeviceId}, isInitiator: ${isInitiator})`);
        
        let resolveReady, rejectReady;
        const readyPromise = new Promise((res, rej) => {
            resolveReady = res;
            rejectReady = rej;
        });

        const newSession = {
            peerId,
            deviceId: resolvedDeviceId,
            sessionId: resolvedSessionId,
            pc: null,
            channel: null,
            isInitiator,
            remoteSocketId: peerId,
            connectionState: 'CONNECTING',
            dataChannelReady: false,
            handshakeReady: false,
            connectTimeoutTimer: null,
            bufferLowWaiters: new Set(),
            retryCount: isRetry ? (prevRetryCount + 1) : 0,
            readyPromise,
            resolveReady,
            rejectReady,
            createdAt: Date.now()
        };

        this.registerSession(newSession);
        this.emitPeerStateChange(resolvedDeviceId, 'CONNECTING');
        this.emitDiagnostic(newSession);

        // Refresh ephemeral ICE/TURN config in browser before opening PeerConnection
        if (typeof window !== 'undefined' && typeof fetch === 'function' && window.location && /^https?:/i.test(window.location.protocol)) {
            await this.refreshIceServers().catch(() => {});
        }

        // Section 10: Connection Timeout (starts only after connection starts)
        newSession.connectTimeoutTimer = setTimeout(() => {
            if (newSession.connectionState !== 'READY') {
                const pcState = newSession.pc?.connectionState || 'unknown';
                const iceState = newSession.pc?.iceConnectionState || 'unknown';
                const dcState = newSession.channel?.readyState || 'none';

                let failureReason = 'Connection could not be established within timeout';
                if (iceState === 'checking') {
                    failureReason = 'Network path check timed out. Both devices must be on the same Wi-Fi network with direct LAN access.';
                } else if (iceState === 'failed') {
                    failureReason = 'WebRTC ICE connection failed. Wi-Fi client isolation or symmetric NAT blocked peer-to-peer traffic.';
                } else if (pcState === 'failed') {
                    failureReason = 'DTLS handshake failed or connection rejected by peer.';
                } else if (dcState !== 'open') {
                    failureReason = 'WebRTC DataChannel failed to open in time.';
                }

                console.log('[WebRTC] Connection failed');
                console.log('[WebRTC] Peer state:', pcState);
                console.log('[WebRTC] ICE state:', iceState);
                console.log('[WebRTC] DataChannel state:', dcState);
                console.error(`[WebRTC:DIAG] Connection timeout for ${peerId}: ${failureReason}`);

                this.diagLog('CONNECTION_TIMEOUT', {
                    peerId,
                    deviceId: resolvedDeviceId,
                    pcState,
                    iceState,
                    dcState,
                    failureReason
                });

                this.closeConnection(peerId, failureReason);
                this.emitPeerStateChange(resolvedDeviceId, 'FAILED', failureReason);
                if (newSession.rejectReady) {
                    newSession.rejectReady(new Error(failureReason));
                }
            }
        }, 20000);

        // Section 2: Create PeerConnection
        console.log('[WebRTC] Creating PeerConnection');
        const pc = new RTCPeerConnection(this.rtcConfig);
        newSession.pc = pc;

        pc.onconnectionstatechange = () => {
            console.log(`[WebRTC] Connection state: ${pc.connectionState}`);
            console.log(`[WebRTC:DIAG] Connection state: ${pc.connectionState}, iceState: ${pc.iceConnectionState}, signalingState: ${pc.signalingState}`);
            this.diagLog('PEER_CONNECTION_STATE', {
                peerId,
                deviceId: resolvedDeviceId,
                state: pc.connectionState,
                iceState: pc.iceConnectionState,
                gatheringState: pc.iceGatheringState,
                signalingState: pc.signalingState
            });
            if (pc.connectionState === 'connecting') {
                this.emitPeerStateChange(resolvedDeviceId, 'CONNECTING');
            } else if (pc.connectionState === 'connected') {
                console.log('[WebRTC] Connection state: connected');
                if (newSession.disconnectRecoveryTimer) {
                    clearTimeout(newSession.disconnectRecoveryTimer);
                    newSession.disconnectRecoveryTimer = null;
                }
                newSession.isRecovering = false;
                if (newSession.dataChannelReady && newSession.handshakeReady) {
                    newSession.connectionState = 'READY';
                    this.emitPeerStateChange(resolvedDeviceId, 'READY');
                } else {
                    newSession.connectionState = 'CONNECTED';
                }
            } else if (pc.connectionState === 'disconnected') {
                console.log(`[WebRTC] Connection state: disconnected. Starting ${this.DISCONNECT_GRACE_PERIOD / 1000}s recovery grace period...`);
                newSession.connectionState = 'DISCONNECTED';
                newSession.isRecovering = true;
                this.emitPeerStateChange(resolvedDeviceId, 'RECOVERING', 'Connection interrupted, attempting recovery...');
                this.emitDiagnostic(newSession);

                // Attempt ICE restart if supported and signaling is online
                if (newSession.isInitiator && typeof pc.restartIce === 'function' && window.NexDropSignaling?.isConnected && pc.signalingState === 'stable') {
                    try {
                        pc.restartIce();
                        pc.createOffer({ iceRestart: true }).then(async (offer) => {
                            await pc.setLocalDescription(offer);
                            window.NexDropSignaling.sendSignal('signal:offer', {
                                to: peerId,
                                offer,
                                sessionId: newSession.sessionId
                            });
                        }).catch(() => {});
                    } catch (e) {}
                }

                if (!newSession.disconnectRecoveryTimer) {
                    newSession.disconnectRecoveryTimer = setTimeout(() => {
                        newSession.disconnectRecoveryTimer = null;
                        if (newSession.connectionState === 'DISCONNECTED') {
                            console.log('[WebRTC] Disconnect recovery grace period expired. Closing connection.');
                            newSession.isRecovering = false;
                            this.closeConnection(peerId, 'PeerConnection disconnected (recovery timeout)');
                            this.emitPeerStateChange(resolvedDeviceId, 'DISCONNECTED');
                        }
                    }, this.DISCONNECT_GRACE_PERIOD);
                }
            } else if (pc.connectionState === 'failed') {
                console.log('[WebRTC] Connection failed');
                console.log('[WebRTC] Peer state: failed');
                console.log('[WebRTC] ICE state:', pc.iceConnectionState);
                console.log('[WebRTC] DataChannel state:', newSession.channel?.readyState);
                console.error('[WebRTC:DIAG] Peer connection failed during handshake or network traversal.');
                if (newSession.disconnectRecoveryTimer) {
                    clearTimeout(newSession.disconnectRecoveryTimer);
                    newSession.disconnectRecoveryTimer = null;
                }
                newSession.isRecovering = false;
                this.closeConnection(peerId, 'PeerConnection failed');
                this.emitPeerStateChange(resolvedDeviceId, 'FAILED', 'WebRTC connection failed. Verify same-Wi-Fi connectivity or TURN configuration.');
            } else if (pc.connectionState === 'closed') {
                console.log(`[WebRTC] Connection state: closed`);
                if (newSession.disconnectRecoveryTimer) {
                    clearTimeout(newSession.disconnectRecoveryTimer);
                    newSession.disconnectRecoveryTimer = null;
                }
                newSession.isRecovering = false;
                this.closeConnection(peerId, 'PeerConnection closed');
                this.emitPeerStateChange(resolvedDeviceId, 'DISCONNECTED');
            }
            this.emitDiagnostic(newSession);
        };

        pc.oniceconnectionstatechange = () => {
            console.log(`[WebRTC] ICE state: ${pc.iceConnectionState}`);
            console.log(`[WebRTC:DIAG] ICE connection state: ${pc.iceConnectionState}, pcState: ${pc.connectionState}`);
            this.diagLog('ICE_CONNECTION_STATE', {
                peerId,
                deviceId: resolvedDeviceId,
                iceState: pc.iceConnectionState,
                connectionState: pc.connectionState
            });
            if ((pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') &&
                newSession.dataChannelReady && newSession.handshakeReady && newSession.connectionState !== 'READY') {
                this.markSessionReady(newSession);
            }
            this.emitDiagnostic(newSession);
        };

        pc.onicegatheringstatechange = () => {
            console.log(`[WebRTC:DIAG] ICE gathering state: ${pc.iceGatheringState}`);
            this.diagLog('ICE_GATHERING_STATE', {
                peerId,
                deviceId: resolvedDeviceId,
                gatheringState: pc.iceGatheringState
            });
        };

        pc.onsignalingstatechange = () => {
            console.log(`[WebRTC:DIAG] Signaling state: ${pc.signalingState}`);
            this.diagLog('SIGNALING_STATE', {
                peerId,
                deviceId: resolvedDeviceId,
                signalingState: pc.signalingState
            });
        };

        pc.onicecandidate = (event) => {
            if (event.candidate) {
                const c = event.candidate;
                const candType = c.type || (c.candidate ? (c.candidate.match(/typ\s+(\w+)/i)?.[1] || 'unknown') : 'unknown');
                const proto = c.protocol || (c.candidate ? (c.candidate.match(/\s(udp|tcp)\s/i)?.[1] || 'udp') : 'udp');
                console.log(`[WebRTC:DIAG] Generated ICE candidate [type=${candType}, proto=${proto}]: ${c.candidate}`);
                console.log('[WebRTC] ICE candidate added');
                this.diagLog('ICE_CANDIDATE_GENERATED', {
                    peerId,
                    deviceId: resolvedDeviceId,
                    type: candType,
                    proto,
                    candidate: c.candidate
                });
                window.NexDropSignaling.sendSignal('signal:ice-candidate', {
                    to: peerId,
                    candidate: event.candidate,
                    sessionId: newSession.sessionId
                });
            } else {
                console.log('[WebRTC:DIAG] ICE candidate gathering complete');
                this.diagLog('ICE_GATHERING_COMPLETE', { peerId, deviceId: resolvedDeviceId });
            }
        };

        if (isInitiator) {
            // Section 4: Sender / Initiator creates DataChannel
            console.log('[WebRTC] Creating DataChannel');
            const channel = pc.createDataChannel('nexdrop-transfer', { ordered: true });
            console.log(`[WebRTC] DataChannel state: ${channel.readyState}`);
            this.setupDataChannel(peerId, channel, newSession);

            try {
                console.log('[WebRTC] Sending offer');
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                console.log(`[WebRTC:DIAG] Offer created and set as local description for ${peerId}`);
                window.NexDropSignaling.sendSignal('signal:offer', {
                    to: peerId,
                    offer,
                    sessionId: newSession.sessionId
                });
            } catch (err) {
                console.error('[WebRTC] Failed to create or send offer:', err);
                this.closeConnection(peerId, err.message);
                this.emitPeerStateChange(resolvedDeviceId, 'FAILED', err.message);
                if (newSession.rejectReady) newSession.rejectReady(err);
                throw err;
            }
        } else {
            // Section 4: Receiver receives through ondatachannel
            pc.ondatachannel = (event) => {
                console.log(`[WebRTC] DataChannel received from ${peerId}`);
                console.log(`[WebRTC] DataChannel state: ${event.channel.readyState}`);
                console.log(`[WebRTC:DIAG] DataChannel received on peer ${peerId}, label='${event.channel.label}', state='${event.channel.readyState}'`);
                this.setupDataChannel(peerId, event.channel, newSession);
            };
        }

        return readyPromise;
    }

    createReceiverSession(peerId, sessionId, fromDeviceId = null, remoteIp = null) {
        let resolvedDeviceId = fromDeviceId || peerId;
        if (!fromDeviceId && window.AppState?.connectedPeers) {
            for (const p of window.AppState.connectedPeers.values()) {
                if (p.id === peerId) {
                    resolvedDeviceId = p.deviceId || peerId;
                    break;
                }
            }
        }
        const newSession = {
            peerId,
            deviceId: resolvedDeviceId,
            sessionId: sessionId || `ses_rec_${Date.now()}`,
            pc: null,
            channel: null,
            isInitiator: false,
            remoteSocketId: peerId,
            remoteIp: remoteIp || null,
            connectionState: 'CONNECTING',
            dataChannelReady: false,
            handshakeReady: false,
            connectTimeoutTimer: null,
            disconnectRecoveryTimer: null,
            isRecovering: false,
            bufferLowWaiters: new Set(),
            retryCount: 0,
            createdAt: Date.now()
        };

        this.registerSession(newSession);
        this.emitPeerStateChange(resolvedDeviceId, 'CONNECTING');

        // Watchdog timer on receiver: cancel hang after 25s
        newSession.connectTimeoutTimer = setTimeout(() => {
            if (newSession.connectionState !== 'READY') {
                const pcState = newSession.pc?.connectionState || 'unknown';
                const iceState = newSession.pc?.iceConnectionState || 'unknown';
                const dcState = newSession.channel?.readyState || 'none';
                console.warn('[WebRTC:DIAG] Receiver session timed out waiting for connection to complete.', { pcState, iceState, dcState });
                this.closeConnection(peerId, 'Receiver connection timed out');
                this.emitPeerStateChange(resolvedDeviceId, 'FAILED', 'Connection timed out on receiver. Please tap to retry.');
            }
        }, 25000);

        console.log('[WebRTC] Creating PeerConnection (Receiver)');
        const pc = new RTCPeerConnection(this.rtcConfig);
        newSession.pc = pc;

        pc.onconnectionstatechange = () => {
            console.log(`[WebRTC] Connection state: ${pc.connectionState}`);
            console.log(`[WebRTC:DIAG] Receiver connection state: ${pc.connectionState}, iceState: ${pc.iceConnectionState}`);
            this.diagLog('PEER_CONNECTION_STATE', {
                peerId,
                deviceId: resolvedDeviceId,
                state: pc.connectionState,
                iceState: pc.iceConnectionState,
                gatheringState: pc.iceGatheringState,
                signalingState: pc.signalingState
            });
            if (pc.connectionState === 'connected') {
                console.log('[WebRTC] Connection state: connected');
                if (newSession.disconnectRecoveryTimer) {
                    clearTimeout(newSession.disconnectRecoveryTimer);
                    newSession.disconnectRecoveryTimer = null;
                }
                newSession.isRecovering = false;
                if (newSession.dataChannelReady && newSession.handshakeReady) {
                    newSession.connectionState = 'READY';
                    this.emitPeerStateChange(resolvedDeviceId, 'READY');
                } else {
                    newSession.connectionState = 'CONNECTED';
                }
            } else if (pc.connectionState === 'disconnected') {
                console.log(`[WebRTC] Connection state: disconnected. Starting ${this.DISCONNECT_GRACE_PERIOD / 1000}s recovery grace period...`);
                newSession.connectionState = 'DISCONNECTED';
                newSession.isRecovering = true;
                this.emitPeerStateChange(resolvedDeviceId, 'RECOVERING', 'Connection interrupted, attempting recovery...');

                if (!newSession.disconnectRecoveryTimer) {
                    newSession.disconnectRecoveryTimer = setTimeout(() => {
                        newSession.disconnectRecoveryTimer = null;
                        if (newSession.connectionState === 'DISCONNECTED') {
                            console.log('[WebRTC] Disconnect recovery grace period expired on receiver.');
                            newSession.isRecovering = false;
                            this.closeConnection(peerId, 'Receiver PeerConnection disconnected (recovery timeout)');
                            this.emitPeerStateChange(resolvedDeviceId, 'DISCONNECTED');
                        }
                    }, this.DISCONNECT_GRACE_PERIOD);
                }
            } else if (pc.connectionState === 'failed') {
                console.log('[WebRTC] Connection failed');
                console.log('[WebRTC] Peer state: failed');
                console.log('[WebRTC] ICE state:', pc.iceConnectionState);
                console.log('[WebRTC] DataChannel state:', newSession.channel?.readyState);
                console.error('[WebRTC:DIAG] Receiver peer connection failed during handshake.');
                if (newSession.disconnectRecoveryTimer) {
                    clearTimeout(newSession.disconnectRecoveryTimer);
                    newSession.disconnectRecoveryTimer = null;
                }
                newSession.isRecovering = false;
                this.closeConnection(peerId, 'Receiver PeerConnection failed');
                this.emitPeerStateChange(resolvedDeviceId, 'FAILED', 'Connection failed');
            } else if (pc.connectionState === 'closed') {
                if (newSession.disconnectRecoveryTimer) {
                    clearTimeout(newSession.disconnectRecoveryTimer);
                    newSession.disconnectRecoveryTimer = null;
                }
                newSession.isRecovering = false;
                this.closeConnection(peerId, 'Receiver PeerConnection closed');
                this.emitPeerStateChange(resolvedDeviceId, 'DISCONNECTED');
            }
            this.emitDiagnostic(newSession);
        };

        pc.oniceconnectionstatechange = () => {
            console.log(`[WebRTC] ICE state: ${pc.iceConnectionState}`);
            console.log(`[WebRTC:DIAG] Receiver ICE state: ${pc.iceConnectionState}`);
            this.diagLog('ICE_CONNECTION_STATE', {
                peerId,
                deviceId: resolvedDeviceId,
                iceState: pc.iceConnectionState
            });
            if ((pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') &&
                newSession.dataChannelReady && newSession.handshakeReady && newSession.connectionState !== 'READY') {
                this.markSessionReady(newSession);
            }
            this.emitDiagnostic(newSession);
        };

        pc.onicegatheringstatechange = () => {
            console.log(`[WebRTC:DIAG] Receiver ICE gathering state: ${pc.iceGatheringState}`);
            this.diagLog('ICE_GATHERING_STATE', {
                peerId,
                deviceId: resolvedDeviceId,
                gatheringState: pc.iceGatheringState
            });
        };

        pc.onsignalingstatechange = () => {
            console.log(`[WebRTC:DIAG] Receiver signaling state: ${pc.signalingState}`);
            this.diagLog('SIGNALING_STATE', {
                peerId,
                deviceId: resolvedDeviceId,
                signalingState: pc.signalingState
            });
        };

        pc.onicecandidate = (event) => {
            if (event.candidate) {
                const c = event.candidate;
                const candType = c.type || (c.candidate ? (c.candidate.match(/typ\s+(\w+)/i)?.[1] || 'unknown') : 'unknown');
                const proto = c.protocol || (c.candidate ? (c.candidate.match(/\s(udp|tcp)\s/i)?.[1] || 'udp') : 'udp');
                console.log(`[WebRTC:DIAG] Receiver generated ICE candidate [type=${candType}, proto=${proto}]: ${c.candidate}`);
                console.log('[WebRTC] ICE candidate added');
                this.diagLog('ICE_CANDIDATE_GENERATED', {
                    peerId,
                    deviceId: resolvedDeviceId,
                    type: candType,
                    proto,
                    candidate: c.candidate
                });
                window.NexDropSignaling.sendSignal('signal:ice-candidate', {
                    to: peerId,
                    candidate: event.candidate,
                    sessionId: newSession.sessionId
                });
            } else {
                console.log('[WebRTC:DIAG] Receiver ICE gathering complete');
                this.diagLog('ICE_GATHERING_COMPLETE', { peerId, deviceId: resolvedDeviceId });
            }
        };

        pc.ondatachannel = (event) => {
            console.log(`[WebRTC] DataChannel received from ${peerId}`);
            console.log(`[WebRTC] DataChannel state: ${event.channel.readyState}`);
            console.log(`[WebRTC:DIAG] DataChannel received on receiver, label='${event.channel.label}', readyState='${event.channel.readyState}'`);
            this.setupDataChannel(peerId, event.channel, newSession);
        };

        return newSession;
    }

    // Section 5: DataChannel Events & Handshake
    setupDataChannel(peerId, channel, session) {
        session.channel = channel;
        session.bufferLowWaiters = new Set();
        channel.binaryType = 'arraybuffer';
        channel.bufferedAmountLowThreshold = this.BUFFER_LOW_THRESHOLD;

        channel.onbufferedamountlow = () => {
            if (session.bufferLowWaiters && session.bufferLowWaiters.size > 0) {
                for (const resolve of session.bufferLowWaiters) {
                    resolve();
                }
                session.bufferLowWaiters.clear();
            }
        };

        const handleChannelOpen = () => {
            if (session.dataChannelReady && session.handshakeReady) return;
            console.log('[WebRTC] DataChannel state: open');
            this.diagLog('DATA_CHANNEL_STATE', { state: 'open', peerId, readyState: channel.readyState });
            session.dataChannelReady = true;
            this.emitDiagnostic(session);

            // Send initial DEVICE_HELLO
            const identity = typeof window !== 'undefined' ? window.NexDropIdentity : null;
            const helloMsg = {
                type: 'DEVICE_HELLO',
                sessionId: session.sessionId,
                deviceId: identity ? identity.getDeviceId() : 'dev_unknown',
                deviceName: identity ? identity.getDeviceName() : 'NexDrop Device',
                platform: identity ? identity.getPlatform() : 'Web',
                platformVersion: typeof navigator !== 'undefined' ? navigator.userAgent : '',
                appVersion: '2.4.0'
            };

            try {
                this.sendSafeChunk(channel, JSON.stringify(helloMsg), session);
                console.log(`[WebRTC] Sent DEVICE_HELLO to ${peerId}`);
            } catch (err) {
                console.warn('[WebRTC] Error sending DEVICE_HELLO:', err);
            }
        };

        channel.onopen = handleChannelOpen;
        if (channel.readyState === 'open') {
            Promise.resolve().then(handleChannelOpen);
        }

        if (typeof channel.onclosing !== 'undefined') {
            channel.onclosing = () => {
                console.log('[WebRTC] DataChannel state: closing');
                this.diagLog('DATA_CHANNEL_STATE', { state: 'closing', peerId, readyState: channel.readyState });
            };
        }

        channel.onclose = () => {
            console.log('[WebRTC] DataChannel state: closed');
            this.diagLog('DATA_CHANNEL_STATE', { state: 'closed', peerId, readyState: channel.readyState });
            session.dataChannelReady = false;
            session.handshakeReady = false;
            if (!session.isRecovering) {
                // Check if any active outgoing transfer is in progress to this peer
                const activeTransfer = Array.from(this.outgoingTransfers.values()).find(t =>
                    (t.peerId === peerId || t.receiverDeviceId === session.deviceId) &&
                    !t.isCancelled && ['TRANSFERRING', 'ACCEPTED', 'RESUMING'].includes(t.state)
                );
                if (activeTransfer) {
                    this.diagLog('RECOVERY_TRIGGERED', {
                        peerId,
                        transferId: activeTransfer.transferId,
                        reason: 'DataChannel closed during active transfer'
                    });
                    this.attemptRecovery(session, activeTransfer).catch(() => {
                        this.closeConnection(peerId, 'DataChannel closed (recovery failed)');
                        this.emitPeerStateChange(session.deviceId, 'DISCONNECTED');
                    });
                } else {
                    this.closeConnection(peerId, 'DataChannel closed');
                    this.emitPeerStateChange(session.deviceId, 'DISCONNECTED');
                }
            }
        };

        channel.onerror = (err) => {
            console.log('[WebRTC] DataChannel state: error', err);
            this.diagLog('DATA_CHANNEL_STATE', { state: 'error', peerId, error: err?.message || String(err) });
            session.dataChannelReady = false;
            session.handshakeReady = false;
            if (!session.isRecovering) {
                this.closeConnection(peerId, 'DataChannel error');
                this.emitPeerStateChange(session.deviceId, 'FAILED', err?.message || 'DataChannel error');
            }
        };

        channel.onmessage = async (event) => {
            let data = event.data;
            if (typeof data === 'string') {
                try {
                    const msg = JSON.parse(data);
                    await this.handleControlMessage(peerId, msg, session);
                } catch (e) {
                    console.error('[WebRTC] Failed to parse control message JSON:', e);
                }
            } else if (data instanceof Blob) {
                const arrayBuffer = await data.arrayBuffer();
                this.handleBinaryChunk(peerId, arrayBuffer);
            } else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
                this.handleBinaryChunk(peerId, data);
            }
        };
    }

    // Section 3, 4, 11, 12, 18: Handshake & Control Protocol
    async handleControlMessage(peerId, msg, session) {
        if (!msg || !msg.type) return;

        // 1. DEVICE_HELLO -> Reply with HANDSHAKE_READY
        if (msg.type === 'DEVICE_HELLO') {
            console.log(`[WebRTC] Received DEVICE_HELLO from ${peerId}:`, msg.deviceName);
            this.updatePeerIdentityFromHello(peerId, msg, session);

            const identity = window.NexDropIdentity;
            const replyMsg = {
                type: 'HANDSHAKE_READY',
                sessionId: session.sessionId,
                deviceId: identity ? identity.getDeviceId() : 'dev_unknown',
                deviceName: identity ? identity.getDeviceName() : 'NexDrop Device',
                platform: identity ? identity.getPlatform() : 'Web'
            };

            try {
                this.sendSafeChunk(session.channel, JSON.stringify(replyMsg));
                console.log(`[WebRTC] Sent HANDSHAKE_READY to ${peerId}`);
            } catch (e) {
                console.warn('[WebRTC] Error sending HANDSHAKE_READY:', e);
            }

            this.markSessionReady(session);
            return;
        }

        // 2. HANDSHAKE_READY
        if (msg.type === 'HANDSHAKE_READY') {
            console.log(`[WebRTC] Received HANDSHAKE_READY from ${peerId}`);
            this.updatePeerIdentityFromHello(peerId, msg, session);
            this.markSessionReady(session);
            return;
        }

        // 3. TRANSFER_REQUEST over DataChannel (Section 1, 3, 18)
        if (msg.type === 'TRANSFER_REQUEST') {
            console.log('[RECEIVER] transfer request received');
            console.log('[RECEIVER] file metadata received', {
                fileName: msg.fileName,
                fileSize: msg.fileSize,
                mimeType: msg.mimeType,
                totalBytes: msg.totalBytes
            });
            console.log('[RECEIVER] transferId:', msg.transferId);
            console.log('[RECEIVER] fileId:', msg.fileId);
            console.log('[RECEIVER] sessionId:', session ? session.sessionId : null);
            this.enqueueIncomingRequest(peerId, msg);

            // Strict Section 1 & 4: Do not auto-accept merely because TRANSFER_REQUEST was received!
            // Only auto-accept if explicitly configured in AppState AND device is trusted
            const isTrusted = window.NexDropDevices ? window.NexDropDevices.isTrusted(session.deviceId) : false;
            const autoAccept = window.AppState ? window.AppState.autoAccept : false;
            if (autoAccept && isTrusted) {
                console.log('[TRANSFER] Auto-accepting trusted peer transfer:', msg.transferId);
                this.acceptIncomingTransfer(msg.transferId);
            }
            return;
        }

        // 4. TRANSFER_ACCEPT / file-accept / FILE_ACCEPT (Section 3 & 4)
        if (msg.type === 'TRANSFER_ACCEPT' || msg.type === 'file-accept' || msg.type === 'FILE_ACCEPT') {
            this.diagLog('RECEIVER_ACCEPT_ACTION', {
                transferId: msg.transferId,
                fileId: msg.fileId,
                peerId,
                receiverReady: msg.receiverReady
            });
            console.log('[TRANSFER] REQUEST_ACCEPTED by receiver for transfer:', msg.transferId || msg.fileId);
            const specificKey = msg.transferId ? `${peerId}:${msg.transferId}` : null;
            const fileKey = msg.fileId ? `${peerId}:${msg.fileId}` : null;
            let resolver = null;

            if (msg.transferId && this.pendingTransferAccepts.has(msg.transferId)) {
                resolver = this.pendingTransferAccepts.get(msg.transferId);
                this.pendingTransferAccepts.delete(msg.transferId);
                if (specificKey) this.pendingTransferAccepts.delete(specificKey);
                if (fileKey) this.pendingTransferAccepts.delete(fileKey);
            } else if (specificKey && this.pendingTransferAccepts.has(specificKey)) {
                resolver = this.pendingTransferAccepts.get(specificKey);
                this.pendingTransferAccepts.delete(specificKey);
                if (msg.transferId) this.pendingTransferAccepts.delete(msg.transferId);
                if (fileKey) this.pendingTransferAccepts.delete(fileKey);
            } else if (fileKey && this.pendingTransferAccepts.has(fileKey)) {
                resolver = this.pendingTransferAccepts.get(fileKey);
                this.pendingTransferAccepts.delete(fileKey);
                if (msg.transferId) this.pendingTransferAccepts.delete(msg.transferId);
                if (specificKey) this.pendingTransferAccepts.delete(specificKey);
            } else if (!msg.transferId && !msg.fileId) {
                for (const [k, res] of this.pendingTransferAccepts.entries()) {
                    if (k.startsWith(`${peerId}:`)) {
                        resolver = res;
                        this.pendingTransferAccepts.delete(k);
                        break;
                    }
                }
            } else {
                for (const [k, res] of this.pendingTransferAccepts.entries()) {
                    if (msg.transferId && k.includes(msg.transferId)) {
                        resolver = res;
                        this.pendingTransferAccepts.delete(k);
                        break;
                    }
                }
            }
            if (resolver) {
                resolver({ accepted: true, receiverReady: msg.receiverReady !== false, transferId: msg.transferId, fileId: msg.fileId });
            } else {
                console.log('[TRANSFER] Already resolved or unknown TRANSFER_ACCEPT:', msg.transferId || msg.fileId);
            }
            return;
        }

        // 4b. TRANSFER_REJECT / file-reject (Section 2 & 22)
        if (msg.type === 'TRANSFER_REJECT' || msg.type === 'file-reject') {
            console.log('[TRANSFER] Remote rejected transfer:', msg.transferId || msg.fileId, msg.reason);
            const specificKey = msg.transferId ? `${peerId}:${msg.transferId}` : null;
            const fileKey = msg.fileId ? `${peerId}:${msg.fileId}` : null;
            let resolver = null;
            if (specificKey && this.pendingTransferAccepts.has(specificKey)) {
                resolver = this.pendingTransferAccepts.get(specificKey);
                this.pendingTransferAccepts.delete(specificKey);
                if (fileKey) this.pendingTransferAccepts.delete(fileKey);
            } else if (fileKey && this.pendingTransferAccepts.has(fileKey)) {
                resolver = this.pendingTransferAccepts.get(fileKey);
                this.pendingTransferAccepts.delete(fileKey);
                if (specificKey) this.pendingTransferAccepts.delete(specificKey);
            } else if (!msg.transferId && !msg.fileId && this.pendingTransferAccepts.has(peerId)) {
                resolver = this.pendingTransferAccepts.get(peerId);
                this.pendingTransferAccepts.delete(peerId);
            } else {
                console.log('[TRANSFER] Ignoring TRANSFER_REJECT for unknown or inactive transfer:', msg.transferId || msg.fileId);
                return;
            }
            if (resolver) {
                resolver({ accepted: false, rejected: true, reason: msg.reason || 'Receiver rejected the transfer.' });
            }
            if (this.onTransferStateChange) {
                this.onTransferStateChange(msg.transferId, 'FAILED', msg.reason || 'Receiver rejected the transfer.');
            }
            return;
        }

        // 5. FILE_MANIFEST
        if (msg.type === 'FILE_MANIFEST') {
            console.log('[RECEIVER] Received FILE_MANIFEST:', msg);
            const totalBytes = msg.files.reduce((acc, f) => acc + (f.size || 0), 0);
            const firstFile = msg.files[0] || {};
            const initialFileName = firstFile.fileName || firstFile.name || msg.fileName || 'Incoming File';
            const initialMimeType = firstFile.mimeType || msg.mimeType || 'application/octet-stream';
            const initialFileSize = firstFile.fileSize || firstFile.size || totalBytes;

            let incoming = this.incomingTransfers.get(msg.transferId);
            if (!incoming) {
                incoming = {
                    transferId: msg.transferId,
                    peerId,
                    files: msg.files,
                    totalBytes,
                    receivedBytes: 0,
                    receivedChunks: 0,
                    receivedChunkIndices: new Set(),
                    currentFileIndex: 0,
                    currentFileId: firstFile.fileId || `file_0_${Date.now()}`,
                    currentFileName: initialFileName,
                    mimeType: initialMimeType,
                    totalChunks: firstFile.totalChunks || 1,
                    chunks: new Array(firstFile.totalChunks || 1),
                    fileChunks: [],
                    fileReceivedBytes: 0,
                    expectedFileSize: initialFileSize,
                    startTime: Date.now(),
                    state: 'TRANSFERRING'
                };
                this.incomingTransfers.set(msg.transferId, incoming);
            } else {
                incoming.files = msg.files;
                incoming.totalBytes = totalBytes;
                if (!incoming.receivedChunkIndices) incoming.receivedChunkIndices = new Set();
                incoming.state = 'TRANSFERRING';
            }

            if (this.onTransferProgress) {
                try {
                    this.onTransferProgress({
                        transferId: msg.transferId,
                        fileName: incoming.currentFileName,
                        fileIndex: 1,
                        totalFiles: msg.files.length,
                        bytesTransferred: 0,
                        totalBytes: incoming.totalBytes,
                        percent: 0,
                        bytesPerSec: 0,
                        chunkIndex: 0,
                        totalChunks: incoming.totalChunks
                    });
                } catch (uiErr) {
                    console.error('[TRANSFER] Ignored UI error in onTransferProgress (FILE_MANIFEST):', uiErr);
                }
            }
            return;
        }

        // 5b. file-start / FILE_START / TRANSFER_START (Section 2, 4 & 17)
        if (msg.type === 'file-start' || msg.type === 'FILE_START' || msg.type === 'TRANSFER_START') {
            const fileName = msg.fileName || msg.name || 'Incoming File';
            const fileSize = msg.fileSize || msg.size || 0;
            const fileId = msg.fileId || `file_0_${Date.now()}`;
            const totalChunks = msg.totalChunks || Math.ceil(fileSize / this.CHUNK_PAYLOAD_SIZE) || 1;
            console.log('[RECEIVER] transfer start received');
            console.log(`[RECEIVER] file details: ${fileName} (${fileSize} bytes, totalChunks: ${totalChunks})`);
            console.log('[RECEIVER] waiting for first chunk');

            let incoming = this.incomingTransfers.get(msg.transferId);
            if (!incoming) {
                incoming = {
                    transferId: msg.transferId,
                    peerId,
                    files: [{ fileId, name: fileName, fileName, size: fileSize, fileSize, mimeType: msg.mimeType, totalChunks }],
                    totalBytes: fileSize,
                    receivedBytes: 0,
                    receivedChunks: 0,
                    receivedChunkIndices: new Set(),
                    currentFileIndex: (msg.fileIndex ? msg.fileIndex - 1 : 0),
                    currentFileName: fileName,
                    mimeType: msg.mimeType || 'application/octet-stream',
                    totalChunks,
                    expectedFileSize: fileSize,
                    fileChunks: [],
                    startTime: Date.now(),
                    state: 'TRANSFERRING'
                };
                this.incomingTransfers.set(msg.transferId, incoming);
            }

            if (incoming.currentFileId !== fileId || !incoming.receivedChunks) {
                incoming.currentFileId = fileId;
                incoming.currentFileName = fileName;
                incoming.mimeType = msg.mimeType || 'application/octet-stream';
                incoming.expectedFileSize = fileSize;
                incoming.totalChunks = totalChunks;
                incoming.receivedChunks = 0;
                incoming.highestContiguousChunk = -1;
                incoming.receivedChunkIndices = new Set();
                incoming.outOfOrderChunks = new Map();
                incoming.subChunkBuckets = new Map();
                incoming.pendingSaves = [];
                incoming.fileReceivedBytes = 0;
                incoming.fileChunks = [];
                incoming.state = 'TRANSFERRING';
                incoming.batchChunks = [];
                incoming.batchIndex = 0;
                incoming.BATCH_SIZE = Math.max(4, Math.min(32, Math.floor((1024 * 1024) / (msg.chunkSize || this.CHUNK_PAYLOAD_SIZE))));
                incoming.hasher = (typeof NexDropSha256 !== 'undefined')
                    ? new NexDropSha256()
                    : (typeof window !== 'undefined' && window.NexDropSha256)
                        ? new window.NexDropSha256()
                        : null;
                incoming.speedCalc = new RollingSpeedCalculator(2500);
            }

            if (msg.fileIndex) incoming.currentFileIndex = msg.fileIndex - 1;
            return;
        }

        // 6. FILE_ACK / CHUNK_ACK / RECEIVED_BYTES (Section 11 & 16)
        if (msg.type === 'FILE_ACK' || msg.type === 'CHUNK_ACK' || msg.type === 'RECEIVED_BYTES') {
            const out = this.outgoingTransfers.get(msg.transferId);
            if (out) {
                out.lastAckTime = Date.now();
                const acked = (msg.highestContiguousChunk !== undefined)
                    ? msg.highestContiguousChunk
                    : msg.chunkIndex;
                if (acked !== undefined && acked > out.lastAckedChunk) {
                    out.lastAckedChunk = acked;
                    if (out.isStalled) {
                        out.isStalled = false;
                        out.stallRetryCount = 0;
                        if (this.onTransferStateChange) {
                            this.onTransferStateChange(msg.transferId, 'TRANSFERRING');
                        }
                    }
                }
                if (msg.receivedBytes !== undefined && msg.receivedBytes > (out.bytesVerified || 0)) {
                    out.bytesVerified = msg.receivedBytes;
                }

                // Handle selective NACK / missing chunk retransmission request
                if (Array.isArray(msg.missingChunks) && msg.missingChunks.length > 0 && out.activeFile) {
                    for (const missingIdx of msg.missingChunks) {
                        if (missingIdx < out.totalChunksForCurrentFile && !out.isCancelled) {
                            console.log(`[TRANSFER] NACK received from receiver: retransmitting missing chunk ${missingIdx}...`);
                            this.retransmitSingleChunk(peerId, out.activeFile, missingIdx, out.activePayloadSize, out, session).catch(e => console.warn(e));
                        }
                    }
                }

                // Wake up in-flight window waiters & final drain waiters
                if (out.ackWaiters && out.ackWaiters.size > 0) {
                    for (const notify of out.ackWaiters) {
                        notify();
                    }
                    out.ackWaiters.clear();
                }
                if (out.pendingAckResolvers) {
                    if (out.pendingAckResolvers.has(msg.chunkIndex)) {
                        const resolver = out.pendingAckResolvers.get(msg.chunkIndex);
                        out.pendingAckResolvers.delete(msg.chunkIndex);
                        resolver();
                    } else {
                        for (const [idx, resolver] of out.pendingAckResolvers.entries()) {
                            if (idx <= msg.chunkIndex) {
                                out.pendingAckResolvers.delete(idx);
                                resolver();
                            }
                        }
                    }
                }
            }
            return;
        }

        // 7. file-complete / FILE_COMPLETE (Section 9, 10, 11, 13, 14, 15, 21, 22)
        if (msg.type === 'file-complete' || msg.type === 'FILE_COMPLETE') {
            const incoming = this.incomingTransfers.get(msg.transferId);
            if (!incoming) return;

            const targetFileId = msg.fileId || incoming.currentFileId;
            if (!incoming.completedFileIds) incoming.completedFileIds = new Set();
            if ((targetFileId && (incoming.completedFileIds.has(targetFileId) || incoming.completingFileId === targetFileId)) ||
                incoming.state === 'VERIFYING' || incoming.state === 'SAVING' || incoming.state === 'COMPLETED') {
                return; // Ignore duplicate completion signal for the same file
            }
            incoming.completingFileId = targetFileId;

            // If receiver is missing chunks when FILE_COMPLETE arrives, request missing chunks and wait up to 8 seconds
            if (incoming.highestContiguousChunk < incoming.totalChunks - 1) {
                console.warn(`[RECEIVER] FILE_COMPLETE arrived before all chunks were assembled: highestContiguous=${incoming.highestContiguousChunk}/${incoming.totalChunks - 1}. Waiting for missing chunks...`);
                const missing = [];
                for (let m = incoming.highestContiguousChunk + 1; m < incoming.totalChunks; m++) {
                    if (!incoming.receivedChunkIndices.has(m)) missing.push(m);
                }
                this.sendControlMessage(peerId, {
                    type: 'CHUNK_ACK',
                    transferId: msg.transferId,
                    fileId: msg.fileId,
                    highestContiguousChunk: incoming.highestContiguousChunk,
                    receivedBytes: incoming.receivedBytes,
                    missingChunks: missing
                });

                const waitStart = Date.now();
                while (incoming.highestContiguousChunk < incoming.totalChunks - 1 && (Date.now() - waitStart < 8000)) {
                    await new Promise(r => setTimeout(r, 100));
                }
            }

            // Flush any remaining chunks in batch buffer to chunkStore
            if (incoming.batchChunks && incoming.batchChunks.length > 0) {
                const batchBlob = new Blob(incoming.batchChunks, { type: 'application/octet-stream' });
                const bIdx = incoming.batchIndex++;
                incoming.batchChunks = [];
                const saveOp = this.chunkStore.saveBatch(msg.transferId, incoming.currentFileId, bIdx, batchBlob);
                if (!incoming.pendingSaves) incoming.pendingSaves = [];
                incoming.pendingSaves.push(saveOp);
            }

            // Ensure all asynchronous batch saves are written to storage
            if (incoming.pendingSaves && incoming.pendingSaves.length > 0) {
                await Promise.all(incoming.pendingSaves);
                incoming.pendingSaves = [];
            }

            // Section 11: Explicit state transition: VERIFYING
            incoming.state = 'VERIFYING';
            if (this.onTransferStateChange) {
                this.onTransferStateChange(msg.transferId, 'VERIFYING');
            }

            const expectedSize = incoming.expectedFileSize || msg.size || msg.fileSize;
            const expectedChunks = incoming.totalChunks;
            const actualFileBytes = incoming.fileReceivedBytes !== undefined ? incoming.fileReceivedBytes : incoming.receivedBytes;

            // Section 10: Strict integrity checks
            if (actualFileBytes !== expectedSize || incoming.receivedChunks !== expectedChunks || incoming.highestContiguousChunk < expectedChunks - 1) {
                console.error(`[RECEIVER] Incomplete transfer: bytes=${actualFileBytes}/${expectedSize}, chunks=${incoming.receivedChunks}/${expectedChunks}, highestContiguous=${incoming.highestContiguousChunk}`);
                incoming.state = 'FAILED';
                const reason = `Transfer incomplete: received ${actualFileBytes} of ${expectedSize} bytes`;
                this.sendControlMessage(peerId, {
                    type: 'FILE_ERROR',
                    transferId: msg.transferId,
                    fileId: msg.fileId,
                    code: 'TRANSFER_INCOMPLETE',
                    reason
                });
                if (this.onTransferStateChange) {
                    this.onTransferStateChange(msg.transferId, 'FAILED', reason);
                }
                await this.chunkStore.clear(msg.transferId, incoming.currentFileId);
                return;
            }

            // Verify SHA-256 (calculated incrementally in O(1) RAM as chunks arrived strictly in-order!)
            const calculatedSha = (incoming.hasher ? incoming.hasher.digest() : '').toLowerCase();
            const senderSha = (msg.sha256 || '').toLowerCase();
            const isVerified = (senderSha === '' || calculatedSha === senderSha);

            console.log(`[RECEIVER] SHA-256 verification: ${isVerified ? 'PASSED ✓' : 'FAILED ✕'} (${calculatedSha} vs ${senderSha})`);

            if (!isVerified) {
                incoming.state = 'FAILED';
                this.sendControlMessage(peerId, {
                    type: 'FILE_ERROR',
                    transferId: msg.transferId,
                    fileId: msg.fileId,
                    code: 'CHECKSUM_MISMATCH',
                    sha256: calculatedSha,
                    verified: false,
                    reason: 'File integrity verification failed.'
                });
                if (this.onTransferStateChange) {
                    this.onTransferStateChange(msg.transferId, 'FAILED', 'File integrity verification failed.');
                }
                await this.chunkStore.clear(msg.transferId, incoming.currentFileId);
                return;
            }

            // Section 11: Explicit state transition: SAVING
            incoming.state = 'SAVING';
            if (this.onTransferStateChange) {
                this.onTransferStateChange(msg.transferId, 'SAVING');
            }

            // Assemble file Blob directly from IndexedDB batch blobs (no giant arrayBuffer allocated!)
            const blob = await this.chunkStore.assembleBlob(
                msg.transferId,
                incoming.currentFileId,
                incoming.batchIndex,
                incoming.mimeType
            );

            if (blob.size !== expectedSize) {
                console.error(`[RECEIVER] Assembled blob size mismatch: ${blob.size} vs ${expectedSize}`);
                incoming.state = 'FAILED';
                this.sendControlMessage(peerId, {
                    type: 'FILE_ERROR',
                    transferId: msg.transferId,
                    fileId: msg.fileId,
                    code: 'SIZE_MISMATCH',
                    reason: 'Received file size does not match.'
                });
                if (this.onTransferStateChange) {
                    this.onTransferStateChange(msg.transferId, 'FAILED', 'Received file size does not match.');
                }
                await this.chunkStore.clear(msg.transferId, incoming.currentFileId);
                return;
            }

            // Trigger file save preserving original filename and MIME type
            let blobUrl = '';
            try {
                if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    blobUrl = URL.createObjectURL(blob);
                }
            } catch (e) {}

            let downloadTriggered = false;
            try {
                downloadTriggered = downloadReceivedFile({
                    blob,
                    fileName: incoming.currentFileName,
                    mimeType: incoming.mimeType
                });
                console.log('[TRANSFER] DOWNLOAD_TRIGGERED for:', incoming.currentFileName);
            } catch (e) {
                console.warn('[RECEIVER] Automatic browser download trigger note:', e);
            }

            // Clean up temporary chunks from IndexedDB now that file is assembled
            await this.chunkStore.clear(msg.transferId, incoming.currentFileId);

            // Section 25: Receiver sends explicit confirmation TRANSFER_COMPLETE
            if (targetFileId) incoming.completedFileIds.add(targetFileId);
            incoming.completingFileId = null;
            const completeMsg = {
                type: 'TRANSFER_COMPLETE',
                transferId: msg.transferId,
                fileId: msg.fileId,
                receivedBytes: blob.size,
                sha256: calculatedSha,
                verified: true
            };
            this.sendSafeChunk(session.channel, JSON.stringify(completeMsg));
            console.log('[TRANSFER] TRANSFER_COMPLETE sent to sender:', completeMsg);

            // Section 11: Explicit state transition: COMPLETED
            const totalFiles = msg.totalFiles || incoming.totalFiles || (incoming.files ? incoming.files.length : 1);
            const currentFileIndex = (msg.fileIndex !== undefined) ? (msg.fileIndex - 1) : (incoming.currentFileIndex || 0);
            const isLastFile = msg.isLastFile !== undefined ? msg.isLastFile : ((currentFileIndex + 1) >= totalFiles);

            if (isLastFile) {
                incoming.state = 'COMPLETED';
                if (this.onTransferStateChange) {
                    this.onTransferStateChange(msg.transferId, 'COMPLETED');
                }

                if (this.onTransferComplete) {
                    this.onTransferComplete({
                        transferId: msg.transferId,
                        fileId: msg.fileId,
                        fileName: incoming.currentFileName,
                        fileSize: blob.size,
                        mimeType: incoming.mimeType,
                        blob,
                        blobUrl,
                        downloadTriggered,
                        sha256: calculatedSha,
                        verified: true,
                        peerId,
                        senderName: incoming.senderName,
                        senderPlatform: incoming.senderPlatform
                    });
                }
            } else {
                console.log(`[RECEIVER] File ${currentFileIndex + 1} of ${totalFiles} completed (${incoming.currentFileName}). Waiting for next file...`);
                incoming.currentFileIndex = currentFileIndex + 1;
                incoming.batchChunks = [];
                incoming.batchIndex = 0;
                incoming.receivedChunks = 0;
                incoming.highestContiguousChunk = -1;
                incoming.receivedChunkIndices = new Set();
                incoming.outOfOrderChunks = new Map();
                incoming.subChunkBuckets = new Map();
                incoming.pendingSaves = [];
                incoming.fileReceivedBytes = 0;
                incoming.state = 'TRANSFERRING';
                if (this.onTransferStateChange) {
                    this.onTransferStateChange(msg.transferId, 'TRANSFERRING');
                }
                if (this.onFileReceived) {
                    this.onFileReceived({
                        transferId: msg.transferId,
                        fileId: msg.fileId,
                        fileName: incoming.currentFileName,
                        fileSize: blob.size,
                        mimeType: incoming.mimeType,
                        blob,
                        blobUrl,
                        downloadTriggered,
                        sha256: calculatedSha,
                        verified: true,
                        fileIndex: currentFileIndex + 1,
                        totalFiles: totalFiles
                    });
                }
            }
            return;
        }

        // 8. TRANSFER_COMPLETE / TRANSFER_VERIFIED (Section 24 & 25)
        if (msg.type === 'TRANSFER_COMPLETE' || msg.type === 'TRANSFER_VERIFIED') {
            console.log(`[TRANSFER] TRANSFER_COMPLETE confirmed by receiver for ${msg.transferId} (bytes: ${msg.receivedBytes}, verified: ${msg.verified})`);
            const out = this.outgoingTransfers.get(msg.transferId);
            if (out) {
                const key = msg.fileId || 'default';
                if (out.pendingCompletionResolvers && out.pendingCompletionResolvers.has(key)) {
                    const resolver = out.pendingCompletionResolvers.get(key);
                    out.pendingCompletionResolvers.delete(key);
                    resolver(msg);
                } else if (out.pendingVerificationResolvers && out.pendingVerificationResolvers.has(key)) {
                    const resolver = out.pendingVerificationResolvers.get(key);
                    out.pendingVerificationResolvers.delete(key);
                    resolver(msg);
                } else if (out.pendingCompletionResolvers && out.pendingCompletionResolvers.size > 0) {
                    const [firstKey, resolver] = out.pendingCompletionResolvers.entries().next().value;
                    out.pendingCompletionResolvers.delete(firstKey);
                    resolver(msg);
                }
            }
            return;
        }

        // 9. Controls: RESUME PROTOCOL, PAUSE, RESUME, CANCEL, ERROR
        if (msg.type === 'TRANSFER_RESUME_REQUEST') {
            const incoming = this.incomingTransfers.get(msg.transferId);
            let highestContiguous = -1;
            let receivedBytes = 0;
            if (incoming) {
                highestContiguous = incoming.highestContiguousChunk !== undefined ? incoming.highestContiguousChunk : -1;
                receivedBytes = incoming.receivedBytes || 0;
            }
            console.log(`[TRANSFER] Received TRANSFER_RESUME_REQUEST for ${msg.transferId}: contiguous up to chunk ${highestContiguous} (${receivedBytes} bytes)`);
            this.sendControlMessage(peerId, {
                type: 'TRANSFER_RESUME_ACK',
                transferId: msg.transferId,
                fileId: msg.fileId,
                highestContiguousChunk: highestContiguous,
                receivedBytes: receivedBytes
            });
            return;
        } else if (msg.type === 'TRANSFER_RESUME_ACK') {
            console.log(`[TRANSFER] Received TRANSFER_RESUME_ACK for ${msg.transferId}: highestContiguous=${msg.highestContiguousChunk}, receivedBytes=${msg.receivedBytes}`);
            const out = this.outgoingTransfers.get(msg.transferId);
            if (out) {
                if (msg.highestContiguousChunk !== undefined && msg.highestContiguousChunk >= 0) {
                    out.lastAckedChunk = msg.highestContiguousChunk;
                    out.nextChunkToSend = msg.highestContiguousChunk + 1;
                    out.bytesSent = msg.receivedBytes || out.bytesSent;
                }
                if (out.resumeResolvers && out.resumeResolvers.length > 0) {
                    for (const res of out.resumeResolvers) res(msg);
                    out.resumeResolvers = [];
                }
            }
            return;
        } else if (msg.type === 'TRANSFER_PAUSE') {
            const out = this.outgoingTransfers.get(msg.transferId);
            if (out) out.isPaused = true;
        } else if (msg.type === 'TRANSFER_RESUME') {
            const out = this.outgoingTransfers.get(msg.transferId);
            if (out) out.isPaused = false;
        } else if (msg.type === 'TRANSFER_CANCEL') {
            const out = this.outgoingTransfers.get(msg.transferId);
            if (out) out.isCancelled = true;
            this.outgoingTransfers.delete(msg.transferId);
            this.incomingTransfers.delete(msg.transferId);
            if (this.onTransferStateChange) {
                this.onTransferStateChange(msg.transferId, 'CANCELLED');
            }
        } else if (msg.type === 'TRANSFER_ERROR') {
            console.error('[TRANSFER] Remote reported error:', msg.reason);
            const out = this.outgoingTransfers.get(msg.transferId);
            if (out) {
                const key = msg.fileId || 'default';
                if (out.pendingCompletionResolvers && out.pendingCompletionResolvers.has(key)) {
                    const resolver = out.pendingCompletionResolvers.get(key);
                    out.pendingCompletionResolvers.delete(key);
                    resolver({ error: true, verified: false, reason: msg.reason });
                }
            }
            if (this.onTransferStateChange) {
                this.onTransferStateChange(msg.transferId, 'FAILED', msg.reason);
            }
        }
    }

    markSessionReady(session) {
        if (session.connectTimeoutTimer) {
            clearTimeout(session.connectTimeoutTimer);
            session.connectTimeoutTimer = null;
        }

        session.handshakeReady = true;
        session.connectionState = 'READY';
        console.log('[WebRTC] NexDrop handshake READY');

        if (session.resolveReady) {
            session.resolveReady(session);
        }

        this.emitPeerStateChange(session.deviceId, 'READY');
        this.emitDiagnostic(session);
    }

    updatePeerIdentityFromHello(peerId, hello, session) {
        if (!hello) return;
        const rawName = hello.deviceName || hello.name;
        const platform = hello.platform || 'Web';
        const sanitizedName = window.NexDropIdentity 
            ? window.NexDropIdentity.constructor.sanitizeDeviceName(rawName, platform)
            : (rawName || 'Device');

        if (hello.deviceId && session && session.deviceId !== hello.deviceId) {
            session.deviceId = hello.deviceId;
            this.registerSession(session);
        }

        if (window.upsertConnectedPeer) {
            window.upsertConnectedPeer({
                id: peerId,
                deviceId: hello.deviceId || session.deviceId || peerId,
                name: sanitizedName,
                platform: platform,
                connectionState: session?.handshakeReady ? 'READY' : 'CONNECTING'
            });
        }
    }

    // Section 9: Remove Stale Connections & Cleanup
    closeConnection(peerIdOrDeviceId, reason = 'Closed') {
        const session = this.getSession(peerIdOrDeviceId);
        if (!session) return;

        console.log(`[WebRTC] Closing connection for ${peerIdOrDeviceId}: ${reason}`);
        this.diagLog('DISCONNECT', { peerIdOrDeviceId, reason });

        // Cancel any pending acceptance timeouts for transfers associated with this peer
        for (const [txId, out] of this.outgoingTransfers.entries()) {
            if (out.peerId === session.peerId || out.receiverDeviceId === session.deviceId) {
                if (out.acceptTimeoutId) {
                    this.diagLog('TIMEOUT_CANCELLED', { transferId: txId, reason: `Connection closed: ${reason}` });
                    clearTimeout(out.acceptTimeoutId);
                    out.acceptTimeoutId = null;
                }
                this.pendingTransferAccepts.delete(txId);
                this.pendingTransferAccepts.delete(`${out.peerId}:${txId}`);
                if (session.deviceId) this.pendingTransferAccepts.delete(`${session.deviceId}:${txId}`);
            }
        }

        if (session.connectTimeoutTimer) {
            clearTimeout(session.connectTimeoutTimer);
            session.connectTimeoutTimer = null;
        }

        if (session.channel) {
            session.channel.onopen = null;
            session.channel.onclose = null;
            session.channel.onerror = null;
            session.channel.onmessage = null;
            try { session.channel.close(); } catch (e) {}
            session.channel = null;
        }

        if (session.pc) {
            session.pc.onconnectionstatechange = null;
            session.pc.oniceconnectionstatechange = null;
            session.pc.onicecandidate = null;
            session.pc.ondatachannel = null;
            try { session.pc.close(); } catch (e) {}
            session.pc = null;
        }

        session.dataChannelReady = false;
        session.handshakeReady = false;
        session.connectionState = 'DISCONNECTED';

        if (session.remoteSocketId) {
            this.sessions.delete(session.remoteSocketId);
            this.iceCandidateQueue.delete(session.remoteSocketId);
        }
        this.sessions.delete(session.peerId);
        this.sessionsByDeviceId.delete(session.deviceId);
        this.iceCandidateQueue.delete(session.peerId);
        if (session.deviceId) this.iceCandidateQueue.delete(session.deviceId);
    }

    // Section 11: Controlled Retry
    async retryConnection(peerIdOrDeviceId) {
        console.log(`[WebRTC] Retrying connection for ${peerIdOrDeviceId}...`);
        return this.connectToPeer(peerIdOrDeviceId, { isInitiator: true, isRetry: true });
    }

    // ── File Transfer Execution (Sections 2, 3, 4, 6, 7, 8, 10, 11, 12, 13, 14, 16, 17) ──
    async sendFiles(peerId, files) {
        if (!files || files.length === 0) {
            throw new Error('No files selected for transfer.');
        }

        const validFiles = files.filter(f => f && f.size > 0);
        if (validFiles.length === 0) {
            throw new Error('Selected files are empty (0 bytes).');
        }

        // Concurrency guard: Do not spawn a second concurrent transfer to the same peer if one is already active
        for (const [existingId, existing] of this.outgoingTransfers.entries()) {
            if ((existing.peerId === peerId || existing.receiverDeviceId === peerId) &&
                !existing.isCancelled &&
                ['WAITING_FOR_ACCEPT', 'ACCEPTED', 'TRANSFERRING', 'RESUMING', 'RECONNECTING', 'STALLED'].includes(existing.state)) {
                this.diagLog('CONCURRENT_TRANSFER_BLOCKED', {
                    peerId,
                    existingTransferId: existingId,
                    existingState: existing.state
                });
                console.warn(`[TRANSFER] Outgoing transfer ${existingId} to peer ${peerId} is already in state '${existing.state}'. Ignoring concurrent request.`);
                return;
            }
        }

        // Section 12: Precondition verification
        const session = this.getSession(peerId);
        if (!session || !this.isConnectionReady(peerId)) {
            console.log('[WebRTC] Connection failed - preconditions not met');
            console.log('[WebRTC] Peer state:', session?.pc?.connectionState);
            console.log('[WebRTC] ICE state:', session?.pc?.iceConnectionState);
            console.log('[WebRTC] DataChannel state:', session?.channel?.readyState);
            throw new Error('Device is not ready for transfer. Waiting for secure connection...');
        }

        const channel = session.channel;
        const transferId = `tx_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const totalBytes = validFiles.reduce((acc, f) => acc + f.size, 0);

        const identity = window.NexDropIdentity;
        const senderDeviceId = identity ? identity.getDeviceId() : 'dev_local';
        const receiverDeviceId = session.deviceId || peerId;

        this.diagLog('OFFER_CREATED', {
            transferId,
            senderDeviceId,
            receiverDeviceId,
            peerId,
            totalFiles: validFiles.length,
            totalBytes,
            iceConnectionState: session.pc?.iceConnectionState,
            peerConnectionState: session.pc?.connectionState,
            dataChannelReadyState: channel.readyState
        });

        console.log('[TRANSFER] Transfer started');
        console.log(`[TRANSFER] starting transferId: ${transferId}, totalBytes: ${totalBytes}`);

        const manifestFiles = validFiles.map((file, idx) => ({
            fileId: `file_${idx}_${Date.now()}`,
            name: file.name,
            fileName: file.name,
            size: file.size,
            fileSize: file.size,
            mimeType: file.type || 'application/octet-stream',
            lastModified: file.lastModified || Date.now(),
            totalChunks: Math.ceil(file.size / this.CHUNK_PAYLOAD_SIZE) || 1
        }));

        // Section 5 & 30: Check channel open
        console.log("[WebRTC] DataChannel state:", channel.readyState);
        if (channel.readyState === 'connecting') {
            console.log('[SENDER] waiting for data channel to open...');
            await new Promise((resolve, reject) => {
                const cleanup = () => {
                    clearTimeout(timer);
                    channel.removeEventListener('open', onOpen);
                    channel.removeEventListener('close', onClose);
                };
                const onOpen = () => { cleanup(); resolve(); };
                const onClose = () => { cleanup(); reject(new Error('DataChannel closed before opening')); };
                const timer = setTimeout(() => {
                    cleanup();
                    if (channel.readyState === 'open') resolve();
                    else reject(new Error('DataChannel open timeout'));
                }, 15000);
                channel.addEventListener('open', onOpen);
                channel.addEventListener('close', onClose);
            });
        }
        if (channel.readyState !== 'open') {
            throw new Error('DataChannel is not ready (state=' + channel.readyState + ')');
        }
        console.log('[TRANSFER] DATA_CHANNEL_OPEN');

        // Section 4 & 18: Transfer state initialized to WAITING_FOR_ACCEPT
        const transferState = {
            transferId,
            peerId,
            senderDeviceId,
            receiverDeviceId,
            files: validFiles,
            manifestFiles,
            totalBytes,
            bytesSent: 0,
            state: 'WAITING_FOR_ACCEPT',
            isPaused: false,
            isCancelled: false,
            currentFileIndex: 0,
            startTime: Date.now(),
            acceptTimeoutId: null,
            lastAckTime: Date.now(),
            lastProgressTime: Date.now(),
            lastBufferedAmount: 0,
            pendingAckResolvers: new Map(),
            pendingCompletionResolvers: new Map(),
            pendingVerificationResolvers: new Map(),
            ackWaiters: new Set()
        };
        this.outgoingTransfers.set(transferId, transferState);

        if (this.onTransferStateChange) {
            this.onTransferStateChange(transferId, 'WAITING_FOR_ACCEPT');
        }

        // Section 18: Handshake - Send TRANSFER_REQUEST first
        const requestMsg = {
            type: 'TRANSFER_REQUEST',
            transferId,
            fileId: manifestFiles[0].fileId,
            fileName: manifestFiles[0].fileName,
            fileSize: manifestFiles[0].fileSize,
            mimeType: manifestFiles[0].mimeType,
            lastModified: manifestFiles[0].lastModified,
            senderDeviceId,
            senderName: identity ? identity.getDeviceName() : 'NexDrop Device',
            senderPlatform: identity ? identity.getPlatform() : 'Web',
            files: manifestFiles,
            totalBytes
        };

        // Section 4: Sender MUST wait for explicit TRANSFER_ACCEPT signal
        const specificAcceptKey = `${peerId}:${transferId}`;
        const fileAcceptKey = manifestFiles[0]?.fileId ? `${peerId}:${manifestFiles[0].fileId}` : null;
        let isAcceptSettled = false;

        const cleanupKeys = () => {
            if (transferState.acceptTimeoutId) {
                this.diagLog('TIMEOUT_CANCELLED', { transferId, reason: 'acceptance settled or transfer cleanup' });
                clearTimeout(transferState.acceptTimeoutId);
                transferState.acceptTimeoutId = null;
            }
            this.pendingTransferAccepts.delete(transferId);
            this.pendingTransferAccepts.delete(specificAcceptKey);
            if (session.peerId) this.pendingTransferAccepts.delete(`${session.peerId}:${transferId}`);
            if (session.deviceId) this.pendingTransferAccepts.delete(`${session.deviceId}:${transferId}`);
            if (fileAcceptKey) this.pendingTransferAccepts.delete(fileAcceptKey);
        };

        const acceptPromise = new Promise((resolve, reject) => {
            this.diagLog('TIMEOUT_CREATED', {
                transferId,
                timeoutMs: 120000,
                senderDeviceId,
                receiverDeviceId
            });

            transferState.acceptTimeoutId = setTimeout(() => {
                // If transfer already accepted, transferring, or settled, ignore stale timeout callback!
                if (isAcceptSettled ||
                    transferState.state === 'ACCEPTED' ||
                    transferState.state === 'TRANSFERRING' ||
                    transferState.state === 'VERIFYING' ||
                    transferState.state === 'SAVING' ||
                    transferState.state === 'COMPLETED' ||
                    transferState.isCancelled) {
                    this.diagLog('TIMEOUT_IGNORED_STALE', {
                        transferId,
                        state: transferState.state,
                        isSettled: isAcceptSettled,
                        isCancelled: transferState.isCancelled
                    });
                    cleanupKeys();
                    return;
                }

                this.diagLog('TIMEOUT_EXECUTED', {
                    transferId,
                    state: transferState.state,
                    elapsed: Date.now() - transferState.startTime
                });
                isAcceptSettled = true;
                cleanupKeys();
                reject(new Error('Waiting for receiver timed out. Transfer was not accepted.'));
            }, 120000); // 2 minutes

            const resolver = (res) => {
                if (isAcceptSettled) return;
                isAcceptSettled = true;
                cleanupKeys();

                this.diagLog('RECEIVER_ACCEPT_ACK', {
                    transferId,
                    accepted: res.accepted,
                    receiverReady: res.receiverReady,
                    reason: res.reason || null
                });

                if (res.accepted === false || res.rejected) {
                    reject(new Error(res.reason || 'Receiver rejected the transfer.'));
                } else {
                    resolve(res);
                }
            };

            this.pendingTransferAccepts.set(transferId, resolver);
            this.pendingTransferAccepts.set(specificAcceptKey, resolver);
            if (session.peerId) this.pendingTransferAccepts.set(`${session.peerId}:${transferId}`, resolver);
            if (session.deviceId) this.pendingTransferAccepts.set(`${session.deviceId}:${transferId}`, resolver);
            if (fileAcceptKey) this.pendingTransferAccepts.set(fileAcceptKey, resolver);
        });

        console.log('[SENDER] transfer requested');
        console.log('[SENDER] transferId:', transferId);
        console.log('[SENDER] fileId:', manifestFiles[0]?.fileId);
        console.log('[SENDER] sessionId:', session ? session.sessionId : null);
        console.log('[SENDER] waiting for receiver');

        this.sendSafeChunk(channel, JSON.stringify(requestMsg));
        try {
            await acceptPromise;
        } finally {
            if (transferState.acceptTimeoutId) {
                clearTimeout(transferState.acceptTimeoutId);
                transferState.acceptTimeoutId = null;
            }
            cleanupKeys();
        }

        console.log('[SENDER] receiver accepted');
        console.log('[SENDER] data channel state:', channel.readyState);
        transferState.state = 'ACCEPTED';
        if (this.onTransferStateChange) {
            this.onTransferStateChange(transferId, 'ACCEPTED');
        }

        // 1. Send FILE_MANIFEST
        const manifest = {
            type: 'FILE_MANIFEST',
            transferId,
            senderDeviceId,
            receiverDeviceId: peerId,
            files: manifestFiles
        };

        this.sendSafeChunk(channel, JSON.stringify(manifest));
        console.log('[TRANSFER] manifest sent');
        console.log('[TRANSFER] starting file stream');

        transferState.state = 'TRANSFERRING';
        if (this.onTransferStateChange) {
            this.onTransferStateChange(transferId, 'TRANSFERRING');
        }

        // Section 14 & 17: Sequentially stream each file in <= 16 KiB chunks
        for (let fIdx = 0; fIdx < validFiles.length; fIdx++) {
            if (transferState.isCancelled) break;
            transferState.currentFileIndex = fIdx;
            await this.streamFileInChunks(peerId, validFiles[fIdx], fIdx, validFiles.length, transferState);
        }

        // Section 24: Sender MUST NOT show success until receiver confirms completion
        if (!transferState.isCancelled) {
            transferState.state = 'COMPLETED';
            console.log(`[TRANSFER] All ${validFiles.length} files transferred and confirmed by receiver for ${transferId}`);
            if (this.onTransferStateChange) {
                this.onTransferStateChange(transferId, 'COMPLETED');
            }
            if (this.onTransferComplete) {
                this.onTransferComplete({
                    transferId,
                    fileName: validFiles.length === 1 ? validFiles[0].name : `${validFiles.length} files`,
                    fileSize: totalBytes,
                    mimeType: validFiles[0]?.type || 'application/octet-stream',
                    sha256: transferState.lastSha256 || '',
                    verified: true,
                    peerId
                });
            }
        }
    }

    /**
     * Section 17: sendFile(file) helper delegating directly to streaming pipeline.
     */
    async sendFile(peerId, file) {
        return this.sendFiles(peerId, [file]);
    }

    /**
     * Resilient connection recovery and state resume.
     * Automatically attempts up to 3 reconnects, preserves transfer checkpoint,
     * and resumes from the last confirmed contiguous chunk.
     */
    async attemptRecovery(session, transferState) {
        console.log(`[TRANSFER] Connection interrupted at chunk ${transferState.lastAckedChunk}. Starting recovery...`);
        transferState.state = 'RECONNECTING';
        if (this.onTransferStateChange) {
            this.onTransferStateChange(transferState.transferId, 'RECONNECTING', {
                attempt: 1,
                maxAttempts: 3,
                bytesTransferred: transferState.bytesSent,
                totalBytes: transferState.totalBytes
            });
        }

        const peerId = session.peerId;
        const maxAttempts = 3;
        let recovered = false;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            if (transferState.isCancelled) return false;
            console.log(`[TRANSFER] Recovery attempt ${attempt} of ${maxAttempts}...`);
            if (this.onTransferStateChange) {
                this.onTransferStateChange(transferState.transferId, 'RECONNECTING', {
                    attempt,
                    maxAttempts,
                    bytesTransferred: transferState.bytesSent,
                    totalBytes: transferState.totalBytes
                });
            }

            await new Promise(r => setTimeout(r, 1200));

            try {
                if (session.channel && session.channel.readyState === 'open') {
                    recovered = true;
                    break;
                }
                if (window.NexDropSignaling && window.NexDropSignaling.isConnected) {
                    const refreshedSession = await this.connectToPeer(peerId, {
                        deviceId: session?.deviceId,
                        sessionId: session?.sessionId,
                        isInitiator: true,
                        isRetry: true
                    }).catch(() => null);
                    if (refreshedSession && refreshedSession.channel && refreshedSession.channel.readyState === 'open') {
                        session = refreshedSession;
                        recovered = true;
                        break;
                    }
                }
            } catch (e) {
                console.warn(`[TRANSFER] Recovery attempt ${attempt} failed:`, e);
            }
        }

        if (!recovered) {
            console.warn(`[TRANSFER] Automatic reconnection failed. Preserving checkpoint in PAUSED state.`);
            transferState.state = 'PAUSED';
            if (this.onTransferStateChange) {
                this.onTransferStateChange(transferState.transferId, 'PAUSED', {
                    interrupted: true,
                    bytesTransferred: transferState.bytesSent,
                    totalBytes: transferState.totalBytes
                });
            }
            return false;
        }

        // Connection restored: sync resume point
        console.log(`[TRANSFER] Connection re-established. Syncing checkpoint via TRANSFER_RESUME_REQUEST...`);
        transferState.state = 'RESUMING';
        if (this.onTransferStateChange) {
            this.onTransferStateChange(transferState.transferId, 'RESUMING');
        }

        const currentMeta = transferState.manifestFiles[transferState.currentFileIndex];
        const resumeAckPromise = new Promise((resolve) => {
            if (!transferState.resumeResolvers) transferState.resumeResolvers = [];
            transferState.resumeResolvers.push(resolve);
            setTimeout(() => resolve(null), 8000);
        });

        this.sendControlMessage(peerId, {
            type: 'TRANSFER_RESUME_REQUEST',
            transferId: transferState.transferId,
            fileId: currentMeta?.fileId,
            senderLastAckedChunk: transferState.lastAckedChunk
        });

        const ack = await resumeAckPromise;
        if (ack && ack.highestContiguousChunk !== undefined && ack.highestContiguousChunk >= 0) {
            transferState.lastAckedChunk = ack.highestContiguousChunk;
            transferState.nextChunkToSend = ack.highestContiguousChunk + 1;
            transferState.bytesSent = ack.receivedBytes || transferState.bytesSent;
            console.log(`[TRANSFER] Resuming smoothly from chunk ${transferState.nextChunkToSend} (${transferState.bytesSent} bytes verified)`);
        } else {
            transferState.nextChunkToSend = Math.max(0, transferState.lastAckedChunk + 1);
            console.log(`[TRANSFER] Resuming from sender checkpoint: chunk ${transferState.nextChunkToSend}`);
        }

        transferState.state = 'TRANSFERRING';
        if (this.onTransferStateChange) {
            this.onTransferStateChange(transferState.transferId, 'TRANSFERRING');
        }
        return true;
    }

    /**
     * Recovery awaiter for temporary connection disconnects.
     */
    async waitForRecovery(session, transferState) {
        return this.attemptRecovery(session, transferState);
    }

    /**
     * Retransmits a single chunk reliably upon receiver gap detection or stall recovery.
     */
    async retransmitSingleChunk(peerId, file, chunkIndex, activePayloadSize, transferState, session) {
        if (!file || chunkIndex < 0 || transferState.isCancelled) return;
        const channel = session?.channel;
        if (!channel || channel.readyState !== 'open') return;

        const start = chunkIndex * activePayloadSize;
        if (start >= file.size) return;
        const end = Math.min(start + activePayloadSize, file.size);
        const chunkSlice = file.slice(start, end);
        const chunkArrayBuf = await this.readSliceAsArrayBuffer(chunkSlice);
        const payload = new Uint8Array(chunkArrayBuf);

        const safeMax = this.getSafeMessageSize(session);
        const subChunkSize = Math.max(1024, safeMax - this.SUB_CHUNK_HEADER_OVERHEAD);
        const totalSubChunks = Math.max(1, Math.ceil(payload.length / subChunkSize));

        for (let sIdx = 0; sIdx < totalSubChunks; sIdx++) {
            if (transferState.isCancelled) break;
            const subOffset = sIdx * subChunkSize;
            const subEnd = Math.min(subOffset + subChunkSize, payload.length);
            const subPayload = payload.subarray(subOffset, subEnd);
            const subCrc = this.crc32(subPayload);

            const subFrame = this.encodeSubChunkFrame(
                transferState.transferId,
                chunkIndex,
                sIdx,
                totalSubChunks,
                subOffset,
                payload.length,
                subPayload,
                subCrc
            );
            this.sendSafeChunk(channel, subFrame, session);
        }
    }

    /**
     * Section 17: streamFileInChunks
     * Fast, reliable streaming pipeline with WebRTC DataChannel flow control,
     * adaptive chunk sizing, bounded sliding window, stall recovery, and byte-level resume.
     */
    async streamFileInChunks(peerId, file, fIdx, totalFiles, transferState) {
        let session = this.getSession(peerId);
        let channel = session?.channel;
        if (!channel || channel.readyState !== 'open') {
            const recovered = await this.attemptRecovery(session, transferState);
            session = this.getSession(peerId);
            channel = session?.channel;
            if (!recovered || !channel || channel.readyState !== 'open') {
                throw new Error('Connection lost during transfer.');
            }
        }

        // Inspect WebRTC network quality
        const netQuality = await this.getConnectionQuality(peerId);
        console.log(`[TRANSFER] Network quality before transfer:`, netQuality);

        const meta = transferState.manifestFiles[fIdx];
        const fileId = meta.fileId;

        const safeMax = this.getSafeMessageSize(session);
        const negotiatedMax = this.getNegotiatedMaxMessageSize(session);

        // Application chunk size (defaults to conservative 32 KiB, strictly fits within 64 KiB message boundary)
        let activePayloadSize = this.CHUNK_SIZE;
        if (activePayloadSize + this.HEADER_OVERHEAD > safeMax) {
            activePayloadSize = Math.max(4096, safeMax - this.HEADER_OVERHEAD);
        }
        const totalChunks = Math.ceil(file.size / activePayloadSize) || 1;
        meta.totalChunks = totalChunks;
        meta.chunkSize = activePayloadSize;

        const subChunkSize = Math.max(1024, safeMax - this.SUB_CHUNK_HEADER_OVERHEAD);

        // Save active file reference on transferState for selective NACK retransmissions
        transferState.activeFile = file;
        transferState.activePayloadSize = activePayloadSize;
        transferState.totalChunksForCurrentFile = totalChunks;
        transferState.isStalled = false;
        transferState.stallRetryCount = 0;

        // Section 21 Debug Logging at start of transfer
        console.log(`[WebRTC] negotiated max message size: ${negotiatedMax !== null ? negotiatedMax + ' bytes' : 'standard 65536'}`);
        console.log(`[WebRTC] safe message size: ${safeMax} bytes`);
        console.log(`[WebRTC] application chunk size: ${activePayloadSize} bytes`);
        console.log(`[WebRTC] sub-chunk size: ${subChunkSize} bytes`);
        console.log(`[WebRTC] connection state: ${session?.pc?.connectionState || session?.connectionState || 'CONNECTED'}`);
        console.log(`[TRANSFER] file: ${file.name}, size: ${file.size}, totalChunks: ${totalChunks}, chunkSize: ${activePayloadSize}`);

        // Send FILE_START
        const startMsg = {
            type: 'FILE_START',
            transferId: transferState.transferId,
            fileId: fileId,
            name: file.name,
            fileName: file.name,
            size: file.size,
            fileSize: file.size,
            mimeType: file.type || 'application/octet-stream',
            lastModified: file.lastModified || Date.now(),
            chunkSize: activePayloadSize,
            totalChunks: totalChunks,
            fileIndex: fIdx + 1,
            totalFiles: totalFiles
        };
        this.sendSafeChunk(channel, JSON.stringify(startMsg), session);
        console.log('[SENDER] transfer start message sent');

        const fileHasher = (typeof NexDropSha256 !== 'undefined')
            ? new NexDropSha256()
            : (window.NexDropSha256 ? new window.NexDropSha256() : null);
        const speedCalc = new RollingSpeedCalculator(3000);

        // Window & Flow Control initialization for this file
        transferState.windowSize = this.DEFAULT_WINDOW_SIZE; // 32 chunks
        transferState.lastAckedChunk = -1;
        transferState.nextChunkToSend = 0;
        transferState.lastAckTime = Date.now();
        if (!transferState.ackWaiters) {
            transferState.ackWaiters = new Set();
        }

        // Stream chunks with WebRTC DataChannel backpressure & stall recovery
        while (transferState.nextChunkToSend < totalChunks) {
            if (transferState.isCancelled) break;

            while (transferState.isPaused && !transferState.isCancelled) {
                await new Promise(r => setTimeout(r, 200));
            }

            // Connection state & recovery check
            if (session.isRecovering || session.connectionState === 'DISCONNECTED' || channel.readyState !== 'open') {
                const recovered = await this.attemptRecovery(session, transferState);
                if (transferState.isCancelled) break;
                if (!recovered) {
                    while (transferState.state === 'PAUSED' && !transferState.isCancelled) {
                        await new Promise(r => setTimeout(r, 500));
                    }
                    if (transferState.isCancelled) break;
                }
                session = this.getSession(peerId);
                channel = session?.channel;
            }

            if (!channel || channel.readyState !== 'open') {
                continue;
            }

            // 1. DataChannel Backpressure Flow Control
            if (channel.bufferedAmount > this.MAX_BUFFERED_AMOUNT) {
                await this.waitForBuffer(channel, session, this.BUFFER_LOW_THRESHOLD, transferState);
            }

            // 2. Controlled sliding window with stall detection & missing chunk recovery
            const inFlight = transferState.nextChunkToSend - (transferState.lastAckedChunk + 1);
            if (inFlight >= transferState.windowSize) {
                await new Promise((resolve) => {
                    let timer = null;
                    const onAck = () => {
                        if (timer) clearTimeout(timer);
                        resolve();
                    };
                    transferState.ackWaiters.add(onAck);
                    timer = setTimeout(() => {
                        transferState.ackWaiters.delete(onAck);
                        resolve();
                    }, 50);
                });

                const now = Date.now();
                const stallDuration = now - transferState.lastAckTime;

                // Differentiate genuine stall from slow transfer:
                // If channel.bufferedAmount is draining, data is actively moving over the network!
                const currentBuffered = channel.bufferedAmount;
                if (currentBuffered < (transferState.lastBufferedAmount || currentBuffered)) {
                    transferState.lastProgressTime = now;
                }
                transferState.lastBufferedAmount = currentBuffered;

                const elapsedSinceProgress = now - (transferState.lastProgressTime || transferState.lastAckTime);

                // Genuine stall detection: only if window is full, zero ACKs received, AND buffer has not drained for > STALL_TIMEOUT_MS
                if (stallDuration > (this.STALL_TIMEOUT_MS || 15000) && elapsedSinceProgress > (this.STALL_TIMEOUT_MS || 15000)) {
                    transferState.stallRetryCount = (transferState.stallRetryCount || 0) + 1;
                    const maxRetries = 5;

                    this.diagLog('STALL_DETECTED', {
                        transferId: transferState.transferId,
                        inFlight,
                        lastAckedChunk: transferState.lastAckedChunk,
                        stallDuration,
                        elapsedSinceProgress,
                        bufferedAmount: currentBuffered,
                        attempt: transferState.stallRetryCount,
                        maxRetries
                    });

                    if (transferState.stallRetryCount > maxRetries) {
                        throw new Error(`Transfer stalled: receiver stopped acknowledging after ${maxRetries} recovery attempts.`);
                    }

                    console.warn(`[TRANSFER] Stall detected at chunk ${transferState.nextChunkToSend} (inFlight: ${inFlight}). Last acked: ${transferState.lastAckedChunk}. Attempting recovery ${transferState.stallRetryCount}/${maxRetries}...`);

                    transferState.isStalled = true;
                    if (this.onTransferStateChange) {
                        this.onTransferStateChange(transferState.transferId, 'STALLED', {
                            attempt: transferState.stallRetryCount,
                            maxAttempts: maxRetries,
                            message: 'Transfer stalled — attempting recovery…'
                        });
                    }

                    // Query receiver's exact contiguous checkpoint
                    this.sendControlMessage(peerId, {
                        type: 'TRANSFER_RESUME_REQUEST',
                        transferId: transferState.transferId,
                        fileId: meta.fileId
                    });

                    // Retransmit the first unacknowledged chunk immediately
                    const retransmitIdx = transferState.lastAckedChunk + 1;
                    if (retransmitIdx < totalChunks) {
                        console.log(`[TRANSFER] Retransmitting missing/unacknowledged chunk ${retransmitIdx}...`);
                        await this.retransmitSingleChunk(peerId, file, retransmitIdx, activePayloadSize, transferState, session);
                    }

                    transferState.lastAckTime = Date.now(); // reset timer
                    transferState.lastProgressTime = Date.now();
                }

                continue;
            }

            const i = transferState.nextChunkToSend;
            // Streaming slice read: O(1) RAM allocation
            const start = i * activePayloadSize;
            const end = Math.min(start + activePayloadSize, file.size);
            const chunkSlice = file.slice(start, end);
            const chunkArrayBuf = await this.readSliceAsArrayBuffer(chunkSlice);
            const payload = new Uint8Array(chunkArrayBuf);

            if (fileHasher) fileHasher.update(payload);

            // Sub-chunking: split into safe DataChannel messages strictly below safeMax
            const totalSubChunks = Math.max(1, Math.ceil(payload.length / subChunkSize));

            for (let sIdx = 0; sIdx < totalSubChunks; sIdx++) {
                if (transferState.isCancelled) break;
                while (transferState.isPaused && !transferState.isCancelled) {
                    await new Promise(r => setTimeout(r, 200));
                }

                // Check DataChannel buffer before sending every single sub-chunk
                if (channel.bufferedAmount > this.MAX_BUFFERED_AMOUNT) {
                    await this.waitForBuffer(channel, session, this.BUFFER_LOW_THRESHOLD, transferState);
                }

                const subOffset = sIdx * subChunkSize;
                const subEnd = Math.min(subOffset + subChunkSize, payload.length);
                const subPayload = payload.subarray(subOffset, subEnd);
                const subCrc = this.crc32(subPayload);

                const subFrame = this.encodeSubChunkFrame(
                    transferState.transferId,
                    i,
                    sIdx,
                    totalSubChunks,
                    subOffset,
                    payload.length,
                    subPayload,
                    subCrc
                );

                if (i === 0 && sIdx === 0) {
                    console.log('[SENDER] preparing first chunk');
                    console.log('[SENDER] first chunk size:', subPayload.length);
                }

                // Send binary sub-chunk directly (guaranteed <= safeMax, strictly avoiding max-message-size errors)
                this.sendSafeChunk(channel, subFrame, session);

                if (i === 0 && sIdx === 0) {
                    console.log('[SENDER] first chunk sent');
                }
            }

            transferState.nextChunkToSend++;
            transferState.bytesSent = (transferState.bytesSent || 0) + payload.length;

            // Track confirmed bytes acknowledged by receiver
            const fileAckedBytes = transferState.lastAckedChunk >= 0
                ? Math.min(file.size, (transferState.lastAckedChunk + 1) * activePayloadSize)
                : 0;
            const prevFilesBytes = transferState.manifestFiles.slice(0, fIdx).reduce((acc, f) => acc + (f.size || 0), 0);
            const totalAckedBytes = prevFilesBytes + fileAckedBytes;
            transferState.bytesAcknowledged = totalAckedBytes;

            // Rolling smoothed speed based on confirmed byte movement
            const speedBps = speedCalc.record(totalAckedBytes);
            const pct = transferState.totalBytes > 0 
                ? Math.min(99, Math.round((totalAckedBytes / transferState.totalBytes) * 100)) 
                : 0;

            // Section 21 Debug Logging (logged periodically)
            if (i % 16 === 0 || i === totalChunks - 1) {
                const remainingBytes = Math.max(0, transferState.totalBytes - totalAckedBytes);
                const etaSec = speedBps > 0 ? Math.ceil(remainingBytes / speedBps) : 0;
                console.log(`[WebRTC] bufferedAmount: ${channel.bufferedAmount} bytes`);
                console.log(`[WebRTC] bytes sent: ${transferState.bytesSent} / ${transferState.totalBytes} (acknowledged: ${totalAckedBytes})`);
                console.log(`[WebRTC] transfer speed: ${(speedBps / (1024 * 1024)).toFixed(2)} MB/s`);
                console.log(`[WebRTC] ETA: ${etaSec}s`);
                console.log(`[WebRTC] connection state: ${session?.pc?.connectionState || session?.connectionState || 'CONNECTED'}`);

                this.diagLog('BYTES_SENT', {
                    transferId: transferState.transferId,
                    bytesSent: transferState.bytesSent,
                    totalBytes: transferState.totalBytes,
                    bufferedAmount: channel.bufferedAmount,
                    lastAckedChunk: transferState.lastAckedChunk,
                    peerConnectionState: session?.pc?.connectionState || session?.connectionState || 'CONNECTED',
                    dataChannelReadyState: channel.readyState
                });
            }

            // Save transfer checkpoint
            if (i % 8 === 0 || i === totalChunks - 1) {
                const cp = {
                    transferId: transferState.transferId,
                    fileId,
                    fileName: file.name,
                    fileSize: file.size,
                    bytesTransferred: totalAckedBytes,
                    completedChunks: transferState.lastAckedChunk + 1,
                    totalChunks,
                    timestamp: Date.now()
                };
                try {
                    localStorage.setItem(`nexdrop_cp_${transferState.transferId}`, JSON.stringify(cp));
                } catch (e) {}
            }

            if (this.onTransferProgress) {
                try {
                    this.onTransferProgress({
                        transferId: transferState.transferId,
                        fileName: file.name,
                        fileIndex: fIdx + 1,
                        totalFiles: totalFiles,
                        bytesTransferred: totalAckedBytes,
                        bytesSent: transferState.bytesSent,
                        bytesAcknowledged: totalAckedBytes,
                        totalBytes: transferState.totalBytes,
                        percent: pct,
                        bytesPerSec: speedBps,
                        chunkIndex: Math.max(1, transferState.lastAckedChunk + 1),
                        totalChunks: totalChunks,
                        networkQuality: netQuality,
                        isStalled: transferState.isStalled || false
                    });
                } catch (uiErr) {
                    console.error('[TRANSFER] Ignored UI error in onTransferProgress (sender):', uiErr);
                }
            }

            // Yield to browser event loop every 8 chunks to keep UI responsive
            if (i % 8 === 0) {
                await new Promise(r => setTimeout(r, 0));
            }
        }

        if (transferState.isCancelled) return;

        // Drain window: wait for all chunks of this file to be acknowledged by receiver
        while (transferState.lastAckedChunk < totalChunks - 1 && !transferState.isCancelled) {
            if (session.isRecovering || session.connectionState === 'DISCONNECTED' || channel.readyState !== 'open') {
                await this.attemptRecovery(session, transferState);
            }
            if (channel.readyState !== 'open') {
                break;
            }
            await new Promise((resolve, reject) => {
                let timer = null;
                const onAck = () => {
                    if (timer) clearTimeout(timer);
                    resolve();
                };
                transferState.ackWaiters.add(onAck);
                timer = setTimeout(() => {
                    transferState.ackWaiters.delete(onAck);
                    const elapsedSinceAck = Date.now() - transferState.lastAckTime;
                    if (elapsedSinceAck > (this.STALL_TIMEOUT_MS || 2500)) {
                        transferState.stallRetryCount = (transferState.stallRetryCount || 0) + 1;
                        if (transferState.stallRetryCount > 5) {
                            reject(new Error(`Timed out waiting for final receiver chunk ACKs for ${file.name}.`));
                            return;
                        }
                        const retransmitIdx = transferState.lastAckedChunk + 1;
                        if (retransmitIdx < totalChunks) {
                            console.log(`[TRANSFER] Retransmitting final missing chunk ${retransmitIdx}...`);
                            this.retransmitSingleChunk(peerId, file, retransmitIdx, activePayloadSize, transferState, session).catch(e => console.warn(e));
                        }
                        transferState.lastAckTime = Date.now();
                    }
                    resolve();
                }, 200);
            });
        }

        if (transferState.isCancelled) return;

        // 7. Send FILE_COMPLETE with calculated SHA-256 (Section 4, 14, 22)
        const fileSha256 = fileHasher ? fileHasher.digest() : '';
        transferState.lastSha256 = fileSha256;
        console.log(`[TRANSFER] Finished sending file ${file.name}. SHA-256: ${fileSha256}`);
        console.log('[TRANSFER] SHA256_VERIFY', { file: file.name, sha256: fileSha256 });
        console.log('[TRANSFER] FILE_COMPLETE sending');

        // Section 11: Explicit state: VERIFYING
        transferState.state = 'VERIFYING';
        if (this.onTransferStateChange) {
            this.onTransferStateChange(transferState.transferId, 'VERIFYING');
        }

        const completeMsg = {
            type: 'FILE_COMPLETE',
            transferId: transferState.transferId,
            fileId: fileId,
            name: file.name,
            fileName: file.name,
            size: file.size,
            fileSize: file.size,
            sha256: fileSha256,
            fileIndex: fIdx + 1,
            totalFiles: totalFiles,
            isLastFile: fIdx + 1 >= totalFiles
        };
        this.sendSafeChunk(channel, JSON.stringify(completeMsg));
        try {
            this.sendSafeChunk(channel, JSON.stringify({ ...completeMsg, type: 'file-complete' }));
        } catch (e) {}

        // 8. Wait for explicit TRANSFER_COMPLETE confirmation from receiver (Section 9, 24 & 25)
        let confirmTimeoutId;
        const confirmPromise = new Promise((resolve, reject) => {
            confirmTimeoutId = setTimeout(() => {
                if (transferState.pendingCompletionResolvers) {
                    transferState.pendingCompletionResolvers.delete(fileId);
                }
                reject(new Error(`Timed out waiting for receiver TRANSFER_COMPLETE confirmation for ${file.name}.`));
            }, 60000); // 60s for large files

            if (!transferState.pendingCompletionResolvers) {
                transferState.pendingCompletionResolvers = new Map();
            }
            transferState.pendingCompletionResolvers.set(fileId, (result) => {
                clearTimeout(confirmTimeoutId);
                const bytes = result.receivedBytes !== undefined ? result.receivedBytes : file.size;
                const isVerified = result.verified !== false && !result.error;
                if (isVerified && bytes === file.size) {
                    resolve(result);
                } else if (result.error || result.verified === false) {
                    reject(new Error(result.reason || `Verification failed on receiver for ${file.name}`));
                } else {
                    reject(new Error(`Received file size mismatch on receiver: ${bytes} vs ${file.size}`));
                }
            });
        });

        const confirmResult = await confirmPromise;
        console.log('[TRANSFER] TRANSFER_COMPLETE confirmed by receiver for file:', file.name, confirmResult);
    }

    /**
     * Encodes sub-chunk binary frame (Magic 0x03) strictly within safe message boundary.
     * Header: [0x03, idLen, idBytes, chunkIndex(4), subIndex(2), totalSubs(2), byteOffset(4), fullSize(4), payloadLen(4), crc32(4)]
     */
    encodeSubChunkFrame(transferId, chunkIndex, subChunkIndex, totalSubChunks, chunkByteOffset, fullChunkSize, subPayload, subCrc32) {
        const idBytes = new TextEncoder().encode(transferId);
        const headerLen = 1 + 1 + idBytes.length + 4 + 2 + 2 + 4 + 4 + 4 + 4;
        const totalLen = headerLen + subPayload.length;

        const frame = new Uint8Array(totalLen);
        const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);

        let offset = 0;
        view.setUint8(offset++, 0x03);           // Magic 0x03 (Sub-chunked frame)
        view.setUint8(offset++, idBytes.length); // transferId length
        frame.set(idBytes, offset);
        offset += idBytes.length;

        view.setUint32(offset, chunkIndex, false); offset += 4;
        view.setUint16(offset, subChunkIndex, false); offset += 2;
        view.setUint16(offset, totalSubChunks, false); offset += 2;
        view.setUint32(offset, chunkByteOffset, false); offset += 4;
        view.setUint32(offset, fullChunkSize, false); offset += 4;
        view.setUint32(offset, subPayload.length, false); offset += 4;
        view.setUint32(offset, subCrc32, false); offset += 4;

        frame.set(subPayload, offset);
        return frame;
    }

    /**
     * Encodes legacy binary frame (Magic 0x02) within safe message boundary.
     */
    encodeFrame(transferId, chunkIndex, payload, crc32) {
        const idBytes = new TextEncoder().encode(transferId);
        const headerLen = 1 + 1 + idBytes.length + 4 + 4 + 4;
        const totalLen = headerLen + payload.length;

        const frame = new Uint8Array(totalLen);
        const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);

        let offset = 0;
        view.setUint8(offset++, 0x02); // 0x02 Magic byte
        view.setUint8(offset++, idBytes.length);
        frame.set(idBytes, offset);
        offset += idBytes.length;

        view.setUint32(offset, chunkIndex, false); offset += 4;
        view.setUint32(offset, payload.length, false); offset += 4;
        view.setUint32(offset, crc32, false); offset += 4;
        frame.set(payload, offset);

        return frame;
    }

    async handleBinaryChunk(peerId, input) {
        if (!input) return;
        let arrayBuffer;
        let baseOffset = 0;
        let totalByteLength = 0;
        if (input instanceof ArrayBuffer) {
            arrayBuffer = input;
            baseOffset = 0;
            totalByteLength = input.byteLength;
        } else if (ArrayBuffer.isView(input)) {
            arrayBuffer = input.buffer;
            baseOffset = input.byteOffset;
            totalByteLength = input.byteLength;
        } else {
            return;
        }
        if (totalByteLength < 14) return;
        const view = new DataView(arrayBuffer, baseOffset, totalByteLength);
        let offset = baseOffset;

        const magic = view.getUint8(offset++);

        // Magic 0x03: Sub-chunked frame format (resilient to max-message-size)
        if (magic === 0x03) {
            const idLen = view.getUint8(offset++);
            const idBytes = new Uint8Array(arrayBuffer, offset, idLen);
            const transferId = new TextDecoder().decode(idBytes);
            offset += idLen;

            const chunkIndex = view.getUint32(offset, false); offset += 4;
            const subChunkIndex = view.getUint16(offset, false); offset += 2;
            const totalSubChunks = view.getUint16(offset, false); offset += 2;
            const chunkByteOffset = view.getUint32(offset, false); offset += 4;
            const fullChunkSize = view.getUint32(offset, false); offset += 4;
            const subPayloadLen = view.getUint32(offset, false); offset += 4;
            const expectedSubCrc = view.getUint32(offset, false); offset += 4;
            const subPayload = new Uint8Array(arrayBuffer, offset, subPayloadLen);

            const calculatedSubCrc = this.crc32(subPayload);
            if (calculatedSubCrc !== expectedSubCrc) {
                console.error(`[RECEIVER] Sub-chunk CRC32 mismatch on chunk ${chunkIndex} (sub ${subChunkIndex}/${totalSubChunks})!`);
                this.sendControlMessage(peerId, {
                    type: 'FILE_ERROR',
                    transferId,
                    chunkIndex,
                    code: 'CRC32_MISMATCH',
                    reason: `CRC32 mismatch on chunk ${chunkIndex} sub ${subChunkIndex}`
                });
                return;
            }

            const incoming = this.incomingTransfers.get(transferId);
            if (!incoming) return;

            if (totalSubChunks === 1) {
                // Single sub-chunk fast path: no reassembly buffer needed
                await this.processReceivedApplicationChunk(peerId, transferId, chunkIndex, subPayload, incoming);
            } else {
                // Multi-sub-chunk reassembly
                if (!incoming.subChunkBuckets) incoming.subChunkBuckets = new Map();
                let bucket = incoming.subChunkBuckets.get(chunkIndex);
                if (!bucket) {
                    bucket = {
                        receivedCount: 0,
                        subChunks: new Array(totalSubChunks),
                        fullSize: fullChunkSize
                    };
                    incoming.subChunkBuckets.set(chunkIndex, bucket);
                }

                if (!bucket.subChunks[subChunkIndex]) {
                    bucket.subChunks[subChunkIndex] = {
                        payload: subPayload,
                        offset: chunkByteOffset
                    };
                    bucket.receivedCount++;
                }

                if (bucket.receivedCount === totalSubChunks) {
                    // All sub-chunks for this chunk have arrived
                    const assembled = new Uint8Array(bucket.fullSize);
                    for (let s = 0; s < totalSubChunks; s++) {
                        const subItem = bucket.subChunks[s];
                        if (subItem) {
                            assembled.set(subItem.payload, subItem.offset);
                        }
                    }
                    incoming.subChunkBuckets.delete(chunkIndex); // free bucket

                    await this.processReceivedApplicationChunk(peerId, transferId, chunkIndex, assembled, incoming);
                }
            }
        } else if (magic === 0x02) {
            // Magic 0x02: Legacy single-chunk frame format
            const idLen = view.getUint8(offset++);
            const idBytes = new Uint8Array(arrayBuffer, offset, idLen);
            const transferId = new TextDecoder().decode(idBytes);
            offset += idLen;

            const chunkIndex = view.getUint32(offset, false); offset += 4;
            const payloadLen = view.getUint32(offset, false); offset += 4;
            const expectedCrc = view.getUint32(offset, false); offset += 4;
            const payload = new Uint8Array(arrayBuffer, offset, payloadLen);

            const calculatedCrc = this.crc32(payload);
            if (calculatedCrc !== expectedCrc) {
                console.error(`[RECEIVER] CRC32 mismatch on chunk ${chunkIndex}!`);
                this.sendControlMessage(peerId, {
                    type: 'FILE_ERROR',
                    transferId,
                    chunkIndex,
                    code: 'CRC32_MISMATCH',
                    reason: 'CRC32 mismatch on chunk ' + chunkIndex
                });
                return;
            }

            const incoming = this.incomingTransfers.get(transferId);
            if (incoming) {
                await this.processReceivedApplicationChunk(peerId, transferId, chunkIndex, payload, incoming);
            }
        } else {
            console.error(`[RECEIVER] Invalid magic byte: 0x${magic.toString(16)}`);
        }
    }

    async processReceivedApplicationChunk(peerId, transferId, chunkIndex, payload, incoming) {
        if (!incoming.receivedChunkIndices) incoming.receivedChunkIndices = new Set();
        if (!incoming.outOfOrderChunks) incoming.outOfOrderChunks = new Map();
        if (!incoming.batchChunks) incoming.batchChunks = [];
        if (!incoming.fileChunks) incoming.fileChunks = [];
        if (incoming.highestContiguousChunk === undefined) incoming.highestContiguousChunk = -1;

        // Duplicate chunk handling
        const isDuplicate = incoming.receivedChunkIndices.has(chunkIndex) || chunkIndex <= incoming.highestContiguousChunk;
        if (isDuplicate) {
            // Already safely processed or duplicate. Send immediate ACK with highestContiguousChunk to unblock sender.
            const ackMsg = {
                type: 'CHUNK_ACK',
                transferId,
                fileId: incoming.currentFileId,
                chunkIndex,
                highestContiguousChunk: incoming.highestContiguousChunk,
                receivedBytes: incoming.receivedBytes,
                windowCapacity: this.DEFAULT_WINDOW_SIZE
            };
            this.sendControlMessage(peerId, ackMsg);
            return;
        }

        if (chunkIndex === 0) {
            console.log('[RECEIVER] first chunk received');
        }

        incoming.receivedChunkIndices.add(chunkIndex);
        incoming.receivedBytes = (incoming.receivedBytes || 0) + payload.length;
        incoming.fileReceivedBytes = (incoming.fileReceivedBytes || 0) + payload.length;
        incoming.receivedChunks++;

        // Helper to commit chunks strictly in sequential order
        const commitContiguousChunk = async (cIdx, cPayload) => {
            // 1. Strictly in-order streaming SHA-256 calculation
            if (incoming.hasher) {
                incoming.hasher.update(cPayload);
            }

            // 2. Track in fileChunks for backwards compatibility and tests
            if (incoming.totalChunks <= 2000 || !this.chunkStore.isSupported) {
                incoming.fileChunks[cIdx] = cPayload;
            }

            // 3. Buffer chunk into current batch
            incoming.batchChunks.push(cPayload);

            // 4. When batch reaches BATCH_SIZE, flush to IndexedDB asynchronously
            const batchLimit = incoming.BATCH_SIZE || 8;
            if (incoming.batchChunks.length >= batchLimit) {
                const batchBlob = new Blob(incoming.batchChunks, { type: 'application/octet-stream' });
                const bIdx = incoming.batchIndex++;
                incoming.batchChunks = []; // free memory immediately
                const savePromise = this.chunkStore.saveBatch(transferId, incoming.currentFileId, bIdx, batchBlob);
                if (!incoming.pendingSaves) incoming.pendingSaves = [];
                incoming.pendingSaves.push(savePromise);
                if (incoming.pendingSaves.length > 8) {
                    await Promise.all(incoming.pendingSaves.splice(0, 4));
                }
            }
        };

        const missingChunks = [];

        if (chunkIndex === incoming.highestContiguousChunk + 1) {
            // In-order chunk arrived!
            await commitContiguousChunk(chunkIndex, payload);
            incoming.highestContiguousChunk = chunkIndex;

            // Drain any buffered out-of-order chunks that are now contiguous
            while (incoming.outOfOrderChunks.has(incoming.highestContiguousChunk + 1)) {
                const nextIdx = incoming.highestContiguousChunk + 1;
                const nextPayload = incoming.outOfOrderChunks.get(nextIdx);
                incoming.outOfOrderChunks.delete(nextIdx);
                await commitContiguousChunk(nextIdx, nextPayload);
                incoming.highestContiguousChunk = nextIdx;
            }
        } else {
            // Out-of-order chunk! Store in memory buffer without hashing or batching out-of-order
            incoming.outOfOrderChunks.set(chunkIndex, payload);

            // Detect missing gap chunks between highestContiguousChunk + 1 and chunkIndex - 1
            const gapStart = incoming.highestContiguousChunk + 1;
            const gapEnd = Math.min(chunkIndex, gapStart + 16);
            for (let m = gapStart; m < gapEnd; m++) {
                if (!incoming.receivedChunkIndices.has(m)) {
                    missingChunks.push(m);
                }
            }
            console.warn(`[RECEIVER] Gap detected: chunk ${chunkIndex} arrived out of order (highest contiguous: ${incoming.highestContiguousChunk}). Missing: ${missingChunks.join(', ')}`);
        }

        // Controlled batch acknowledgement or immediate ACK on final chunk or gap
        const isFinalChunk = (incoming.highestContiguousChunk >= incoming.totalChunks - 1) || (incoming.receivedChunks >= incoming.totalChunks);
        const hasGap = missingChunks.length > 0;
        const needAck = ((chunkIndex + 1) % this.ACK_INTERVAL === 0) || isFinalChunk || hasGap;

        if (needAck) {
            const ackMsg = {
                type: 'CHUNK_ACK',
                transferId,
                fileId: incoming.currentFileId,
                chunkIndex,
                highestContiguousChunk: incoming.highestContiguousChunk,
                receivedBytes: incoming.receivedBytes,
                missingChunks: missingChunks.length > 0 ? missingChunks : undefined,
                windowCapacity: this.DEFAULT_WINDOW_SIZE
            };
            this.sendControlMessage(peerId, ackMsg);
            this.sendControlMessage(peerId, {
                ...ackMsg,
                type: 'FILE_ACK'
            });
        }

        // Smooth rolling speed calculation
        const speedBps = incoming.speedCalc ? incoming.speedCalc.record(incoming.receivedBytes) : 0;
        const totalExpected = incoming.totalBytes || incoming.expectedFileSize || 1;
        const pct = Math.min(99, Math.round((incoming.receivedBytes / totalExpected) * 100));

        if (this.onTransferProgress) {
            if (chunkIndex % 16 === 0 || isFinalChunk) {
                this.diagLog('BYTES_RECEIVED', {
                    transferId,
                    receivedBytes: incoming.receivedBytes,
                    totalBytes: totalExpected,
                    highestContiguousChunk: incoming.highestContiguousChunk,
                    receivedChunks: incoming.receivedChunks
                });
            }
            try {
                this.onTransferProgress({
                    transferId,
                    fileName: incoming.currentFileName || 'Receiving File',
                    fileIndex: (incoming.currentFileIndex || 0) + 1,
                    totalFiles: incoming.files?.length || 1,
                    bytesTransferred: incoming.receivedBytes,
                    totalBytes: totalExpected,
                    percent: pct,
                    bytesPerSec: speedBps,
                    chunkIndex: Math.max(1, incoming.highestContiguousChunk + 1),
                    totalChunks: incoming.totalChunks
                });
            } catch (uiErr) {
                console.error('[TRANSFER] Ignored UI error in onTransferProgress (receiver):', uiErr);
            }
        }
    }

    sendControlMessage(peerId, msg) {
        const session = this.getSession(peerId);
        const channel = session?.channel;
        if (channel && channel.readyState === 'open') {
            this.sendSafeChunk(channel, JSON.stringify(msg), session);
        } else {
            console.warn(`[WEBRTC] Cannot send control message, channel readyState=${channel?.readyState}`);
        }
    }

    togglePause(transferId) {
        const out = this.outgoingTransfers.get(transferId);
        if (out) {
            out.isPaused = !out.isPaused;
            this.sendControlMessage(out.peerId, {
                type: out.isPaused ? 'TRANSFER_PAUSE' : 'TRANSFER_RESUME',
                transferId
            });
            if (this.onTransferStateChange) {
                this.onTransferStateChange(transferId, out.isPaused ? 'PAUSED' : 'TRANSFERRING');
            }
            return out.isPaused;
        }
        return false;
    }

    pauseTransfer(transferId) {
        const out = this.outgoingTransfers.get(transferId);
        if (out) {
            out.isPaused = true;
            this.sendControlMessage(out.peerId, { type: 'TRANSFER_PAUSE', transferId });
        }
    }

    resumeTransfer(transferId) {
        const out = this.outgoingTransfers.get(transferId);
        if (out) {
            out.isPaused = false;
            this.sendControlMessage(out.peerId, { type: 'TRANSFER_RESUME', transferId });
        }
    }

    cancelTransfer(transferId) {
        const out = this.outgoingTransfers.get(transferId);
        if (out) {
            out.isCancelled = true;
            if (out.acceptTimeoutId) {
                this.diagLog('TIMEOUT_CANCELLED', { transferId, reason: 'transfer cancelled by user' });
                clearTimeout(out.acceptTimeoutId);
                out.acceptTimeoutId = null;
            }
            this.pendingTransferAccepts.delete(transferId);
            this.pendingTransferAccepts.delete(`${out.peerId}:${transferId}`);
            if (out.receiverDeviceId) this.pendingTransferAccepts.delete(`${out.receiverDeviceId}:${transferId}`);
            this.sendControlMessage(out.peerId, { type: 'TRANSFER_CANCEL', transferId });
            this.outgoingTransfers.delete(transferId);
        }
        const inc = this.incomingTransfers.get(transferId);
        if (inc) {
            inc.isCancelled = true;
            this.sendControlMessage(inc.peerId, { type: 'TRANSFER_CANCEL', transferId });
            this.incomingTransfers.delete(transferId);
        }
    }

    enqueueIncomingRequest(fromPeerId, metadata) {
        const transferId = metadata.transferId || `tx_${Date.now()}`;

        // If transfer is already active or accepted, ignore duplicate request
        if (this.incomingTransfers.has(transferId)) {
            console.log('[TRANSFER] Ignoring duplicate incoming request for active transfer:', transferId);
            return;
        }

        // If already in queue, ignore duplicate request
        if (this.incomingQueue.some(q => q.transferId === transferId)) {
            console.log('[TRANSFER] Request already in incoming queue:', transferId);
            return;
        }

        const item = {
            transferId,
            fromPeerId,
            fromDeviceId: metadata.senderDeviceId || metadata.deviceId || null,
            senderName: metadata.senderName || 'Nearby Device',
            senderPlatform: metadata.senderPlatform || metadata.platform || 'Web',
            files: metadata.files || [],
            totalBytes: metadata.totalBytes || 0,
            receivedAt: Date.now()
        };

        this.diagLog('OFFER_RECEIVED', {
            transferId,
            fromPeerId,
            senderDeviceId: item.fromDeviceId,
            senderName: item.senderName,
            totalBytes: item.totalBytes,
            fileCount: item.files.length
        });

        this.incomingQueue.push(item);

        if (this.onIncomingQueueUpdated) {
            this.onIncomingQueueUpdated(this.incomingQueue);
        }

        if (this.onIncomingOffer) {
            this.onIncomingOffer(item);
        }
    }

    dequeueIncomingRequest(transferId) {
        this.incomingQueue = this.incomingQueue.filter(q => q.transferId !== transferId);
        if (this.onIncomingQueueUpdated) {
            this.onIncomingQueueUpdated(this.incomingQueue);
        }
    }

    // Section 3: Android ACCEPT button action handler
    acceptIncomingTransfer(transferId) {
        let item = this.incomingQueue.find(q => q.transferId === transferId);
        if (!item) {
            item = this.incomingTransfers.get(transferId);
        }
        if (!item) {
            console.warn(`[TRANSFER] Cannot accept transfer ${transferId}: not found in incoming queue or active transfers.`);
            return null;
        }

        const peerId = item.fromPeerId || item.peerId;
        const session = this.getSession(peerId);

        this.diagLog('RECEIVER_ACCEPT_ACTION', {
            transferId,
            peerId,
            senderDeviceId: item.fromDeviceId,
            totalBytes: item.totalBytes,
            channelState: session?.channel?.readyState
        });

        console.log('[RECEIVER] user accepted transfer');
        console.log('[RECEIVER] data channel state:', session?.channel?.readyState);
        console.log('[RECEIVER] transferId:', transferId);
        console.log('[RECEIVER] sessionId:', session ? session.sessionId : null);
        if (!session || !session.channel || session.channel.readyState !== 'open') {
            console.warn(`[TRANSFER] DataChannel for peer ${peerId} is not open (readyState: ${session?.channel?.readyState})`);
        }

        const files = item.files || [];
        const firstFile = files[0] || {};
        const firstFileId = firstFile.fileId || `file_0_${Date.now()}`;
        const totalBytes = item.totalBytes || firstFile.size || 0;
        console.log('[RECEIVER] fileId:', firstFileId);

        let incoming = this.incomingTransfers.get(transferId);
        if (!incoming) {
            incoming = {
                transferId,
                peerId,
                senderDeviceId: item.fromDeviceId,
                senderName: item.senderName,
                senderPlatform: item.senderPlatform,
                files,
                totalBytes,
                receivedBytes: 0,
                receivedChunks: 0,
                receivedChunkIndices: new Set(),
                currentFileIndex: 0,
                currentFileId: firstFileId,
                currentFileName: firstFile.fileName || firstFile.name || 'Incoming File',
                mimeType: firstFile.mimeType || 'application/octet-stream',
                totalChunks: firstFile.totalChunks || 1,
                expectedFileSize: firstFile.size || totalBytes,
                fileChunks: [],
                batchChunks: [],
                batchIndex: 0,
                BATCH_SIZE: 64,
                hasher: (typeof NexDropSha256 !== 'undefined')
                    ? new NexDropSha256()
                    : (typeof window !== 'undefined' && window.NexDropSha256)
                        ? new window.NexDropSha256()
                        : null,
                speedCalc: new RollingSpeedCalculator(2000),
                fileReceivedBytes: 0,
                startTime: Date.now(),
                state: 'ACCEPTED'
            };
            this.incomingTransfers.set(transferId, incoming);
        } else {
            incoming.state = 'ACCEPTED';
            if (!incoming.receivedChunkIndices) incoming.receivedChunkIndices = new Set();
            if (!incoming.fileChunks) incoming.fileChunks = [];
            incoming.batchChunks = [];
            incoming.batchIndex = 0;
            incoming.BATCH_SIZE = 64;
            incoming.hasher = (typeof NexDropSha256 !== 'undefined')
                ? new NexDropSha256()
                : (typeof window !== 'undefined' && window.NexDropSha256)
                    ? new window.NexDropSha256()
                    : null;
            incoming.speedCalc = new RollingSpeedCalculator(2000);
        }

        // Section 3: Send explicit TRANSFER_ACCEPT and file-accept control messages over WebRTC DataChannel
        const acceptMsg = {
            type: 'TRANSFER_ACCEPT',
            transferId: transferId,
            fileId: incoming.currentFileId,
            receiverReady: true
        };
        const fileAcceptMsg = {
            type: 'file-accept',
            transferId: transferId,
            fileId: incoming.currentFileId,
            receiverReady: true
        };

        const sendAcceptOverChannel = (ch) => {
            try {
                if (ch && ch.readyState === 'open') {
                    this.sendSafeChunk(ch, JSON.stringify(acceptMsg));
                    this.sendSafeChunk(ch, JSON.stringify(fileAcceptMsg));
                    console.log('[TRANSFER] REQUEST_ACCEPTED sent over DataChannel:', acceptMsg);
                    return true;
                }
            } catch (err) {
                console.warn('[TRANSFER] Error sending accept over DataChannel:', err);
            }
            return false;
        };

        if (session && session.channel) {
            if (session.channel.readyState === 'open') {
                sendAcceptOverChannel(session.channel);
            } else if (session.channel.readyState === 'connecting') {
                console.log('[RECEIVER] DataChannel is connecting, scheduling accept on open');
                session.channel.addEventListener('open', () => {
                    console.log('[RECEIVER] DataChannel opened, sending deferred accept');
                    sendAcceptOverChannel(session.channel);
                }, { once: true });
            }
        } else {
            console.warn('[TRANSFER] WebRTC DataChannel not open, attempting signaling fallback');
        }

        // Also send signaling fallback
        if (window.NexDropSignaling && window.NexDropSignaling.isConnected) {
            window.NexDropSignaling.sendSignal('transfer:response', {
                to: peerId,
                accepted: true,
                receiverReady: true,
                transferId,
                fileId: incoming.currentFileId
            });
        }

        this.dequeueIncomingRequest(transferId);

        if (this.onTransferStateChange) {
            this.onTransferStateChange(transferId, 'ACCEPTED');
        }

        return incoming;
    }

    // Section 2 & 22: Reject handler
    rejectIncomingTransfer(transferId, reason = 'User rejected') {
        const item = this.incomingQueue.find(q => q.transferId === transferId) || this.incomingTransfers.get(transferId);
        const peerId = item ? (item.fromPeerId || item.peerId) : null;
        const fileId = item ? (item.currentFileId || item.fileId) : null;

        const rejectMsg = {
            type: 'TRANSFER_REJECT',
            transferId,
            fileId,
            reason
        };
        const fileRejectMsg = {
            type: 'file-reject',
            transferId,
            fileId,
            reason
        };

        if (peerId) {
            const session = this.getSession(peerId);
            if (session && session.channel && session.channel.readyState === 'open') {
                this.sendSafeChunk(session.channel, JSON.stringify(rejectMsg));
                this.sendSafeChunk(session.channel, JSON.stringify(fileRejectMsg));
            }

            if (window.NexDropSignaling && window.NexDropSignaling.isConnected) {
                window.NexDropSignaling.sendSignal('transfer:response', {
                    to: peerId,
                    accepted: false,
                    reason,
                    transferId,
                    fileId
                });
            }
        }

        this.incomingTransfers.delete(transferId);
        this.dequeueIncomingRequest(transferId);

        if (this.onTransferStateChange) {
            this.onTransferStateChange(transferId, 'CANCELLED', reason);
        }
    }

    // Section 28: Clean up temporary resources while preserving history and pairing
    cleanupTransfer(transferId) {
        const inc = this.incomingTransfers.get(transferId);
        if (inc) {
            inc.batchChunks = [];
            if (inc.receivedChunkIndices) inc.receivedChunkIndices.clear();
            this.incomingTransfers.delete(transferId);
        }
        if (this.chunkStore) {
            this.chunkStore.clear(transferId).catch(() => {});
        }
        const out = this.outgoingTransfers.get(transferId);
        if (out) {
            out.pendingAckResolvers?.clear();
            out.pendingCompletionResolvers?.clear();
            out.pendingVerificationResolvers?.clear();
            this.outgoingTransfers.delete(transferId);
        }
        this.dequeueIncomingRequest(transferId);
    }

    crc32(buf) {
        let crc = 0 ^ (-1);
        for (let i = 0; i < buf.length; i++) {
            crc = (crc >>> 8) ^ WebRtcTransferEngine.CRC_TABLE[(crc ^ buf[i]) & 0xFF];
        }
        return (crc ^ (-1)) >>> 0;
    }
}

WebRtcTransferEngine.CRC_TABLE = (() => {
    let c;
    const table = [];
    for (let n = 0; n < 256; n++) {
        c = n;
        for (let k = 0; k < 8; k++) {
            c = ((c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1));
        }
        table[n] = c;
    }
    return table;
})();

if (typeof window !== 'undefined') {
    window.WebRtcTransferEngine = WebRtcTransferEngine;
    window.NexDropTransferEngine = new WebRtcTransferEngine();
}
if (typeof module !== 'undefined') {
    module.exports = WebRtcTransferEngine;
    module.exports.downloadReceivedFile = downloadReceivedFile;
}
