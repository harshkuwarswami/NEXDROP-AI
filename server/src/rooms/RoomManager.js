/**
 * NexDrop Room & Peer Session Manager
 * Handles IP-based local clustering, QR session tokens, and 6-digit PIN routing.
 * Zero file bytes are processed or stored on the server.
 */

class RoomManager {
    constructor(sessionTtlMs = 600000) { // 10 minutes
        this.sessionTtlMs = sessionTtlMs;
        this.peers = new Map();         // socketId -> { id, deviceId, name, platform, ip, roomId, joinedAt }
        this.rooms = new Map();         // roomId -> Set of socketIds
        this.codeMap = new Map();       // 6-digit code -> sessionData
        this.tokenMap = new Map();      // sessionToken -> sessionData
        this.sessionMap = new Map();    // sessionId -> sessionData
        
        // Periodic cleanup of expired sessions every 30 seconds (unref allows process to exit cleanly)
        const cleanupTimer = setInterval(() => this.cleanupExpiredSessions(), 30000);
        if (cleanupTimer.unref) cleanupTimer.unref();
    }

    /**
     * Registers a new peer with persistent device identity.
     * Prevents duplicate sockets for the same device and migrates active pairing sessions.
     */
    registerPeer(socketId, peerInfo = {}) {
        const targetDeviceId = peerInfo.deviceId || `dev_${socketId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10)}`;
        const migratedRooms = new Set();

        // Remove any stale sockets previously registered for this deviceId
        for (const [existingSocketId, existingPeer] of this.peers.entries()) {
            if (existingSocketId !== socketId && existingPeer.deviceId === targetDeviceId) {
                console.log(`[RoomManager] Pruning stale socket ${existingSocketId} for device ${targetDeviceId} -> replaced by ${socketId}`);
                if (existingPeer.rooms) {
                    for (const r of existingPeer.rooms) {
                        if (r && !r.startsWith('lan_') && !r.startsWith('net_')) {
                            migratedRooms.add(r);
                        }
                    }
                }
                this.unregisterPeer(existingSocketId);
            }
        }

        // Update any active pairing sessions owned by this deviceId to the fresh socketId
        for (const session of this.sessionMap.values()) {
            if (session.deviceId === targetDeviceId && Date.now() <= session.expiresAt) {
                session.hostId = socketId;
                if (session.roomId) migratedRooms.add(session.roomId);
            }
        }

        const peer = {
            id: socketId,
            deviceId: targetDeviceId,
            name: peerInfo.name || peerInfo.deviceName || 'NexDrop Device',
            deviceName: peerInfo.deviceName || peerInfo.name || 'NexDrop Device',
            platform: peerInfo.platform || 'Browser',
            platformVersion: peerInfo.platformVersion || '',
            appVersion: peerInfo.appVersion || '1.0.0',
            capabilities: peerInfo.capabilities || { send: true, receive: true, qrPairing: true },
            ip: peerInfo.ip || '127.0.0.1',
            roomId: null,
            joinedAt: Date.now()
        };
        Object.defineProperty(peer, 'rooms', { value: new Set(), enumerable: false, writable: true });
        this.peers.set(socketId, peer);

        // Re-attach to any active pairing rooms
        for (const r of migratedRooms) {
            this.joinRoom(socketId, r, { preserveExisting: true });
        }

        return peer;
    }

    getPeerByDeviceId(deviceId) {
        if (!deviceId) return null;
        for (const peer of this.peers.values()) {
            if (peer.deviceId === deviceId) return peer;
        }
        return null;
    }

    /**
     * Resolves a peer ID (socketId or deviceId) to an active socketId.
     */
    resolveSocketId(targetId) {
        if (!targetId) return null;
        if (this.peers.has(targetId)) return targetId;
        const byDev = this.getPeerByDeviceId(targetId);
        return byDev ? byDev.id : targetId;
    }

    /**
     * Updates an active peer's customized device name.
     */
    updatePeerName(socketId, newName) {
        const peer = this.peers.get(socketId);
        if (peer && newName) {
            peer.name = newName.trim();
            peer.deviceName = newName.trim();
        }
        return peer;
    }

    /**
     * Unregisters a peer and leaves all rooms.
     */
    unregisterPeer(socketId) {
        const peer = this.peers.get(socketId);
        if (!peer) return null;

        const roomsToLeave = peer.rooms ? Array.from(peer.rooms) : (peer.roomId ? [peer.roomId] : []);
        for (const r of roomsToLeave) {
            this.leaveRoom(socketId, r);
        }
        Object.defineProperty(peer, '_lastRooms', { value: roomsToLeave, enumerable: false, writable: true });

        this.peers.delete(socketId);
        return peer;
    }

    /**
     * Joins or creates a room by roomId.
     */
    joinRoom(socketId, roomId, { preserveExisting = false } = {}) {
        const peer = this.peers.get(socketId);
        if (!peer || !roomId) return [];

        if (!preserveExisting && peer.roomId && peer.roomId !== roomId) {
            // Keep discovery rooms if joining a pairing room so discovery continues cleanly
            if (!roomId.startsWith('room_')) {
                this.leaveRoom(socketId, peer.roomId);
            }
        }

        peer.roomId = roomId;
        if (!peer.rooms) peer.rooms = new Set();
        peer.rooms.add(roomId);

        if (!this.rooms.has(roomId)) {
            this.rooms.set(roomId, new Set());
        }
        this.rooms.get(roomId).add(socketId);

        return this.getPeersInRoom(roomId, socketId);
    }

    leaveRoom(socketId, roomId) {
        const room = this.rooms.get(roomId);
        if (room) {
            room.delete(socketId);
            if (room.size === 0) {
                this.rooms.delete(roomId);
            }
        }
        const peer = this.peers.get(socketId);
        if (peer) {
            if (peer.rooms) peer.rooms.delete(roomId);
            if (peer.roomId === roomId) {
                const remaining = peer.rooms && peer.rooms.size > 0 ? Array.from(peer.rooms)[0] : null;
                peer.roomId = remaining;
            }
        }
    }

    /**
     * Creates a high-entropy versioned QR pairing session for a host peer.
     */
    createPairingSession(hostSocketId, options = {}) {
        const hostPeer = this.peers.get(hostSocketId);
        const rand = () => Math.random().toString(36).substring(2, 10);
        
        const token = (rand() + rand()).slice(0, 12);
        const code = Math.floor(100000 + Math.random() * 900000).toString(); // 6 digits
        const sessionId = `ses_${rand()}`;
        const pairingToken = `tok_${rand()}${rand()}`;
        const roomId = `room_${token}`;
        const createdAt = Date.now();
        const expiresAt = createdAt + this.sessionTtlMs;

        const deviceId = options.deviceId || hostPeer?.deviceId || `dev_${hostSocketId.slice(0, 8)}`;
        const deviceName = options.deviceName || hostPeer?.name || 'NexDrop Device';
        const platform = (options.platform || hostPeer?.platform || 'WEB').toUpperCase();

        this.joinRoom(hostSocketId, roomId);

        const sessionData = {
            type: 'NEXDROP_PAIR',
            version: 1,
            deviceId,
            deviceName,
            platform,
            sessionId,
            pairingToken,
            token,
            code,
            roomId,
            hostId: hostSocketId,
            createdAt,
            expiresAt,
            protocolVersion: 'NDX1',
            consumed: false
        };

        this.sessionMap.set(sessionId, sessionData);
        this.tokenMap.set(token, sessionData);
        this.codeMap.set(code, sessionData);

        return sessionData;
    }

    /**
     * Resolves session by sessionId, 6-digit code, or QR token.
     */
    resolveSession(identifier) {
        if (!identifier) return null;
        const strId = String(identifier).trim();
        
        let session = null;
        if (this.sessionMap.has(strId)) {
            session = this.sessionMap.get(strId);
        } else if (this.codeMap.has(strId)) {
            session = this.codeMap.get(strId);
        } else if (this.tokenMap.has(strId)) {
            session = this.tokenMap.get(strId);
        }

        if (!session) return null;

        // Check if expired
        if (Date.now() > session.expiresAt) {
            this.expireSession(session);
            return null;
        }

        return session;
    }

    /**
     * Validates a scanned QR payload against active sessions.
     */
    validatePairingPayload(payload) {
        if (!payload || typeof payload !== 'object') {
            return { valid: false, error: 'Malformed QR payload' };
        }

        if (payload.type !== 'NEXDROP_PAIR') {
            return { valid: false, error: 'Invalid QR type (expected NEXDROP_PAIR)' };
        }

        if (payload.version !== 1) {
            return { valid: false, error: `Unsupported QR version ${payload.version}` };
        }

        if (payload.expiresAt && Date.now() > payload.expiresAt) {
            return { valid: false, error: 'QR code has expired' };
        }

        const session = this.resolveSession(payload.sessionId || payload.token);
        if (!session) {
            return { valid: false, error: 'Session not found or expired on server' };
        }

        if (session.consumed) {
            return { valid: false, error: 'This QR code has already been used' };
        }

        if (payload.pairingToken && session.pairingToken && payload.pairingToken !== session.pairingToken) {
            return { valid: false, error: 'Pairing token verification failed' };
        }

        return {
            valid: true,
            session: {
                sessionId: session.sessionId,
                deviceId: session.deviceId,
                deviceName: session.deviceName,
                platform: session.platform,
                roomId: session.roomId,
                hostId: session.hostId,
                expiresAt: session.expiresAt
            }
        };
    }

    /**
     * Marks session as consumed to prevent replay attacks.
     */
    markSessionConsumed(sessionId) {
        const session = this.sessionMap.get(sessionId);
        if (session) {
            session.consumed = true;
        }
    }

    expireSession(session) {
        if (!session) return;
        this.sessionMap.delete(session.sessionId);
        this.tokenMap.delete(session.token);
        this.codeMap.delete(session.code);
    }

    getPeersInRoom(roomId, excludeSocketId = null) {
        const room = this.rooms.get(roomId);
        if (!room) return [];

        const excludePeer = excludeSocketId ? this.peers.get(excludeSocketId) : null;
        const excludeDeviceId = excludePeer ? excludePeer.deviceId : null;

        const list = [];
        for (const socketId of room) {
            if (socketId !== excludeSocketId && this.peers.has(socketId)) {
                const p = this.peers.get(socketId);
                if (excludeDeviceId && p.deviceId === excludeDeviceId) continue;
                list.push(p);
            }
        }
        return list;
    }

    cleanupExpiredSessions() {
        const now = Date.now();
        for (const [sessionId, data] of this.sessionMap.entries()) {
            if (now > data.expiresAt) {
                this.expireSession(data);
            }
        }
    }
}

module.exports = RoomManager;
