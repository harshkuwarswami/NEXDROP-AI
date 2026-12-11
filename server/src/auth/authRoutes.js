/**
 * NexDrop REST Authentication Endpoints
 */

const express = require('express');
const router = express.Router();
const authService = require('./AuthService');

// Middleware to extract and verify Bearer token (supports both server sessions and Supabase JWTs)
function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Authentication required' });
    }
    const token = authHeader.split(' ')[1];
    let user = authService.getUserByToken(token);

    if (!user && token) {
        try {
            const parts = token.split('.');
            if (parts.length === 3) {
                const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
                if (payload && (payload.sub || payload.id)) {
                    user = {
                        id: payload.sub || payload.id,
                        email: payload.email || '',
                        name: payload.user_metadata?.full_name || payload.user_metadata?.name || payload.email || 'User'
                    };
                }
            }
        } catch (e) {}
    }

    if (!user) {
        return res.status(401).json({ error: 'Session expired or invalid' });
    }
    req.user = user;
    req.token = token;
    next();
}

// 1. Email Registration
router.post('/register', (req, res) => {
    try {
        const { email, password, name, deviceName, platform, deviceId } = req.body;
        const result = authService.register({ email, password, name, deviceName, platform, deviceId });
        res.status(201).json(result);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 2. Email Login
router.post('/login', (req, res) => {
    try {
        const { email, password, deviceName, platform, deviceId } = req.body;
        const result = authService.login({ email, password, deviceName, platform, deviceId });
        res.json(result);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 3. Google OAuth Login / Registration
router.post('/google', (req, res) => {
    try {
        const { credential, payload, deviceName, platform, deviceId } = req.body;
        const result = authService.googleAuth({ credential, payload, deviceName, platform, deviceId });
        res.json(result);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 4. Current User Session Check
router.get('/me', requireAuth, (req, res) => {
    const devices = authService.getUserDevices(req.user.id);
    res.json({
        user: req.user,
        devices
    });
});

// 5. Sync / Register Current Device
router.post('/devices/sync', requireAuth, (req, res) => {
    try {
        const { deviceId, deviceName, platform } = req.body;
        const device = authService.syncDevice(req.user.id, { deviceId, deviceName, platform });
        res.json({ device });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 6. Unlink Device
router.delete('/devices/:deviceId', requireAuth, (req, res) => {
    try {
        authService.unlinkDevice(req.user.id, req.params.deviceId);
        res.json({ success: true });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 7. Forgot Password
router.post('/forgot-password', (req, res) => {
    try {
        const { email } = req.body;
        const result = authService.forgotPassword(email);
        res.json(result);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 8. Reset Password
router.post('/reset-password', (req, res) => {
    try {
        const { token, newPassword } = req.body;
        const result = authService.resetPassword(token, newPassword);
        res.json(result);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 9. Sign Out
router.post('/logout', requireAuth, (req, res) => {
    authService.invalidateToken(req.token);
    res.json({ success: true, message: 'Signed out successfully' });
});

// 10. Public Auth Configuration
router.get('/config', (req, res) => {
    const config = require('../config');
    const supabaseUrl = config.supabaseUrl || '';
    const supabasePublishableKey = config.supabasePublishableKey || '';
    const supabaseAnonKey = config.supabaseAnonKey || '';
    const publicKey = supabasePublishableKey || supabaseAnonKey;
    res.json({
        supabaseUrl,
        supabasePublishableKey,
        supabaseAnonKey,
        siteUrl: config.SITE_URL || '',
        isConfigured: !!(supabaseUrl && publicKey && !supabaseUrl.includes('your-project') && !supabaseUrl.includes('test-project'))
    });
});

router.post('/config', (req, res) => {
    const { supabaseUrl, supabasePublishableKey, supabaseAnonKey } = req.body || {};
    const key = supabasePublishableKey || supabaseAnonKey;
    if (!supabaseUrl || !key) {
        return res.status(400).json({ error: 'supabaseUrl and Supabase key are required.' });
    }
    const config = require('../config');
    config.SUPABASE_URL = supabaseUrl;
    if (supabasePublishableKey) config.SUPABASE_PUBLISHABLE_KEY = supabasePublishableKey;
    if (supabaseAnonKey) config.SUPABASE_ANON_KEY = supabaseAnonKey;
    process.env.VITE_SUPABASE_URL = supabaseUrl;
    if (supabasePublishableKey) process.env.VITE_SUPABASE_PUBLISHABLE_KEY = supabasePublishableKey;
    if (supabaseAnonKey) process.env.VITE_SUPABASE_ANON_KEY = supabaseAnonKey;

    const fs = require('fs');
    const path = require('path');
    const envContent = `
PORT=${config.PORT || 4000}
HTTPS_PORT=${config.HTTPS_PORT || 4443}
SITE_URL=${config.SITE_URL || 'http://localhost:4000'}
VITE_SUPABASE_URL=${supabaseUrl}
VITE_SUPABASE_PUBLISHABLE_KEY=${supabasePublishableKey || ''}
VITE_SUPABASE_ANON_KEY=${supabaseAnonKey || ''}
SUPABASE_URL=${supabaseUrl}
SUPABASE_SECRET_KEY=${process.env.SUPABASE_SECRET_KEY || ''}
`;
    try {
        fs.writeFileSync(path.resolve(__dirname, '../../../.env'), envContent.trim() + '\n');
        fs.writeFileSync(path.resolve(__dirname, '../../.env'), envContent.trim() + '\n');
    } catch (e) {
        console.warn('Could not write .env file:', e.message);
    }

    res.json({
        success: true,
        supabaseUrl,
        supabasePublishableKey: supabasePublishableKey || '',
        supabaseAnonKey: supabaseAnonKey || '',
        isConfigured: true
    });
});

// 11. Transfer History Endpoints
router.get('/history', requireAuth, (req, res) => {
    try {
        const { search, filter, sort } = req.query;
        const history = authService.getHistory(req.user.id, { search, filter, sort });
        res.json({ history });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

router.post('/history', requireAuth, (req, res) => {
    try {
        const entry = authService.recordHistory(req.user.id, req.body);
        res.status(201).json({ entry });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

router.delete('/history/:id', requireAuth, (req, res) => {
    try {
        authService.deleteHistoryItem(req.user.id, req.params.id);
        res.json({ success: true });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

router.delete('/history', requireAuth, (req, res) => {
    try {
        authService.clearHistory(req.user.id);
        res.json({ success: true });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 12. Dashboard Analytics & Stats
router.get('/stats', requireAuth, (req, res) => {
    try {
        const stats = authService.getStats(req.user.id);
        res.json(stats);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 13. Update Profile
router.put('/profile', requireAuth, (req, res) => {
    try {
        const { name, avatar } = req.body;
        const users = authService._loadUsers();
        const user = users.find(u => u.id === req.user.id);
        if (!user) throw new Error('User not found');
        if (name && name.trim()) user.name = name.trim();
        if (avatar) user.avatar = avatar;
        user.updatedAt = Date.now();
        authService._saveUsers(users);

        const safeUser = { ...user };
        delete safeUser.passwordHash;
        res.json({ user: safeUser });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 14. Delete Account
router.delete('/account', requireAuth, (req, res) => {
    try {
        authService.deleteAccount(req.user.id);
        res.json({ success: true, message: 'Account and associated metadata deleted.' });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

module.exports = router;
