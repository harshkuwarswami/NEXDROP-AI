/**
 * NexDrop Progressive File Size Validation Suite
 * 
 * Strict Mandatory Order:
 * TEST 1: 1 KB
 * TEST 2: 100 KB
 * TEST 3: 1 MB
 * TEST 4: 10 MB
 * TEST 5: 100 MB
 * TEST 6: 753.6 MB
 */

const assert = require('assert');
const crypto = require('crypto');
const NexDropSha256 = require('../web/js/sha256.js');
const NexDropChunkStore = require('../web/js/chunk-store.js');

console.log('================================================================');
console.log('   NEXDROP PROGRESSIVE FILE SIZE PIPELINE TEST SUITE           ');
console.log('================================================================\n');

// Mock DataChannel strictly enforcing the real WebRTC max-message-size (65,535 bytes)
class StrictlyCheckedDataChannel {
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
        this.maxObservedMessageSize = 0;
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
            throw new Error(`Failed to execute 'send' on 'RTCDataChannel': readyState is not 'open' (current: ${this.readyState})`);
        }

        const size = typeof data === 'string' 
            ? Buffer.byteLength(data) 
            : (data.byteLength !== undefined ? data.byteLength : data.length);

        if (size > this.maxObservedMessageSize) {
            this.maxObservedMessageSize = size;
        }

        // STRICT WEBRTC BROWSER SPEC LIMIT
        if (size > 65535) {
            throw new Error(
                `Failed to execute 'send' on 'RTCDataChannel': Trying to send message larger than max-message-size (${size} bytes > 65535 bytes)`
            );
        }

        this.totalBytesSent += size;
        this.totalMessagesSent++;
        this.bufferedAmount += size;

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
            // Emulate async network packet delivery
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

// Streaming virtual file generator (O(1) memory)
function createVirtualFile(name, sizeInBytes, mimeType = 'video/mp4') {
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

async function executeSingleProgressiveStage(testNum, testName, fileSize, fileName) {
    console.log(`\n----------------------------------------------------------------`);
    console.log(`>>> MANDATORY STAGE [TEST ${testNum}]: ${testName} (${fileSize.toLocaleString()} bytes)`);
    console.log(`----------------------------------------------------------------`);

    const senderEngine = new WebRtcTransferEngine();
    const receiverEngine = new WebRtcTransferEngine();

    const senderChannel = new StrictlyCheckedDataChannel('sender-dc');
    const receiverChannel = new StrictlyCheckedDataChannel('receiver-dc');
    senderChannel.remoteChannel = receiverChannel;
    receiverChannel.remoteChannel = senderChannel;

    const senderSession = {
        peerId: 'peer_receiver_target',
        deviceId: 'dev_receiver_target',
        sessionId: `ses_sender_${testNum}`,
        channel: senderChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        bufferLowWaiters: new Set()
    };
    senderEngine.sessions.set('peer_receiver_target', senderSession);
    senderEngine.sessionsByDeviceId.set('dev_receiver_target', senderSession);
    senderEngine.setupDataChannel('peer_receiver_target', senderChannel, senderSession);

    const receiverSession = {
        peerId: 'peer_sender_source',
        deviceId: 'dev_sender_source',
        sessionId: `ses_receiver_${testNum}`,
        channel: receiverChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        bufferLowWaiters: new Set()
    };
    receiverEngine.sessions.set('peer_sender_source', receiverSession);
    receiverEngine.sessionsByDeviceId.set('dev_sender_source', receiverSession);
    receiverEngine.setupDataChannel('peer_sender_source', receiverChannel, receiverSession);

    const virtualFile = createVirtualFile(fileName, fileSize);
    console.log(`[TEST] Computing reference streaming SHA-256 for ${fileName}...`);
    const expectedSha256 = await computeVirtualFileSha256(virtualFile);
    console.log(`[TEST] Reference expected SHA-256: ${expectedSha256}`);

    let progressRecorded = [];
    let lastLoggedPct = -1;
    receiverEngine.onTransferProgress = (p) => {
        progressRecorded.push(p.bytesTransferred);
        if (p.percent - lastLoggedPct >= 25 || p.percent === 100 || p.bytesTransferred === fileSize) {
            console.log(`[RECEIVER UI STATE] ${p.bytesTransferred.toLocaleString()} B / ${p.totalBytes.toLocaleString()} B (${p.percent}%) | Speed: ${(p.bytesPerSec / 1024).toFixed(1)} KB/s`);
            lastLoggedPct = p.percent;
        }
    };

    let receiverCompletedResult = null;
    receiverEngine.onTransferComplete = (res) => {
        receiverCompletedResult = res;
    };

    // Simulate receiver user clicking "Accept"
    receiverEngine.onIncomingOffer = (item) => {
        receiverEngine.acceptIncomingTransfer(item.transferId);
    };

    const startTime = Date.now();
    await senderEngine.sendFiles('peer_receiver_target', [virtualFile]);
    const durationSec = Math.max(0.001, (Date.now() - startTime) / 1000);

    // Verify assertions
    assert(receiverCompletedResult !== null, `[TEST ${testNum}] Receiver must report completed transfer`);
    assert.strictEqual(receiverCompletedResult.fileSize, fileSize, `[TEST ${testNum}] File size must match exactly: ${receiverCompletedResult.fileSize} === ${fileSize}`);
    assert.strictEqual(receiverCompletedResult.verified, true, `[TEST ${testNum}] Integrity verification must succeed`);
    assert.strictEqual(receiverCompletedResult.sha256.toLowerCase(), expectedSha256.toLowerCase(), `[TEST ${testNum}] SHA-256 must match reference`);
    assert(senderChannel.maxObservedMessageSize <= 64000, `[TEST ${testNum}] Max message size must stay <= 64000 (observed: ${senderChannel.maxObservedMessageSize})`);
    assert(progressRecorded.length > 0, `[TEST ${testNum}] Receiver must record progress events moving from 0 B`);

    const avgSpeedMBps = (fileSize / (1024 * 1024)) / durationSec;
    console.log(`\n[PASS TEST ${testNum}] ${testName} PASSED in ${durationSec.toFixed(2)}s`);
    console.log(`[PASS TEST ${testNum}] Max Message Size: ${senderChannel.maxObservedMessageSize} bytes (Safe limit: 64,000 bytes, WebRTC max: 65,535 bytes)`);
    console.log(`[PASS TEST ${testNum}] Transferred: ${receiverCompletedResult.fileSize.toLocaleString()} bytes (Speed: ${avgSpeedMBps.toFixed(2)} MB/s)`);
    console.log(`[PASS TEST ${testNum}] Verified SHA-256: ${receiverCompletedResult.sha256} ✓\n`);

    return {
        stage: `TEST ${testNum}`,
        name: testName,
        fileSize,
        durationSec,
        avgSpeedMBps,
        maxMsgSize: senderChannel.maxObservedMessageSize,
        sha256: receiverCompletedResult.sha256
    };
}

async function runAllProgressiveTests() {
    const results = [];

    // TEST 1: 1 KB
    results.push(await executeSingleProgressiveStage(1, '1 KB File', 1024, 'tiny_test_1kb.txt'));

    // TEST 2: 100 KB
    results.push(await executeSingleProgressiveStage(2, '100 KB File', 100 * 1024, 'test_100kb.dat'));

    // TEST 3: 1 MB
    results.push(await executeSingleProgressiveStage(3, '1 MB File', 1024 * 1024, 'test_1mb.dat'));

    // TEST 4: 10 MB
    results.push(await executeSingleProgressiveStage(4, '10 MB File', 10 * 1024 * 1024, 'test_10mb.dat'));

    // TEST 5: 100 MB
    results.push(await executeSingleProgressiveStage(5, '100 MB File', 100 * 1024 * 1024, 'test_100mb.dat'));

    // TEST 6: 753.6 MB (Exact regression file from screenshot)
    const exact753mbSize = Math.round(753.6 * 1024 * 1024); // 790,206,874 bytes
    results.push(await executeSingleProgressiveStage(6, '753.6 MB Large Video', exact753mbSize, 'VID_20260817_231313_512.mp4'));

    console.log('\n================================================================');
    console.log('       PROGRESSIVE FILE SIZE TEST SUMMARY MATRIX                ');
    console.log('================================================================');
    console.table(results.map(r => ({
        Stage: r.stage,
        Name: r.name,
        'Size (MB)': (r.fileSize / (1024 * 1024)).toFixed(2),
        'Duration (s)': r.durationSec.toFixed(2),
        'Speed (MB/s)': r.avgSpeedMBps.toFixed(2),
        'Max Msg (B)': r.maxMsgSize,
        Status: 'PASSED ✓'
    })));
    console.log('\nALL 6 MANDATORY STAGES PASSED! No max-message-size errors, zero RAM bloat.\n');
}

runAllProgressiveTests().catch(err => {
    console.error('\n[FATAL ERROR IN TEST]:', err);
    process.exit(1);
});
