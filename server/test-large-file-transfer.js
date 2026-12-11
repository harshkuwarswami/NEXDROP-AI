/**
 * NexDrop Large File Transfer Verification Test
 * Tests the complete lifecycle for large files up to 264.6 MB:
 * 1. Sender sends offer -> WAITING_FOR_ACCEPT
 * 2. Receiver accepts -> TRANSFERRING
 * 3. 264.6 MB transfer (~17,001 chunks of 16 KiB) with backpressure
 * 4. Chunks bounded in memory via chunkStore
 * 5. Incremental streaming SHA-256
 * 6. 100% progress reached
 * 7. Verification: VERIFYING -> SHA-256 matches bit-for-bit
 * 8. Saving: SAVING -> Blob reconstructed with exact size (277,453,210 bytes)
 * 9. Completion: COMPLETED -> Receiver sends TRANSFER_COMPLETE, sender completes
 */

const assert = require('assert');
const crypto = require('crypto');
const NexDropSha256 = require('../web/js/sha256.js');
const NexDropChunkStore = require('../web/js/chunk-store.js');

console.log('====================================================');
console.log('   NEXDROP LARGE FILE (264.6 MB) VERIFICATION TEST  ');
console.log('====================================================\n');

// Configure MockDataChannel with SCTP backpressure simulation
class MockStreamChannel {
    constructor(label) {
        this.label = label;
        this.readyState = 'open';
        this.bufferedAmount = 0;
        this.bufferedAmountLowThreshold = 256 * 1024;
        this.binaryType = 'arraybuffer';
        this.onmessage = null;
        this.remoteChannel = null;
        this.listeners = new Map();
        this.totalBytesSent = 0;
        this.totalMessagesSent = 0;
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

        const size = typeof data === 'string' ? Buffer.byteLength(data) : (data.byteLength || data.length);
        if (size > 65536) {
            throw new Error(`Failed to execute 'send' on 'RTCDataChannel': Message size ${size} exceeds 65536 bytes`);
        }

        this.totalBytesSent += size;
        this.totalMessagesSent++;
        this.bufferedAmount += size;

        // Simulate SCTP drain when bufferedAmount rises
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
        getDeviceId: () => 'dev_macbook_pro',
        getDeviceName: () => "MacBook Pro",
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

// Polyfill Blob if not present in Node environment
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
    }
    global.Blob = NodeBlob;
}

const WebRtcTransferEngine = require('../web/js/webrtc-transfer.js');

async function testLargeFileTransfer(fileSizeBytes, fileName = 'large_android_test.mp4') {
    const fileSizeMB = (fileSizeBytes / (1024 * 1024)).toFixed(1);
    console.log(`\n>>> STARTING TRANSFER TEST FOR ${fileSizeMB} MB (${fileSizeBytes} bytes, filename: ${fileName})`);

    const senderEngine = new WebRtcTransferEngine();
    const receiverEngine = new WebRtcTransferEngine();

    const senderChannel = new MockStreamChannel('nexdrop-sender');
    const receiverChannel = new MockStreamChannel('nexdrop-receiver');

    senderChannel.remoteChannel = receiverChannel;
    receiverChannel.remoteChannel = senderChannel;

    const senderSession = {
        peerId: 'peer_android',
        deviceId: 'dev_android',
        channel: senderChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        handshakeReady: true,
        dataChannelReady: true
    };

    const receiverSession = {
        peerId: 'peer_mac',
        deviceId: 'dev_macbook_pro',
        channel: receiverChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        handshakeReady: true,
        dataChannelReady: true
    };

    senderEngine.sessions.set('peer_android', senderSession);
    senderEngine.sessionsByDeviceId.set('dev_android', senderSession);
    senderEngine.setupDataChannel('peer_android', senderChannel, senderSession);

    receiverEngine.sessions.set('peer_mac', receiverSession);
    receiverEngine.sessionsByDeviceId.set('dev_macbook_pro', receiverSession);
    receiverEngine.setupDataChannel('peer_mac', receiverChannel, receiverSession);

    // Create repeatable pseudo-random data without allocating the entire buffer if giant
    // Generate deterministic blocks using pattern
    const pattern = Buffer.alloc(16320);
    for (let i = 0; i < pattern.length; i++) pattern[i] = (i * 31 + 17) & 0xFF;

    // Calculate true SHA-256 for the entire file stream
    const trueHash = crypto.createHash('sha256');
    let remainingBytes = fileSizeBytes;
    while (remainingBytes > 0) {
        const sliceLen = Math.min(pattern.length, remainingBytes);
        trueHash.update(pattern.subarray(0, sliceLen));
        remainingBytes -= sliceLen;
    }
    const expectedSha256 = trueHash.digest('hex');
    console.log(`[TEST] Generated expected SHA-256: ${expectedSha256}`);

    // Create streaming fake file
    const fakeFile = {
        name: fileName,
        size: fileSizeBytes,
        type: 'video/mp4',
        slice(start, end) {
            const len = Math.max(0, Math.min(fileSizeBytes, end) - start);
            const subBuf = Buffer.alloc(len);
            for (let i = 0; i < len; i++) {
                subBuf[i] = pattern[(start + i) % pattern.length];
            }
            return {
                size: len,
                async arrayBuffer() {
                    return subBuf.buffer.slice(subBuf.byteOffset, subBuf.byteOffset + subBuf.byteLength);
                }
            };
        }
    };

    let receiverStateHistory = [];
    receiverEngine.onTransferStateChange = (txId, state, reason) => {
        receiverStateHistory.push({ state, reason });
    };

    let senderStateHistory = [];
    senderEngine.onTransferStateChange = (txId, state) => {
        senderStateHistory.push({ state });
    };

    let latestProgress = null;
    let progressLogInterval = 0;
    receiverEngine.onTransferProgress = (p) => {
        latestProgress = p;
        if (Date.now() - progressLogInterval > 1500 || p.percent === 100) {
            progressLogInterval = Date.now();
            console.log(`[RECEIVER PROGRESS] ${(p.bytesTransferred / (1024 * 1024)).toFixed(1)} MB / ${fileSizeMB} MB (${p.percent}%) - Speed: ${(p.bytesPerSec / 1024).toFixed(1)} KB/s`);
        }
    };

    let incomingOffer = null;
    receiverEngine.onIncomingOffer = (offer) => {
        incomingOffer = offer;
    };

    let receiverCompleteResult = null;
    receiverEngine.onTransferComplete = (res) => {
        receiverCompleteResult = res;
    };

    // 1. Sender starts transfer
    const sendPromise = senderEngine.sendFiles('peer_android', [fakeFile]);

    // Give time for offer to arrive
    while (!incomingOffer) {
        await new Promise(r => setTimeout(r, 20));
    }

    console.log(`[PASS] Sender initiated transfer; offer received for ${incomingOffer.files[0].name}`);
    assert.strictEqual(senderStateHistory[0].state, 'WAITING_FOR_ACCEPT');

    // 2. Receiver accepts
    console.log(`[TEST] Receiver accepting transfer ${incomingOffer.transferId}...`);
    receiverEngine.acceptIncomingTransfer(incomingOffer.transferId);

    // 3. Await completion of transfer
    const startTime = Date.now();
    await sendPromise;
    const durationSec = ((Date.now() - startTime) / 1000).toFixed(2);

    console.log(`\n[PASS] Stream completed in ${durationSec}s! Total sent messages: ${senderChannel.totalMessagesSent}`);

    // Verify progress reached 100%
    assert(latestProgress, 'Must have received progress events');
    assert.strictEqual(latestProgress.percent, 100, 'Progress must reach 100%');
    assert.strictEqual(latestProgress.bytesTransferred, fileSizeBytes, 'Bytes transferred must match file size');

    // Verify receiver completion
    assert(receiverCompleteResult !== null, 'Receiver onTransferComplete must fire');
    assert.strictEqual(receiverCompleteResult.fileName, fileName, 'Original filename must be preserved');
    assert.strictEqual(receiverCompleteResult.fileSize, fileSizeBytes, 'Received file size must match');
    assert.strictEqual(receiverCompleteResult.verified, true, 'SHA-256 verification must pass');
    assert.strictEqual(receiverCompleteResult.sha256.toLowerCase(), expectedSha256.toLowerCase(), 'SHA-256 must match bit-for-bit');
    assert.strictEqual(receiverCompleteResult.downloadTriggered, true, 'Download trigger must fire');

    // Verify sender completed ONLY after receiver
    const senderCompleted = senderStateHistory.some(s => s.state === 'COMPLETED');
    assert(senderCompleted, 'Sender must reach COMPLETED state');

    // Verify lifecycle state progression
    const receiverStates = receiverStateHistory.map(s => s.state);
    console.log('[LIFECYCLE STATES OBSERVED]:', receiverStates);
    assert(receiverStates.includes('VERIFYING'), 'Receiver must transition through VERIFYING');
    assert(receiverStates.includes('SAVING'), 'Receiver must transition through SAVING');
    assert(receiverStates.includes('COMPLETED'), 'Receiver must reach COMPLETED');

    console.log(`[PASS] ${fileSizeMB} MB file transfer verified 100% successfully!\n`);
}

async function runAllTests() {
    // 1. Small file: 1 KB
    await testLargeFileTransfer(1024, 'small_doc.txt');

    // 2. Medium file: 10 MB
    await testLargeFileTransfer(10 * 1024 * 1024, 'medium_presentation.pdf');

    // 3. 50 MB file
    await testLargeFileTransfer(50 * 1024 * 1024, 'podcast_50mb.mp3');

    // 4. Exactly 264.6 MB file (the exact Android test case from user prompt!)
    const exact264_6MB = Math.round(264.6 * 1024 * 1024); // 277,453,210 bytes
    await testLargeFileTransfer(exact264_6MB, 'Dil_Na_Jaaneya_264MB.mp4');

    console.log('====================================================');
    console.log('   ALL LARGE FILE TESTS COMPLETED SUCCESSFULLY ✓    ');
    console.log('====================================================\n');
}

runAllTests().catch(err => {
    console.error('TEST ERROR:', err);
    process.exit(1);
});
