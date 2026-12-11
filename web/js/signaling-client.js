/**
 * NexDrop Real-time Signaling Client
 * Automatically discovers LAN IP, manages Socket.IO connection to the signaling server,
 * handles room clustering, 6-digit PIN codes, QR tokens, and WebRTC SDP exchange.
 */

class NexDropSignalingClient {
    constructor() {
        this.socket = null;
        this.self = null;
        this.peers = new Map(); // peerId -> peerInfo
        this.isConnected = false;
        this.connectionStatus = 'DISCONNECTED'; // 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED' | 'ERROR'
        this.lastError = null;
        this.transport = null;
        this.lanIp = window.location.hostname === 'localhost' ? '127.0.0.1' : window.location.hostname;
        this.serverPort = window.location.port ? parseInt(window.location.port, 10) : 4000;
        this.pendingSignals = [];
        this._connectWaiters = [];

        this.serverUrl = this.resolveServerUrl();

        this.onPeerDiscovered = null;
        this.onPeerDisconnected = null;
        this.onIncomingTransferRequest = null;
        this.onTransferResponse = null;
        this.onSignalOffer = null;
        this.onSignalAnswer = null;
        this.onSignalIceCandidate = null;
        this.onPairCompleted = null;
        this.onStatusChange = null;
        this.onRegistered = null;

        this.init();
    }

    resolveServerUrl() {
        const envUrl = (typeof window !== 'undefined')
            ? (window.NEXDROP_SIGNALING_URL || window.env?.NEXDROP_SIGNALING_URL || window.process?.env?.NEXDROP_SIGNALING_URL || '')
            : '';
        if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
            return envUrl.trim().replace(/\/$/, '');
        }
        if (typeof window !== 'undefined' && window.location && /^https?:/i.test(window.location.protocol)) {
            return window.location.origin;
        }
        const host = (typeof window !== 'undefined' && window.location?.hostname) || 'localhost';
        return `http://${host}:${this.serverPort}`;
    }

    getReachableWebOrigin() {
        if (typeof window !== 'undefined' && window.location) {
            const { protocol, hostname, origin } = window.location;
            const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1';
            if (protocol === 'https:' || (!isLocalHost && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname))) {
                return origin;
            }
            if (this.lanIp && this.lanIp !== '127.0.0.1' && !this.lanIp.startsWith('169.254.')) {
                const portPart = window.location.port ? `:${window.location.port}` : `:${this.serverPort}`;
                return `${protocol}//${this.lanIp}${portPart}`;
            }
            return origin;
        }
        return this.serverUrl;
    }

    setStatus(status, error = null) {
        this.connectionStatus = status;
        this.isConnected = status === 'CONNECTED';
        if (error !== undefined) this.lastError = error;
        if (this.onStatusChange) {
            try {
                this.onStatusChange({
                    status: this.connectionStatus,
                    isConnected: this.isConnected,
                    error: this.lastError,
                    socketId: this.socket?.id || null,
                    transport: this.transport,
                    serverUrl: this.serverUrl
                });
            } catch (e) {}
        }
    }

    waitForConnection(timeoutMs = 5000) {
        if (this.socket && this.socket.connected) {
            return Promise.resolve(true);
        }
        return new Promise((resolve) => {
            let settled = false;
            const done = (ok) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(ok);
            };
            const timer = setTimeout(() => done(false), timeoutMs);
            this._connectWaiters.push(() => done(true));
        });
    }

    _flushConnectWaiters() {
        while (this._connectWaiters.length > 0) {
            const fn = this._connectWaiters.shift();
            try { fn(); } catch (e) {}
        }
    }

    _flushPendingSignals() {
        if (!this.socket || !this.socket.connected) return;
        while (this.pendingSignals.length > 0) {
            const { type, data } = this.pendingSignals.shift();
            this.socket.emit(type, data);
        }
    }

    async init() {
        // Integrate Persistent Device Identity Engine (Sections 1, 2, 3, 4, 16)
        const identity = window.NexDropIdentity;
        this.deviceInfo = {
            deviceId: identity ? identity.getDeviceId() : `dev_${Date.now()}`,
            name: identity ? identity.getDeviceName() : 'NexDrop Device',
            deviceName: identity ? identity.getDeviceName() : 'NexDrop Device',
            platform: identity ? identity.getPlatform() : 'Web',
            platformVersion: identity ? identity.getPlatformVersion() : (typeof navigator !== 'undefined' ? navigator.userAgent : ''),
            appVersion: identity ? identity.getAppVersion() : '1.0.0',
            capabilities: identity ? identity.getCapabilities() : { send: true, receive: true, qrPairing: true },
            deviceType: (identity?.getPlatform() === 'Android' || identity?.getPlatform() === 'iOS') ? 'phone' : 'computer',
            connectionStatus: 'READY'
        };

        if (identity) {
            identity.onIdentityChanged((newIdentity) => {
                this.deviceInfo.name = newIdentity.deviceName;
                this.deviceInfo.deviceName = newIdentity.deviceName;
                if (this.self) {
                    this.self.name = newIdentity.deviceName;
                    this.self.deviceName = newIdentity.deviceName;
                }
                if (this.socket && this.socket.connected) {
                    this.socket.emit('peer:update-name', { name: newIdentity.deviceName });
                }
            });
        }

        // Fetch network info & dynamic ICE configuration from backend
        try {
            const infoBase = (typeof window !== 'undefined' && window.location && /^https?:/i.test(window.location.protocol))
                ? window.location.origin
                : this.serverUrl;
            const res = await fetch(`${infoBase}/api/network-info`);
            if (res.ok) {
                const data = await res.json();
                if (data.lanIp && !data.lanIp.startsWith('169.254.')) {
                    this.lanIp = data.lanIp;
                }
                if (data.signalingUrl && !window.NEXDROP_SIGNALING_URL) {
                    window.NEXDROP_SIGNALING_URL = data.signalingUrl;
                    this.serverUrl = this.resolveServerUrl();
                }
                this.serverInfo = data;
                if (data.isServerless && !data.websocketSupported && !data.signalingUrl) {
                    console.warn('[NexDrop Client] Backend reports serverless mode without SIGNALING_URL; Socket.IO WebSockets require a persistent signaling server.');
                }
                if (Array.isArray(data.iceServers) && window.NexDropTransferEngine?.updateIceServers) {
                    window.NexDropTransferEngine.updateIceServers(data.iceServers);
                }
            }
        } catch (e) {
            console.warn('Network info fetch deferred, using current hostname:', e);
        }

        this.connectSocket();
    }

    connectSocket() {
        // Re-resolve serverUrl in case /env.js populated NEXDROP_SIGNALING_URL after construction
        this.serverUrl = this.resolveServerUrl();

        if (typeof io === 'undefined') {
            console.error('[NexDrop Client] Socket.IO client library not loaded.');
            this.setStatus('ERROR', 'Socket.IO library failed to load');
            return;
        }

        // Prevent duplicate listeners / stale socket instances
        if (this.socket) {
            try {
                this.socket.removeAllListeners();
                this.socket.disconnect();
            } catch (e) {}
            this.socket = null;
        }

        this.setStatus('CONNECTING', null);
        console.log(`[NexDrop Client] Connecting to signaling server: ${this.serverUrl}`);

        try {
            this.socket = io(this.serverUrl, {
                transports: ['websocket', 'polling'],
                reconnection: true,
                reconnectionAttempts: 20,
                reconnectionDelay: 1000,
                reconnectionDelayMax: 5000,
                timeout: 15000
            });

            this.socket.on('connect', () => {
                this.transport = this.socket.io?.engine?.transport?.name || 'unknown';
                this.setStatus('CONNECTED', null);
                console.log(`[NexDrop Client] Connected to signaling server [socket=${this.socket.id}, transport=${this.transport}] as "${this.deviceInfo.name}" (${this.deviceInfo.platform})`);

                if (this.socket.io?.engine) {
                    this.socket.io.engine.on('upgrade', (transport) => {
                        this.transport = transport.name;
                        console.log(`[NexDrop Client] Transport upgraded to: ${this.transport}`);
                        this.setStatus('CONNECTED', null);
                    });
                }

                this._flushConnectWaiters();
                this._flushPendingSignals();

                this.socket.emit('peer:register', this.deviceInfo, (response) => {
                    if (!response) return;
                    this.self = response.self;
                    if (response.lanIp) this.lanIp = response.lanIp;

                    if (response.existingPeers) {
                        response.existingPeers.forEach(peer => {
                            if (peer.id === this.socket.id || (this.self && peer.deviceId === this.self.deviceId)) return;
                            this.peers.set(peer.id, peer);
                            if (this.onPeerDiscovered) this.onPeerDiscovered(peer);
                        });
                    }
                    if (this.onRegistered) {
                        try { this.onRegistered(response); } catch (e) {}
                    }
                });
            });

            this.socket.on('connect_error', (err) => {
                const msg = err?.message || 'Unable to reach signaling server';
                console.warn(`[NexDrop Client] Signaling connection error (${this.serverUrl}):`, msg);
                this.setStatus('ERROR', msg);
            });

            this.socket.io.on('reconnect_attempt', (attempt) => {
                console.log(`[NexDrop Client] Reconnecting to signaling server (attempt ${attempt})...`);
                this.setStatus('RECONNECTING', `Reconnecting (attempt ${attempt})...`);
            });

            this.socket.io.on('reconnect_failed', () => {
                console.error('[NexDrop Client] Signaling reconnection failed after max attempts.');
                this.setStatus('ERROR', 'Signaling server unreachable');
            });

            this.socket.on('peer:discovered', (peer) => {
                if (!peer || peer.id === this.socket.id) return;
                console.log(`[NexDrop Client] Discovered peer: ${peer.name} (${peer.platform}) [${peer.id}]`);
                this.peers.set(peer.id, peer);
                if (this.onPeerDiscovered) this.onPeerDiscovered(peer);
            });

            this.socket.on('peer:updated', (peer) => {
                if (!peer || peer.id === this.socket.id) return;
                console.log(`[NexDrop Client] Peer updated: ${peer.name} (${peer.platform}) [${peer.id}]`);
                this.peers.set(peer.id, peer);
                if (this.onPeerDiscovered) this.onPeerDiscovered(peer);
            });

            this.socket.on('peer:hello', ({ from, hello }) => {
                console.log(`[NexDrop Client] Received peer:hello from ${from}:`, hello);
                const existing = this.peers.get(from) || {};
                const updated = {
                    ...existing,
                    id: from,
                    deviceId: hello.deviceId || existing.deviceId || from,
                    name: hello.deviceName || hello.name || existing.name,
                    deviceName: hello.deviceName || hello.name || existing.name,
                    platform: hello.platform || existing.platform,
                    capabilities: hello.capabilities || existing.capabilities
                };
                this.peers.set(from, updated);
                if (this.onPeerDiscovered) this.onPeerDiscovered(updated);
            });

            this.socket.on('peer:disconnected', (data) => {
                const peerId = typeof data === 'object' && data ? (data.socketId || data.id) : data;
                const deviceId = typeof data === 'object' && data ? data.deviceId : null;
                console.log(`[NexDrop Client] Peer disconnected: ${peerId || deviceId} (reason=${data?.reason || 'unknown'})`);
                if (peerId) this.peers.delete(peerId);
                if (this.onPeerDisconnected) this.onPeerDisconnected(peerId, deviceId);
            });

            this.socket.on('signal:offer', ({ from, offer, sessionId, senderIp, fromDeviceId }) => {
                if (this.onSignalOffer) this.onSignalOffer(from, offer, sessionId, senderIp, fromDeviceId);
            });

            this.socket.on('signal:answer', ({ from, answer, sessionId, senderIp, fromDeviceId }) => {
                if (this.onSignalAnswer) this.onSignalAnswer(from, answer, sessionId, senderIp, fromDeviceId);
            });

            this.socket.on('signal:ice-candidate', ({ from, candidate, sessionId, senderIp, fromDeviceId }) => {
                if (this.onSignalIceCandidate) this.onSignalIceCandidate(from, candidate, sessionId, senderIp, fromDeviceId);
            });

            this.socket.on('transfer:request', ({ from, metadata, sessionId }) => {
                if (this.onIncomingTransferRequest) this.onIncomingTransferRequest(from, metadata, sessionId);
            });

            this.socket.on('transfer:response', ({ from, accepted, reason, sessionId, transferId, fileId }) => {
                if (this.onTransferResponse) this.onTransferResponse(from, accepted, reason, sessionId, { transferId, fileId });
            });

            this.socket.on('pair:completed', ({ peer, sessionId, trusted, hostSocketId }) => {
                console.log(`[NexDrop Client] Pair completed with: ${peer?.name || 'Device'} (session: ${sessionId})`);
                if (peer) {
                    this.peers.set(peer.id || peer.deviceId, peer);
                }
                if (peer && trusted && window.NexDropDevices) {
                    window.NexDropDevices.addTrustedDevice(peer);
                }
                if (this.onPairCompleted) {
                    this.onPairCompleted(peer, sessionId, trusted, hostSocketId);
                }
            });

            this.socket.on('disconnect', (reason) => {
                console.warn(`[NexDrop Client] Disconnected from signaling server: ${reason}`);
                this.setStatus('DISCONNECTED', reason);
            });
        } catch (err) {
            console.warn('Socket.IO connection note:', err);
            this.setStatus('ERROR', err?.message || 'Socket initialization failed');
        }
    }

    reconnect() {
        this.connectSocket();
    }

    /**
     * Creates a versioned QR & 6-digit session on the signaling server.
     * Waits briefly for socket connection before falling back so QR/PIN codes are server-registered.
     */
    async createPairingSession() {
        await this.waitForConnection(4500);
        return new Promise((resolve) => {
            const origin = this.getReachableWebOrigin();
            const info = this.deviceInfo || {};

            if (this.socket && this.socket.connected) {
                this.socket.emit('session:create', info, (session) => {
                    if (!session || session.error) {
                        resolve(window.NexDropQrSession.createSession(info));
                        return;
                    }
                    if (!session.pairUrl) {
                        const jsonStr = JSON.stringify(session.payload || {});
                        const b64 = btoa(unescape(encodeURIComponent(jsonStr))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
                        session.pairUrl = `${origin}/?pair=${b64}`;
                    }
                    if (!session.joinUrl) {
                        session.joinUrl = `${origin}/?join=${session.token}&code=${session.code}`;
                    }
                    session.isServerBacked = true;
                    resolve(session);
                });
            } else {
                const localSession = window.NexDropQrSession.createSession(info);
                localSession.isServerBacked = false;
                resolve(localSession);
            }
        });
    }

    /**
     * Confirms device pairing on the signaling server.
     */
    async confirmPairing(sessionId, hostId) {
        await this.waitForConnection(4000);
        return new Promise((resolve) => {
            if (this.socket && this.socket.connected) {
                this.socket.emit('pair:confirm', {
                    sessionId,
                    hostId,
                    deviceInfo: this.deviceInfo
                }, (res) => {
                    resolve(res || { success: false, error: 'No server response' });
                });
            } else {
                resolve({ success: false, error: 'Signaling server disconnected. Cannot verify pairing.' });
            }
        });
    }

    /**
     * Joins a session using a 6-digit PIN code or QR token.
     */
    async joinSession(identifier) {
        const connected = await this.waitForConnection(4000);
        return new Promise((resolve, reject) => {
            if (connected && this.socket && this.socket.connected) {
                this.socket.emit('session:join', identifier, (res) => {
                    if (!res) {
                        reject(new Error('No response from signaling server.'));
                        return;
                    }
                    if (res.error) {
                        reject(new Error(res.error));
                    } else {
                        if (res.existingPeers) {
                            res.existingPeers.forEach(peer => {
                                this.peers.set(peer.id, peer);
                                if (this.onPeerDiscovered) this.onPeerDiscovered(peer);
                            });
                        }
                        resolve(res);
                    }
                });
            } else {
                reject(new Error('Not connected to signaling server. Please retry connection.'));
            }
        });
    }

    sendSignal(type, data) {
        if (this.socket && this.socket.connected) {
            this.socket.emit(type, data);
            return true;
        }
        if (this.pendingSignals.length < 50) {
            this.pendingSignals.push({ type, data });
        }
        console.warn(`[NexDrop Client] Queued signal "${type}" while signaling reconnects`);
        return false;
    }
}

window.NexDropSignaling = new NexDropSignalingClient();
