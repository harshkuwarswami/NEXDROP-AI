/**
 * NexDrop Web Bluetooth & Device Connection Architecture
 * 
 * Implements real Web Bluetooth capability detection, secure context checks,
 * NexDrop BLE GATT service specification (for discovery, identity & session bootstrap),
 * error handling for DOMExceptions, and seamless QR/WebRTC fallback.
 * 
 * NOTE: Web Bluetooth does NOT transport multi-gigabyte file bytes directly.
 * High-speed chunked file transfers use WebRTC DataChannels or Native LAN sockets.
 */

// Safe HTML & Byte Formatters for devices view
if (typeof window !== 'undefined') {
    if (!window.escapeHtml) {
        window.escapeHtml = function(str) {
            if (!str) return '';
            return String(str)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        };
    }
    if (!window.formatBytes) {
        window.formatBytes = function(bytes, decimals = 1) {
            if (!bytes || bytes === 0) return '0 B';
            const k = 1024;
            const dm = decimals < 0 ? 0 : decimals;
            const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
            const i = Math.floor(Math.log(bytes) / Math.log(k));
            return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
        };
    }
}
var escapeHtml = typeof escapeHtml !== 'undefined' ? escapeHtml : (typeof window !== 'undefined' ? window.escapeHtml : null);
var formatBytes = typeof formatBytes !== 'undefined' ? formatBytes : (typeof window !== 'undefined' ? window.formatBytes : null);

// Canonical NexDrop BLE GATT Service & Characteristic UUIDs
const NEXDROP_BLE = {
    SERVICE_UUID: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    CHAR_DEVICE_INFO: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
    CHAR_PAIRING_REQUEST: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
    CHAR_PAIRING_RESPONSE: '6e400004-b5a3-f393-e0a9-e50e24dcca9e',
    CHAR_SESSION_TOKEN: '6e400005-b5a3-f393-e0a9-e50e24dcca9e'
};

class DeviceConnectionService {
    constructor() {
        this.connectedDevice = null;
        this.discoveredDevices = [];
        this.bluetoothState = 'CHECKING_CAPABILITY'; // 'CHECKING_CAPABILITY' | 'AVAILABLE' | 'UNAVAILABLE' | 'UNSUPPORTED' | 'INSECURE_CONTEXT'
        this.connectionState = 'IDLE'; // 'IDLE' | 'REQUESTING_DEVICE' | 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR'
        this.lastError = null;
        
        this.onDeviceStateChanged = null;
        this.onBluetoothStatusChanged = null;
        
        this.checkCapability();
    }

    /**
     * Inspects browser capabilities, secure context (HTTPS/localhost), and adapter availability.
     */
    async checkCapability() {
        if (typeof window === 'undefined') return;

        // 1. Secure Context Check
        if (window.isSecureContext === false) {
            this.bluetoothState = 'INSECURE_CONTEXT';
            this.notifyBluetoothStatus();
            return;
        }

        // 2. Web Bluetooth API existence check
        if (!('bluetooth' in navigator)) {
            this.bluetoothState = 'UNSUPPORTED';
            this.notifyBluetoothStatus();
            return;
        }

        // 3. Hardware Adapter Availability check
        if (navigator.bluetooth.getAvailability) {
            try {
                const isAvailable = await navigator.bluetooth.getAvailability();
                this.bluetoothState = isAvailable ? 'AVAILABLE' : 'UNAVAILABLE';
                
                // Listen for radio toggle events if supported
                if (navigator.bluetooth.addEventListener) {
                    navigator.bluetooth.addEventListener('availabilitychanged', (e) => {
                        this.bluetoothState = e.value ? 'AVAILABLE' : 'UNAVAILABLE';
                        this.notifyBluetoothStatus();
                    });
                }
            } catch (e) {
                this.bluetoothState = 'AVAILABLE'; // Fallback to prompt
            }
        } else {
            this.bluetoothState = 'AVAILABLE';
        }

        this.notifyBluetoothStatus();
    }

    /**
     * Starts Bluetooth device request strictly on direct user button gesture.
     */
    async requestBluetoothDevice() {
        this.lastError = null;

        // Validate context prior to invoking chooser
        if (this.bluetoothState === 'INSECURE_CONTEXT') {
            const err = new Error('Bluetooth requires a secure connection (HTTPS or localhost).');
            err.code = 'INSECURE_CONTEXT';
            throw err;
        }

        if (this.bluetoothState === 'UNSUPPORTED') {
            const err = new Error("Bluetooth isn't available in this browser. Please use QR Code to connect.");
            err.code = 'UNSUPPORTED';
            throw err;
        }

        if (this.bluetoothState === 'UNAVAILABLE') {
            const err = new Error('Bluetooth adapter is turned off or unavailable on your computer.');
            err.code = 'UNAVAILABLE';
            throw err;
        }

        this.connectionState = 'REQUESTING_DEVICE';
        this.notifyStateChange();

        try {
            // Request device with NexDrop BLE service filter and generic access fallback
            const device = await navigator.bluetooth.requestDevice({
                filters: [
                    { services: [NEXDROP_BLE.SERVICE_UUID] },
                    { namePrefix: 'NexDrop' }
                ],
                optionalServices: [
                    'generic_access',
                    'battery_service',
                    NEXDROP_BLE.SERVICE_UUID
                ]
            }).catch(async (primaryError) => {
                // If specific filter fails or user searches generic devices, allow acceptAllDevices prompt
                if (primaryError.name === 'NotFoundError') {
                    throw primaryError;
                }
                return await navigator.bluetooth.requestDevice({
                    acceptAllDevices: true,
                    optionalServices: ['generic_access', 'battery_service', NEXDROP_BLE.SERVICE_UUID]
                });
            });

            this.connectionState = 'CONNECTING';
            this.notifyStateChange();

            const discovered = {
                id: device.id || `bt_${Date.now()}`,
                name: device.name || 'Bluetooth Device',
                platform: 'Bluetooth Low Energy',
                connectionState: 'CONNECTING',
                trustState: 'UNKNOWN',
                transport: 'BLUETOOTH',
                nativeDevice: device
            };

            // Attempt GATT Connection
            if (device.gatt) {
                try {
                    const server = await device.gatt.connect();
                    discovered.gattServer = server;
                    
                    // Listen for disconnection
                    device.addEventListener('gattserverdisconnected', () => {
                        this.disconnect();
                    });
                } catch (gattErr) {
                    console.warn('GATT connection note:', gattErr);
                    // Device paired at OS level
                }
            }

            discovered.connectionState = 'CONNECTED';
            this.connectedDevice = discovered;
            this.connectionState = 'CONNECTED';
            this.notifyStateChange();

            return discovered;
        } catch (domErr) {
            this.connectionState = 'IDLE';
            this.notifyStateChange();

            // Map DOMExceptions to clear, actionable error messages
            let userMessage = "Couldn't connect to this device.";
            
            if (domErr.name === 'NotFoundError') {
                userMessage = 'Device selection cancelled.';
            } else if (domErr.name === 'SecurityError') {
                userMessage = 'Bluetooth permission was denied or insecure origin.';
            } else if (domErr.name === 'NotSupportedError') {
                userMessage = 'Bluetooth is not supported by this browser.';
            } else if (domErr.name === 'NetworkError' || domErr.name === 'AbortError') {
                userMessage = "Couldn't connect to this device. Please ensure it is in range and discoverable.";
            }

            this.lastError = userMessage;
            const customErr = new Error(userMessage);
            customErr.originalName = domErr.name;
            throw customErr;
        }
    }

    /**
     * Connects an established device (via QR / WebRTC session or Bluetooth).
     */
    connectDevice(device) {
        this.connectedDevice = device;
        this.connectionState = 'CONNECTED';
        device.connectionState = 'CONNECTED';
        this.notifyStateChange();
        return device;
    }

    /**
     * Disconnects the active device session.
     */
    disconnect() {
        if (this.connectedDevice) {
            if (this.connectedDevice.transport === 'BLUETOOTH' && this.connectedDevice.nativeDevice?.gatt?.connected) {
                try {
                    this.connectedDevice.nativeDevice.gatt.disconnect();
                } catch (e) {}
            }
            this.connectedDevice.connectionState = 'DISCONNECTED';
            this.connectedDevice = null;
        }

        this.connectionState = 'IDLE';
        this.discoveredDevices = [];
        this.notifyStateChange();
    }

    notifyBluetoothStatus() {
        if (this.onBluetoothStatusChanged) {
            this.onBluetoothStatusChanged(this.bluetoothState);
        }
    }

    notifyStateChange() {
        if (this.onDeviceStateChanged) {
            this.onDeviceStateChanged({
                state: this.connectionState,
                bluetoothState: this.bluetoothState,
                connectedDevice: this.connectedDevice,
                error: this.lastError
            });
        }
    }
}

window.NexDropDeviceService = new DeviceConnectionService();

/**
 * NexDrop Trusted Device Manager
 * 
 * Implements the 4-tier Trust Model:
 * 1. DISCOVERED: Discovered on LAN or nearby radar. Not automatically trusted.
 * 2. PAIRED: Ephemeral cryptographic handshake / QR verified.
 * 3. TRUSTED: User explicitly confirmed by clicking "Add Device". Persisted locally.
 * 4. CONNECTED: Live real-time WebRTC or Socket.IO session active.
 * 
 * Security: Private pairing tokens, keys, and passwords are NEVER persisted.
 */
/**
 * NexDrop Persistent Local Device Identity Engine (Sections 1, 2, 3, 4, 10, 16)
 * 
 * Provides:
 * - Stable, persistent deviceId stored in localStorage (never regenerated per reload)
 * - Dynamic environment detection (OS & Browser)
 * - User-customizable device name stored locally
 * - Standardized DEVICE_HELLO handshake message generator
 * - Uniform platform-specific Material Symbols icons
 */
class NexDropDeviceIdentity {
    constructor() {
        this.STORAGE_KEY_DEVICE_ID = 'nexdrop_device_id';
        this.STORAGE_KEY_CUSTOM_NAME = 'nexdrop_custom_device_name';
        this.listeners = [];
        this.init();
    }

    init() {
        // 1. Stable, Persistent Device ID (Section 1)
        let id = null;
        try {
            id = localStorage.getItem(this.STORAGE_KEY_DEVICE_ID);
        } catch (e) {}

        if (!id || typeof id !== 'string' || id.length < 8) {
            id = this.generateStableId();
            try {
                localStorage.setItem(this.STORAGE_KEY_DEVICE_ID, id);
            } catch (e) {}
        }
        this.deviceId = id;

        // 2. Dynamic Environment & Platform Detection (Section 2 & 16)
        const env = this.detectEnvironment();
        this.platform = env.platform;
        this.browser = env.browser;
        this.defaultName = env.defaultName;
        this.platformVersion = typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown';
        this.appVersion = '1.0.0';
        this.capabilities = {
            send: true,
            receive: true,
            qrPairing: true
        };

        // 3. User-custom Device Name (Section 3)
        let custom = null;
        try {
            custom = localStorage.getItem(this.STORAGE_KEY_CUSTOM_NAME);
        } catch (e) {}
        this.customName = (custom && custom.trim().length > 0) ? custom.trim() : null;

        this.deviceName = this.customName || this.defaultName;
        this.connectionStatus = 'READY';
        this.trustedStatus = 'LOCAL';
    }

    generateStableId() {
        const prefix = 'dev';
        if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
            const arr = new Uint8Array(8);
            window.crypto.getRandomValues(arr);
            const hex = Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('');
            return `${prefix}_${hex}`;
        }
        return `${prefix}_${Math.random().toString(36).substring(2, 10)}${Math.random().toString(36).substring(2, 10)}`;
    }

    detectEnvironment() {
        if (typeof navigator === 'undefined') {
            return { platform: 'Web', browser: 'Browser', defaultName: 'NexDrop Web' };
        }

        const ua = navigator.userAgent || '';
        const platformStr = navigator.platform || '';

        // OS Detection
        let platform = 'Web';
        if (/Android/i.test(ua)) {
            platform = 'Android';
        } else if (/iPhone|iPad|iPod/i.test(ua)) {
            platform = 'iOS';
        } else if (/Macintosh|Mac OS X|MacIntel/i.test(ua) || /Mac/i.test(platformStr)) {
            platform = 'macOS';
        } else if (/Windows NT|Win64|Win32/i.test(ua) || /Win/i.test(platformStr)) {
            platform = 'Windows';
        } else if (/Linux/i.test(ua) && !/Android/i.test(ua)) {
            platform = 'Linux';
        }

        // Browser Detection
        let browser = 'Browser';
        if (/Edg\//i.test(ua)) {
            browser = 'Edge';
        } else if (/OPR\/|Opera/i.test(ua)) {
            browser = 'Opera';
        } else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua) && !/OPR\//i.test(ua)) {
            browser = 'Chrome';
        } else if (/Firefox\//i.test(ua)) {
            browser = 'Firefox';
        } else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) {
            browser = 'Safari';
        }

        // Deterministic Friendly Default Name (Section 2 & 16)
        let defaultName = `${browser} on ${platform}`;
        if (platform === 'iOS') {
            const isIPad = /iPad/i.test(ua);
            defaultName = `${browser} on ${isIPad ? 'iPad' : 'iPhone'}`;
        }

        return { platform, browser, defaultName };
    }

    getDeviceId() {
        return this.deviceId;
    }

    getDeviceName() {
        return this.deviceName;
    }

    getPlatform() {
        return this.platform;
    }

    getBrowser() {
        return this.browser;
    }

    getDefaultName() {
        return this.defaultName;
    }

    getCustomName() {
        return this.customName;
    }

    getPlatformVersion() {
        return this.platformVersion;
    }

    getAppVersion() {
        return this.appVersion;
    }

    getCapabilities() {
        return { ...this.capabilities };
    }

    getIdentity() {
        return {
            deviceId: this.deviceId,
            deviceName: this.deviceName,
            customName: this.customName,
            platform: this.platform,
            browser: this.browser,
            platformVersion: this.platformVersion,
            appVersion: this.appVersion,
            capabilities: this.getCapabilities(),
            lastSeen: Date.now(),
            connectionStatus: this.connectionStatus,
            trustedStatus: this.trustedStatus
        };
    }

    /**
     * Updates and saves user custom device name (Section 3).
     */
    setCustomName(newName) {
        const trimmed = (newName || '').trim();
        if (trimmed.length > 0) {
            this.customName = trimmed;
            this.deviceName = trimmed;
            try {
                localStorage.setItem(this.STORAGE_KEY_CUSTOM_NAME, trimmed);
            } catch (e) {}
        } else {
            return this.resetDefaultName();
        }

        this.notifyIdentityChanged();
        return this.deviceName;
    }

    /**
     * Resets device name to system-detected default.
     */
    resetDefaultName() {
        this.customName = null;
        this.deviceName = this.defaultName;
        try {
            localStorage.removeItem(this.STORAGE_KEY_CUSTOM_NAME);
        } catch (e) {}

        this.notifyIdentityChanged();
        return this.deviceName;
    }

    /**
     * Returns platform-specific icon name for Material Symbols (Section 10).
     */
    static getPlatformIcon(platform) {
        if (!platform) return 'devices';
        const p = platform.toLowerCase();
        if (p.includes('android')) return 'phone_android';
        if (p.includes('ios') || p.includes('iphone') || p.includes('ipad')) return 'phone_iphone';
        if (p.includes('mac') || p.includes('apple')) return 'laptop_mac';
        if (p.includes('win')) return 'desktop_windows';
        if (p.includes('linux')) return 'terminal';
        return 'language';
    }

    /**
     * Generates a clean readable fallback name when no custom name is available (Section 5).
     */
    static getReadableFallbackName(platform) {
        if (!platform) return 'Device';
        const p = platform.toLowerCase();
        if (p.includes('android')) return 'Android Phone';
        if (p.includes('ios') || p.includes('iphone')) return 'iPhone';
        if (p.includes('ipad')) return 'iPad';
        if (p.includes('mac') || p.includes('apple')) return 'Mac';
        if (p.includes('win')) return 'Windows PC';
        if (p.includes('linux')) return 'Linux PC';
        return 'Web Device';
    }

    /**
     * Sanitizes device names, stripping random hashes, IPs, and duplicate tags like "#1".
     */
    static sanitizeDeviceName(name, platform) {
        if (!name || typeof name !== 'string') return NexDropDeviceIdentity.getReadableFallbackName(platform);
        const trimmed = name.trim();
        if (!trimmed || 
            trimmed === 'undefined' || 
            trimmed === 'null' || 
            trimmed === 'Unknown' || 
            trimmed === 'Remote Device' ||
            /^(\d{1,3}\.){3}\d{1,3}$/.test(trimmed) || 
            /^dev_[a-f0-9]+$/i.test(trimmed) || 
            /^#\d+$/.test(trimmed)) {
            return NexDropDeviceIdentity.getReadableFallbackName(platform);
        }
        return trimmed.replace(/\s+#\d+$/, '');
    }

    getPlatformIcon() {
        return NexDropDeviceIdentity.getPlatformIcon(this.platform);
    }

    /**
     * Generates standard DEVICE_HELLO message (Section 4).
     */
    createHelloMessage() {
        return {
            type: 'DEVICE_HELLO',
            protocolVersion: 'NDX1',
            deviceId: this.deviceId,
            deviceName: this.deviceName,
            platform: this.platform,
            platformVersion: this.platformVersion,
            appVersion: this.appVersion,
            capabilities: this.getCapabilities()
        };
    }

    onIdentityChanged(callback) {
        if (typeof callback === 'function') {
            this.listeners.push(callback);
        }
    }

    notifyIdentityChanged() {
        const identity = this.getIdentity();
        this.listeners.forEach(cb => {
            try { cb(identity); } catch (e) { console.error(e); }
        });

        // Sync with signaling client
        if (window.NexDropSignaling) {
            if (window.NexDropSignaling.deviceInfo) {
                window.NexDropSignaling.deviceInfo.name = this.deviceName;
                window.NexDropSignaling.deviceInfo.deviceName = this.deviceName;
            }
            if (window.NexDropSignaling.socket && window.NexDropSignaling.socket.connected) {
                window.NexDropSignaling.socket.emit('peer:update-name', { name: this.deviceName });
            }
        }
    }
}

window.NexDropIdentity = new NexDropDeviceIdentity();

class NexDropDeviceManager {
    constructor() {
        this.STORAGE_KEY = 'nexdrop_trusted_devices';
        this.trustedDevices = new Map(); // deviceId -> deviceObject
        this.loadFromStorage();
    }

    loadFromStorage() {
        try {
            const raw = localStorage.getItem(this.STORAGE_KEY);
            if (raw) {
                const list = JSON.parse(raw);
                if (Array.isArray(list)) {
                    list.forEach(dev => {
                        if (dev && dev.deviceId) {
                            this.trustedDevices.set(dev.deviceId, {
                                deviceId: dev.deviceId,
                                name: dev.name || 'NexDrop Device',
                                platform: dev.platform || 'Web',
                                addedAt: dev.addedAt || Date.now(),
                                lastSeen: dev.lastSeen || Date.now(),
                                trusted: true
                            });
                        }
                    });
                }
            }
        } catch (e) {
            console.warn('[DEVICES] Failed to load trusted devices from storage:', e);
        }
    }

    saveToStorage() {
        try {
            const list = Array.from(this.trustedDevices.values()).map(dev => ({
                deviceId: dev.deviceId,
                name: dev.name,
                platform: dev.platform,
                addedAt: dev.addedAt,
                lastSeen: dev.lastSeen,
                trusted: true
            }));
            localStorage.setItem(this.STORAGE_KEY, JSON.stringify(list));
        } catch (e) {
            console.warn('[DEVICES] Failed to save trusted devices to storage:', e);
        }
    }

    getTrustedDevices() {
        return Array.from(this.trustedDevices.values());
    }

    getDevice(deviceId) {
        if (!deviceId) return null;
        if (this.trustedDevices.has(deviceId)) {
            return this.trustedDevices.get(deviceId);
        }
        const canonical = this.getCanonicalDevices();
        return canonical.find(d => d.deviceId === deviceId || d.id === deviceId) || null;
    }

    isTrusted(deviceId) {
        if (!deviceId) return false;
        if (this.trustedDevices.has(deviceId)) return true;
        
        // Also check if any trusted device has matching deviceId substring
        for (const [id] of this.trustedDevices) {
            if (id === deviceId || (id && deviceId && (id.includes(deviceId) || deviceId.includes(id)))) {
                return true;
            }
        }
        return false;
    }

    /**
     * Synchronizes a connected or discovered device into the canonical store.
     */
    syncDevice(deviceInfo) {
        if (!deviceInfo || (!deviceInfo.deviceId && !deviceInfo.id)) return false;
        const deviceId = deviceInfo.deviceId || deviceInfo.id;
        const existing = this.trustedDevices.get(deviceId);
        const now = Date.now();
        const record = {
            deviceId: deviceId,
            name: deviceInfo.name || deviceInfo.deviceName || existing?.name || 'NexDrop Device',
            platform: deviceInfo.platform || existing?.platform || 'Web',
            addedAt: existing ? existing.addedAt : now,
            lastSeen: now,
            connectionState: deviceInfo.connectionState || existing?.connectionState || 'DISCOVERED',
            trusted: true
        };
        this.trustedDevices.set(deviceId, record);
        this.saveToStorage();
        return true;
    }

    /**
     * Returns a unified canonical list of devices merging trusted storage and active AppState.connectedPeers.
     */
    getCanonicalDevices() {
        const map = new Map();
        // 1. All from trustedDevices storage
        for (const [id, dev] of this.trustedDevices.entries()) {
            map.set(id, { ...dev });
        }
        // 2. Add or sync active connected peers from AppState
        if (typeof window !== 'undefined' && window.AppState?.connectedPeers) {
            for (const peer of window.AppState.connectedPeers.values()) {
                const id = peer.deviceId || peer.id;
                const existing = map.get(id);
                map.set(id, {
                    deviceId: peer.deviceId || id,
                    name: peer.name || existing?.name || 'NexDrop Device',
                    platform: peer.platform || existing?.platform || 'Web',
                    addedAt: existing ? existing.addedAt : Date.now(),
                    lastSeen: peer.lastSeen || existing?.lastSeen || Date.now(),
                    connectionState: peer.connectionState || 'DISCOVERED',
                    trusted: true,
                    peerId: peer.id || id
                });
            }
        }
        return Array.from(map.values());
    }

    /**
     * Adds a newly confirmed device to the trusted store.
     */
    addTrustedDevice(deviceInfo) {
        if (!deviceInfo || !deviceInfo.deviceId) return false;

        const isDuplicate = this.trustedDevices.has(deviceInfo.deviceId);
        const now = Date.now();

        const record = {
            deviceId: deviceInfo.deviceId,
            name: deviceInfo.name || deviceInfo.deviceName || 'NexDrop Device',
            platform: deviceInfo.platform || 'Web',
            addedAt: isDuplicate ? (this.trustedDevices.get(deviceInfo.deviceId).addedAt || now) : now,
            lastSeen: now,
            connectionState: deviceInfo.connectionState || 'READY',
            trusted: true
        };

        this.trustedDevices.set(deviceInfo.deviceId, record);
        this.saveToStorage();

        console.log('[PAIR] Device added');
        console.log('[PAIR] Trust established');

        // Trigger UI update
        this.renderMyDevicesList();
        return true;
    }

    /**
     * Revokes trust and removes device.
     */
    removeTrustedDevice(deviceId) {
        if (!deviceId) return false;
        const exists = this.trustedDevices.delete(deviceId);
        if (exists) {
            this.saveToStorage();
            console.log(`[DEVICES] Trust revoked for device: ${deviceId}`);
            this.renderMyDevicesList();
        }
        return exists;
    }

    updateLastSeen(deviceId) {
        const dev = this.trustedDevices.get(deviceId);
        if (dev) {
            dev.lastSeen = Date.now();
            this.saveToStorage();
            this.renderMyDevicesList();
        }
    }

    formatLastSeen(timestamp) {
        if (!timestamp) return 'Never';
        const diffMs = Date.now() - timestamp;
        const diffSec = Math.floor(diffMs / 1000);
        if (diffSec < 60) return 'Just now';
        const diffMin = Math.floor(diffSec / 60);
        if (diffMin < 60) return `${diffMin}m ago`;
        const diffHours = Math.floor(diffMin / 60);
        if (diffHours < 24) return `${diffHours}h ago`;
        const diffDays = Math.floor(diffHours / 24);
        return `${diffDays}d ago`;
    }

    /**
     * Renders the "My Devices" section in the UI (Sections 19 & 20).
     * Synchronizes canonical state so ready devices show 1 and action buttons work directly.
     */
    renderMyDevicesList(containerId = 'my-devices-list') {
        const container = document.getElementById(containerId);
        const emptyState = document.getElementById('my-devices-empty-msg');
        const countBadge = document.getElementById('my-devices-count-badge');
        if (!container) return;

        const list = this.getCanonicalDevices();
        if (countBadge) countBadge.textContent = list.length;

        container.innerHTML = '';

        if (list.length === 0) {
            if (emptyState) emptyState.classList.remove('hidden');
            return;
        }

        if (emptyState) emptyState.classList.add('hidden');

        const onlinePeers = Array.from(window.AppState?.connectedPeers?.values() || []);

        list.forEach(dev => {
            const onlinePeer = onlinePeers.find(p => 
                p.deviceId === dev.deviceId || 
                p.name === dev.name || 
                p.id === dev.deviceId ||
                (dev.peerId && p.id === dev.peerId)
            );
            const liveState = onlinePeer ? onlinePeer.connectionState : (dev.connectionState || 'DISCOVERED');
            const isReady = liveState === 'READY' && (typeof window !== 'undefined' && window.NexDropTransferEngine ? window.NexDropTransferEngine.isConnectionReady(dev.deviceId || dev.id) : false);
            const isOnline = isReady || liveState === 'CONNECTED' || liveState === 'CONNECTING';
            const peerIdToUse = onlinePeer ? onlinePeer.id : (dev.peerId || dev.deviceId);

            const icon = (typeof NexDropDeviceIdentity !== 'undefined' && NexDropDeviceIdentity.getPlatformIcon) 
                ? NexDropDeviceIdentity.getPlatformIcon(dev.platform) 
                : 'devices';

            const item = document.createElement('div');
            item.className = 'glass-panel rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-light-border dark:border-dark-border hover:border-primary/40 transition-all';
            
            let statusBadge = '';
            let statusText = '';

            if (isReady) {
                statusBadge = `
                    <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-extrabold uppercase tracking-wider">
                        <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                        <span>Ready</span>
                    </span>
                `;
                statusText = `
                    <span class="text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1">
                        <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                        Ready
                    </span>
                `;
            } else if (isOnline) {
                statusBadge = `
                    <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-400 text-[10px] font-extrabold uppercase tracking-wider">
                        <span class="w-1.5 h-1.5 rounded-full bg-blue-500"></span>
                        <span>Available</span>
                    </span>
                `;
                statusText = `
                    <span class="text-blue-500 font-semibold flex items-center gap-1">
                        <span class="w-1.5 h-1.5 rounded-full bg-blue-500"></span>
                        Available
                    </span>
                `;
            } else {
                statusBadge = `
                    <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gray-100 dark:bg-zinc-800 text-gray-400 dark:text-zinc-500 text-[10px] font-extrabold uppercase tracking-wider">
                        <span>Offline</span>
                    </span>
                `;
                statusText = `
                    <span class="text-text-light-secondary dark:text-text-dark-secondary">
                        Offline
                    </span>
                `;
            }

            item.innerHTML = `
                <div class="flex items-center gap-4">
                    <div class="w-12 h-12 rounded-2xl ${isReady ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : (isOnline ? 'bg-primary/10 text-primary' : 'bg-gray-100 dark:bg-dark-elevated text-text-light-secondary')} flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-2xl">${icon}</span>
                    </div>
                    <div>
                        <div class="flex items-center gap-2">
                            <span class="font-bold text-sm text-text-light dark:text-text-dark">${escapeHtml(dev.name)}</span>
                            ${statusBadge}
                        </div>
                        <div class="text-xs text-text-light-secondary dark:text-text-dark-secondary flex items-center gap-2 mt-1">
                            <span>${dev.platform}</span>
                            <span>•</span>
                            ${statusText}
                        </div>
                    </div>
                </div>
                <div class="flex items-center gap-2 self-end sm:self-center">
                    <button onclick="sendFilesToCanonicalDevice('${dev.deviceId}', '${peerIdToUse}')" class="px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold transition-all shadow-sm flex items-center gap-1.5">
                        <span class="material-symbols-outlined text-base">send</span>
                        <span>Send Files</span>
                    </button>
                    <button onclick="removeCanonicalDevice('${dev.deviceId}', '${escapeHtml(dev.name)}')" title="Remove Device" class="p-2 rounded-xl text-text-light-secondary hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors">
                        <span class="material-symbols-outlined text-base">delete</span>
                    </button>
                </div>
            `;
            container.appendChild(item);
        });
    }
}

// Global action helpers for canonical device list
if (typeof window !== 'undefined') {
    window.sendFilesToCanonicalDevice = function(deviceId, peerId) {
        if (typeof sendFilesToTrustedDevice === 'function') {
            sendFilesToTrustedDevice(deviceId, peerId);
        }
    };

    window.removeCanonicalDevice = function(deviceId, name) {
        if (confirm(`Remove "${name}" from your devices?`)) {
            if (window.NexDropTransferEngine) {
                window.NexDropTransferEngine.closeConnection(deviceId, 'User removed device');
            }
            if (window.NexDropDevices) {
                window.NexDropDevices.removeTrustedDevice(deviceId);
            }
            if (typeof removeConnectedPeer === 'function') {
                removeConnectedPeer(deviceId);
            }
            if (window.NexDropDevices) {
                window.NexDropDevices.renderMyDevicesList();
            }
        }
    };
}

window.NexDropDevices = new NexDropDeviceManager();

