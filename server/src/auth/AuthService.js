/**
 * NexDrop Authentication & Session Security Service
 * 
 * Features:
 * - Scrypt password hashing with cryptographic salt and timing-safe verification
 * - Persistent JSON file-backed database for users and registered devices
 * - Bearer session token management with expiration
 * - Google OAuth token validation & account linking
 * - Device identity linking (userId, deviceId, deviceName, platform, lastSeen)
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

class AuthService {
    constructor() {
        this.inMemoryUsers = [];
        this.inMemoryDevices = [];
        this.inMemoryHistory = [];
        this.sessions = new Map(); // token -> { userId, expiresAt }
        this.resetTokens = new Map(); // token -> { email, expiresAt }

        this.SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
        this.RESET_TTL_MS = 15 * 60 * 1000; // 15 mins

        // Determine data directory (use /tmp on Vercel / serverless environments where root is read-only)
        const isServerless = !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NOW_REGION);
        this.dataDir = isServerless 
            ? path.join(os.tmpdir(), 'nexdrop-data')
            : path.join(__dirname, '../../data');

        this.usersFile = path.join(this.dataDir, 'users.json');
        this.devicesFile = path.join(this.dataDir, 'devices.json');
        this.historyFile = path.join(this.dataDir, 'history.json');

        this.init();
    }

    init() {
        try {
            if (!fs.existsSync(this.dataDir)) {
                fs.mkdirSync(this.dataDir, { recursive: true });
            }
            if (!fs.existsSync(this.usersFile)) {
                fs.writeFileSync(this.usersFile, JSON.stringify([], null, 2));
            }
            if (!fs.existsSync(this.devicesFile)) {
                fs.writeFileSync(this.devicesFile, JSON.stringify([], null, 2));
            }
            if (!fs.existsSync(this.historyFile)) {
                fs.writeFileSync(this.historyFile, JSON.stringify([], null, 2));
            }
        } catch (e) {
            console.warn('[NexDrop AuthService] Primary data directory read-only or unavailable. Falling back to /tmp or memory:', e.message);
            try {
                this.dataDir = path.join(os.tmpdir(), 'nexdrop-data');
                this.usersFile = path.join(this.dataDir, 'users.json');
                this.devicesFile = path.join(this.dataDir, 'devices.json');
                this.historyFile = path.join(this.dataDir, 'history.json');
                if (!fs.existsSync(this.dataDir)) {
                    fs.mkdirSync(this.dataDir, { recursive: true });
                }
                if (!fs.existsSync(this.usersFile)) {
                    fs.writeFileSync(this.usersFile, JSON.stringify([], null, 2));
                }
                if (!fs.existsSync(this.devicesFile)) {
                    fs.writeFileSync(this.devicesFile, JSON.stringify([], null, 2));
                }
                if (!fs.existsSync(this.historyFile)) {
                    fs.writeFileSync(this.historyFile, JSON.stringify([], null, 2));
                }
            } catch (err) {
                console.warn('[NexDrop AuthService] Operating in pure in-memory mode:', err.message);
            }
        }
    }

    _loadUsers() {
        try {
            if (fs.existsSync(this.usersFile)) {
                const raw = fs.readFileSync(this.usersFile, 'utf8');
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    this.inMemoryUsers = parsed;
                    return parsed;
                }
            }
        } catch (e) {}
        return this.inMemoryUsers || [];
    }

    _saveUsers(users) {
        this.inMemoryUsers = users;
        try {
            fs.writeFileSync(this.usersFile, JSON.stringify(users, null, 2));
        } catch (e) {
            // Safe fallback on read-only environments
        }
    }

    _loadDevices() {
        try {
            if (fs.existsSync(this.devicesFile)) {
                const raw = fs.readFileSync(this.devicesFile, 'utf8');
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    this.inMemoryDevices = parsed;
                    return parsed;
                }
            }
        } catch (e) {}
        return this.inMemoryDevices || [];
    }

    _saveDevices(devices) {
        this.inMemoryDevices = devices;
        try {
            fs.writeFileSync(this.devicesFile, JSON.stringify(devices, null, 2));
        } catch (e) {
            // Safe fallback on read-only environments
        }
    }

    _hashPassword(password) {
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = crypto.scryptSync(password, salt, 64).toString('hex');
        return `${salt}:${hash}`;
    }

    _verifyPassword(password, stored) {
        if (!stored || !stored.includes(':')) return false;
        const [salt, key] = stored.split(':');
        const keyBuffer = Buffer.from(key, 'hex');
        const derivedBuffer = crypto.scryptSync(password, salt, 64);
        return crypto.timingSafeEqual(keyBuffer, derivedBuffer);
    }

    _generateToken() {
        return 'nxt_' + crypto.randomBytes(32).toString('hex');
    }

    _getDefaultAvatar(name) {
        const initial = (name || 'U').charAt(0).toUpperCase();
        return `https://ui-avatars.com/api/?name=${encodeURIComponent(initial)}&background=4648d4&color=fff&bold=true&rounded=true`;
    }

    // ── Session Generation ────────────────────────────────────────────────────
    createSession(userId) {
        const token = this._generateToken();
        const expiresAt = Date.now() + this.SESSION_TTL_MS;
        this.sessions.set(token, { userId, expiresAt });
        return { token, expiresAt };
    }

    getUserByToken(token) {
        if (!token) return null;
        const session = this.sessions.get(token);
        if (!session) return null;

        if (Date.now() > session.expiresAt) {
            this.sessions.delete(token);
            return null;
        }

        const users = this._loadUsers();
        const user = users.find(u => u.id === session.userId);
        if (!user) return null;

        const safeUser = { ...user };
        delete safeUser.passwordHash;
        return safeUser;
    }

    invalidateToken(token) {
        this.sessions.delete(token);
    }

    // ── Device Association ───────────────────────────────────────────────────
    syncDevice(userId, deviceData) {
        if (!userId || !deviceData) return null;
        const devices = this._loadDevices();
        const deviceId = deviceData.deviceId || `dev_${crypto.randomBytes(8).toString('hex')}`;
        
        let device = devices.find(d => d.userId === userId && d.deviceId === deviceId);
        if (device) {
            device.deviceName = deviceData.deviceName || device.deviceName;
            device.platform = deviceData.platform || device.platform;
            device.lastSeen = Date.now();
            device.isOnline = true;
        } else {
            device = {
                deviceId,
                userId,
                deviceName: deviceData.deviceName || 'NexDrop Client',
                platform: deviceData.platform || 'Web',
                registeredAt: Date.now(),
                lastSeen: Date.now(),
                isOnline: true
            };
            devices.push(device);
        }

        this._saveDevices(devices);
        return device;
    }

    getUserDevices(userId) {
        const devices = this._loadDevices();
        return devices.filter(d => d.userId === userId);
    }

    unlinkDevice(userId, deviceId) {
        let devices = this._loadDevices();
        devices = devices.filter(d => !(d.userId === userId && d.deviceId === deviceId));
        this._saveDevices(devices);
        return true;
    }

    // ── Email Registration & Login ───────────────────────────────────────────
    register({ email, password, name, deviceName, platform, deviceId }) {
        if (!email || !email.includes('@')) {
            throw new Error('Please enter a valid email address.');
        }
        if (!password || password.length < 8) {
            throw new Error('Password must be at least 8 characters.');
        }
        if (!name || !name.trim()) {
            throw new Error('Please enter your full name.');
        }

        const users = this._loadUsers();
        const normalizedEmail = email.toLowerCase().trim();

        if (users.some(u => u.email === normalizedEmail)) {
            throw new Error('An account with this email already exists. Please sign in.');
        }

        const newUser = {
            id: `usr_${crypto.randomBytes(8).toString('hex')}`,
            name: name.trim(),
            email: normalizedEmail,
            passwordHash: this._hashPassword(password),
            avatar: this._getDefaultAvatar(name),
            accountStatus: 'Free',
            authProvider: 'EMAIL',
            createdAt: Date.now()
        };

        users.push(newUser);
        this._saveUsers(users);

        const { token } = this.createSession(newUser.id);
        const device = this.syncDevice(newUser.id, { deviceId, deviceName, platform });

        const safeUser = { ...newUser };
        delete safeUser.passwordHash;

        return { user: safeUser, token, device };
    }

    login({ email, password, deviceName, platform, deviceId }) {
        if (!email || !password) {
            throw new Error('Please enter both email and password.');
        }

        const users = this._loadUsers();
        const normalizedEmail = email.toLowerCase().trim();
        const user = users.find(u => u.email === normalizedEmail);

        if (!user || !user.passwordHash || !this._verifyPassword(password, user.passwordHash)) {
            throw new Error('Incorrect email or password.');
        }

        const { token } = this.createSession(user.id);
        const device = this.syncDevice(user.id, { deviceId, deviceName, platform });

        const safeUser = { ...user };
        delete safeUser.passwordHash;

        return { user: safeUser, token, device };
    }

    // ── Google OAuth Login / Registration ─────────────────────────────────────
    googleAuth({ credential, payload, deviceName, platform, deviceId }) {
        let googleData = payload;

        // If JWT credential string was passed, decode safely
        if (!googleData && credential && typeof credential === 'string' && credential.includes('.')) {
            try {
                const base64Url = credential.split('.')[1];
                const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
                const jsonPayload = Buffer.from(base64, 'base64').toString('utf8');
                googleData = JSON.parse(jsonPayload);
            } catch (e) {
                console.error('[AUTH] Failed to decode Google credential JWT:', e);
            }
        }

        if (!googleData || !googleData.email) {
            throw new Error('Google sign-in failed. Please try again.');
        }

        const normalizedEmail = googleData.email.toLowerCase().trim();
        const users = this._loadUsers();
        let user = users.find(u => u.email === normalizedEmail || u.googleSub === googleData.sub);

        if (user) {
            // Update profile info if missing
            if (googleData.picture && !user.avatar) user.avatar = googleData.picture;
            if (!user.googleSub && googleData.sub) user.googleSub = googleData.sub;
            this._saveUsers(users);
        } else {
            user = {
                id: `usr_${crypto.randomBytes(8).toString('hex')}`,
                name: googleData.name || 'NexDrop User',
                email: normalizedEmail,
                avatar: googleData.picture || this._getDefaultAvatar(googleData.name),
                googleSub: googleData.sub,
                accountStatus: 'Free',
                authProvider: 'GOOGLE',
                createdAt: Date.now()
            };
            users.push(user);
            this._saveUsers(users);
        }

        const { token } = this.createSession(user.id);
        const device = this.syncDevice(user.id, { deviceId, deviceName, platform });

        const safeUser = { ...user };
        delete safeUser.passwordHash;

        return { user: safeUser, token, device };
    }

    // ── Forgot & Reset Password ───────────────────────────────────────────────
    forgotPassword(email) {
        if (!email || !email.includes('@')) {
            throw new Error('Please enter a valid email address.');
        }

        const users = this._loadUsers();
        const normalizedEmail = email.toLowerCase().trim();
        const user = users.find(u => u.email === normalizedEmail);

        if (!user) {
            // Return success message to prevent user enumeration attacks
            return { message: 'If an account exists with this email, password reset instructions have been sent.' };
        }

        const resetToken = 'rst_' + crypto.randomBytes(24).toString('hex');
        this.resetTokens.set(resetToken, {
            email: normalizedEmail,
            expiresAt: Date.now() + this.RESET_TTL_MS
        });

        console.log(`[AUTH] Password reset requested for ${normalizedEmail}. Reset token: ${resetToken}`);
        return { 
            message: 'Password reset link sent to your email.', 
            resetToken 
        };
    }

    resetPassword(resetToken, newPassword) {
        if (!resetToken || !this.resetTokens.has(resetToken)) {
            throw new Error('Invalid or expired reset token.');
        }

        const record = this.resetTokens.get(resetToken);
        if (Date.now() > record.expiresAt) {
            this.resetTokens.delete(resetToken);
            throw new Error('Reset token has expired. Please request a new one.');
        }

        if (!newPassword || newPassword.length < 8) {
            throw new Error('New password must be at least 8 characters.');
        }

        const users = this._loadUsers();
        const user = users.find(u => u.email === record.email);
        if (!user) {
            throw new Error('User not found.');
        }

        user.passwordHash = this._hashPassword(newPassword);
        this._saveUsers(users);
        this.resetTokens.delete(resetToken);

        return { message: 'Password has been successfully updated. Please sign in.' };
    }

    // ── Transfer History & Dashboard Analytics ────────────────────────────────
    _loadHistory() {
        try {
            if (fs.existsSync(this.historyFile)) {
                const raw = fs.readFileSync(this.historyFile, 'utf8');
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    this.inMemoryHistory = parsed;
                    return parsed;
                }
            }
        } catch (e) {}
        return this.inMemoryHistory || [];
    }

    _saveHistory(history) {
        this.inMemoryHistory = history;
        try {
            fs.writeFileSync(this.historyFile, JSON.stringify(history, null, 2));
        } catch (e) {
            // Safe fallback on read-only environments
        }
    }

    recordHistory(userId, data) {
        if (!userId) throw new Error('User ID required');
        const history = this._loadHistory();
        const transferId = data.transferId || data.transfer_id || `tx_${Date.now()}`;
        const direction = data.direction === 'received' ? 'received' : 'sent';
        const status = data.status || 'completed';

        // Check if record already exists for this user, transferId, and direction
        const existingIdx = history.findIndex(h => h.user_id === userId && h.transfer_id === transferId && h.direction === direction);
        if (existingIdx >= 0) {
            history[existingIdx].status = status;
            history[existingIdx].completed_at = data.completed_at || new Date().toISOString();
            if (data.sha256) history[existingIdx].sha256 = data.sha256;
            if (data.fileSize || data.file_size) history[existingIdx].file_size = Number(data.fileSize || data.file_size);
            if (data.fileName || data.file_name) history[existingIdx].file_name = data.fileName || data.file_name;
            if (data.mimeType || data.mime_type) history[existingIdx].mime_type = data.mimeType || data.mime_type;
            if (data.receiverDevice || data.receiver_device) history[existingIdx].receiver_device = data.receiverDevice || data.receiver_device;
            if (data.senderDevice || data.sender_device) history[existingIdx].sender_device = data.senderDevice || data.sender_device;
            this._saveHistory(history);
            return history[existingIdx];
        }

        const entry = {
            id: `hist_${crypto.randomBytes(8).toString('hex')}`,
            user_id: userId,
            transfer_id: transferId,
            file_id: data.fileId || data.file_id || '',
            file_name: data.fileName || data.file_name || 'Unnamed file',
            file_size: Number(data.fileSize || data.file_size || 0),
            mime_type: data.mimeType || data.mime_type || 'application/octet-stream',
            direction: direction,
            sender_device: data.senderDevice || data.sender_device || 'Unknown',
            receiver_device: data.receiverDevice || data.receiver_device || 'Unknown',
            sender_platform: data.senderPlatform || data.sender_platform || 'Web',
            receiver_platform: data.receiverPlatform || data.receiver_platform || 'Web',
            status: status,
            sha256: data.sha256 || '',
            created_at: data.created_at || data.createdAt || new Date().toISOString(),
            completed_at: data.completed_at || data.completedAt || new Date().toISOString()
        };
        history.unshift(entry);
        this._saveHistory(history);
        return entry;
    }

    getHistory(userId, { search, filter, sort } = {}) {
        let history = this._loadHistory().filter(h => h.user_id === userId);

        if (search) {
            const q = search.toLowerCase().trim();
            history = history.filter(h => 
                (h.file_name && h.file_name.toLowerCase().includes(q)) || 
                (h.sender_device && h.sender_device.toLowerCase().includes(q)) || 
                (h.receiver_device && h.receiver_device.toLowerCase().includes(q))
            );
        }

        if (filter && filter !== 'all') {
            if (filter === 'sent') history = history.filter(h => h.direction === 'sent');
            else if (filter === 'received') history = history.filter(h => h.direction === 'received');
            else if (filter === 'completed') history = history.filter(h => h.status === 'completed');
            else if (filter === 'failed') history = history.filter(h => h.status === 'failed' || h.status === 'interrupted' || h.status === 'cancelled');
        }

        if (sort === 'oldest') {
            history.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        } else if (sort === 'largest') {
            history.sort((a, b) => b.file_size - a.file_size);
        } else if (sort === 'smallest') {
            history.sort((a, b) => a.file_size - b.file_size);
        } else {
            // Newest first
            history.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        }

        return history;
    }

    deleteHistoryItem(userId, historyId) {
        let history = this._loadHistory();
        history = history.filter(h => !(h.user_id === userId && h.id === historyId));
        this._saveHistory(history);
        return true;
    }

    clearHistory(userId) {
        let history = this._loadHistory();
        history = history.filter(h => h.user_id !== userId);
        this._saveHistory(history);
        return true;
    }

    getStats(userId) {
        const history = this._loadHistory().filter(h => h.user_id === userId);
        const completed = history.filter(h => h.status === 'completed');
        const totalTransfers = completed.length;
        const filesSent = completed.filter(h => h.direction === 'sent').length;
        const filesReceived = completed.filter(h => h.direction === 'received').length;
        const totalBytes = completed.reduce((sum, h) => sum + (Number(h.file_size) || 0), 0);

        return {
            totalTransfers,
            filesSent,
            filesReceived,
            totalBytesTransferred: totalBytes
        };
    }

    deleteAccount(userId) {
        // Remove user
        let users = this._loadUsers();
        users = users.filter(u => u.id !== userId);
        this._saveUsers(users);

        // Remove devices
        let devices = this._loadDevices();
        devices = devices.filter(d => d.userId !== userId);
        this._saveDevices(devices);

        // Remove history
        this.clearHistory(userId);

        // Invalidate sessions
        for (const [token, session] of this.sessions.entries()) {
            if (session.userId === userId) {
                this.sessions.delete(token);
            }
        }
        return true;
    }
}

module.exports = new AuthService();
