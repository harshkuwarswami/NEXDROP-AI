/**
 * NexDrop WebRTC Signaling Server & Local Network Gateway
 * 
 * Features:
 * - LAN IP auto-detection & advertising for phone camera scanning
 * - Real standard QR code SVG generator
 * - Socket.IO real-time signaling (Offer/Answer/ICE/Transfer request)
 * - Zero file bytes handled or stored
 */

const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const crypto = require('crypto');
const cors = require('cors');
const os = require('os');
const path = require('path');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const config = require('./config');
const RoomManager = require('./rooms/RoomManager');
const authRoutes = require('./auth/authRoutes');
const { getOrCreateDevCert } = require('./certs/certManager');

const app = express();
app.set('trust proxy', 1);

const allowedOrigins = config.CORS_ORIGIN && config.CORS_ORIGIN !== '*'
    ? config.CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean)
    : '*';

app.use(cors({
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']
}));
app.use(express.json());

// Mount Authentication Router
app.use('/api/auth', authRoutes);

// Dynamic environment variables endpoint for frontend (public configuration only — NEVER expose TURN secrets or service keys)
const envJsHandler = (req, res) => {
    res.setHeader('Content-Type', 'application/javascript');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    const url = config.supabaseUrl || '';
    const publishableKey = config.supabasePublishableKey || '';
    const anonKey = config.supabaseAnonKey || '';
    const siteUrl = config.SITE_URL || '';
    const signalingUrl = config.SIGNALING_URL || '';
    const stunServer = config.STUN_SERVER || 'stun:stun.l.google.com:19302';

    res.send(`window.VITE_SUPABASE_URL = ${JSON.stringify(url)};
window.VITE_SUPABASE_PUBLISHABLE_KEY = ${JSON.stringify(publishableKey)};
window.VITE_SUPABASE_ANON_KEY = ${JSON.stringify(anonKey)};
window.SITE_URL = ${JSON.stringify(siteUrl)};
window.NEXDROP_SIGNALING_URL = ${JSON.stringify(signalingUrl)};
window.STUN_SERVER = ${JSON.stringify(stunServer)};
window.NEXDROP_ICE_ENDPOINT = "/api/ice-servers";
window.env = window.env || {};
window.env.VITE_SUPABASE_URL = ${JSON.stringify(url)};
window.env.VITE_SUPABASE_PUBLISHABLE_KEY = ${JSON.stringify(publishableKey)};
window.env.VITE_SUPABASE_ANON_KEY = ${JSON.stringify(anonKey)};
window.env.SITE_URL = ${JSON.stringify(siteUrl)};
window.env.NEXDROP_SIGNALING_URL = ${JSON.stringify(signalingUrl)};
window.env.STUN_SERVER = ${JSON.stringify(stunServer)};
window.env.NEXDROP_ICE_ENDPOINT = "/api/ice-servers";
window.process = window.process || { env: {} };
window.process.env = window.process.env || {};
window.process.env.VITE_SUPABASE_URL = ${JSON.stringify(url)};
window.process.env.VITE_SUPABASE_PUBLISHABLE_KEY = ${JSON.stringify(publishableKey)};
window.process.env.VITE_SUPABASE_ANON_KEY = ${JSON.stringify(anonKey)};
window.process.env.SITE_URL = ${JSON.stringify(siteUrl)};
window.process.env.NEXDROP_SIGNALING_URL = ${JSON.stringify(signalingUrl)};
window.process.env.STUN_SERVER = ${JSON.stringify(stunServer)};
`);
};

app.get('/env.js', envJsHandler);
app.get('/api/env.js', envJsHandler);
app.get('/api/env', envJsHandler);

// Contact / Message submission endpoint
app.post('/api/contact', (req, res) => {
    const { name, email, subject, category, message } = req.body || {};
    if (!name || !email || !message) {
        return res.status(400).json({ success: false, error: 'Name, email, and message are required.' });
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        return res.status(400).json({ success: false, error: 'Please provide a valid email address.' });
    }
    console.log('[NexDrop Contact Form Submission]', {
        timestamp: new Date().toISOString(),
        name: String(name).slice(0, 100),
        email: String(email).slice(0, 150),
        subject: String(subject || 'General').slice(0, 150),
        category: String(category || 'General').slice(0, 50),
        messageLength: String(message).length
    });
    return res.json({
        success: true,
        message: "Thanks for contacting NexDrop. We'll get back to you soon."
    });
});

// Helper functions to resolve static frontend assets across local and serverless environments
function getWebDir() {
    const candidates = [
        path.join(__dirname, '../../web'),
        path.join(__dirname, '../web'),
        path.join(__dirname, '../public'),
        path.join(process.cwd(), 'web'),
        path.join(process.cwd(), 'public'),
        path.join(process.cwd())
    ];
    for (const dir of candidates) {
        try {
            if (fs.existsSync(path.join(dir, 'index.html')) || fs.existsSync(path.join(dir, 'js'))) {
                return dir;
            }
        } catch (e) {}
    }
    return path.join(__dirname, '../../web');
}

function getIndexHtmlPath() {
    const candidates = [
        path.join(__dirname, '../../web/index.html'),
        path.join(__dirname, '../web/index.html'),
        path.join(__dirname, '../public/index.html'),
        path.join(process.cwd(), 'web/index.html'),
        path.join(process.cwd(), 'index.html')
    ];
    for (const file of candidates) {
        try {
            if (fs.existsSync(file)) return file;
        } catch (e) {}
    }
    return path.join(__dirname, '../../web/index.html');
}

const resolvedWebDir = getWebDir();

// Serve static frontend files as well for single-port convenience (with no-cache for instant live reloads)
app.use(express.static(resolvedWebDir, {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.js') || filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
        }
    }
}));

// Safe diagnostic health endpoint
const healthHandler = (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        status: 'healthy',
        service: 'nexdrop-signaling-server',
        platform: config.IS_SERVERLESS ? 'vercel-serverless' : 'node-server',
        websocketSupported: !config.IS_SERVERLESS,
        signalingUrl: config.SIGNALING_URL || null,
        hasTurn: !!(config.TURN_SERVER || (config.METERED_APP_NAME && config.METERED_API_KEY) || (config.CLOUDFLARE_TURN_TOKEN_ID && config.CLOUDFLARE_TURN_API_TOKEN)),
        uptimeSeconds: Math.round(process.uptime()),
        activePeers: roomManager ? roomManager.peers.size : 0,
        activeRooms: roomManager ? roomManager.rooms.size : 0,
        activeSessions: roomManager ? roomManager.sessionMap.size : 0,
        timestamp: new Date().toISOString()
    });
};
app.get('/api/health', healthHandler);
app.get('/health', healthHandler);
app.get('/api', healthHandler);

const httpServer = http.createServer(app);
let httpsServer = null;
const sslCert = config.ENABLE_HTTPS ? getOrCreateDevCert() : null;
if (sslCert) {
    try {
        httpsServer = https.createServer({
            key: sslCert.key,
            cert: sslCert.cert
        }, app);
    } catch (err) {
        console.warn('[HTTPS] Could not create HTTPS server:', err.message);
    }
}

const io = new Server({
    cors: {
        origin: allowedOrigins,
        methods: ['GET', 'POST']
    },
    transports: ['websocket', 'polling'],
    pingInterval: 20000,
    pingTimeout: 25000,
    connectTimeout: 20000,
    allowEIO3: true
});
io.attach(httpServer);
if (httpsServer) {
    io.attach(httpsServer);
}

const roomManager = new RoomManager(config.SESSION_TTL_MS);

// Helper to detect LAN IPv4 address
function getLocalIpAddress() {
    const interfaces = os.networkInterfaces();
    for (const devName in interfaces) {
        const iface = interfaces[devName];
        for (let i = 0; i < iface.length; i++) {
            const alias = iface[i];
            if (alias.family === 'IPv4' && alias.address !== '127.0.0.1' && !alias.internal && !alias.address.startsWith('169.254.')) {
                return alias.address;
            }
        }
    }
    return '127.0.0.1';
}

const LAN_IP = getLocalIpAddress();

function extractClientIp(headers = {}, remoteAddress = '') {
    const xff = headers['x-forwarded-for'];
    let raw = '';
    if (typeof xff === 'string' && xff.trim()) {
        raw = xff.split(',')[0].trim();
    } else if (Array.isArray(xff) && xff.length > 0) {
        raw = String(xff[0]).split(',')[0].trim();
    } else {
        raw = String(remoteAddress || '');
    }
    return raw.replace(/^::ffff:/, '').trim() || '127.0.0.1';
}

function isPrivateOrLoopbackIp(ip) {
    if (!ip) return true;
    const clean = String(ip).replace(/^::ffff:/, '').trim();
    if (clean === '127.0.0.1' || clean === '::1' || clean === 'localhost') return true;
    if (clean.startsWith('10.') || clean.startsWith('192.168.') || clean.startsWith('169.254.')) return true;
    const match172 = clean.match(/^172\.(\d+)\./);
    if (match172) {
        const second = parseInt(match172[1], 10);
        if (second >= 16 && second <= 31) return true;
    }
    return false;
}

function resolvePublicOrigin(headers = {}) {
    const originHeader = headers.origin;
    if (originHeader && /^https?:\/\//i.test(originHeader)) {
        try {
            const u = new URL(originHeader);
            if (!isPrivateOrLoopbackIp(u.hostname)) {
                return u.origin;
            }
        } catch (e) {}
    }
    const hostHeader = headers['x-forwarded-host'] || headers.host;
    if (hostHeader) {
        const hostname = String(hostHeader).split(':')[0];
        if (hostname && !isPrivateOrLoopbackIp(hostname)) {
            const proto = headers['x-forwarded-proto'] || 'https';
            return `${proto}://${hostHeader}`;
        }
    }
    if (config.SITE_URL && !config.SITE_URL.includes('localhost') && !config.SITE_URL.includes('127.0.0.1')) {
        return config.SITE_URL.replace(/\/$/, '');
    }
    if (httpsServer) {
        return `https://${LAN_IP}:${config.HTTPS_PORT}`;
    }
    return `http://${LAN_IP}:${config.PORT}`;
}

// Ephemeral ICE / TURN configuration cache for third-party API providers
let cachedDynamicIce = { expiresAt: 0, servers: null };

async function buildIceServers() {
    const servers = [
        { urls: config.STUN_SERVER || 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
        { urls: 'stun:stun.cloudflare.com:3478' }
    ];

    // Deduplicate STUN servers
    const uniqueStun = [];
    const seen = new Set();
    for (const s of servers) {
        if (!seen.has(s.urls)) {
            seen.add(s.urls);
            uniqueStun.push(s);
        }
    }

    // 1. Time-limited HMAC-SHA1 ephemeral TURN credentials (coturn use-auth-secret)
    if (config.TURN_SERVER && config.TURN_SHARED_SECRET) {
        const turnUrls = config.TURN_SERVER.split(',').map(u => u.trim()).filter(Boolean);
        const ttl = Math.max(300, Math.min(86400, config.TURN_TTL_SECONDS || 3600));
        const unixExpiry = Math.floor(Date.now() / 1000) + ttl;
        const username = `${unixExpiry}:nx_${crypto.randomBytes(6).toString('hex')}`;
        const credential = crypto.createHmac('sha1', config.TURN_SHARED_SECRET).update(username).digest('base64');
        if (turnUrls.length > 0) {
            uniqueStun.push({
                urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
                username,
                credential
            });
        }
        return uniqueStun;
    }

    // 2. Managed Ephemeral TURN: Metered.ca REST API (keeps API key on backend only)
    if (config.METERED_APP_NAME && config.METERED_API_KEY) {
        if (cachedDynamicIce.servers && Date.now() < cachedDynamicIce.expiresAt) {
            return [...uniqueStun, ...cachedDynamicIce.servers];
        }
        try {
            const resp = await fetch(`https://${encodeURIComponent(config.METERED_APP_NAME)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(config.METERED_API_KEY)}`);
            if (resp.ok) {
                const list = await resp.json();
                if (Array.isArray(list)) {
                    const relayEntries = list.filter(item => item && item.urls && String(item.urls).startsWith('turn'));
                    cachedDynamicIce = { expiresAt: Date.now() + 10 * 60 * 1000, servers: relayEntries };
                    return [...uniqueStun, ...relayEntries];
                }
            }
        } catch (err) {
            console.warn('[ICE] Metered TURN credential fetch note:', err.message);
        }
    }

    // 3. Managed Ephemeral TURN: Cloudflare Realtime TURN API (keeps API token on backend only)
    if (config.CLOUDFLARE_TURN_TOKEN_ID && config.CLOUDFLARE_TURN_API_TOKEN) {
        if (cachedDynamicIce.servers && Date.now() < cachedDynamicIce.expiresAt) {
            return [...uniqueStun, ...cachedDynamicIce.servers];
        }
        try {
            const resp = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(config.CLOUDFLARE_TURN_TOKEN_ID)}/credentials/generate`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${config.CLOUDFLARE_TURN_API_TOKEN}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ ttl: config.TURN_TTL_SECONDS || 3600 })
            });
            if (resp.ok) {
                const data = await resp.json();
                if (data && data.iceServers) {
                    const list = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
                    cachedDynamicIce = { expiresAt: Date.now() + 15 * 60 * 1000, servers: list };
                    return [...uniqueStun, ...list];
                }
            }
        } catch (err) {
            console.warn('[ICE] Cloudflare TURN credential fetch note:', err.message);
        }
    }

    // 4. Static TURN server fallback (served only via no-store API endpoint, never embedded in /env.js)
    if (config.TURN_SERVER) {
        const turnUrls = config.TURN_SERVER.split(',').map(u => u.trim()).filter(Boolean);
        const turnConfig = { urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls };
        if (config.TURN_USERNAME) turnConfig.username = config.TURN_USERNAME;
        if (config.TURN_PASSWORD) turnConfig.credential = config.TURN_PASSWORD;
        uniqueStun.push(turnConfig);
    }

    return uniqueStun;
}

// Endpoint: Ephemeral ICE / STUN / TURN server configuration
app.get('/api/ice-servers', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const iceServers = await buildIceServers();
        const hasTurn = iceServers.some(s => {
            const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
            return urls.some(u => typeof u === 'string' && /^turns?:/i.test(u));
        });
        res.json({
            iceServers,
            hasTurn,
            iceTransportPolicy: 'all',
            timestamp: new Date().toISOString()
        });
    } catch (err) {
        res.status(500).json({ error: 'Failed to build ICE configuration' });
    }
});

// Endpoint 1: Network & Signaling Info
app.get('/api/network-info', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const iceServers = await buildIceServers();
    const hasTurn = iceServers.some(s => {
        const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
        return urls.some(u => typeof u === 'string' && /^turns?:/i.test(u));
    });
    res.json({
        status: 'online',
        lanIp: LAN_IP,
        port: config.PORT,
        httpsPort: httpsServer ? config.HTTPS_PORT : null,
        webPort: config.PORT,
        webUrl: `http://${LAN_IP}:${config.PORT}`,
        httpsUrl: httpsServer ? `https://${LAN_IP}:${config.HTTPS_PORT}` : null,
        isHttpsAvailable: !!httpsServer,
        isServerless: config.IS_SERVERLESS,
        websocketSupported: !config.IS_SERVERLESS,
        signalingUrl: config.SIGNALING_URL || null,
        hasTurn,
        iceServers
    });
});

// Endpoint 2: Standard QR Code SVG Generator
app.get('/api/qr', async (req, res) => {
    const text = req.query.text || `http://${LAN_IP}:${config.PORT}`;
    try {
        const svg = await QRCode.toString(text, {
            type: 'svg',
            errorCorrectionLevel: 'M',
            margin: 1,
            color: {
                dark: '#1c1b1b',
                light: '#ffffff'
            }
        });
        res.setHeader('Content-Type', 'image/svg+xml');
        res.send(svg);
    } catch (err) {
        res.status(500).json({ error: 'Failed to generate QR code' });
    }
});

// Socket.IO Real-time WebRTC Signaling Handlers
io.on('connection', (socket) => {
    const clientIp = extractClientIp(socket.handshake.headers, socket.handshake.address);
    const isLocalClient = !config.IS_SERVERLESS && isPrivateOrLoopbackIp(clientIp);
    console.log(`[NexDrop Socket] Connected [${socket.id}] transport=${socket.conn?.transport?.name || 'unknown'} ip=${clientIp}`);

    socket.on('error', (err) => {
        console.error(`[NexDrop Socket Error] [${socket.id}]:`, err?.message || err);
    });

    // 1. Register Peer Identity
    socket.on('peer:register', (peerInfo, ack) => {
        const peer = roomManager.registerPeer(socket.id, {
            ...peerInfo,
            ip: clientIp
        });

        console.log(`[NexDrop] Peer registered: ${peer.name} (${peer.platform}) [socket=${socket.id}, device=${peer.deviceId}]`);

        // Rejoin any migrated pairing rooms on socket reconnect
        if (peer.rooms) {
            for (const r of peer.rooms) {
                socket.join(r);
            }
        }

        // Group into local LAN room (when running local server) or same-NAT public IP room (when cloud-hosted)
        const discoveryRoomId = isLocalClient
            ? `lan_${LAN_IP.replace(/[^a-zA-Z0-9]/g, '_')}`
            : `net_${clientIp.replace(/[^a-zA-Z0-9]/g, '_')}`;

        const existingPeers = roomManager.joinRoom(socket.id, discoveryRoomId, { preserveExisting: true });

        socket.join(discoveryRoomId);
        if (peer.deviceId) {
            socket.join(peer.deviceId);
        }
        socket.to(discoveryRoomId).emit('peer:discovered', peer);

        // Also notify any peers in migrated pairing rooms of the refreshed socket ID
        if (peer.rooms) {
            for (const r of peer.rooms) {
                if (r !== discoveryRoomId) {
                    socket.to(r).emit('peer:updated', peer);
                }
            }
        }

        if (typeof ack === 'function') {
            ack({
                self: peer,
                existingPeers,
                roomId: discoveryRoomId,
                lanIp: LAN_IP,
                serverTime: Date.now()
            });
        }
    });

    // 1b. Update Peer Device Custom Name
    socket.on('peer:update-name', ({ name }, ack) => {
        const peer = roomManager.updatePeerName(socket.id, name);
        if (peer) {
            console.log(`[NexDrop] Peer ${socket.id} updated name to: "${peer.name}"`);
            const rooms = peer.rooms ? Array.from(peer.rooms) : (peer.roomId ? [peer.roomId] : []);
            for (const r of rooms) {
                socket.to(r).emit('peer:updated', peer);
            }
        }
        if (typeof ack === 'function') ack({ success: true, peer });
    });

    // 1c. Direct DEVICE_HELLO signaling
    socket.on('peer:hello', ({ to, hello }) => {
        const targetId = roomManager.resolveSocketId(to);
        if (targetId) {
            io.to(targetId).emit('peer:hello', { from: socket.id, hello });
        }
    });

    // 2. Create Session (Versioned QR / 6-digit Code)
    socket.on('session:create', (data = {}, ack) => {
        const session = roomManager.createPairingSession(socket.id, data);
        socket.join(session.roomId);

        const qrPayload = {
            type: 'NEXDROP_PAIR',
            version: 1,
            deviceId: session.deviceId,
            deviceName: session.deviceName,
            platform: session.platform,
            sessionId: session.sessionId,
            pairingToken: session.pairingToken,
            expiresAt: session.expiresAt,
            protocolVersion: 'NDX1'
        };

        const baseOrigin = resolvePublicOrigin(socket.handshake.headers);
        const encodedPayload = Buffer.from(JSON.stringify(qrPayload)).toString('base64url');
        const pairUrl = `${baseOrigin}/?pair=${encodedPayload}`;
        const joinUrl = `${baseOrigin}/?join=${session.token}&code=${session.code}`;

        console.log(`[NexDrop] Session created: Code=${session.code}, SessionId=${session.sessionId}, Origin=${baseOrigin}`);

        if (typeof ack === 'function') {
            ack({
                ...session,
                payload: qrPayload,
                pairUrl,
                joinUrl,
                lanIp: LAN_IP
            });
        }
    });

    // 3. Validate Scanned QR Payload
    socket.on('pair:validate', (payload, ack) => {
        const result = roomManager.validatePairingPayload(payload);
        if (typeof ack === 'function') {
            ack(result);
        }
    });

    // 4. Confirm Device Pairing & Establish Trust
    socket.on('pair:confirm', ({ sessionId, hostId, deviceInfo }, ack) => {
        const session = roomManager.sessionMap.get(sessionId) || roomManager.resolveSession(sessionId);
        if (!session) {
            console.warn(`[NexDrop Pairing] pair:confirm failed — session not found or expired: ${sessionId}`);
            if (typeof ack === 'function') ack({ success: false, error: 'Session expired or not found' });
            return;
        }

        const scanningPeer = roomManager.peers.get(socket.id);
        const resolvedHostSocketId = roomManager.resolveSocketId(session.hostId || hostId || session.deviceId);
        const hostPeer = roomManager.peers.get(resolvedHostSocketId) || roomManager.getPeerByDeviceId(session.deviceId);
        const activeHostSocketId = hostPeer ? hostPeer.id : resolvedHostSocketId;

        // Mark single-use token consumed
        roomManager.markSessionConsumed(sessionId);

        // Join scanning peer into host's session room (preserving existing discovery rooms)
        roomManager.joinRoom(socket.id, session.roomId, { preserveExisting: true });
        socket.join(session.roomId);

        if (activeHostSocketId) {
            session.hostId = activeHostSocketId;
            const hostSock = io.sockets.sockets.get(activeHostSocketId);
            if (hostSock) hostSock.join(session.roomId);
        }

        console.log(`[NexDrop] Device paired (QR): ${scanningPeer?.name || socket.id} <-> ${hostPeer?.name || activeHostSocketId}`);

        // Notify host that device scanned & was confirmed
        if (activeHostSocketId) {
            io.to(activeHostSocketId).emit('pair:completed', {
                peer: scanningPeer || deviceInfo,
                hostSocketId: activeHostSocketId,
                sessionId,
                trusted: true
            });
            if (scanningPeer) {
                io.to(activeHostSocketId).emit('peer:discovered', scanningPeer);
            }
        }

        // Notify room members
        if (scanningPeer) {
            socket.to(session.roomId).emit('peer:discovered', scanningPeer);
        }

        if (typeof ack === 'function') {
            ack({
                success: true,
                hostPeer: hostPeer || {
                    id: activeHostSocketId,
                    deviceId: session.deviceId,
                    name: session.deviceName,
                    platform: session.platform
                },
                hostSocketId: activeHostSocketId,
                sessionId
            });
        }
    });

    // 5. Phone Joins Session (PIN or backward-compatible URL)
    socket.on('session:join', (identifier, ack) => {
        const session = roomManager.resolveSession(identifier);
        if (!session) {
            console.warn(`[NexDrop Pairing] session:join failed — session not found or expired: ${identifier}`);
            if (typeof ack === 'function') ack({ error: 'Session not found or expired.' });
            return;
        }

        const peer = roomManager.peers.get(socket.id);
        const existingPeers = roomManager.joinRoom(socket.id, session.roomId, { preserveExisting: true });
        socket.join(session.roomId);

        const resolvedHostSocketId = roomManager.resolveSocketId(session.hostId || session.deviceId);
        const hostPeer = roomManager.peers.get(resolvedHostSocketId) || roomManager.getPeerByDeviceId(session.deviceId);
        const activeHostSocketId = hostPeer ? hostPeer.id : resolvedHostSocketId;
        if (activeHostSocketId) {
            session.hostId = activeHostSocketId;
            const hostSock = io.sockets.sockets.get(activeHostSocketId);
            if (hostSock) hostSock.join(session.roomId);
        }

        console.log(`[NexDrop] Peer ${peer?.name || socket.id} joined session ${session.code} (host=${activeHostSocketId})`);

        // Notify host and room members
        if (activeHostSocketId && peer) {
            io.to(activeHostSocketId).emit('pair:completed', {
                peer,
                hostSocketId: activeHostSocketId,
                sessionId: session.sessionId,
                trusted: false
            });
        }
        if (peer) {
            socket.to(session.roomId).emit('peer:discovered', peer);
        }

        if (typeof ack === 'function') {
            ack({
                success: true,
                session,
                hostPeer: hostPeer || {
                    id: activeHostSocketId,
                    deviceId: session.deviceId,
                    name: session.deviceName,
                    platform: session.platform
                },
                hostSocketId: activeHostSocketId,
                existingPeers
            });
        }
    });

    // 6. WebRTC Signaling: SDP Offer
    socket.on('signal:offer', ({ to, offer, sessionId }, ack) => {
        const peer = roomManager.peers.get(socket.id);
        const targetId = roomManager.resolveSocketId(to);
        const cleanIp = clientIp || LAN_IP;
        console.log(`[NexDrop Signaling] SDP Offer routed: ${socket.id} (${peer?.name || 'Device'}) -> ${targetId} (session=${sessionId || 'n/a'})`);
        io.to(targetId).emit('signal:offer', {
            from: socket.id,
            fromDeviceId: peer?.deviceId,
            offer,
            sessionId,
            senderIp: cleanIp
        });
        if (typeof ack === 'function') ack({ delivered: true, targetSocketId: targetId });
    });

    // 7. WebRTC Signaling: SDP Answer
    socket.on('signal:answer', ({ to, answer, sessionId }, ack) => {
        const peer = roomManager.peers.get(socket.id);
        const targetId = roomManager.resolveSocketId(to);
        const cleanIp = clientIp || LAN_IP;
        console.log(`[NexDrop Signaling] SDP Answer routed: ${socket.id} (${peer?.name || 'Device'}) -> ${targetId} (session=${sessionId || 'n/a'})`);
        io.to(targetId).emit('signal:answer', {
            from: socket.id,
            fromDeviceId: peer?.deviceId,
            answer,
            sessionId,
            senderIp: cleanIp
        });
        if (typeof ack === 'function') ack({ delivered: true, targetSocketId: targetId });
    });

    // 8. WebRTC Signaling: ICE Candidate
    socket.on('signal:ice-candidate', ({ to, candidate, sessionId }) => {
        const peer = roomManager.peers.get(socket.id);
        const targetId = roomManager.resolveSocketId(to);
        const cleanIp = clientIp || LAN_IP;
        io.to(targetId).emit('signal:ice-candidate', {
            from: socket.id,
            fromDeviceId: peer?.deviceId,
            candidate,
            sessionId,
            senderIp: cleanIp
        });
    });

    // 9. Transfer Offer & Response
    socket.on('transfer:request', ({ to, metadata, sessionId }) => {
        const targetId = roomManager.resolveSocketId(to);
        console.log(`[NexDrop] Transfer request: ${socket.id} -> ${targetId} (${metadata?.files?.length || 0} files)`);
        io.to(targetId).emit('transfer:request', { from: socket.id, metadata, sessionId });
    });

    socket.on('transfer:response', ({ to, accepted, reason, sessionId, transferId, fileId }) => {
        const targetId = roomManager.resolveSocketId(to);
        console.log(`[NexDrop] Transfer response: ${socket.id} -> ${targetId} (accepted=${accepted})`);
        io.to(targetId).emit('transfer:response', { from: socket.id, accepted, reason, sessionId, transferId, fileId });
    });

    // 10. Disconnect Cleanup (scoped strictly to rooms the peer joined)
    socket.on('disconnect', (reason) => {
        const peer = roomManager.unregisterPeer(socket.id);
        console.log(`[NexDrop Socket] Disconnected [${socket.id}] (${peer?.name || 'unregistered'}) reason=${reason}`);
        const payload = { socketId: socket.id, deviceId: peer?.deviceId, id: socket.id, reason };
        const rooms = peer?._lastRooms || [];
        if (rooms.length > 0) {
            for (const r of rooms) {
                socket.to(r).emit('peer:disconnected', payload);
            }
        }
    });
});

// Forward /socket.io polling requests through Express in serverless environments
app.all('/socket.io*', (req, res) => {
    if (io && io.engine) {
        io.engine.handleRequest(req, res);
    } else {
        res.status(503).json({ error: 'Signaling server engine not initialized' });
    }
});

// Single Page Application (SPA) multi-page route fallback
app.get('*', (req, res) => {
    // If requesting an API or asset that wasn't found, let it 404
    if (req.path.startsWith('/api/') || req.path.includes('.')) {
        return res.status(404).send('Not Found');
    }
    const targetHtml = getIndexHtmlPath();
    if (fs.existsSync(targetHtml)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.sendFile(targetHtml);
    } else {
        res.status(404).send('Frontend index.html not found');
    }
});

// Safe Express error-handling middleware
app.use((err, req, res, next) => {
    console.error('[NexDrop Server Error]', err && err.message ? err.message : err);
    if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error occurred' });
    }
});

// Export Express app for Vercel Serverless Functions
module.exports = app;

// Bind persistent listeners only when running as a standalone server (not on Vercel)
if (require.main === module && !config.IS_SERVERLESS) {
    httpServer.listen(config.PORT, '0.0.0.0', () => {
        console.log(`\n======================================================`);
        console.log(`🚀 NexDrop Signaling & Web Server is LIVE`);
        console.log(`💻 Local Mac HTTP:     http://localhost:${config.PORT}`);
        console.log(`📱 Phone Access HTTP:  http://${LAN_IP}:${config.PORT}`);
        if (httpsServer) {
            httpsServer.listen(config.HTTPS_PORT, '0.0.0.0', () => {
                console.log(`🔒 Local Mac HTTPS:    https://localhost:${config.HTTPS_PORT}`);
                console.log(`📱 Phone Access HTTPS: https://${LAN_IP}:${config.HTTPS_PORT} (Camera Enabled)`);
                console.log(`======================================================\n`);
            });
        } else {
            console.log(`======================================================\n`);
        }
    });
}
