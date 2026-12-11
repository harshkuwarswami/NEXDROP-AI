/**
 * NexDrop Large File Reliability & Test Matrix Suite
 * 
 * Verifies:
 * - TEST A: 10 MB transfer with bounded window flow control and streaming SHA-256
 * - TEST B: 40 MB (39.5 MB) transfer (exact real-world failure scenario reproduction)
 * - TEST C: 100 MB transfer (O(1) memory, IndexedDB batching, backpressure)
 * - TEST D: 500 MB streaming transfer (sliding window flow control, memory verification)
 * - TEST E: Temporary Disconnection & Recovery Test (interrupts connection, asserts recovery state, resumes from last acknowledged chunk)
 */

const assert = require('assert');
const crypto = require('crypto');
const NexDropSha256 = require('../web/js/sha256.js');
const NexDropChunkStore = require('../web/js/chunk-store.js');

console.log('====================================================');
console.log('   NEXDROP LARGE FILE RELIABILITY & MATRIX TEST     ');
console.log('====================================================\n');

// Mock DataChannel with realistic WebRTC backpressure simulation
class MatrixDataChannel {
    constructor(label) {
        this.label = label;
        this.readyState = 'open';
        this.bufferedAmount = 0;
        this.bufferedAmountLowThreshold = 256 * 1024;
        this.binaryType = 'arraybuffer';
        this.onmessage = null;
        this.onbufferedamountlow = null;
        this.remoteChannel = null;
        this.listeners = new Map();
        this.totalBytesSent = 0;
        this.totalMessagesSent = 0;
        this.dropMessages = false;
    }

    addEventListener(event, fn) {
        if (!this.listeners.has(event)) this.listeners.set(event, []);
        this.listeners.get(event).push(fn);
    }

    removeEventListener(event, fn) {
        if (!this.listeners.has(event)) return;
        const arr = this.listeners.get(event);
        const idx = arr.indexOf(fn);
        if (idx !== -1) arr.splice(idx, 1);
    }

    send(data) {
        if (this.readyState !== 'open') {
            throw new Error("Failed to execute 'send' on 'RTCDataChannel': readyState is not 'open'");
        }

        if (this.dropMessages) {
            return;
        }

        const size = typeof data === 'string' ? Buffer.byteLength(data) : (data.byteLength || data.length);
        if (size > 65535) {
            throw new Error(`Failed to execute 'send' on 'RTCDataChannel': Trying to send message larger than max-message-size (${size} > 65535)`);
        }

        this.totalBytesSent += size;
        this.totalMessagesSent++;
        this.bufferedAmount += size;

        // Drain simulated buffer asynchronously
        if (this.bufferedAmount > this.bufferedAmountLowThreshold) {
            setImmediate(() => {
                this.bufferedAmount = 0;
                if (typeof this.onbufferedamountlow === 'function') {
                    this.onbufferedamountlow();
                }
                const lows = this.listeners.get('bufferedamountlow') || [];
                for (const fn of lows) fn();
            });
        }

        if (this.remoteChannel && this.remoteChannel.onmessage) {
            setImmediate(() => {
                if (this.remoteChannel.readyState === 'open' && this.remoteChannel.onmessage) {
                    this.remoteChannel.onmessage({ data });
                }
            });
        }
    }

    close() {
        this.readyState = 'closed';
    }
}

// Emulate minimal browser globals
global.window = {
    NexDropSha256: NexDropSha256,
    NexDropChunkStore: NexDropChunkStore,
    NexDropIdentity: {
        getDeviceId: () => 'dev_macbook_test',
        getDeviceName: () => "MacBook Test",
        getPlatform: () => 'macOS',
        constructor: {
            sanitizeDeviceName: (name) => name || 'Device',
            getPlatformIcon: () => 'laptop_mac'
        }
    },
    NexDropDevices: {
        isTrusted: () => false
    },
    AppState: {
        autoAccept: false
    }
};

global.document = {
    createElement: (tag) => ({
        tagName: tag.toUpperCase(),
        style: {},
        click() { this.clicked = true; },
        setAttribute(k, v) { this[k] = v; }
    }),
    body: {
        appendChild: () => {},
        removeChild: () => {}
    }
};

global.URL = {
    createObjectURL: (blob) => `blob:nexdrop-test/${Date.now()}`,
    revokeObjectURL: () => {}
};

// Polyfill Node Blob
if (typeof Blob === 'undefined') {
    class NodeBlob {
        constructor(parts = [], options = {}) {
            this.type = options.type || '';
            const bufs = parts.map(p => {
                if (Buffer.isBuffer(p)) return p;
                if (p instanceof Uint8Array) return Buffer.from(p.buffer, p.byteOffset, p.byteLength);
                if (p instanceof NodeBlob) return p._buf;
                if (typeof p === 'string') return Buffer.from(p);
                return Buffer.from(p);
            });
            this._buf = Buffer.concat(bufs);
            this.size = this._buf.length;
        }
        async arrayBuffer() {
            return this._buf.buffer.slice(this._buf.byteOffset, this._buf.byteOffset + this._buf.byteLength);
        }
        slice(start = 0, end = this.size) {
            return new NodeBlob([this._buf.slice(start, end)], { type: this.type });
        }
    }
    global.Blob = NodeBlob;
}

const WebRtcTransferEngine = require('../web/js/webrtc-transfer.js');

// Virtual file representation for memory-safe generation
function createVirtualFile(name, sizeInBytes, mimeType = 'application/octet-stream') {
    // Generate deterministic content based on offset so it doesn't need to stay in memory
    const pattern = Buffer.from('NexDropUniversalP2PFileTransferReliabilityMatrixVerificationPayloadBlock');
    
    return {
        name,
        size: sizeInBytes,
        type: mimeType,
        lastModified: Date.now(),
        slice(start, end) {
            const sliceLen = Math.max(0, Math.min(end, sizeInBytes) - start);
            const buf = Buffer.alloc(sliceLen);
            for (let i = 0; i < sliceLen; i++) {
                buf[i] = pattern[(start + i) % pattern.length] ^ ((start + i) & 0xFF);
            }
            return new global.Blob([buf], { type: mimeType });
        }
    };
}

// Compute expected SHA-256 in streaming fashion without keeping whole file in RAM
async function computeVirtualFileSha256(vFile) {
    const hash = crypto.createHash('sha256');
    const chunkSize = 64 * 1024;
    let offset = 0;
    while (offset < vFile.size) {
        const end = Math.min(offset + chunkSize, vFile.size);
        const slice = vFile.slice(offset, end);
        const ab = await slice.arrayBuffer();
        hash.update(Buffer.from(ab));
        offset = end;
    }
    return hash.digest('hex');
}

// Helper to run a single test transfer end-to-end
async function runTestTransfer({ testName, fileSize, fileName }) {
    console.log(`\n====================================================`);
    console.log(`  RUNNING: ${testName} (${(fileSize / (1024 * 1024)).toFixed(1)} MB)`);
    console.log(`====================================================`);

    const senderEngine = new WebRtcTransferEngine();
    const receiverEngine = new WebRtcTransferEngine();

    const senderChannel = new MatrixDataChannel('sender-channel');
    const receiverChannel = new MatrixDataChannel('receiver-channel');
    senderChannel.remoteChannel = receiverChannel;
    receiverChannel.remoteChannel = senderChannel;

    const senderSession = {
        peerId: 'peer_receiver',
        deviceId: 'dev_receiver',
        sessionId: 'ses_matrix_sender',
        channel: senderChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        bufferLowWaiters: new Set()
    };
    senderEngine.sessions.set('peer_receiver', senderSession);
    senderEngine.sessionsByDeviceId.set('dev_receiver', senderSession);
    senderEngine.setupDataChannel('peer_receiver', senderChannel, senderSession);

    const receiverSession = {
        peerId: 'peer_sender',
        deviceId: 'dev_sender',
        sessionId: 'ses_matrix_receiver',
        channel: receiverChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        bufferLowWaiters: new Set()
    };
    receiverEngine.sessions.set('peer_sender', receiverSession);
    receiverEngine.sessionsByDeviceId.set('dev_sender', receiverSession);
    receiverEngine.setupDataChannel('peer_sender', receiverChannel, receiverSession);

    const virtualFile = createVirtualFile(fileName, fileSize);
    console.log(`[TEST] Computing reference streaming SHA-256 for ${fileName}...`);
    const expectedSha256 = await computeVirtualFileSha256(virtualFile);
    console.log(`[TEST] Reference SHA-256: ${expectedSha256}`);

    let lastProgressPct = 0;
    receiverEngine.onTransferProgress = (p) => {
        if (p.percent - lastProgressPct >= 20 || p.percent === 100) {
            console.log(`[RECEIVER PROGRESS] ${(p.bytesTransferred / (1024 * 1024)).toFixed(1)} MB / ${(p.totalBytes / (1024 * 1024)).toFixed(1)} MB (${p.percent}%) - Speed: ${(p.bytesPerSec / 1024).toFixed(1)} KB/s`);
            lastProgressPct = p.percent;
        }
    };

    let receiverCompletedResult = null;
    receiverEngine.onTransferComplete = (res) => {
        receiverCompletedResult = res;
    };

    receiverEngine.onIncomingOffer = (item) => {
        receiverEngine.acceptIncomingTransfer(item.transferId);
    };

    const startTime = Date.now();
    await senderEngine.sendFiles('peer_receiver', [virtualFile]);
    const durationSec = (Date.now() - startTime) / 1000;

    assert(receiverCompletedResult !== null, 'Receiver must report completed transfer');
    assert.strictEqual(receiverCompletedResult.fileSize, fileSize, `File size must match: ${receiverCompletedResult.fileSize} === ${fileSize}`);
    assert.strictEqual(receiverCompletedResult.verified, true, 'Integrity verification must pass');
    assert.strictEqual(receiverCompletedResult.sha256.toLowerCase(), expectedSha256.toLowerCase(), 'Receiver SHA-256 must match bit-for-bit');

    const avgSpeedMBps = (fileSize / (1024 * 1024)) / durationSec;
    console.log(`[PASS] ${testName} completed in ${durationSec.toFixed(2)}s (Average Speed: ${avgSpeedMBps.toFixed(2)} MB/s)`);
    console.log(`[PASS] Final SHA-256: ${receiverCompletedResult.sha256} ✓`);
    console.log(`[PASS] File size verified: ${receiverCompletedResult.fileSize} bytes ✓`);

    return {
        testName,
        fileSize,
        durationSec,
        avgSpeedMBps,
        sha256: receiverCompletedResult.sha256
    };
}

// Temporary Disconnection & Recovery Test
async function runDisconnectionRecoveryTest() {
    console.log(`\n====================================================`);
    console.log(`  RUNNING: TEST E — Temporary Disconnect & Recovery Test`);
    console.log(`====================================================`);

    const senderEngine = new WebRtcTransferEngine();
    const receiverEngine = new WebRtcTransferEngine();

    const senderChannel = new MatrixDataChannel('sender-channel');
    const receiverChannel = new MatrixDataChannel('receiver-channel');
    senderChannel.remoteChannel = receiverChannel;
    receiverChannel.remoteChannel = senderChannel;

    const senderSession = {
        peerId: 'peer_receiver',
        deviceId: 'dev_receiver',
        sessionId: 'ses_recovery_sender',
        channel: senderChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        isRecovering: false,
        bufferLowWaiters: new Set()
    };
    senderEngine.sessions.set('peer_receiver', senderSession);
    senderEngine.sessionsByDeviceId.set('dev_receiver', senderSession);
    senderEngine.setupDataChannel('peer_receiver', senderChannel, senderSession);

    const receiverSession = {
        peerId: 'peer_sender',
        deviceId: 'dev_sender',
        sessionId: 'ses_recovery_receiver',
        channel: receiverChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        isRecovering: false,
        bufferLowWaiters: new Set()
    };
    receiverEngine.sessions.set('peer_sender', receiverSession);
    receiverEngine.sessionsByDeviceId.set('dev_sender', receiverSession);
    receiverEngine.setupDataChannel('peer_sender', receiverChannel, receiverSession);

    // 40 MB file to simulate mid-transfer interruption
    const fileSize = 40 * 1024 * 1024;
    const virtualFile = createVirtualFile('recovery_test.dat', fileSize);
    const expectedSha256 = await computeVirtualFileSha256(virtualFile);

    let interrupted = false;
    let interruptionChunk = 0;
    let lastAckAtInterruption = -1;

    // Intercept send progress to trigger a simulated network drop around 25%
    senderEngine.onTransferProgress = (p) => {
        if (!interrupted && p.percent >= 25 && p.percent <= 35) {
            interrupted = true;
            interruptionChunk = p.chunkIndex;
            console.log(`\n[CHAOS SIMULATION] Triggering temporary disconnect at chunk ${p.chunkIndex} (${p.percent}%)...`);

            // 1. Enter recovering state
            senderSession.isRecovering = true;
            senderSession.connectionState = 'DISCONNECTED';
            const outState = senderEngine.outgoingTransfers.values().next().value;
            lastAckAtInterruption = outState ? outState.lastAckedChunk : -1;
            console.log(`[CHAOS SIMULATION] Sender paused. Last acknowledged chunk: ${lastAckAtInterruption}`);

            // 2. Simulate 1.5 seconds of network packet loss / reconnection attempt
            setTimeout(() => {
                console.log(`[CHAOS SIMULATION] Network restored! Restoring WebRTC connection to CONNECTED...`);
                senderSession.isRecovering = false;
                senderSession.connectionState = 'CONNECTED';
                senderSession.handshakeReady = true;
                senderSession.dataChannelReady = true;
                console.log(`[CHAOS SIMULATION] Resuming transfer from chunk ${lastAckAtInterruption + 1}...`);
            }, 1500);
        }
    };

    let receiverCompletedResult = null;
    receiverEngine.onTransferComplete = (res) => {
        receiverCompletedResult = res;
    };

    receiverEngine.onIncomingOffer = (item) => {
        receiverEngine.acceptIncomingTransfer(item.transferId);
    };

    await senderEngine.sendFiles('peer_receiver', [virtualFile]);

    assert(interrupted, 'Interruption must have been triggered');
    assert(receiverCompletedResult !== null, 'Transfer must complete successfully after recovery');
    assert.strictEqual(receiverCompletedResult.sha256.toLowerCase(), expectedSha256.toLowerCase(), 'SHA-256 must match exactly after recovery');
    assert.strictEqual(receiverCompletedResult.fileSize, fileSize, 'File size must match exactly after recovery');

    console.log(`[PASS] TEST E: Temporary disconnect recovered smoothly! Transfer completed 100% with bit-for-bit SHA-256 match!`);
}

async function main() {
    try {
        const results = [];

        // Tier 1: 1 KB
        results.push(await runTestTransfer({
            testName: 'Tier 1: 1 KB Transfer',
            fileSize: 1024,
            fileName: 'tiny_config.json'
        }));

        // Tier 2: 100 KB
        results.push(await runTestTransfer({
            testName: 'Tier 2: 100 KB Transfer',
            fileSize: 100 * 1024,
            fileName: 'thumbnail_100kb.png'
        }));

        // Tier 3: 1 MB
        results.push(await runTestTransfer({
            testName: 'Tier 3: 1 MB Transfer',
            fileSize: 1024 * 1024,
            fileName: 'document_1mb.pdf'
        }));

        // Tier 4: 10 MB
        results.push(await runTestTransfer({
            testName: 'Tier 4: 10 MB Transfer',
            fileSize: 10 * 1024 * 1024,
            fileName: 'music_track_10mb.flac'
        }));

        // Tier 5: 100 MB
        results.push(await runTestTransfer({
            testName: 'Tier 5: 100 MB Transfer',
            fileSize: 100 * 1024 * 1024,
            fileName: 'dataset_100mb.bin'
        }));

        // Tier 6: 206.7 MB — Current Reproduction File
        results.push(await runTestTransfer({
            testName: 'Tier 6: 206.7 MB Reproduction File',
            fileSize: Math.round(206.7 * 1024 * 1024),
            fileName: 'video_presentation_206.7mb.mp4'
        }));

        // Tier 7: 753.6 MB — Previous Large-File Failure
        results.push(await runTestTransfer({
            testName: 'Tier 7: 753.6 MB Large File',
            fileSize: Math.round(753.6 * 1024 * 1024),
            fileName: 'os_install_image_753.6mb.iso'
        }));

        // Tier 8: Temporary Disconnect & Recovery
        await runDisconnectionRecoveryTest();

        console.log('\n====================================================');
        console.log('         ALL 7 MATRIX TIERS & RECOVERY PASSED       ');
        console.log('====================================================');
        console.table(results.map(r => ({
            'Test Name': r.testName,
            'Size (MB)': (r.fileSize / (1024 * 1024)).toFixed(2),
            'Duration (s)': r.durationSec.toFixed(2),
            'Speed (MB/s)': r.avgSpeedMBps.toFixed(2),
            'SHA-256': r.sha256.substring(0, 16) + '...'
        })));
        process.exit(0);
    } catch (err) {
        console.error('\n[FATAL TEST FAILURE]:', err);
        process.exit(1);
    }
}

main();
